(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  const PROFILES = Object.freeze({
    eco: Object.freeze({ tickIntervalMs: 1000, budgetMs: 0.5, maxBotsPerTick: 2 }),
    balanced: Object.freeze({ tickIntervalMs: 250, budgetMs: 1.5, maxBotsPerTick: 8 }),
    performance: Object.freeze({ tickIntervalMs: 50, budgetMs: 3, maxBotsPerTick: 32 })
  });

  function create(options = {}) {
    const onError = typeof options.onError === "function" ? options.onError : () => {};
    const callbacks = new Map();
    const callbackSources = new Map();
    const active = new Set();
    let profileName = PROFILES[options.profile] ? options.profile : "eco";
    let maxUtilizationPercent = clamp(options.maxUtilizationPercent, 0.1, 10, 2);
    let timerId = 0;
    let idleHandle = 0;
    let scheduled = false;
    let destroyed = false;
    let cursor = 0;
    let ticks = 0;
    let updates = 0;
    let lastTickMs = 0;
    let totalUpdateMs = 0;

    function clamp(value, min, max, fallback) {
      const number = Number(value);
      return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
    }

    function getLimits() {
      const profile = PROFILES[profileName];
      return {
        profile: profileName,
        tickIntervalMs: profile.tickIntervalMs,
        budgetMs: Math.min(profile.budgetMs, profile.tickIntervalMs * maxUtilizationPercent / 100),
        maxBotsPerTick: profile.maxBotsPerTick,
        maxUtilizationPercent
      };
    }

    function cancelSchedule() {
      if (timerId) clearTimeout(timerId);
      if (idleHandle && typeof cancelIdleCallback === "function") cancelIdleCallback(idleHandle);
      timerId = 0;
      idleHandle = 0;
      scheduled = false;
    }

    function schedule() {
      if (destroyed || scheduled || active.size === 0) return;
      scheduled = true;
      const limits = getLimits();
      if (typeof requestIdleCallback === "function") {
        idleHandle = requestIdleCallback(run, { timeout: limits.tickIntervalMs });
      } else {
        timerId = setTimeout(() => run({ timeRemaining: () => 0, didTimeout: true }), limits.tickIntervalMs);
      }
    }

    function run(deadline) {
      scheduled = false;
      idleHandle = 0;
      timerId = 0;
      if (destroyed || active.size === 0) return;

      const limits = getLimits();
      const startedAt = performance.now();
      const budgetEnd = startedAt + limits.budgetMs;
      const profiler = window.KnowcraftWorldProfiler;
      const ids = [...active];
      let processed = 0;
      if (cursor >= ids.length) cursor = 0;

      while (processed < limits.maxBotsPerTick && processed < ids.length) {
        if (processed > 0 && performance.now() >= budgetEnd) break;
        if (deadline && typeof deadline.timeRemaining === "function" &&
            !deadline.didTimeout && processed > 0 && deadline.timeRemaining() <= 0) break;

        const index = (cursor + processed) % ids.length;
        const id = ids[index];
        const update = callbacks.get(id);
        if (active.has(id) && update) {
          const updateStartedAt = performance.now();
          try {
            const runUpdate = () => update({
              deltaMs: limits.tickIntervalMs,
              budgetMs: limits.budgetMs,
              profile: profileName
            });
            const monitor = window.KnowcraftRuntimeActivityMonitor;
            if (monitor) monitor.measure("bot-update", "bot:" + id, callbackSources.get(id), runUpdate, null, [], { botId: id });
            else runUpdate();
          } catch (error) {
            active.delete(id);
            onError({ id, error });
          }
          const updateDurationMs = Math.max(0, performance.now() - updateStartedAt);
          totalUpdateMs += updateDurationMs;
          updates += 1;
          if (updateDurationMs >= 8) profiler?.event?.("bot.processor-update", {
            botId: id, durationMs: Math.round(updateDurationMs * 10) / 10,
            profile: profileName, budgetMs: limits.budgetMs
          });
        }
        processed += 1;
      }

      cursor = ids.length ? (cursor + Math.max(1, processed)) % ids.length : 0;
      ticks += 1;
      lastTickMs = Math.max(0, performance.now() - startedAt);
      if (lastTickMs >= 8) profiler?.event?.("bot.processor-tick", {
        durationMs: Math.round(lastTickMs * 10) / 10, processed,
        activeBots: active.size, profile: profileName, budgetMs: limits.budgetMs,
        deadlineTimedOut: Boolean(deadline?.didTimeout)
      });
      if (active.size) {
        const remaining = Math.max(0, limits.tickIntervalMs - lastTickMs);
        timerId = setTimeout(() => {
          timerId = 0;
          scheduled = false;
          schedule();
        }, remaining);
        scheduled = true;
      }
    }

    function register(id, update) {
      const key = String(id || "").trim();
      if (!key || typeof update !== "function") throw new TypeError("A bot id and synchronous update callback are required");
      if (callbacks.has(key)) throw new Error("Bot processor already contains: " + key);
      callbacks.set(key, update);
      callbackSources.set(key, window.KnowcraftRuntimeActivityMonitor?.source?.() || "BotProcessor.register");
      return () => unregister(key);
    }

    function activate(id) {
      const key = String(id);
      if (!callbacks.has(key)) return false;
      active.add(key);
      schedule();
      return true;
    }

    function deactivate(id) {
      const removed = active.delete(String(id));
      if (!active.size) cancelSchedule();
      return removed;
    }

    function unregister(id) {
      const key = String(id);
      active.delete(key);
      const removed = callbacks.delete(key);
      callbackSources.delete(key);
      if (!active.size) cancelSchedule();
      return removed;
    }

    function setProfile(name) {
      const key = String(name || "").toLowerCase();
      if (!PROFILES[key]) throw new RangeError("Unknown bot processor profile: " + key);
      profileName = key;
      cancelSchedule();
      schedule();
      return getLimits();
    }

    function setMaxUtilization(percent) {
      maxUtilizationPercent = clamp(percent, 0.1, 10, maxUtilizationPercent);
      cancelSchedule();
      schedule();
      return getLimits();
    }

    function getStatus() {
      return {
        ...getLimits(),
        registeredBots: callbacks.size,
        activeBots: active.size,
        ticks,
        updates,
        lastTickMs,
        averageUpdateMs: updates ? totalUpdateMs / updates : 0,
        running: scheduled || active.size > 0
      };
    }

    function destroy() {
      destroyed = true;
      cancelSchedule();
      callbacks.clear();
      callbackSources.clear();
      active.clear();
    }

    return Object.freeze({
      register, activate, deactivate, unregister, isActive: id => active.has(String(id)),
      setProfile, setMaxUtilization, getStatus, destroy,
      get profiles() { return PROFILES; }
    });
  }

  namespace.BotProcessor = Object.freeze({ create });
})();