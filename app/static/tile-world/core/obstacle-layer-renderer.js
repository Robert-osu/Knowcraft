(() => {
  "use strict";

  function create() {
    function render(options = {}) {
      const {
        renderer, map, registry, backContext, frontContext,
        width, height, renderOptions, splitY, shadowMaskContext,
        context, commandSink
      } = options;
      if (!renderer || !map || !registry) return null;

      if (typeof commandSink === "function" && context) {
        return renderer.render(context, map, registry, {
          ...renderOptions,
          clearBackground: false,
          deferredOverlays: [],
          flushDeferredOverlays: true,
          tileFilter: definition => definition.id === "crystal-cluster",
          sceneCacheKey: "topdown-obstacles-v1",
          commandSink,
          shadowMaskContext
        });
      }
      if (!backContext || !frontContext) return null;
      backContext.clearRect(0, 0, width, height);
      frontContext.clearRect(0, 0, width, height);
      return renderer.render(backContext, map, registry, {
        ...renderOptions,
        clearBackground: false,
        deferredOverlays: [],
        flushDeferredOverlays: true,
        tileFilter: definition => definition.id === "crystal-cluster",
        sceneCacheKey: "topdown-obstacles-v1",
        depthSplit: { frontContext, splitY, shadowMaskContext }
      });
    }

    function drawBack(context, canvas, width, height) {
      if (!context || !canvas) return false;
      context.drawImage(canvas, 0, 0, width, height);
      return true;
    }

    function drawFront(context, canvas, width, height) {
      if (!context || !canvas) return false;
      context.drawImage(canvas, 0, 0, width, height);
      return true;
    }

    return Object.freeze({ render, drawBack, drawFront });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.ObstacleLayerRenderer = Object.freeze({ create });
})();
