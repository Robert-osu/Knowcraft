/* Knowcraft background grid — viewport sizing, DPR and theme controller. */
(() => {
  "use strict";
  function createViewportController({
    window, document, canvas, maskCanvas, overlayCanvas, baseCtx, maskCtx, ctx,
    renderer, scheduler, getViewportState, setViewportState,
    isGraphInitialized, setGraphInitialized, initializeGraph, resizeGraph,
    setPalette, markCacheDirty, isCacheDirty
  }) {
    function refreshTheme() {
      const neural = document.documentElement.dataset.theme === "neural";
      const styles = window.getComputedStyle(document.documentElement);
      const palette = {
        background: styles.getPropertyValue("--bg").trim() || "#f5f6f8",
        line: styles.getPropertyValue("--grid-line").trim(),
        dot: styles.getPropertyValue("--grid-dot").trim(),
        violet: styles.getPropertyValue("--grid-dot-violet").trim(),
        gold: styles.getPropertyValue("--grid-dot-gold").trim()
      };
      setPalette(palette);
      markCacheDirty();
      const state = getViewportState();
      const nextDpr = Math.min(window.devicePixelRatio || 1, neural ? 1 : 1.5);
      if (nextDpr !== state.dpr) {
        setViewportState(state.width, state.height, nextDpr);
        const pixelWidth = Math.round(state.width * nextDpr);
        const pixelHeight = Math.round(state.height * nextDpr);
        canvas.width = pixelWidth; canvas.height = pixelHeight;
        maskCanvas.width = pixelWidth; maskCanvas.height = pixelHeight;
        overlayCanvas.width = pixelWidth; overlayCanvas.height = pixelHeight;
        baseCtx.setTransform(nextDpr, 0, 0, nextDpr, 0, 0);
        maskCtx.setTransform(nextDpr, 0, 0, nextDpr, 0, 0);
        ctx.setTransform(nextDpr, 0, 0, nextDpr, 0, 0);
        renderer.resetMask();
        markCacheDirty();
      }
    }

    function resize() {
      const previous = getViewportState();
      const width = Math.max(1, window.innerWidth);
      const height = Math.max(1, window.innerHeight);
      const dimensionsChanged = width !== previous.width || height !== previous.height;
      setViewportState(width, height, previous.dpr);
      refreshTheme();
      const state = getViewportState();
      const pixelWidth = Math.round(width * state.dpr);
      const pixelHeight = Math.round(height * state.dpr);
      const backingStoreChanged = canvas.width !== pixelWidth || canvas.height !== pixelHeight ||
        maskCanvas.width !== pixelWidth || maskCanvas.height !== pixelHeight ||
        overlayCanvas.width !== pixelWidth || overlayCanvas.height !== pixelHeight;
      if (backingStoreChanged) {
        canvas.width = pixelWidth; canvas.height = pixelHeight;
        maskCanvas.width = pixelWidth; maskCanvas.height = pixelHeight;
        overlayCanvas.width = pixelWidth; overlayCanvas.height = pixelHeight;
        baseCtx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
        maskCtx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
        ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
        renderer.resetMask();
        markCacheDirty();
      }
      if (!isGraphInitialized()) {
        initializeGraph();
        setGraphInitialized(true);
      } else if (dimensionsChanged && previous.width > 0 && previous.height > 0) {
        resizeGraph(width / previous.width, height / previous.height);
      }
      if (dimensionsChanged || backingStoreChanged || isCacheDirty()) scheduler.request();
    }

    return Object.freeze({ resize, refreshTheme });
  }
  window.KnowcraftGridViewportController = Object.freeze({ create: createViewportController });
})();
