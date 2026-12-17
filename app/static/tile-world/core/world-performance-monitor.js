((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) { root.KnowcraftTileWorld = root.KnowcraftTileWorld || {}; root.KnowcraftTileWorld.WorldPerformanceMonitor = api; }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  function create(options) {
    const config = options || {};
    const isPaused = typeof config.isPaused === "function" ? config.isPaused : () => false;
    const isActive = typeof config.isActive === "function" ? config.isActive : () => true;
    const isZoomed = typeof config.isZoomed === "function" ? config.isZoomed : () => false;
    const getZoomViewport = typeof config.getZoomViewport === "function" ? config.getZoomViewport : () => null;
    const renderUI = typeof config.renderUI === "function" ? config.renderUI : () => {};
    let timer = 0, lastSample = 0, worldFrames = 0, renderFrames = 0, renderDuration = 0;
    let currentFps = 0, renderFps = 0, renderTimeMs = 0, renderSampleHasFrames = false;
    function recordWorldFrame() { worldFrames += 1; }
    function recordRender(elapsed) { renderDuration += Number(elapsed) || 0; renderFrames += 1; }
    function sample() {
      if (isPaused() || !isActive()) {
        lastSample = 0; worldFrames = 0; renderFrames = 0; renderDuration = 0;
        renderSampleHasFrames = false; currentFps = 0; renderFps = 0; renderTimeMs = 0;
        return;
      }
      const timestamp = performance.now();
      if (!lastSample) lastSample = timestamp;
      const elapsed = timestamp - lastSample;
      if (elapsed < 500) return;
      currentFps = Math.round(worldFrames * 1000 / elapsed);
      renderFps = Math.round(renderFrames * 1000 / elapsed);
      renderTimeMs = renderFrames ? renderDuration / renderFrames : 0;
      renderSampleHasFrames = renderFrames > 0;
      lastSample = timestamp; worldFrames = 0; renderFrames = 0; renderDuration = 0;
      const viewport = getZoomViewport();
      if (isZoomed() && viewport) viewport.renderUI();
      else renderUI();
    }
    function start() {
      if (!timer && !isPaused() && isActive()) {
        lastSample = performance.now(); worldFrames = 0;
        timer = window.setInterval(sample, 500);
      }
    }
    function stop() {
      if (timer) window.clearInterval(timer);
      timer = 0; lastSample = 0; worldFrames = 0; currentFps = 0;
      renderFps = 0; renderTimeMs = 0; renderFrames = 0; renderDuration = 0;
      renderSampleHasFrames = false;
    }
    function getSnapshot() { return { currentFps, renderFps, renderTimeMs, renderSampleHasFrames }; }
    return Object.freeze({ recordWorldFrame, recordRender, start, stop, sample, getSnapshot });
  }
  return Object.freeze({ create });
});
