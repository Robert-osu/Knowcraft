((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TextureLoader = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  function createTextureLoader(options) {
    const config = options || {};
    const ImageClass = config.ImageClass || (typeof Image !== "undefined" ? Image : null);
    const cache = new Map();
    const pending = new Map();
    let destroyed = false;
    function load(url, loadOptions) {
      if (destroyed) return Promise.reject(new Error("Texture loader is destroyed"));
      const source = typeof url === "string" ? url.trim() : "";
      if (!source) return Promise.reject(new TypeError("Texture URL is required"));
      if (!ImageClass) return Promise.reject(new Error("Image loading is not available in this environment"));
      const settings = loadOptions || {};
      const cacheKey = source + "|" + (settings.crossOrigin || "anonymous");
      if (cache.has(cacheKey)) return cache.get(cacheKey);
      const promise = new Promise((resolve, reject) => {
        const image = new ImageClass();
        pending.set(cacheKey, { image, reject });
        if (settings.crossOrigin !== null) image.crossOrigin = settings.crossOrigin || "anonymous";
        image.onload = () => {
          pending.delete(cacheKey);
          if (destroyed) { reject(new Error("Texture loader was destroyed")); return; }
          if (!image.naturalWidth || !image.naturalHeight) {
            reject(new Error("Loaded texture has no dimensions: " + source));
            return;
          }
          resolve(image);
        };
        image.onerror = () => {
          pending.delete(cacheKey);
          reject(new Error("Failed to load texture: " + source));
        };
        image.src = source;
      }).catch(error => {
        cache.delete(cacheKey);
        throw error;
      });
      cache.set(cacheKey, promise);
      return promise;
    }
    function clear(url) {
      if (url === undefined) { cache.clear(); return; }
      const source = String(url).trim();
      for (const key of cache.keys()) if (key.startsWith(source + "|")) cache.delete(key);
    }
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      const entries = [...pending.values()];
      pending.clear();
      cache.clear();
      for (const entry of entries) {
        entry.image.onload = null;
        entry.image.onerror = null;
        entry.image.src = "";
        entry.reject(new Error("Texture loader was destroyed"));
      }
    }
    return Object.freeze({ load, clear, destroy });
  }
  return Object.freeze({ createTextureLoader });
});
