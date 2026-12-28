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

    return Object.freeze({ findAvailableSpawnPoint, reserveAvailableSpawnPoint, reserveSpecificSpawnPoint, releaseSpawnPoint });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldSpawnService = Object.freeze({ create });
})();
