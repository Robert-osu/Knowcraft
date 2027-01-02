((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.BitmapCache = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function create(options) {
    const config = options || {};
    const pixelBudget = Number.isFinite(config.pixelBudget) && config.pixelBudget > 0
      ? config.pixelBudget : 12000000;
    const activeScenes = new Set();
    let cachedPixels = 0;
    let useClock = 0;

    function entryPixels(entry) {
      return Math.max(0, Number(entry?.pixelCount) || 0);
    }

    function releaseEntry(entry) {
      if (!entry) return;
      const release = bitmap => {
        if (bitmap?.canvas) {
          bitmap.canvas.width = 0;
          bitmap.canvas.height = 0;
        }
      };
      if (entry.behind) {
        if (Array.isArray(entry.behind)) entry.behind.forEach(release);
        else release(entry.behind);
      }
      if (entry.front) {
        if (Array.isArray(entry.front)) entry.front.forEach(release);
        else release(entry.front);
      }
      // Current obstacle caches store depth-independent bitmaps in one array;
      // release them on eviction just like the legacy behind/front variants.
      if (Array.isArray(entry.bitmaps)) entry.bitmaps.forEach(release);
    }

    function touch(entry) {
      if (entry) entry.lastUsed = ++useClock;
    }

    function releaseScene(scene) {
      if (!scene) return;
      for (const cacheName of ["shadowBitmapCache", "shadowCompositeCache", "shadowOutputChunkCache", "drawableBitmapCache"]) {
        const cache = scene[cacheName];
        if (!cache) continue;
        for (const entry of cache.values()) {
          const pixels = entryPixels(entry);
          cachedPixels = Math.max(0, cachedPixels - pixels);
          scene.bitmapCachePixels = Math.max(0, (scene.bitmapCachePixels || 0) - pixels);
          releaseEntry(entry);
        }
        cache.clear();
      }
      activeScenes.delete(scene);
    }

    function enforceBudget(incomingPixels) {
      while (cachedPixels + incomingPixels > pixelBudget) {
        let oldestScene = null;
        let oldestMap = null;
        let oldestKey = null;
        let oldestEntry = null;
        for (const scene of activeScenes) {
          for (const cacheName of ["shadowBitmapCache", "shadowCompositeCache", "shadowOutputChunkCache", "drawableBitmapCache"]) {
            const cache = scene[cacheName];
            if (!cache) continue;
            for (const [key, entry] of cache) {
              if (!oldestEntry || (entry.lastUsed || 0) < (oldestEntry.lastUsed || 0)) {
                oldestScene = scene;
                oldestMap = cache;
                oldestKey = key;
                oldestEntry = entry;
              }
            }
          }
        }
        if (!oldestEntry) break;
        const pixels = entryPixels(oldestEntry);
        oldestMap.delete(oldestKey);
        cachedPixels = Math.max(0, cachedPixels - pixels);
        oldestScene.bitmapCachePixels = Math.max(0, (oldestScene.bitmapCachePixels || 0) - pixels);
        releaseEntry(oldestEntry);
      }
      return cachedPixels + incomingPixels <= pixelBudget;
    }

    function retain(scene, cacheName, key, entry) {
      touch(entry);
      if (!enforceBudget(entryPixels(entry))) return false;
      const cache = scene[cacheName];
      if (!cache || typeof cache.set !== "function") {
        throw new TypeError("A prepared-scene bitmap cache is required");
      }
      cache.set(key, entry);
      const pixels = entryPixels(entry);
      scene.bitmapCachePixels = (scene.bitmapCachePixels || 0) + pixels;
      cachedPixels += pixels;
      return true;
    }

    let destroyed = false;
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const scene of [...activeScenes]) releaseScene(scene);
      cachedPixels = 0;
    }

    return Object.freeze({
      touch,
      retain,
      registerScene: scene => { if (!destroyed) activeScenes.add(scene); },
      releaseScene,
      destroy,
      get cachedPixels() { return cachedPixels; },
      get pixelBudget() { return pixelBudget; }
    });
  }

  return Object.freeze({ create });
});
