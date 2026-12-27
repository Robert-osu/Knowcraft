(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const getTileWorld = typeof options.getTileWorld === "function" ? options.getTileWorld : () => null;
    const getTileId = typeof options.getTileId === "function" ? options.getTileId : () => "earth";
    const radiusValue = Number(options.radius);
    const radius = Number.isInteger(radiusValue) ? Math.max(0, Math.min(64, radiusValue)) : 16;

    function encodeTile(tileId) {
      if (tileId === "stone-cliff") return 1;
      if (tileId === "crystal-cluster") return 2;
      return 0;
    }

    function getSnapshot(centerX, centerY) {
      if (!Number.isInteger(centerX) || !Number.isInteger(centerY)) {
        throw new TypeError("Agent world map center must use integer tile coordinates");
      }

      const tileWorld = getTileWorld();
      const map = tileWorld?.map;
      if (!map || typeof map.getTile !== "function") {
        return { origin: { x: centerX - radius, y: centerY - radius }, width: 0, height: 0, cells: [], revision: null };
      }

      const width = radius * 2 + 1;
      const height = width;
      const origin = { x: centerX - radius, y: centerY - radius };
      const cells = Array.from({ length: height }, (_, row) => {
        const y = origin.y + row;
        return Array.from({ length: width }, (_, column) => {
          const x = origin.x + column;
          if (tileWorld.buildings?.isBlocked(x, y)) return 3;
          const crystal = map.getTile(x, y, "resources");
          for (let offsetY = 0; offsetY < 2; offsetY += 1) {
            const anchorX = x;
            const anchorY = y - offsetY;
            const anchor = map.getTile(anchorX, anchorY, "resources");
            if (!anchor || anchor.tileId !== "crystal-cluster") continue;
            const entity = tileWorld.entityRegistry?.get(anchor.tileId);
            const grid = entity?.appearance?.collisionGrid;
            if (Array.isArray(grid) && grid[offsetY]?.[0] === true) return 2;
          }
          const groundTile = map.getTile(x, y, "ground");
          const tileId = groundTile ? groundTile.tileId : getTileId(x, y);
          if (crystal?.tileId === "crystal-cluster") {
            const entity = tileWorld.entityRegistry?.get(crystal.tileId);
            if (entity?.appearance?.collisionGrid?.[0]?.[0] === true) return 2;
          }
          const code = encodeTile(tileId);
          if (code !== 0) return code;
          // Navigation is authoritative for all other obstacles, including
          // collision footprints not represented by the resource encoding.
          if (typeof tileWorld.navigation?.isTileWalkable === "function"
            && !tileWorld.navigation.isTileWalkable(x, y)) return 3;
          return 0;
        });
      });

      return {
        origin,
        width,
        height,
        cells,
        revision: Number.isInteger(map.revision) ? map.revision : null
      };
    }

    return Object.freeze({ getSnapshot });
  }

  namespace.AgentWorldMap = Object.freeze({ create });
})();
