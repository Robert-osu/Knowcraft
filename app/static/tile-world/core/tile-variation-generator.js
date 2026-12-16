((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileVariationGenerator = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function hashCoordinates(x, y, seed) {
    let value = (Math.imul(x | 0, 374761393) +
      Math.imul(y | 0, 668265263) +
      Math.imul(seed | 0, 1442695041)) | 0;
    value = Math.imul(value ^ (value >>> 13), 1274126177);
    value ^= value >>> 16;
    return value >>> 0;
  }

  function create(options) {
    const config = options || {};
    const seed = Number.isInteger(config.seed) ? config.seed : 1;

    function getTransform(x, y, tileWidth, tileHeight) {
      if (!Number.isInteger(x) || !Number.isInteger(y)) {
        throw new TypeError("Tile coordinates must be integers");
      }
      const hash = hashCoordinates(x, y, seed);
      const square = tileWidth === tileHeight;
      const quarterTurns = square ? hash & 3 : 0;
      const flipX = ((hash >>> 3) & 1) === 1;
      return Object.freeze({ quarterTurns, flipX });
    }

    return Object.freeze({ getTransform });
  }

  return Object.freeze({ create, hashCoordinates });
});
