(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const isPaused = typeof options.isPaused === "function" ? options.isPaused : () => false;
    const isActive = typeof options.isActive === "function" ? options.isActive : () => true;
    const hasWork = typeof options.hasWork === "function" ? options.hasWork : () => false;
    const onFrame = typeof options.onFrame === "function" ? options.onFrame : () => {};
    const onInactive = typeof options.onInactive === "function" ? options.onInactive : () => {};
    const getFrameIntervalMs = typeof options.getFrameIntervalMs === "function"
      ? options.getFrameIntervalMs
      : () => 0;
    let frameId = 0;
    let timerId = 0;
    let previousFrameTime = 0;
    const frameListeners = new Map();
    let nextListenerId = 0;
    const backgroundTickIntervalMs = 100;

    function cancelScheduledTick() {
      if (frameId) cancelAnimationFrame(frameId);
      if (timerId) window.clearTimeout(timerId);
      frameId = 0;
      timerId = 0;
    }

    function scheduleTick(delay = 0, reason = "frame-continuation", requestedAt = 0) {
      if (frameId || timerId || isPaused() || !isActive() || !hasWork()) return;
      const scheduledAt = performance.now();
      const scheduleMeta = { reason, requestedAt: requestedAt || scheduledAt, scheduledAt, delayMs: Math.max(0, Number(delay) || 0) };
      if (document.hidden) {
        const interval = Math.max(backgroundTickIntervalMs, delay || 0);
        scheduleMeta.delayMs = interval;
        timerId = window.setTimeout(() => {
          timerId = 0;
          tick(performance.now(), scheduleMeta);
        }, interval);
      } else if (delay > 0) {
        timerId = window.setTimeout(() => {
          timerId = 0;
          if (!frameId && !isPaused() && isActive() && hasWork()) {
            frameId = requestAnimationFrame(timestamp => tick(timestamp, scheduleMeta));
          }
        }, delay);
      } else {
        frameId = requestAnimationFrame(timestamp => tick(timestamp, scheduleMeta));
      }
    }

    function tick(timestamp, scheduleMeta = {}) {
      frameId = 0;
      timerId = 0;
      if (isPaused()) {
        previousFrameTime = 0;
        return;
      }
      if (!isActive()) {
        onInactive();
        previousFrameTime = 0;
        return;
      }
      if (!hasWork()) {
        previousFrameTime = 0;
        return;
      }
      const tickStartedAt = performance.now();
      const effectDelta = previousFrameTime
        ? Math.max(0, (timestamp - previousFrameTime) / 1000)
        : 0;
      const profiler = window.KnowcraftWorldProfiler;
      const expectedIntervalMs = Math.max(0, Number(getFrameIntervalMs()) || 0);
      const frameGapMs = effectDelta * 1000;
      const wakeReason = scheduleMeta.reason || "unspecified";
      if (!document.hidden && frameGapMs - expectedIntervalMs >= 100) profiler?.event?.("world-loop.frame-gap", {
        gapMs: Math.round(frameGapMs), expectedIntervalMs: Math.round(expectedIntervalMs),
        extraDelayMs: Math.round(frameGapMs - expectedIntervalMs),
        wakeReason, hasWork: Boolean(hasWork()), paused: Boolean(isPaused()), active: Boolean(isActive())
      });
      if (!document.hidden && effectDelta >= 0.1 &&
          (wakeReason !== "frame-continuation" || Math.abs(frameGapMs - expectedIntervalMs) >= 100)) {
        profiler?.event?.("world-loop.delta-anomaly", {
          effectDeltaMs: Math.round(frameGapMs), simulationDeltaMs: Math.round(Math.min(effectDelta, 0.05) * 1000),
          expectedIntervalMs: Math.round(expectedIntervalMs), wakeReason,
          requestToFrameMs: Math.round(Math.max(0, timestamp - (scheduleMeta.requestedAt || timestamp))),
          hasWork: Boolean(hasWork()), listenerCount: frameListeners.size
        });
      }
      if (scheduleMeta.reason && scheduleMeta.reason !== "frame-continuation") {
        profiler?.event?.("world-loop.wake", {
          reason: wakeReason,
          requestToFrameMs: Math.round(Math.max(0, timestamp - (scheduleMeta.requestedAt || timestamp))),
          scheduledDelayMs: Math.round(scheduleMeta.delayMs || 0),
          timerWake: Boolean(document.hidden || scheduleMeta.delayMs > 0),
          effectDeltaMs: Math.round(frameGapMs),
          hasWork: Boolean(hasWork()), listenerCount: frameListeners.size
        });
      }
      const delta = Math.min(effectDelta, 0.05);
      previousFrameTime = timestamp;
      profiler?.frame(timestamp);

      const onFrameStartedAt = performance.now();
      if (profiler?.enabled) profiler.measure("simulation.frame", () => onFrame(delta, timestamp, effectDelta));
      else onFrame(delta, timestamp, effectDelta);
      const onFrameDurationMs = performance.now() - onFrameStartedAt;
      if (onFrameDurationMs >= 33) profiler?.event?.("world-loop.slow-frame", {
        durationMs: Math.round(onFrameDurationMs), deltaMs: Math.round(delta * 1000), effectDeltaMs: Math.round(effectDelta * 1000)
      });

      const slowListeners = [];
      for (const entry of frameListeners.values()) {
        const listenerStartedAt = performance.now();
        try {
          entry.listener(timestamp, delta, effectDelta);
        } catch (error) {
          console.error("[WorldLoop] Frame listener failed:", error);
          profiler?.event?.("world-loop.listener-error", {
            listener: entry.label, message: String(error?.message || error).slice(0, 240)
          });
        }
        const durationMs = performance.now() - listenerStartedAt;
        if (durationMs >= 8) slowListeners.push({ listener: entry.label, durationMs: Math.round(durationMs * 10) / 10 });
      }

      const totalTickDurationMs = performance.now() - tickStartedAt;
      if (totalTickDurationMs >= 33 || onFrameDurationMs >= 16 || slowListeners.length) {
        profiler?.event?.("world-loop.tick-breakdown", {
          totalMs: Math.round(totalTickDurationMs * 10) / 10,
          updateWorldMs: Math.round(onFrameDurationMs * 10) / 10,
          listenersMs: Math.round(Math.max(0, totalTickDurationMs - onFrameDurationMs) * 10) / 10,
          slowListeners, listenerCount: frameListeners.size,
          deltaMs: Math.round(delta * 1000), effectDeltaMs: Math.round(effectDelta * 1000),
          wakeReason, hidden: Boolean(document.hidden)
        });
      }

      const intervalMs = Math.max(0, Number(getFrameIntervalMs()) || 0);
      scheduleTick(document.hidden
        ? Math.max(backgroundTickIntervalMs, intervalMs)
        : intervalMs);
    }

    let hiddenAt = 0;
    function handleVisibilityChange() {
      const profiler = window.KnowcraftWorldProfiler;
      const timestamp = performance.now();
      if (document.hidden) {
        hiddenAt = timestamp;
        profiler?.count("visibility.hidden");
        profiler?.event?.("world-loop.visibility-hidden", { at: Math.round(timestamp), hasWork: Boolean(hasWork()), paused: Boolean(isPaused()), active: Boolean(isActive()) });
      } else {
        const awayMs = hiddenAt ? timestamp - hiddenAt : 0;
        profiler?.count("visibility.returned");
        profiler?.record("visibility.away-duration", awayMs, { awayMs: Math.round(awayMs) });
        profiler?.gauge("visibility.last-away-ms", awayMs);
        profiler?.event?.("world-loop.visibility-returned", { awayMs: Math.round(awayMs), hasWork: Boolean(hasWork()), paused: Boolean(isPaused()), active: Boolean(isActive()), nextFrameIntervalMs: Math.round(Number(getFrameIntervalMs()) || 0) });
        hiddenAt = 0;
      }
      cancelScheduledTick();
      previousFrameTime = 0;
      scheduleTick(0, document.hidden ? "visibility-hidden" : "visibility-returned", timestamp);
    }

    function start(reason = "unspecified") {
      const requestedAt = performance.now();
      const hadTimer = Boolean(timerId);
      const hadFrame = Boolean(frameId);
      window.KnowcraftWorldProfiler?.event?.("world-loop.wake-request", {
        reason: String(reason || "unspecified"), cancelledIdleTimer: hadTimer,
        frameAlreadyPending: hadFrame, hasWork: Boolean(hasWork()),
        hidden: Boolean(document.hidden), paused: Boolean(isPaused()), active: Boolean(isActive())
      });
      if (timerId) {
        window.clearTimeout(timerId);
        timerId = 0;
      }
      scheduleTick(0, String(reason || "unspecified"), requestedAt);
    }

    function stop() {
      cancelScheduledTick();
      previousFrameTime = 0;
    }

    function resetClock() {
      previousFrameTime = 0;
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return Object.freeze({
      start,
      stop,
      resetClock,
      subscribeFrame(listener, label = "") {
        if (typeof listener !== "function") throw new TypeError("A frame listener is required");
        const id = ++nextListenerId;
        frameListeners.set(id, {
          listener,
          label: String(label || listener.name || ("listener-" + id))
        });
        return () => frameListeners.delete(id);
      },
      destroy() {
        frameListeners.clear();
        stop();
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    });
  }

  namespace.WorldLoop = Object.freeze({ create });
})();