(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create() {
    function findPathInternal(map, start, goal) {
      if (!map || !Array.isArray(map.cells) || !map.origin
        || !Number.isInteger(map.width) || !Number.isInteger(map.height)) {
        return { found: false, path: [], cost: null, reason: "invalid-map" };
      }
      if (!start || !goal || !Number.isInteger(start.x) || !Number.isInteger(start.y)
        || !Number.isInteger(goal.x) || !Number.isInteger(goal.y)) {
        return { found: false, path: [], cost: null, reason: "invalid-coordinates" };
      }

      const toIndex = point => ({
        x: point.x - map.origin.x,
        y: point.y - map.origin.y
      });
      const inside = point => point.x >= 0 && point.y >= 0
        && point.x < map.width && point.y < map.height;
      const startIndex = toIndex(start);
      const goalIndex = toIndex(goal);

      if (!inside(startIndex) || !inside(goalIndex)) {
        return { found: false, path: [], cost: null, reason: "outside-map-window" };
      }

      const isWalkable = point => {
        const row = map.cells[point.y];
        if (!Array.isArray(row)) return false;
        const code = row[point.x];
        return map.encoding === "display" ? code === 0 || code === 1 : code === 0;
      };
      if (!isWalkable(startIndex)) {
        return { found: false, path: [], cost: null, reason: "start-blocked" };
      }
      if (!isWalkable(goalIndex)) {
        return { found: false, path: [], cost: null, reason: "goal-blocked" };
      }

      const key = point => point.x + "," + point.y;
      const heuristic = point => Math.abs(point.x - goalIndex.x) + Math.abs(point.y - goalIndex.y);
      const open = [];
      const openPositions = new Map();
      const cameFrom = new Map();
      const gScore = new Map([[key(startIndex), 0]]);
      const fScore = new Map([[key(startIndex), heuristic(startIndex)]]);
      let sequence = 0;

      function less(a, b) {
        return a.f < b.f || (a.f === b.f && (a.h < b.h || (a.h === b.h && a.order < b.order)));
      }
      function swap(a, b) {
        const item = open[a];
        open[a] = open[b];
        open[b] = item;
        openPositions.set(key(open[a].point), a);
        openPositions.set(key(open[b].point), b);
      }
      function siftUp(index) {
        while (index > 0) {
          const parent = Math.floor((index - 1) / 2);
          if (!less(open[index], open[parent])) break;
          swap(index, parent);
          index = parent;
        }
      }
      function siftDown(index) {
        for (;;) {
          const left = index * 2 + 1;
          const right = left + 1;
          let smallest = index;
          if (left < open.length && less(open[left], open[smallest])) smallest = left;
          if (right < open.length && less(open[right], open[smallest])) smallest = right;
          if (smallest === index) break;
          swap(index, smallest);
          index = smallest;
        }
      }
      function push(point, f, h) {
        const item = { point, f, h, order: sequence++ };
        openPositions.set(key(point), open.length);
        open.push(item);
        siftUp(open.length - 1);
      }
      function pop() {
        const first = open[0];
        openPositions.delete(key(first.point));
        const last = open.pop();
        if (open.length) {
          open[0] = last;
          openPositions.set(key(last.point), 0);
          siftDown(0);
        }
        return first;
      }

      push(startIndex, heuristic(startIndex), heuristic(startIndex));
      const directions = [
        { x: 0, y: -1 },
        { x: 1, y: 0 },
        { x: 0, y: 1 },
        { x: -1, y: 0 }
      ];

      while (open.length) {
        const current = pop();
        const currentKey = key(current.point);
        if (current.point.x === goalIndex.x && current.point.y === goalIndex.y) {
          const path = [];
          let cursor = currentKey;
          while (cursor) {
            const [x, y] = cursor.split(",").map(Number);
            path.push({ x: x + map.origin.x, y: y + map.origin.y });
            cursor = cameFrom.get(cursor);
          }
          path.reverse();
          return { found: true, path, cost: path.length - 1, reason: null };
        }

        const currentCost = gScore.get(currentKey);
        for (const direction of directions) {
          const next = { x: current.point.x + direction.x, y: current.point.y + direction.y };
          if (!inside(next) || !isWalkable(next)) continue;
          const nextKey = key(next);
          const tentative = currentCost + 1;
          if (tentative >= (gScore.get(nextKey) ?? Infinity)) continue;

          cameFrom.set(nextKey, currentKey);
          gScore.set(nextKey, tentative);
          const h = heuristic(next);
          const f = tentative + h;
          fScore.set(nextKey, f);
          const existingIndex = openPositions.get(nextKey);
          if (existingIndex === undefined) {
            push(next, f, h);
          } else {
            open[existingIndex].f = f;
            open[existingIndex].h = h;
            siftUp(existingIndex);
          }
        }
      }

      return { found: false, path: [], cost: null, reason: "no-route" };
    }

    function findPath(map, start, goal) {
      const profiler = window.KnowcraftWorldProfiler;
      return profiler?.enabled
        ? profiler.measure("agent.pathfinding", () => findPathInternal(map, start, goal), {
            mapWidth: map?.width || 0, mapHeight: map?.height || 0
          })
        : findPathInternal(map, start, goal);
    }

    // One breadth-first tree for all destinations on this knowledge snapshot.
    function buildReachability(map, start) {
      if (!map?.origin || !Array.isArray(map.cells) ||
          !Number.isInteger(map.width) || !Number.isInteger(map.height) ||
          !Number.isInteger(start?.x) || !Number.isInteger(start?.y)) return null;
      const width = map.width, height = map.height;
      const index = (x, y) => (y - map.origin.y) * width + x - map.origin.x;
      const inside = (x, y) => {
        const col = x - map.origin.x, row = y - map.origin.y;
        return col >= 0 && row >= 0 && col < width && row < height;
      };
      const walkable = (x, y) => {
        if (!inside(x, y)) return false;
        const col = x - map.origin.x, row = y - map.origin.y;
        const code = map.cells[row]?.[col];
        return map.encoding === "display" ? code === 0 || code === 1 : code === 0;
      };
      // The headquarters return position may be occupied by the HQ/terminal
      // footprint and therefore encoded as blocked. It remains a valid BFS
      // origin; traversal can leave it only through walkable neighboring cells.
      if (!inside(start.x, start.y)) return null;
      const parent = new Int32Array(width * height).fill(-1);
      const distance = new Int32Array(width * height).fill(-1);
      const queue = new Int32Array(width * height);
      const first = index(start.x, start.y);
      let head = 0, tail = 0;
      queue[tail++] = first;
      distance[first] = 0;
      const directions = [[0,-1],[1,0],[0,1],[-1,0]];
      while (head < tail) {
        const current = queue[head++];
        const x = current % width + map.origin.x;
        const y = Math.floor(current / width) + map.origin.y;
        for (const [dx, dy] of directions) {
          const nx = x + dx, ny = y + dy;
          if (!walkable(nx, ny)) continue;
          const next = index(nx, ny);
          if (distance[next] !== -1) continue;
          parent[next] = current;
          distance[next] = distance[current] + 1;
          queue[tail++] = next;
        }
      }
      function routeTo(point) {
        if (!Number.isInteger(point?.x) || !Number.isInteger(point?.y) ||
            !walkable(point.x, point.y)) return null;
        let cursor = index(point.x, point.y);
        if (distance[cursor] < 0) return null;
        const cost = distance[cursor], path = [];
        while (cursor !== -1) {
          path.push({ x: cursor % width + map.origin.x,
            y: Math.floor(cursor / width) + map.origin.y });
          cursor = parent[cursor];
        }
        path.reverse();
        return { found: true, path, cost };
      }
      return Object.freeze({ routeTo });
    }

    return Object.freeze({ findPath, buildReachability });
  }

  namespace.AgentPathfinder = Object.freeze({ create });
})();
