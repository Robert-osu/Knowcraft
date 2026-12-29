(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const isPaused = typeof options.isPaused === "function" ? options.isPaused : () => false;
    const isActive = typeof options.isActive === "function" ? options.isActive : () => true;
    const hasWork = typeof options.hasWork === "function" ? options.hasWork : () => false;
    const onFrame = typeof options.onFrame === "function" ? options.onFrame : () => {};
    const activityMonitor = window.KnowcraftRuntimeActivityMonitor;
    const onFrameSource = activityMonitor?.source?.() || "WorldLoop.create";
    const onInactive = typeof options.onInactive === "function" ? options.onInactive : () => {};
    const getFrameIntervalMs = typeof options.getFrameIntervalMs === "function"
      ? options.getFrameIntervalMs
      : () => 0;
    let frameId = 0;
    const slowListenerLogAt = new Map();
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
      if (frameId || timerId || isPaused() || !isActive() || !(hasWork() || frameListeners.size > 0)) return;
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
          if (!frameId && !isPaused() && isActive() && (hasWork() || frameListeners.size > 0)) {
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
      if (!hasWork() && frameListeners.size === 0) {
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
      const runWorldFrame = () => activityMonitor
        ? activityMonitor.measure("world-update", "WorldLoop.onFrame", onFrameSource, onFrame, null, [delta, timestamp, effectDelta])
        : onFrame(delta, timestamp, effectDelta);
      if (profiler?.enabled) profiler.measure("simulation.frame", runWorldFrame);
      else runWorldFrame();
      const onFrameDurationMs = performance.now() - onFrameStartedAt;
      profiler?.markReturnFrame?.(onFrameDurationMs);

      const slowListeners = [];
      for (const entry of frameListeners.values()) {
        const listenerStartedAt = performance.now();
        try {
          if (activityMonitor) {
            activityMonitor.measure("frame-listener", entry.label, entry.source, entry.listener, null,
              [timestamp, delta, effectDelta], { listener: entry.label });
          } else {
            entry.listener(timestamp, delta, effectDelta);
          }
        } catch (error) {
          console.error("[WorldLoop] Frame listener failed:", error);
          profiler?.event?.("world-loop.listener-error", {
            listener: entry.label, message: String(error?.message || error).slice(0, 240)
          });
        }
        const durationMs = performance.now() - listenerStartedAt;
        if (durationMs >= 8) {
          const roundedDurationMs = Math.round(durationMs * 10) / 10;
          slowListeners.push({ listener: entry.label, durationMs: roundedDurationMs });
          const current = performance.now();
          const lastLoggedAt = slowListenerLogAt.get(entry.label) || 0;
          if (current - lastLoggedAt >= 1000) {
            slowListenerLogAt.set(entry.label, current);
            profiler?.event?.("world-loop.slow-listener", {
              listener: entry.label, durationMs: roundedDurationMs,
              tickDurationMs: Math.round((current - tickStartedAt) * 10) / 10,
              hidden: Boolean(document.hidden)
            });
          }
        }
      }

      const totalTickDurationMs = performance.now() - tickStartedAt;
      if (totalTickDurationMs >= 100 || onFrameDurationMs >= 100 || slowListeners.some(item => item.durationMs >= 100)) {
        profiler?.event?.("world-loop.tick-breakdown", {
          totalMs: Math.round(totalTickDurationMs * 10) / 10,
          updateWorldMs: Math.round(onFrameDurationMs * 10) / 10,
          listenersMs: Math.round(Math.max(0, totalTickDurationMs - onFrameDurationMs) * 10) / 10,
          slowListeners, listenerCount: frameListeners.size,
          deltaMs: Math.round(delta * 1000), effectDeltaMs: Math.round(effectDelta * 1000),
          wakeReason, hidden: Boolean(document.hidden)
        });
      }

      const intervalMs = frameListeners.size > 0 ? 0 : Math.max(0, Number(getFrameIntervalMs()) || 0);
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
      if (hadTimer || !hadFrame) window.KnowcraftWorldProfiler?.event?.("world-loop.wake-request", {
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
          source: activityMonitor?.source?.() || "WorldLoop.subscribeFrame",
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