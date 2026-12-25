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
          const storedTile = map.getTile(x, y, "ground");
          for (let offsetY = 0; offsetY < 2; offsetY += 1) {
            for (let offsetX = 0; offsetX < 2; offsetX += 1) {
              const anchorX = x - offsetX;
              const anchorY = y - offsetY;
              const storedAnchor = map.getTile(anchorX, anchorY, "ground");
              const anchorId = storedAnchor?.tileId ||
                (!storedAnchor ? getTileId(anchorX, anchorY) : null);
              if (!anchorId) continue;
              const anchor = storedAnchor || { x: anchorX, y: anchorY, tileId: anchorId };
              const entity = tileWorld.entityRegistry?.get(anchorId);
              const footprint = entity?.appearance?.footprint;
              if (footprint && x >= anchor.x && x < anchor.x + footprint.width &&
                  y >= anchor.y && y < anchor.y + footprint.height) {
                const grid = entity.appearance?.collisionGrid;
                if (!Array.isArray(grid)) return 3;
                return grid[y - anchor.y]?.[x - anchor.x] === true ? 3 : 0;
              }
            }
          }
          const tileId = storedTile ? storedTile.tileId : getTileId(x, y);
          const entity = tileWorld.entityRegistry?.get(tileId);
          if (entity?.appearance?.collisionGrid?.[0]?.[0] === false) return 0;
          return encodeTile(tileId);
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
