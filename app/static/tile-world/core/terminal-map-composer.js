(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  const CHUNK_SIZE = 16;
  const DEFAULT_RESOURCE_CODES = Object.freeze({ crystal: 4, rock: 3 });
  const RESOURCE_RENDER_PRIORITY = Object.freeze({ crystal: 0, rock: 1 });
  const DEFAULT_SIZES = Object.freeze([5, 4, 3, 2, 1]);

  function create(options = {}) {
    const chunkSize = Number.isInteger(options.chunkSize) ? options.chunkSize : CHUNK_SIZE;
    if (chunkSize !== CHUNK_SIZE) {
      throw new RangeError("Terminal map composer currently requires 16x16 chunks");
    }

    const resourceCodes = Object.freeze({
      ...DEFAULT_RESOURCE_CODES,
      ...(options.resourceCodes || {})
    });
    const sizes = Array.isArray(options.sizes) ? options.sizes.slice() : DEFAULT_SIZES.slice();
    if (!sizes.length || sizes.some(size => !Number.isInteger(size) || size < 1 || size > chunkSize)) {
      throw new TypeError("Composer sizes must be integers from 1 to the chunk size");
    }
    const uniqueSizes = [...new Set(sizes)].sort((a, b) => b - a);
    const thresholds = Object.freeze({ ...(options.thresholds || {}) });
    const cache = new Map();
    const maxCacheEntries = Number.isInteger(options.maxCacheEntries)
      ? Math.max(1, Math.min(512, options.maxCacheEntries))
      : 128;

    function thresholdFor(size) {
      const configured = Number(thresholds[size]);
      const ratio = Number.isFinite(configured) ? configured : 0.7;
      if (ratio <= 0 || ratio > 1) throw new RangeError("Density thresholds must be greater than 0 and no more than 1");
      return size === 1 ? 1 : ratio;
    }

    function normalizeGrid(cells) {
      if (!Array.isArray(cells) || cells.length !== chunkSize) {
        throw new TypeError("Chunk cells must contain exactly 16 rows");
      }
      return cells.map((row, y) => {
        if (!Array.isArray(row) || row.length !== chunkSize) {
          throw new TypeError("Chunk row " + y + " must contain exactly 16 cells");
        }
        return row.map(value => Number.isInteger(value) ? value : 0);
      });
    }

    function labelComponents(grid, resourceCode) {
      const labels = Array.from({ length: chunkSize }, () => Array(chunkSize).fill(-1));
      const components = [];
      const directions = [[0, -1], [1, 0], [0, 1], [-1, 0]];

      for (let y = 0; y < chunkSize; y += 1) {
        for (let x = 0; x < chunkSize; x += 1) {
          if (grid[y][x] !== resourceCode || labels[y][x] !== -1) continue;
          const id = components.length;
          const cells = [];
          const queue = [{ x, y }];
          labels[y][x] = id;
          for (let head = 0; head < queue.length; head += 1) {
            const point = queue[head];
            cells.push(point);
            for (const [dx, dy] of directions) {
              const nx = point.x + dx, ny = point.y + dy;
              if (nx < 0 || ny < 0 || nx >= chunkSize || ny >= chunkSize) continue;
              if (labels[ny][nx] !== -1 || grid[ny][nx] !== resourceCode) continue;
              labels[ny][nx] = id;
              queue.push({ x: nx, y: ny });
            }
          }
          components.push({ id, cells });
        }
      }
      return { labels, components };
    }

    function buildCandidates(grid, labels, components, resourceType) {
      const candidates = [];
      for (const component of components) {
        for (const size of uniqueSizes) {
          if (size === 1) continue;
          const required = Math.ceil(size * size * thresholdFor(size));
          const maxStart = chunkSize - size;
          for (let y = 0; y <= maxStart; y += 1) {
            for (let x = 0; x <= maxStart; x += 1) {
              let occupied = 0;
              let containsOtherResource = false;
              for (let dy = 0; dy < size; dy += 1) {
                for (let dx = 0; dx < size; dx += 1) {
                  const cellY = y + dy, cellX = x + dx;
                  const code = grid[cellY][cellX];
                  if (code === resourceCodes[resourceType] && labels[cellY][cellX] === component.id) {
                    occupied += 1;
                  } else if (Object.values(resourceCodes).includes(code)) {
                    containsOtherResource = true;
                  }
                }
              }
              if (containsOtherResource || occupied < required) continue;
              candidates.push({
                resourceType,
                componentId: component.id,
                x, y, size,
                occupiedCount: occupied,
                density: occupied / (size * size)
              });
            }
          }
        }
      }
      return candidates;
    }

    function composeUncached(grid) {
      const placements = [];
      const renderedCells = Array.from({ length: chunkSize }, () => Array(chunkSize).fill(false));
      const componentSummaries = [];

      const orderedResources = Object.entries(resourceCodes).sort(([a], [b]) =>
        (RESOURCE_RENDER_PRIORITY[a] ?? 100) - (RESOURCE_RENDER_PRIORITY[b] ?? 100)
      );

      for (const [resourceType, resourceCode] of orderedResources) {
        const { labels, components } = labelComponents(grid, resourceCode);
        componentSummaries.push({
          resourceType,
          count: components.length,
          cellCount: components.reduce((sum, component) => sum + component.cells.length, 0)
        });

        const candidates = buildCandidates(grid, labels, components, resourceType);
        candidates.sort((a, b) =>
          b.size - a.size ||
          b.density - a.density ||
          b.occupiedCount - a.occupiedCount ||
          a.y - b.y ||
          a.x - b.x ||
          a.componentId - b.componentId
        );

        for (const candidate of candidates) {
          let overlaps = false;
          for (let dy = 0; dy < candidate.size && !overlaps; dy += 1) {
            for (let dx = 0; dx < candidate.size; dx += 1) {
              if (renderedCells[candidate.y + dy][candidate.x + dx]) {
                overlaps = true;
                break;
              }
            }
          }
          if (overlaps) continue;
          placements.push(Object.freeze({ ...candidate, spriteKey: resourceType + "-" + candidate.size + "x" + candidate.size }));
          for (let dy = 0; dy < candidate.size; dy += 1) {
            for (let dx = 0; dx < candidate.size; dx += 1) {
              renderedCells[candidate.y + dy][candidate.x + dx] = true;
            }
          }
        }

        // Any resource cell not covered by a large cluster receives the 1x1 sprite.
        for (const component of components) {
          for (const point of component.cells) {
            if (renderedCells[point.y][point.x]) continue;
            placements.push(Object.freeze({
              resourceType,
              componentId: component.id,
              x: point.x,
              y: point.y,
              size: 1,
              occupiedCount: 1,
              density: 1,
              spriteKey: resourceType + "-1x1"
            }));
            renderedCells[point.y][point.x] = true;
          }
        }
      }

      placements.sort((a, b) =>
        (RESOURCE_RENDER_PRIORITY[a.resourceType] ?? 100) - (RESOURCE_RENDER_PRIORITY[b.resourceType] ?? 100) ||
        a.y - b.y || a.x - b.x || b.size - a.size
      );
      return Object.freeze({
        chunkSize,
        placements: Object.freeze(placements),
        renderedCells: Object.freeze(renderedCells.map(row => Object.freeze(row.slice()))),
        components: Object.freeze(componentSummaries.map(item => Object.freeze(item)))
      });
    }

    function composeChunk(config = {}) {
      const chunkId = String(config.chunkId || "").trim();
      if (!chunkId) throw new TypeError("Chunk id is required");
      const grid = normalizeGrid(config.cells);
      const revision = config.revision == null ? null : String(config.revision);
      const signature = grid.map(row => row.join(",")).join(";");
      const cacheKey = chunkId + "|" + String(revision) + "|" + signature;
      if (cache.has(cacheKey)) return cache.get(cacheKey);

      const result = composeUncached(grid);
      cache.set(cacheKey, result);
      while (cache.size > maxCacheEntries) cache.delete(cache.keys().next().value);
      return result;
    }

    function clearCache(chunkId) {
      if (chunkId == null) {
        cache.clear();
        return;
      }
      const prefix = String(chunkId) + "|";
      for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
    }

    return Object.freeze({ composeChunk, clearCache, chunkSize, resourceCodes });
  }

  namespace.TerminalMapComposer = Object.freeze({ create, CHUNK_SIZE });
})();
