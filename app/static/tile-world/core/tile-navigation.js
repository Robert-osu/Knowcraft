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
      for (const layerName of map.getLayers()) {
        for (let offsetY = 0; offsetY < 2; offsetY += 1) {
          for (let offsetX = 0; offsetX < 2; offsetX += 1) {
            const anchor = map.getTile(x - offsetX, y - offsetY, layerName);
            const entity = anchor && entityRegistry.get(anchor.tileId);
            const footprint = entity?.appearance?.footprint;
            if (footprint && x >= anchor.x && x < anchor.x + footprint.width &&
                y >= anchor.y && y < anchor.y + footprint.height &&
                (x !== anchor.x || y !== anchor.y)) return false;
          }
        }
      }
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
