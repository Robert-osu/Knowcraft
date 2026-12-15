/* Knowcraft background grid — single requestAnimationFrame scheduler. */
(() => {
  "use strict";
  function createScheduler({ update, render, isPaused, requestFrame, cancelFrame }) {
    let frameId = 0;
    let lastFrameAt = 0;

    function tick(now) {
      frameId = 0;
      if (isPaused()) return;
      if (lastFrameAt && now - lastFrameAt < 1000 / 30) {
        frameId = requestFrame(tick);
        return;
      }
      const deltaTime = Math.min(40, now - (lastFrameAt || now));
      lastFrameAt = now;
      update(deltaTime, now);
      render(now);
      frameId = requestFrame(tick);
    }

    function request() {
      if (frameId || isPaused()) {
        if (!frameId && !isPaused()) frameId = requestFrame(() => { frameId = 0; render(); });
        return;
      }
      lastFrameAt = 0;
      frameId = requestFrame(tick);
    }

    function pause() {
      if (frameId) cancelFrame(frameId);
      frameId = 0;
      lastFrameAt = 0;
    }

    function renderOnce() {
      pause();
      render();
    }

    return Object.freeze({ request, pause, renderOnce, get running() { return frameId !== 0; } });
  }
  window.KnowcraftGridScheduler = Object.freeze({ create: createScheduler });
})();
