(() => {
  "use strict";

  function create(options = {}) {
    const getBuildingSystem = typeof options.getBuildingSystem === "function"
      ? options.getBuildingSystem
      : () => null;
    const getTileWorld = typeof options.getTileWorld === "function"
      ? options.getTileWorld
      : () => null;
    const registry = options.characterRegistry;
    const tileSize = Math.max(1, Number(options.tileSize) || 32);
    const reservations = new Map();
    let nextReservationId = 1;

    if (!registry || typeof registry.list !== "function") {
      throw new Error("World spawn service requires a character registry");
    }

    function isOccupied(point) {
      const world = getTileWorld();
      if (!world?.navigation?.isTileWalkable(point.x, point.y)) return true;
      const occupiedByCharacter = registry.list().some(record =>
        Math.floor(Number(record.character.x) / tileSize) === point.x &&
        Math.floor(Number(record.character.y) / tileSize) === point.y
      );
      if (occupiedByCharacter) return true;
      return [...reservations.values()].some(reservation =>
        reservation.point.x === point.x && reservation.point.y === point.y &&
        reservation.point.groupId === point.groupId
      );
    }

    function findAvailableSpawnPoint(buildingId = "headquarters", groupId = null) {
      const buildings = getBuildingSystem();
      const world = getTileWorld();
      if (!buildings || !world?.navigation?.isTileWalkable) return null;
      if (typeof buildings.getRandomAvailableSpawnPoint !== "function") {
        throw new Error("Building system does not provide random spawn allocation");
      }
      return buildings.getRandomAvailableSpawnPoint(buildingId, isOccupied, Math.random, groupId);
    }

    // World-owned route planning: bots receive only the resulting waypoint list,
    // never a live map or direct access to world navigation.
    function findRoute(start, goal, options = {}) {
      const world = getTileWorld();
      const navigation = world?.navigation;
      if (!navigation?.isTileWalkable) {
        return { found: false, path: [], reason: "world-navigation-unavailable" };
      }
      const valid = point => point && Number.isInteger(point.x) && Number.isInteger(point.y);
      if (!valid(start) || !valid(goal)) {
        return { found: false, path: [], reason: "invalid-coordinates" };
      }
      if (!navigation.isTileWalkable(start.x, start.y)) {
        return { found: false, path: [], reason: "start-blocked" };
      }
      if (!navigation.isTileWalkable(goal.x, goal.y)) {
        return { found: false, path: [], reason: "goal-blocked" };
      }
      const margin = Number.isInteger(options.margin) ? Math.max(8, Math.min(128, options.margin)) : 64;
      const maxVisited = Number.isInteger(options.maxVisited)
        ? Math.max(256, Math.min(32768, options.maxVisited)) : 8192;
      const bounds = {
        left: Math.min(start.x, goal.x) - margin,
        right: Math.max(start.x, goal.x) + margin,
        top: Math.min(start.y, goal.y) - margin,
        bottom: Math.max(start.y, goal.y) + margin
      };
      const key = point => point.x + "," + point.y;
      const startKey = key(start);
      const goalKey = key(goal);
      const queue = [{ x: start.x, y: start.y }];
      const parents = new Map([[startKey, null]]);
      const directions = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }];
      let cursor = 0;
      while (cursor < queue.length && parents.size <= maxVisited) {
        const current = queue[cursor++];
        const currentKey = key(current);
        if (currentKey === goalKey) {
          const path = [];
          let pointKey = goalKey;
          while (pointKey !== null) {
            const [x, y] = pointKey.split(",").map(Number);
            path.push({ x, y });
            pointKey = parents.get(pointKey);
          }
          path.reverse();
          return { found: true, path, cost: path.length - 1 };
        }
        for (const direction of directions) {
          const next = { x: current.x + direction.x, y: current.y + direction.y };
          if (next.x < bounds.left || next.x > bounds.right ||
              next.y < bounds.top || next.y > bounds.bottom) continue;
          const nextKey = key(next);
          if (parents.has(nextKey) || !navigation.isTileWalkable(next.x, next.y)) continue;
          parents.set(nextKey, currentKey);
          queue.push(next);
        }
      }
      return {
        found: false,
        path: [],
        reason: parents.size > maxVisited ? "search-limit-reached" : "no-route"
      };
    }

    function reserveAvailableSpawnPoint(buildingId = "headquarters", groupId = null) {
      const point = findAvailableSpawnPoint(buildingId, groupId);
      if (!point) return null;
      const token = "spawn-reservation-" + nextReservationId++;
      reservations.set(token, { point: { ...point } });
      return Object.freeze({ token, point: { ...point } });
    }

    function reserveSpecificSpawnPoint(point) {
      if (!point || !Number.isInteger(point.x) || !Number.isInteger(point.y) ||
          typeof point.buildingId !== "string" || typeof point.groupId !== "string" ||
          isOccupied(point)) return null;
      const token = "spawn-reservation-" + nextReservationId++;
      reservations.set(token, { point: { ...point } });
      return Object.freeze({ token, point: { ...point } });
    }

    function releaseSpawnPoint(token) {
      return reservations.delete(String(token || ""));
    }

    return Object.freeze({ findAvailableSpawnPoint, findRoute, reserveAvailableSpawnPoint, reserveSpecificSpawnPoint, releaseSpawnPoint });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldSpawnService = Object.freeze({ create });
})();
