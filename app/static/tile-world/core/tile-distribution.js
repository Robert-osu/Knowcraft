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

  function createRawTileId(x, y, groundVariant) {
    const crystalZone = groundVariant === 4;
    const rockChance = crystalZone ? 45 : 245;
    const crystalChance = crystalZone ? 235 : 12;
    const roll = hashCoordinates(x, y) % 1000;
    if (roll < rockChance) return "stone-cliff";
    if (roll < rockChance + crystalChance) return "crystal-cluster";
    return "earth";
  }

  function getTileId(x, y, groundVariant, getGroundVariantAt) {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return "earth";
    const variantAt = typeof getGroundVariantAt === "function"
      ? getGroundVariantAt
      : ((tileX, tileY) => tileX === x && tileY === y ? groundVariant : groundVariant);
    const rawAt = (tileX, tileY) => createRawTileId(
      tileX, tileY, variantAt(tileX, tileY)
    );

    // Crystals occupy a 2x2 footprint. Only accept an anchor when all four
    // underlying cells are free of cliffs; this prevents crystals spawning
    // over rocks regardless of which viewport/chunk is generated first.
    function hasClearFootprint(anchorX, anchorY) {
      for (let offsetY = 0; offsetY < 2; offsetY += 1) {
        for (let offsetX = 0; offsetX < 2; offsetX += 1) {
          if (rawAt(anchorX + offsetX, anchorY + offsetY) === "stone-cliff") return false;
        }
      }
      return true;
    }

    function isAcceptedCrystalAnchor(anchorX, anchorY) {
      if (rawAt(anchorX, anchorY) !== "crystal-cluster" ||
          !hasClearFootprint(anchorX, anchorY)) return false;
      const candidatePriority = hashCoordinates(anchorX, anchorY);
      // Resolve overlapping 2x2 crystal candidates deterministically.
      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          if (!offsetX && !offsetY) continue;
          const otherX = anchorX + offsetX;
          const otherY = anchorY + offsetY;
          if (rawAt(otherX, otherY) !== "crystal-cluster" ||
              !hasClearFootprint(otherX, otherY)) continue;
          const otherPriority = hashCoordinates(otherX, otherY);
          if (otherPriority < candidatePriority ||
              (otherPriority === candidatePriority &&
               (otherY < anchorY || (otherY === anchorY && otherX < anchorX)))) {
            return false;
          }
        }
      }
      return true;
    }

    // A generated crystal is stored once at its top-left anchor. The other
    // three cells remain earth underneath the sprite and are reserved from
    // rocks/other crystals by this same coordinate-only rule.
    for (let offsetY = 0; offsetY >= -1; offsetY -= 1) {
      for (let offsetX = 0; offsetX >= -1; offsetX -= 1) {
        const anchorX = x + offsetX;
        const anchorY = y + offsetY;
        if (isAcceptedCrystalAnchor(anchorX, anchorY)) {
          return offsetX === 0 && offsetY === 0 ? "crystal-cluster" : "earth";
        }
      }
    }

    return rawAt(x, y) === "crystal-cluster" ? "earth" : rawAt(x, y);
  }

  return Object.freeze({ hashCoordinates, getTileId });
});
