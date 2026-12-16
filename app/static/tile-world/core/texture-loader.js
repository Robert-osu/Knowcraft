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
    function load(url, loadOptions) {
      const source = typeof url === "string" ? url.trim() : "";
      if (!source) return Promise.reject(new TypeError("Texture URL is required"));
      if (!ImageClass) return Promise.reject(new Error("Image loading is not available in this environment"));
      const settings = loadOptions || {};
      const cacheKey = source + "|" + (settings.crossOrigin || "anonymous");
      if (cache.has(cacheKey)) return cache.get(cacheKey);
      const promise = new Promise((resolve, reject) => {
        const image = new ImageClass();
        if (settings.crossOrigin !== null) image.crossOrigin = settings.crossOrigin || "anonymous";
        image.onload = () => {
          if (!image.naturalWidth || !image.naturalHeight) {
            reject(new Error("Loaded texture has no dimensions: " + source));
            return;
          }
          resolve(image);
        };
        image.onerror = () => reject(new Error("Failed to load texture: " + source));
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
    return Object.freeze({ load, clear });
  }
  return Object.freeze({ createTextureLoader });
});
