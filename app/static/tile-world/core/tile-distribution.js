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
      : (() => groundVariant);
    const roll = hashCoordinates(x, y) % 1000;
    const rockChance = groundVariant === 4 ? 45 : 245;
    return roll < rockChance ? "stone-cliff" : "earth";
  }

  function getCrystalId(x, y, groundVariant, getGroundVariantAt) {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
    const variantAt = typeof getGroundVariantAt === "function"
      ? getGroundVariantAt
      : (() => groundVariant);
    const rawAt = (tileX, tileY) => createRawTileId(
      tileX, tileY, variantAt(tileX, tileY)
    );

    // Crystal art is 2x2 tiles, but its logical collision footprint is
    // one tile wide and two tiles tall. Ground rocks are deliberately allowed
    // beneath the artwork and remain stored/rendered on the ground layer.
    function isCrystalCandidate(anchorX, anchorY) {
      return hashCoordinates(anchorX, anchorY) % 1000 >=
        (variantAt(anchorX, anchorY) === 4 ? 45 : 245) &&
        hashCoordinates(anchorX, anchorY) % 1000 <
        (variantAt(anchorX, anchorY) === 4 ? 280 : 257);
    }

    function isAcceptedCrystalAnchor(anchorX, anchorY) {
      if (!isCrystalCandidate(anchorX, anchorY)) return false;
      const candidatePriority = hashCoordinates(anchorX, anchorY);
      // Resolve overlapping 2x2 crystal candidates deterministically.
      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          if (!offsetX && !offsetY) continue;
          const otherX = anchorX + offsetX;
          const otherY = anchorY + offsetY;
          if (!isCrystalCandidate(otherX, otherY)) continue;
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

    return isAcceptedCrystalAnchor(x, y) ? "crystal-cluster" : null;
  }

  return Object.freeze({ hashCoordinates, getTileId, getCrystalId });
});
