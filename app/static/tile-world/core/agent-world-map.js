(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const getTileWorld = typeof options.getTileWorld === "function" ? options.getTileWorld : () => null;
    const getTileId = typeof options.getTileId === "function" ? options.getTileId : () => "earth";
    const radiusValue = Number(options.radius);
    const radius = Number.isInteger(radiusValue) ? Math.max(0, Math.min(64, radiusValue)) : 16;
    const displayEncoding = options.encoding === "display";

    function encodeTile(tileId) {
      if (tileId === "stone-cliff") return 1;
      if (tileId === "crystal-cluster") return 2;
      return 0;
    }

    function getSnapshotInternal(centerX, centerY) {
      if (!Number.isInteger(centerX) || !Number.isInteger(centerY)) {
        throw new TypeError("Agent world map center must use integer tile coordinates");
      }

      const tileWorld = getTileWorld();
      const map = tileWorld?.map;
      if (!map || typeof map.getTile !== "function") {
        return {
          origin: { x: centerX - radius, y: centerY - radius },
          width: 0, height: 0, cells: [],
          ...(displayEncoding ? { encoding: "display" } : {}),
          revision: null
        };
      }

      const width = radius * 2 + 1;
      const height = width;
      const origin = { x: centerX - radius, y: centerY - radius };
      const resourceAnchors = {};
      const cells = Array.from({ length: height }, (_, row) => {
        const y = origin.y + row;
        return Array.from({ length: width }, (_, column) => {
          const x = origin.x + column;
          if (tileWorld.buildings?.isBlocked(x, y)) return displayEncoding ? 2 : 3;
          // Resource coordinates are artwork anchors, not collision cells.
          // Resolve the actual collision grid relative to the configured offset.
          for (let offsetY = 0; offsetY < 2; offsetY += 1) {
            for (let offsetX = 0; offsetX < 2; offsetX += 1) {
              const anchorX = x - offsetX;
              const anchorY = y - offsetY;
              const anchor = map.getTile(anchorX, anchorY, "resources");
              if (anchor?.tileId !== "crystal-cluster") continue;
              const appearance = tileWorld.entityRegistry?.get(anchor.tileId)?.appearance;
              const offset = appearance?.collisionOffset || { x: 0, y: 0 };
              const grid = appearance?.collisionGrid;
              if (grid?.[offsetY - (Number(offset.y) || 0)]?.[offsetX - (Number(offset.x) || 0)] === true) {
                resourceAnchors[x + "," + y] = { x: anchorX, y: anchorY };
                return displayEncoding ? 4 : 2;
              }
            }
          }
          const groundTile = map.getTile(x, y, "ground");
          const tileId = groundTile ? groundTile.tileId : getTileId(x, y);
          const code = encodeTile(tileId);
          if (code !== 0) return displayEncoding ? (code === 1 ? 3 : 4) : code;
          // Navigation is authoritative for all other obstacles, including
          // collision footprints not represented by the resource encoding.
          if (typeof tileWorld.navigation?.isTileWalkable === "function"
            && !tileWorld.navigation.isTileWalkable(x, y)) return displayEncoding ? 2 : 3;
          if (displayEncoding) {
            return !tileId || tileId === "empty" || tileId === "void" ? 0 : 1;
          }
          return 0;
        });
      });

      const displayCells = displayEncoding ? null : cells.map((row, rowIndex) => row.map((code, columnIndex) => {
        const x = origin.x + columnIndex;
        const y = origin.y + rowIndex;
        if (tileWorld.buildings?.at?.(x, y)) return 2; // building
        if (code === 1) return 3; // rock
        if (code === 2) return 4; // crystal
        const groundTile = map.getTile(x, y, "ground");
        const tileId = groundTile?.tileId || getTileId(x, y);
        if (!tileId || tileId === "empty" || tileId === "void") return 0;
        return 1; // earth
      }));

      return {
        origin,
        width,
        height,
        cells,
        ...(displayEncoding ? { encoding: "display" } : { displayCells }),
        resourceAnchors,
        revision: Number.isInteger(map.revision) ? map.revision : null
      };
    }

    function getSnapshot(centerX, centerY) {
      const profiler = window.KnowcraftWorldProfiler;
      return profiler?.enabled
        ? profiler.measure("agent.world-map-snapshot", () => getSnapshotInternal(centerX, centerY), {
            radius, width: radius * 2 + 1, height: radius * 2 + 1
          })
        : getSnapshotInternal(centerX, centerY);
    }

    return Object.freeze({ getSnapshot });
  }

  namespace.AgentWorldMap = Object.freeze({ create });
})();
