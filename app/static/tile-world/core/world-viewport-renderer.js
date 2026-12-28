(() => {
  "use strict";

  const MAX_VIEWPORT_LAYER_PIXELS = 8000000;

  function create(options = {}) {
    const {
      isStandalone,
      createSurface,
      withSurface,
      drawWorld,
      drawUI,
      getVisibleCanvas,
      recordRender,
      releaseCanvas,
      unregisterSurface
    } = options;

    if ([createSurface, withSurface, drawWorld, drawUI, getVisibleCanvas,
      recordRender, releaseCanvas, unregisterSurface].some(value => typeof value !== "function")) {
      throw new TypeError("World viewport renderer requires its rendering callbacks");
    }

    function getPixelRatio(width, height, requestedRatio) {
      const deviceRatio = Number.isFinite(requestedRatio) && requestedRatio > 0
        ? requestedRatio : window.devicePixelRatio || 1;
      const pixelBudgetRatio = Math.sqrt(MAX_VIEWPORT_LAYER_PIXELS /
        Math.max(1, width * height));
      // Keep the standalone full-screen route's existing raster quality cap.
      const maxDeviceRatio = isStandalone ? 1.5 : 2;
      return Math.min(deviceRatio, maxDeviceRatio, pixelBudgetRatio);
    }

    function render(surface, renderOptions = {}) {
      if (!surface?.canvas || !surface.context) return false;
      const rect = surface.canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(Number(renderOptions.width) || rect.width));
      const height = Math.max(1, Math.floor(Number(renderOptions.height) || rect.height));
      const requestedRatio = Number(renderOptions.pixelRatio);
      const ratio = getPixelRatio(width, height, requestedRatio);
      const pixelWidth = Math.max(1, Math.round(width * ratio));
      const pixelHeight = Math.max(1, Math.round(height * ratio));
      let backingStoreChanged = surface.renderScale !== ratio;
      const canvasA = surface.canvas;
      const canvasB = surface.obstacleBackCanvas;
      const canvasC = surface.obstacleFrontCanvas;
      const canvasD = surface.uiCanvas;
      if (canvasA.width !== pixelWidth || canvasA.height !== pixelHeight) {
        canvasA.width = pixelWidth;
        canvasA.height = pixelHeight;
        backingStoreChanged = true;
      }
      if (canvasB && (canvasB.width !== pixelWidth || canvasB.height !== pixelHeight)) {
        canvasB.width = pixelWidth;
        canvasB.height = pixelHeight;
        backingStoreChanged = true;
      }
      if (canvasC && (canvasC.width !== pixelWidth || canvasC.height !== pixelHeight)) {
        canvasC.width = pixelWidth;
        canvasC.height = pixelHeight;
        backingStoreChanged = true;
      }
      if (canvasD && (canvasD.width !== pixelWidth || canvasD.height !== pixelHeight)) {
        canvasD.width = pixelWidth;
        canvasD.height = pixelHeight;
        backingStoreChanged = true;
      }
      // Resizing a canvas resets its context state. Avoid resetting transforms
      // on ordinary movement frames when backing dimensions are unchanged.
      if (backingStoreChanged) {
        surface.context.setTransform(ratio, 0, 0, ratio, 0, 0);
        surface.obstacleBackContext?.setTransform(ratio, 0, 0, ratio, 0, 0);
        surface.obstacleFrontContext?.setTransform(ratio, 0, 0, ratio, 0, 0);
        surface.uiContext?.setTransform(ratio, 0, 0, ratio, 0, 0);
        surface.renderScale = ratio;
      }
      return withSurface(surface, () => {
        const startedAt = performance.now();
        const profiler = window.KnowcraftWorldProfiler;
        profiler?.renderFrame?.(startedAt);
        if (profiler?.enabled) profiler.measure("render.world", () => drawWorld(width, height));
        else drawWorld(width, height);
        profiler?.markReturnRender?.(performance.now() - startedAt);
        const canvasLayers = 1 + Number(Boolean(canvasB)) + Number(Boolean(canvasC)) + Number(Boolean(canvasD));
        profiler?.count("render.canvas-pixels", pixelWidth * pixelHeight * canvasLayers);
        profiler?.gauge("render.viewport-backing-MB", pixelWidth * pixelHeight * canvasLayers * 4 / 1048576);
        if (surface.canvas === getVisibleCanvas()) {
          recordRender(performance.now() - startedAt);
        }
        return true;
      });
    }

    function renderUI(surface) {
      if (!surface?.uiCanvas || !surface.uiContext) return false;
      const rect = surface.canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      const ratio = getPixelRatio(width, height);
      const pixelWidth = Math.round(width * ratio);
      const pixelHeight = Math.round(height * ratio);
      const backingStoreChanged = surface.uiCanvas.width !== pixelWidth ||
        surface.uiCanvas.height !== pixelHeight || surface.uiRenderScale !== ratio;
      if (surface.uiCanvas.width !== pixelWidth || surface.uiCanvas.height !== pixelHeight) {
        surface.uiCanvas.width = pixelWidth;
        surface.uiCanvas.height = pixelHeight;
      }
      if (backingStoreChanged) {
        surface.uiContext.setTransform(ratio, 0, 0, ratio, 0, 0);
        surface.uiRenderScale = ratio;
      }
      return withSurface(surface, () => drawUI(width, height));
    }

    function createViewport(targetCanvas, viewportOptions = {}) {
      const surface = createSurface(targetCanvas, viewportOptions);
      return Object.freeze({
        canvas: surface.canvas,
        uiCanvas: surface.uiCanvas,
        render: renderOptions => render(surface, renderOptions || {}),
        renderUI: () => renderUI(surface),
        destroy: () => {
          if (surface.ownsUiCanvas) surface.uiCanvas?.remove();
          if (surface.ownsParentPosition && surface.parent?.style.position === "relative") {
            surface.parent.style.position = surface.originalParentPosition;
          }
          releaseCanvas(surface.groundLayerState.buffer);
          surface.groundLayerState.buffer = null;
          surface.groundLayerState.bounds = null;
          unregisterSurface(surface);
        }
      });
    }

    function renderTo(targetCanvas, renderOptions = {}) {
      return createViewport(targetCanvas, renderOptions).render(renderOptions);
    }

    return Object.freeze({ getPixelRatio, render, renderUI, createViewport, renderTo });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldViewportRenderer = Object.freeze({ create });
})();
