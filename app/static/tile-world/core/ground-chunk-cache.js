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
    const prefetchQueue = [];
    const prefetchQueued = new Set();
    let prefetchHandle = null;
    let cachedPixels = 0;
    let destroyed = false;
    const clock = () => globalThis.performance?.now?.() ?? Date.now();
    let lastVisibleAt = globalThis.document?.hidden ? 0 : clock();
    function handleVisibilityChange() {
      lastVisibleAt = globalThis.document.hidden ? 0 : clock();
    }
    globalThis.document?.addEventListener?.("visibilitychange", handleVisibilityChange);

    function prefetchDiagnostics() {
      return {
        hidden: Boolean(globalThis.document?.hidden),
        visibleForMs: lastVisibleAt ? Math.round(clock() - lastVisibleAt) : null,
        queueSize: prefetchQueue.length
      };
    }

    function recordPrefetchEvent(type, details = {}) {
      globalThis.KnowcraftWorldProfiler?.event(type, {
        ...prefetchDiagnostics(),
        ...details
      });
    }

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

    function get(chunkX, chunkY, scale, request = {}) {
      if (destroyed) return null;
      const key = chunkX + "," + chunkY + ":" + scale.toFixed(3);
      prefetchQueued.delete(key);
      const cached = cache.get(key);
      if (cached) {
        globalThis.KnowcraftWorldProfiler?.count("cache.ground-hit");
        cache.delete(key);
        cache.set(key, cached);
        return cached.canvas;
      }

      const profiler = globalThis.KnowcraftWorldProfiler;
      if (request.prefetch) profiler?.count("cache.ground-prefetch-miss");
      else profiler?.count("cache.ground-miss");
      const clock = () => globalThis.performance?.now?.() ?? Date.now();
      const renderStartedAt = clock();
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

 
    function schedulePrefetch() {
      if (prefetchHandle !== null || !prefetchQueue.length) return;
      const scheduledAt = clock();
      const run = deadline => {
        prefetchHandle = null;
        const item = prefetchQueue.shift();
        if (item) {
          const key = item.chunkX + "," + item.chunkY + ":" + item.scale.toFixed(3);
          prefetchQueued.delete(key);
          const idleTimeRemainingMs = typeof deadline?.timeRemaining === "function"
            ? Math.round(deadline.timeRemaining() * 10) / 10 : null;
          const didTimeout = typeof deadline?.didTimeout === "boolean" ? deadline.didTimeout : null;
          const details = {
            chunkX: item.chunkX,
            chunkY: item.chunkY,
            scale: item.scale,
            waitedMs: Math.round(clock() - scheduledAt),
            idleTimeRemainingMs,
            didTimeout,
            cachedAlready: cache.has(key),
            queueSizeBefore: prefetchQueue.length + 1
          };
          const startedAt = clock();
          recordPrefetchEvent("ground-prefetch-start", details);
          let error = null;
          try {
            if (!cache.has(key)) get(item.chunkX, item.chunkY, item.scale, { prefetch: true });
          } catch (caught) {
            error = caught;
            throw caught;
          } finally {
            recordPrefetchEvent("ground-prefetch-complete", {
              ...details,
              durationMs: Math.round((clock() - startedAt) * 10) / 10,
              queueSizeAfter: prefetchQueue.length,
              error: error ? String(error.message || error).slice(0, 240) : null
            });
          }
        }
        if (prefetchQueue.length) schedulePrefetch();
      };
      if (typeof globalThis.requestIdleCallback === "function") {
        prefetchHandle = globalThis.requestIdleCallback(run, { timeout: 1200 });
        recordPrefetchEvent("ground-prefetch-scheduled", {
          scheduler: "requestIdleCallback",
          timeoutMs: 1200,
          queueSize: prefetchQueue.length
        });
      } else {
        prefetchHandle = globalThis.setTimeout(() => run(null), 120);
        recordPrefetchEvent("ground-prefetch-scheduled", {
          scheduler: "setTimeout",
          delayMs: 120,
          queueSize: prefetchQueue.length
        });
      }
    }

    function prefetch(chunkX, chunkY, scale) {
      if (destroyed) return false;
      const key = chunkX + "," + chunkY + ":" + scale.toFixed(3);
      if (cache.has(key) || prefetchQueued.has(key)) return false;
      // Keep only a bounded horizon around the active viewport.
      if (prefetchQueue.length >= 64) return false;
      prefetchQueue.push({ chunkX, chunkY, scale });
      prefetchQueued.add(key);
      recordPrefetchEvent("ground-prefetch-queued", {
        chunkX, chunkY, scale, queueSize: prefetchQueue.length
      });
      schedulePrefetch();
      return true;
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
      if (prefetchQueue.length) {
        recordPrefetchEvent("ground-prefetch-queue-cleared", {
          clearedItems: prefetchQueue.length
        });
      }
      prefetchQueue.length = 0;
      prefetchQueued.clear();
      if (prefetchHandle !== null) {
        if (typeof globalThis.cancelIdleCallback === "function") {
          globalThis.cancelIdleCallback(prefetchHandle);
        } else {
          globalThis.clearTimeout(prefetchHandle);
        }
        prefetchHandle = null;
      }
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      globalThis.document?.removeEventListener?.("visibilitychange", handleVisibilityChange);
      clear();
    }

    return Object.freeze({
      get,
      prefetch,
      invalidateTile,
      clear,
      destroy,
      get chunkSize() { return chunkSize; },
      get cachedPixels() { return cachedPixels; },
      get size() { return cache.size; }
    });
  }

  return Object.freeze({ create });
});
