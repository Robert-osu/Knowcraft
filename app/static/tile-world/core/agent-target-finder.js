(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create() {
    const directions = [
      { x: 0, y: -1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: -1, y: 0 }
    ];

    function findNearestResourceInternal(map, start, options = {}) {
      if (!map || !Array.isArray(map.cells) || !map.origin
        || !Number.isInteger(map.width) || !Number.isInteger(map.height)) {
        return { found: false, target: null, approach: null, path: [], cost: null, reason: "invalid-map" };
      }
      if (!start || !Number.isInteger(start.x) || !Number.isInteger(start.y)) {
        return { found: false, target: null, approach: null, path: [], cost: null, reason: "invalid-coordinates" };
      }

      const allowedTypes = new Set(Array.isArray(options.types) && options.types.length
        ? options.types
        : ["crystal", "rock"]);
      const typeByCode = new Map([
        [1, "rock"],
        [2, "crystal"]
      ]);
      const startIndex = { x: start.x - map.origin.x, y: start.y - map.origin.y };
      const inside = point => point.x >= 0 && point.y >= 0
        && point.x < map.width && point.y < map.height;
      const key = point => point.x + "," + point.y;
      const isWalkable = point => Array.isArray(map.cells[point.y])
        && map.cells[point.y][point.x] === 0;
      if (!inside(startIndex)) {
        return { found: false, target: null, approach: null, path: [], cost: null, reason: "start-outside-map-window" };
      }
      if (!isWalkable(startIndex)) {
        return { found: false, target: null, approach: null, path: [], cost: null, reason: "start-blocked" };
      }

      const queue = [startIndex];
      const visited = new Set([key(startIndex)]);
      const parent = new Map();
      let head = 0;

      while (head < queue.length) {
        const current = queue[head++];
        for (const direction of directions) {
          const resource = { x: current.x + direction.x, y: current.y + direction.y };
          if (!inside(resource)) continue;
          const type = typeByCode.get(map.cells[resource.y]?.[resource.x]);
          if (type && allowedTypes.has(type)) {
            const path = [];
            let cursor = key(current);
            while (cursor) {
              const [x, y] = cursor.split(",").map(Number);
              path.push({ x: x + map.origin.x, y: y + map.origin.y });
              cursor = parent.get(cursor);
            }
            path.reverse();
            const hit = { x: resource.x + map.origin.x, y: resource.y + map.origin.y };
            const anchor = map.resourceAnchors?.[hit.x + "," + hit.y] || hit;
            return {
              found: true,
              target: { x: anchor.x, y: anchor.y, type },
              hit,
              approach: { x: current.x + map.origin.x, y: current.y + map.origin.y },
              path,
              cost: path.length - 1,
              reason: null,
              mapRevision: map.revision ?? null
            };
          }
        }

        for (const direction of directions) {
          const next = { x: current.x + direction.x, y: current.y + direction.y };
          if (!inside(next) || !isWalkable(next)) continue;
          const nextKey = key(next);
          if (visited.has(nextKey)) continue;
          visited.add(nextKey);
          parent.set(nextKey, key(current));
          queue.push(next);
        }
      }

      return { found: false, target: null, approach: null, path: [], cost: null, reason: "no-reachable-resource" };
    }

    function findNearestResource(map, start, options = {}) {
      const profiler = window.KnowcraftWorldProfiler;
      return profiler?.enabled
        ? profiler.measure("agent.nearest-resource-search", () => findNearestResourceInternal(map, start, options), {
            mapWidth: map?.width || 0, mapHeight: map?.height || 0
          })
        : findNearestResourceInternal(map, start, options);
    }

    return Object.freeze({ findNearestResource });
  }

  namespace.AgentTargetFinder = Object.freeze({ create });
})();
