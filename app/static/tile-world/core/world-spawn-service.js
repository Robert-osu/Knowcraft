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

    if (!registry || typeof registry.list !== "function") {
      throw new Error("World spawn service requires a character registry");
    }

    function findAvailableSpawnPoint(buildingId = "headquarters", groupId = null) {
      const buildings = getBuildingSystem();
      const world = getTileWorld();
      if (!buildings || !world?.navigation?.isTileWalkable) return null;
      if (typeof buildings.getRandomAvailableSpawnPoint !== "function") {
        throw new Error("Building system does not provide random spawn allocation");
      }
      return buildings.getRandomAvailableSpawnPoint(buildingId, point => {
        if (!world.navigation.isTileWalkable(point.x, point.y)) return true;
        return registry.list().some(record =>
          Math.floor(Number(record.character.x) / tileSize) === point.x &&
          Math.floor(Number(record.character.y) / tileSize) === point.y
        );
      }, Math.random, groupId);
    }

    return Object.freeze({ findAvailableSpawnPoint });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldSpawnService = Object.freeze({ create });
})();
