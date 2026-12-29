(() => {
  "use strict";

  const CELL_SIZE = 64;
  const CHUNK_SIZE = 16;
  const MAX_MAP_SPAN = 513;

  function create({ mapComposer }) {
    function prepare(status) {
      const areas = (status?.scannedAreas || []).filter(area =>
        area.mapSnapshot && Array.isArray(area.mapSnapshot.cells));
      if (!areas.length) return null;

      const firstMap = areas[0].mapSnapshot;
      // Use the building's canonical integer center tile. A survey cell is not
      // a substitute: it describes where a bot/player scanned, not the building.
      const headquartersCenter = status?.headquarters?.centerPoint;
      const center = Number.isInteger(headquartersCenter?.x) &&
        Number.isInteger(headquartersCenter?.y)
        ? { x: headquartersCenter.x, y: headquartersCenter.y }
        : {
          x: firstMap.origin.x + Math.floor(firstMap.width / 2),
          y: firstMap.origin.y + Math.floor(firstMap.height / 2)
        };

      const minX = Math.min(...areas.map(area => area.mapSnapshot.origin.x));
      const minY = Math.min(...areas.map(area => area.mapSnapshot.origin.y));
      const maxX = Math.max(...areas.map(area => area.mapSnapshot.origin.x + area.mapSnapshot.width - 1));
      const maxY = Math.max(...areas.map(area => area.mapSnapshot.origin.y + area.mapSnapshot.height - 1));
      const spanX = Math.min(MAX_MAP_SPAN, Math.max(1, 2 * Math.max(center.x - minX, maxX - center.x) + 1));
      const spanY = Math.min(MAX_MAP_SPAN, Math.max(1, 2 * Math.max(center.y - minY, maxY - center.y) + 1));
      const left = center.x - Math.floor(spanX / 2);
      const top = center.y - Math.floor(spanY / 2);
      const right = left + spanX - 1;
      const bottom = top + spanY - 1;

      const chunkGrids = new Map();
      for (const area of areas) {
        const map = area.mapSnapshot;
        for (let row = 0; row < map.height; row += 1) {
          const cells = map.cells[row] || [];
          for (let column = 0; column < map.width; column += 1) {
            const worldX = map.origin.x + column;
            const worldY = map.origin.y + row;
            if (worldX < left || worldX > right || worldY < top || worldY > bottom) continue;
            const code = Number(cells[column]) || 0;
            const chunkX = Math.floor(worldX / CHUNK_SIZE);
            const chunkY = Math.floor(worldY / CHUNK_SIZE);
            const chunkId = chunkX + "," + chunkY;
            let chunk = chunkGrids.get(chunkId);
            if (!chunk) {
              chunk = Array.from({ length: CHUNK_SIZE }, () => Array(CHUNK_SIZE).fill(5));
              chunkGrids.set(chunkId, chunk);
            }
            const localX = ((worldX % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
            const localY = ((worldY % CHUNK_SIZE) + CHUNK_SIZE) % CHUNK_SIZE;
            chunk[localY][localX] = code;
          }
        }
      }

      const composition = [];
      if (mapComposer) {
        for (const [chunkId, cells] of chunkGrids) {
          const [chunkX, chunkY] = chunkId.split(",").map(Number);
          composition.push({
            chunkId,
            origin: { x: chunkX * CHUNK_SIZE, y: chunkY * CHUNK_SIZE },
            ...mapComposer.composeChunk({ chunkId, cells })
          });
        }
      }

      return Object.freeze({
        center: Object.freeze(center),
        left,
        top,
        right,
        bottom,
        width: right - left + 1,
        height: bottom - top + 1,
        cellSize: CELL_SIZE,
        composition: Object.freeze(composition)
      });
    }

    return Object.freeze({ prepare });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.TerminalMapData = Object.freeze({ create });
})();
