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

    function getFootprintWalkability(x, y, layerName) {
      for (let offsetY = 0; offsetY < 2; offsetY += 1) {
        for (let offsetX = 0; offsetX < 2; offsetX += 1) {
          const anchorX = x - offsetX;
          const anchorY = y - offsetY;
          const storedAnchor = map.getTile(anchorX, anchorY, layerName);
          const anchorId = storedAnchor?.tileId ||
            (layerName === "ground" && typeof defaultTileIdAt === "function"
              ? defaultTileIdAt(anchorX, anchorY)
              : null);
          if (!anchorId) continue;
          const anchor = storedAnchor || { x: anchorX, y: anchorY, tileId: anchorId };
          const entity = entityRegistry.get(anchorId);
          const appearance = entity?.appearance;
          const visualFootprint = appearance?.footprint;
          const collisionFootprint = appearance?.collisionFootprint;
          if (collisionFootprint && visualFootprint &&
              x >= anchor.x && x < anchor.x + visualFootprint.width &&
              y >= anchor.y && y < anchor.y + visualFootprint.height) {
            const collisionOffset = appearance.collisionOffset || { x: 0, y: 0 };
            const collisionX = anchor.x + (Number(collisionOffset.x) || 0);
            const collisionY = anchor.y + (Number(collisionOffset.y) || 0);
            if (x < collisionX || x >= collisionX + collisionFootprint.width ||
                y < collisionY || y >= collisionY + collisionFootprint.height) return true;
            const grid = appearance.collisionGrid;
            if (!Array.isArray(grid)) return false;
            const row = grid[y - collisionY];
            return Array.isArray(row) ? row[x - collisionX] !== true : false;
          }
          const footprint = collisionFootprint || visualFootprint;
          if (!footprint) continue;
          const collisionOffset = appearance?.collisionOffset || { x: 0, y: 0 };
          const collisionX = anchor.x + (Number(collisionOffset.x) || 0);
          const collisionY = anchor.y + (Number(collisionOffset.y) || 0);
          if (x < collisionX || x >= collisionX + footprint.width ||
              y < collisionY || y >= collisionY + footprint.height) continue;
          const grid = appearance?.collisionGrid;
          if (!Array.isArray(grid)) return false;
          const row = grid[y - collisionY];
          return Array.isArray(row) ? row[x - collisionX] !== true : false;
        }
      }
      return null;
    }

    function isTileWalkable(x, y) {
      if (!Number.isInteger(x) || !Number.isInteger(y)) return false;
      let foundGround = false;
      for (const layerName of map.getLayers()) {
        const footprintWalkability = getFootprintWalkability(x, y, layerName);
        if (footprintWalkability === false) return false;
        if (layerName === "ground" && footprintWalkability === true) foundGround = true;
        const cell = map.getTile(x, y, layerName);
        if (!cell) continue;
        if (layerName === "ground") foundGround = true;
        const entity = entityRegistry.get(cell.tileId);
        if (footprintWalkability !== true && (!entity || entity.properties?.walkable !== true)) return false;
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
