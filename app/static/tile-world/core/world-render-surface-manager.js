(() => {
  "use strict";

  function create(options = {}) {
    const primaryCanvas = options.primaryCanvas;
    if (!(primaryCanvas instanceof HTMLCanvasElement)) {
      throw new TypeError("World render surface manager requires a primary canvas");
    }
    const surfacesByCanvas = new WeakMap();
    const surfaces = new Set();
    const primary = {
      canvas: primaryCanvas,
      context: options.primaryContext || primaryCanvas.getContext("2d", { alpha: true }),
      obstacleBackCanvas: options.obstacleBackCanvas,
      obstacleFrontCanvas: options.obstacleFrontCanvas,
      obstacleBackContext: options.obstacleBackContext,
      obstacleFrontContext: options.obstacleFrontContext,
      uiCanvas: options.uiCanvas || null,
      uiContext: options.uiContext || null,
      ownsUiCanvas: false,
      groundLayerState: { buffer: null, bounds: null, scale: 1 }
    };
    if (!primary.context || !primary.obstacleBackCanvas || !primary.obstacleFrontCanvas ||
        !primary.obstacleBackContext || !primary.obstacleFrontContext) {
      throw new Error("Primary world render surface is incomplete");
    }
    surfacesByCanvas.set(primaryCanvas, primary);
    surfaces.add(primary);

    function createSurface(targetCanvas, surfaceOptions = {}) {
      if (!(targetCanvas instanceof HTMLCanvasElement)) {
        throw new TypeError("A target HTMLCanvasElement is required");
      }
      const cached = surfacesByCanvas.get(targetCanvas);
      if (cached) return cached;
      const backCanvas = document.createElement("canvas");
      const frontCanvas = document.createElement("canvas");
      const backContext = backCanvas.getContext("2d", { alpha: true });
      const frontContext = frontCanvas.getContext("2d", { alpha: true });
      const suppliedUiCanvas = surfaceOptions.uiCanvas instanceof HTMLCanvasElement
        ? surfaceOptions.uiCanvas
        : null;
      const nextUiCanvas = surfaceOptions.uiCanvas === false
        ? null
        : suppliedUiCanvas || document.createElement("canvas");
      const ownsUiCanvas = Boolean(nextUiCanvas && !suppliedUiCanvas);
      const nextUiContext = nextUiCanvas?.getContext("2d", { alpha: true }) || null;
      const parent = targetCanvas.parentElement;
      const ownsParentPosition = Boolean(
        ownsUiCanvas && parent && getComputedStyle(parent).position === "static"
      );
      const originalParentPosition = ownsParentPosition ? parent.style.position : null;
      if (ownsParentPosition) parent.style.position = "relative";
      if (ownsUiCanvas) {
        nextUiCanvas.className = "sidebar-world-ui-canvas";
        nextUiCanvas.setAttribute("aria-hidden", "true");
        targetCanvas.insertAdjacentElement("afterend", nextUiCanvas);
      }
      const surface = {
        canvas: targetCanvas,
        context: targetCanvas.getContext("2d", { alpha: true }),
        obstacleBackCanvas: backCanvas,
        obstacleFrontCanvas: frontCanvas,
        obstacleBackContext: backContext,
        obstacleFrontContext: frontContext,
        uiCanvas: nextUiCanvas,
        uiContext: nextUiContext,
        ownsUiCanvas,
        parent,
        ownsParentPosition,
        originalParentPosition,
        groundLayerState: { buffer: null, bounds: null, scale: 1 }
      };
      if (!surface.context || !backContext || !frontContext) {
        if (ownsUiCanvas) nextUiCanvas?.remove();
        throw new Error("Could not create all canvas rendering contexts");
      }
      surfacesByCanvas.set(targetCanvas, surface);
      surfaces.add(surface);
      options.bindUiCanvas?.(nextUiCanvas);
      return surface;
    }

    function unregister(surface) {
      if (!surface) return;
      surfaces.delete(surface);
      surfacesByCanvas.delete(surface.canvas);
    }

    return Object.freeze({
      primary,
      createSurface,
      unregister,
      getAll: () => surfaces
    });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldRenderSurfaceManager = Object.freeze({ create });
})();
