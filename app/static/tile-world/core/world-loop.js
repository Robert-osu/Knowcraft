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
    const frameListeners = new Set();
    const backgroundTickIntervalMs = 100;

    function cancelScheduledTick() {
      if (frameId) cancelAnimationFrame(frameId);
      if (timerId) window.clearTimeout(timerId);
      frameId = 0;
      timerId = 0;
    }

    function scheduleTick(delay = 0) {
      if (frameId || timerId || isPaused() || !isActive() || !hasWork()) return;
      if (document.hidden) {
        const interval = Math.max(backgroundTickIntervalMs, delay || 0);
        timerId = window.setTimeout(() => {
          timerId = 0;
          tick(performance.now());
        }, interval);
      } else if (delay > 0) {
        timerId = window.setTimeout(() => {
          timerId = 0;
          if (!frameId && !isPaused() && isActive() && hasWork()) {
            frameId = requestAnimationFrame(tick);
          }
        }, delay);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    function tick(timestamp) {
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
      // Background tabs receive low-frequency logic ticks only. The renderer
      // is suppressed by the world update path while document.hidden is true.
      const effectDelta = previousFrameTime
        ? Math.max(0, (timestamp - previousFrameTime) / 1000)
        : 0;
      const profiler = window.KnowcraftWorldProfiler;
      const expectedIntervalMs = Math.max(0, Number(getFrameIntervalMs()) || 0);
      const frameGapMs = effectDelta * 1000;
      if (!document.hidden && frameGapMs - expectedIntervalMs >= 100) profiler?.event?.("world-loop.frame-gap", {
        gapMs: Math.round(frameGapMs), expectedIntervalMs: Math.round(expectedIntervalMs),
        extraDelayMs: Math.round(frameGapMs - expectedIntervalMs),
        hasWork: Boolean(hasWork()), paused: Boolean(isPaused()), active: Boolean(isActive())
      });
      const delta = Math.min(effectDelta, 0.05);
      previousFrameTime = timestamp;
      profiler?.frame(timestamp);
      const frameStartedAt = performance.now();
      if (profiler?.enabled) profiler.measure("simulation.frame", () => onFrame(delta, timestamp, effectDelta));
      else onFrame(delta, timestamp, effectDelta);
      const frameDurationMs = performance.now() - frameStartedAt;
      if (frameDurationMs >= 33) profiler?.event?.("world-loop.slow-frame", { durationMs: Math.round(frameDurationMs), deltaMs: Math.round(delta * 1000), effectDeltaMs: Math.round(effectDelta * 1000) });
      for (const listener of frameListeners) {
        try { listener(timestamp, delta, effectDelta); } catch (error) { console.error("[WorldLoop] Frame listener failed:", error); }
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
      scheduleTick();
    }

    function start() {
      // A new input must not wait for the low-frequency idle refresh timer.
      // Cancel that pending delay and wake the simulation on the next frame
      // (or on the bounded background timer when the tab is hidden).
      if (timerId) {
        window.clearTimeout(timerId);
        timerId = 0;
      }
      scheduleTick();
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
      subscribeFrame(listener) {
        if (typeof listener !== "function") throw new TypeError("A frame listener is required");
        frameListeners.add(listener);
        return () => frameListeners.delete(listener);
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
