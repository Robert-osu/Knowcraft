((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileDistribution = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  // Deterministic world distribution: tile type is a pure function of
  // integer world coordinates. It must not depend on exploration order,
  // frame timing, or random state.
  function hashCoordinates(x, y) {
    let hash = Math.imul(x ^ 0x9e3779b9, 0x85ebca6b);
    hash ^= Math.imul(y ^ 0xc2b2ae35, 0x27d4eb2f);
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x2c1b3c6d);
    hash ^= hash >>> 12;
    return hash >>> 0;
  }

  function getTileId(x, y, groundVariant) {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return "earth";

    // Variants 0-3 (backgrounds 1-4) are rocky zones.
    // Variant 4 (background 5) is a crystal-rich zone.
    const crystalZone = groundVariant === 4;
    const rockChance = crystalZone ? 45 : 245;
    const crystalChance = crystalZone ? 235 : 12;
    const roll = hashCoordinates(x, y) % 1000;

    if (roll < rockChance) return "stone-cliff";
    if (roll < rockChance + crystalChance) return "crystal-cluster";
    return "earth";
  }

  return Object.freeze({ hashCoordinates, getTileId });
});
