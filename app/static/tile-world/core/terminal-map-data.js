(() => {
  "use strict";

  const CELL_SIZE = 64;
  const CHUNK_SIZE = 16;
  const MAX_MAP_SPAN = 513;

  function create({ mapComposer }) {
    function prepare(status, level = 0) {
      const normalizedLevel = Math.max(0, Math.min(4, Number.isInteger(level) ? level : 0));
      const cellSpan = 2 ** normalizedLevel;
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

      // Each zoom level represents a fixed world-space block with one 64px map cell.
      // Unknown and void cells are excluded. Known building footprint cells (code 2) are rendered as earth; building identity is represented separately by the headquarters center marker.
      const groupedCells = new Map();
      for (const [chunkId, grid] of chunkGrids) {
        const [chunkX, chunkY] = chunkId.split(",").map(Number);
        for (let localY = 0; localY < CHUNK_SIZE; localY += 1) {
          for (let localX = 0; localX < CHUNK_SIZE; localX += 1) {
            const worldX = chunkX * CHUNK_SIZE + localX;
            const worldY = chunkY * CHUNK_SIZE + localY;
            if (worldX < left || worldX > right || worldY < top || worldY > bottom) continue;
            const code = grid[localY][localX];
            const type = code === 4 ? "crystal" : code === 3 ? "rock" : (code === 1 || code === 2) ? "earth" : null;
            if (!type) continue;

            const cellX = Math.floor(worldX / cellSpan);
            const cellY = Math.floor(worldY / cellSpan);
            const key = cellX + "," + cellY;
            let group = groupedCells.get(key);
            if (!group) {
              group = { x: cellX, y: cellY, crystal: 0, rock: 0, earth: 0 };
              groupedCells.set(key, group);
            }
            group[type] += 1;
          }
        }
      }

      const cells = [];
      for (const group of groupedCells.values()) {
        const knownCount = group.crystal + group.rock + group.earth;
        if (!knownCount) continue;
        const totalCells = cellSpan * cellSpan;
        const unknownCount = Math.max(0, totalCells - knownCount);
        // Unknown cells are part of the area, not evidence for any terrain.
        // A terrain marker is shown only when it covers >70% of the full group.
        let type = "mixed";
        if (group.crystal / totalCells > 0.7) type = "crystal";
        else if (group.rock / totalCells > 0.7) type = "rock";
        else if (group.earth / totalCells > 0.7) type = "earth";
        cells.push(Object.freeze({
          x: group.x,
          y: group.y,
          type,
          counts: Object.freeze({
            crystal: group.crystal,
            rock: group.rock,
            earth: group.earth
          }),
          density: type === "mixed" ? Math.max(group.crystal, group.rock, group.earth) / totalCells
            : group[type] / totalCells,
          knownCount,
          unknownCount,
          totalCells
        }));
      }

      const mapLeft = Math.floor(left / cellSpan);
      const mapTop = Math.floor(top / cellSpan);
      const mapRight = Math.floor(right / cellSpan);
      const mapBottom = Math.floor(bottom / cellSpan);

      return Object.freeze({
        center: Object.freeze(center),
        centerCell: Object.freeze({
          x: Math.floor(center.x / cellSpan),
          y: Math.floor(center.y / cellSpan)
        }),
        level: normalizedLevel,
        cellSpan,
        left: mapLeft,
        top: mapTop,
        right: mapRight,
        bottom: mapBottom,
        width: mapRight - mapLeft + 1,
        height: mapBottom - mapTop + 1,
        cellSize: CELL_SIZE,
        cells: Object.freeze(cells),
        composition: Object.freeze(composition)
      });
    }

    return Object.freeze({ prepare });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.TerminalMapData = Object.freeze({ create });
})();
