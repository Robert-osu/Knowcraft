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

    function tick(timestamp) {
      frameId = 0;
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
      // Simulation stays bounded; visual effects may expire in real time
      // after a background-tab stall without replaying missed frames.
      const effectDelta = previousFrameTime
        ? Math.max(0, (timestamp - previousFrameTime) / 1000)
        : 0;
      const delta = Math.min(effectDelta, 0.05);
      previousFrameTime = timestamp;
      const profiler = window.KnowcraftWorldProfiler;
      profiler?.frame(timestamp);
      if (profiler?.enabled) profiler.measure("simulation.frame", () => onFrame(delta, timestamp, effectDelta));
      else onFrame(delta, timestamp, effectDelta);

      const intervalMs = Math.max(0, Number(getFrameIntervalMs()) || 0);
      if (intervalMs > 0) {
        timerId = window.setTimeout(() => {
          timerId = 0;
          if (!frameId && !isPaused() && isActive() && hasWork()) {
            frameId = requestAnimationFrame(tick);
          }
        }, intervalMs);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    function start() {
      if (!frameId && !isPaused() && isActive() && hasWork()) {
        frameId = requestAnimationFrame(tick);
      }
    }

    function stop() {
      if (frameId) cancelAnimationFrame(frameId);
      if (timerId) window.clearTimeout(timerId);
      frameId = 0;
      timerId = 0;
      previousFrameTime = 0;
    }

    function resetClock() {
      previousFrameTime = 0;
    }

    return Object.freeze({ start, stop, resetClock });
  }

  namespace.WorldLoop = Object.freeze({ create });
})();
