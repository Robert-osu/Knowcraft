((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.GroundChunkCache = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function create(options) {
    const config = options || {};
    const tileSize = Number.isFinite(config.tileSize) && config.tileSize > 0 ? config.tileSize : 32;
    const chunkTiles = Number.isInteger(config.chunkTiles) && config.chunkTiles > 0 ? config.chunkTiles : 32;
    const chunkSize = tileSize * chunkTiles;
    const pixelBudget = Number.isFinite(config.pixelBudget) && config.pixelBudget > 0
      ? config.pixelBudget : 8000000;
    const createCanvas = config.createCanvas;
    const renderChunk = config.renderChunk;
    if (typeof createCanvas !== "function" || typeof renderChunk !== "function") {
      throw new TypeError("Ground chunk cache requires canvas and render callbacks");
    }
    const cache = new Map();
    let cachedPixels = 0;

    function release(canvas) {
      if (!canvas) return;
      canvas.width = 0;
      canvas.height = 0;
    }

    function remove(key) {
      const entry = cache.get(key);
      if (!entry) return;
      cachedPixels = Math.max(0, cachedPixels - entry.canvas.width * entry.canvas.height);
      cache.delete(key);
      release(entry.canvas);
    }

    function get(chunkX, chunkY, scale) {
      const key = chunkX + "," + chunkY + ":" + scale.toFixed(3);
      const cached = cache.get(key);
      if (cached) {
        globalThis.KnowcraftWorldProfiler?.count("cache.ground-hit");
        cache.delete(key);
        cache.set(key, cached);
        return cached.canvas;
      }

      globalThis.KnowcraftWorldProfiler?.count("cache.ground-miss");
      const clock = () => globalThis.performance?.now?.() ?? Date.now();
      const renderStartedAt = clock();
      const profiler = globalThis.KnowcraftWorldProfiler;
      const worldLeft = chunkX * chunkSize;
      const worldTop = chunkY * chunkSize;
      const canvasStartedAt = clock();
      const canvas = createCanvas();
      canvas.width = Math.max(1, Math.ceil(chunkSize * scale));
      canvas.height = Math.max(1, Math.ceil(chunkSize * scale));
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) return null;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      profiler?.record("cache.ground-chunk-canvas-setup", clock() - canvasStartedAt, {
        chunkX, chunkY, pixelWidth: canvas.width, pixelHeight: canvas.height
      });

      const fillStartedAt = clock();
      context.fillStyle = config.groundColor || "#5b3b28";
      context.fillRect(0, 0, chunkSize, chunkSize);
      profiler?.record("cache.ground-chunk-base-fill", clock() - fillStartedAt, {
        chunkX, chunkY, pixelWidth: canvas.width, pixelHeight: canvas.height
      });

      const terrainStartedAt = clock();
      renderChunk(context, worldLeft, worldTop, chunkSize);
      profiler?.record("cache.ground-chunk-terrain-render", clock() - terrainStartedAt, {
        chunkX, chunkY, worldLeft, worldTop, chunkSize
      });
      profiler?.record("cache.ground-rebuild", clock() - renderStartedAt, {
        chunkX, chunkY, pixelWidth: canvas.width, pixelHeight: canvas.height
      });
      profiler?.count("cache.ground-chunks-created");

      const pixels = canvas.width * canvas.height;
      globalThis.KnowcraftWorldProfiler?.count("cache.ground-allocated-pixels", pixels);
      // A chunk larger than the budget is returned for this draw but not cached.
      if (pixels <= pixelBudget) {
        cache.set(key, { canvas });
        cachedPixels += pixels;
        while (cachedPixels > pixelBudget) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey === undefined) break;
          remove(oldestKey);
        }
      }
      return canvas;
    }

    function invalidateTile(tileX, tileY) {
      const chunkX = Math.floor(tileX / chunkTiles);
      const chunkY = Math.floor(tileY / chunkTiles);
      const prefix = chunkX + "," + chunkY + ":";
      for (const key of cache.keys()) {
        if (key.startsWith(prefix)) remove(key);
      }
    }

    function clear() {
      for (const key of cache.keys()) remove(key);
    }

    return Object.freeze({
      get,
      invalidateTile,
      clear,
      get chunkSize() { return chunkSize; },
      get cachedPixels() { return cachedPixels; },
      get size() { return cache.size; }
    });
  }

  return Object.freeze({ create });
});
