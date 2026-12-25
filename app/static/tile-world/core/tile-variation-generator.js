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

    // Jittered Voronoi regions create broad, irregular ground-biome patches.
    // The site grid and its jitter are coordinate-hashed, so the result is
    // stable regardless of exploration order or viewport.
    function getGroundVariant(x, y) {
      if (!Number.isInteger(x) || !Number.isInteger(y)) return 0;
      const regionSize = 30;
      const gridX = Math.floor(x / regionSize);
      const gridY = Math.floor(y / regionSize);
      let nearestDistance = Infinity;
      let nearestVariant = 0;

      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          const siteX = gridX + offsetX;
          const siteY = gridY + offsetY;
          const siteHash = hashCoordinates(siteX, siteY, seed ^ 0x51ed270b);
          const jitterX = 0.18 + ((siteHash & 0xffff) / 0xffff) * 0.64;
          const jitterY = 0.18 + (((siteHash >>> 16) & 0xffff) / 0xffff) * 0.64;
          const centerX = (siteX + jitterX) * regionSize;
          const centerY = (siteY + jitterY) * regionSize;
          const dx = x + 0.5 - centerX;
          const dy = y + 0.5 - centerY;
          const distance = dx * dx + dy * dy;
          if (distance < nearestDistance) {
            nearestDistance = distance;
            nearestVariant = hashCoordinates(siteX, siteY, seed ^ 0x2c9277b5) % 5;
          }
        }
      }
      return nearestVariant;
    }

    function getTransform(x, y, tileWidth, tileHeight) {
      if (!Number.isInteger(x) || !Number.isInteger(y)) {
        throw new TypeError("Tile coordinates must be integers");
      }
      const hash = hashCoordinates(x, y, seed);
      const square = tileWidth === tileHeight;
      const quarterTurns = square ? hash & 3 : 0;
      const flipX = ((hash >>> 3) & 1) === 1;
      return Object.freeze({ quarterTurns, flipX, groundVariant: getGroundVariant(x, y) });
    }

    return Object.freeze({ getTransform, getGroundVariant });
  }

  return Object.freeze({ create, hashCoordinates });
});
