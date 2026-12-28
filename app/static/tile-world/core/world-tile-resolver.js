(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const distribution = options.distribution;
    const getBuildingSystem = typeof options.getBuildingSystem === "function"
      ? options.getBuildingSystem : () => null;
    const getGroundVariationProvider = typeof options.getGroundVariationProvider === "function"
      ? options.getGroundVariationProvider : () => null;
    const clearanceRadius = Number.isFinite(options.buildingClearanceRadius)
      ? options.buildingClearanceRadius : 3;

    if (!distribution || typeof distribution.getTileId !== "function" ||
        typeof distribution.getCrystalId !== "function") {
      throw new TypeError("World tile resolver requires a tile distribution service");
    }

    function isBuildingClearance(x, y) {
      const buildings = getBuildingSystem();
      return Boolean(
        buildings?.at(x, y) ||
        buildings?.isWithinClearance(x, y, clearanceRadius)
      );
    }

    function groundVariantAt(x, y) {
      return getGroundVariationProvider()?.getGroundVariant(x, y) ?? 0;
    }

    function crystalIdFor(x, y) {
      // Keep the complete 2x2 artwork clear of buildings.
      for (let offsetY = 0; offsetY < 2; offsetY += 1) {
        for (let offsetX = 0; offsetX < 2; offsetX += 1) {
          if (isBuildingClearance(x + offsetX, y + offsetY)) return null;
        }
      }
      return distribution.getCrystalId(x, y, groundVariantAt(x, y), groundVariantAt);
    }

    function isCrystalBaseCell(x, y) {
      return crystalIdFor(x, y - 1) === "crystal-cluster" ||
        crystalIdFor(x - 1, y - 1) === "crystal-cluster";
    }

    function tileIdFor(x, y) {
      return isBuildingClearance(x, y) || isCrystalBaseCell(x, y)
        ? "earth"
        : distribution.getTileId(x, y, groundVariantAt(x, y), groundVariantAt);
    }

    return Object.freeze({
      isBuildingClearance,
      groundVariantAt,
      crystalIdFor,
      isCrystalBaseCell,
      tileIdFor
    });
  }

  namespace.WorldTileResolver = Object.freeze({ create });
})();
