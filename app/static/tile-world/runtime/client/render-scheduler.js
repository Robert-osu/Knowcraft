(() => {
  "use strict";
  const root = window.KnowcraftGameRuntime || (window.KnowcraftGameRuntime = {});
  function create(options = {}) {
    const registry = options.registry;
    const getMode = options.getMode;
    let frameId = 0;
    let running = false;
    let previousTime = 0;

    function frame(timestamp) {
      frameId = 0;
      if (!running) return;
      if (getMode() === root.Shared.MODES.ACTIVE) {
        const deltaSeconds = previousTime ? Math.min((timestamp - previousTime) / 1000, 0.05) : 0;
        registry.update({ timestamp, deltaSeconds, mode: getMode() });
      }
      previousTime = timestamp;
      if (running) frameId = requestAnimationFrame(frame);
    }
    return {
      start() { if (running) return; running = true; previousTime = 0; frameId = requestAnimationFrame(frame); },
      stop() { running = false; if (frameId) cancelAnimationFrame(frameId); frameId = 0; previousTime = 0; },
      isRunning: () => running,
      destroy() { this.stop(); }
    };
  }
  root.RenderScheduler = Object.freeze({ create });
})();