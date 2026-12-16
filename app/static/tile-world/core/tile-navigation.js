((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileNavigation = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function createNavigation(options) {
    const config = options || {};
    const map = config.map;
    const entityRegistry = config.entityRegistry;
    const defaultTileIdAt = config.defaultTileIdAt;
    if (!map || typeof map.getTile !== "function" ||
        !entityRegistry || typeof entityRegistry.get !== "function") {
      throw new TypeError("A tile map and entity registry are required");
    }

    function isTileWalkable(x, y) {
      if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
      let foundGround = false;
      for (const layerName of map.getLayers()) {
        const cell = map.getTile(x, y, layerName);
        if (!cell) continue;
        if (layerName === "ground") foundGround = true;
        const entity = entityRegistry.get(cell.tileId);
        if (!entity || entity.properties?.walkable !== true) return false;
      }
      if (!foundGround && typeof defaultTileIdAt === "function") {
        const entity = entityRegistry.get(defaultTileIdAt(x, y));
        if (!entity || entity.properties?.walkable !== true) return false;
      }
      return true;
    }

    return Object.freeze({ isTileWalkable });
  }

  return Object.freeze({ createNavigation });
});
