"use strict";

(function (root, factory) {
  let registryModule = root?.RobotProgrammerCore?.WorldRegistry || null;
  if (typeof module !== "undefined" && module.exports) {
    registryModule = registryModule || require("./world-registry.js");
    module.exports = factory(registryModule);
  } else {
    const api = factory(registryModule);
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.WorldSessionManager = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (WorldRegistryModule) {
  function createSessionManager(options = {}) {
    const registry = options.registry || WorldRegistryModule.createRegistry();
    const sessions = new Map();
    let activeWorldId = null;

    async function connect(type, config = {}) {
      const world = registry.create(type, config);
      if (sessions.has(world.id)) throw new Error("World is already connected: " + world.id);
      if (world.exclusive && [...sessions.values()].some(item => item.getInfo().type === world.getInfo().type)) {
        throw new Error("Only one session of this world adapter can be connected");
      }
      await world.connect();
      sessions.set(world.id, world);
      if (!activeWorldId) activeWorldId = world.id;
      return world.getInfo();
    }

    async function disconnect(worldId) {
      const world = sessions.get(worldId);
      if (!world) return false;
      await world.stop();
      await world.disconnect();
      sessions.delete(worldId);
      if (activeWorldId === worldId) activeWorldId = sessions.keys().next().value || null;
      return true;
    }

    function get(worldId) {
      return sessions.get(worldId) || null;
    }

    function list() {
      return [...sessions.values()].map(world => world.getInfo());
    }

    function setActive(worldId) {
      if (!sessions.has(worldId)) throw new Error("World is not connected: " + worldId);
      activeWorldId = worldId;
      return activeWorldId;
    }

    function getActive() {
      return activeWorldId ? get(activeWorldId) : null;
    }

    function subscribe(worldId, listener) {
      const world = get(worldId);
      if (!world) throw new Error("World is not connected: " + worldId);
      return world.subscribe(listener);
    }

    async function disconnectAll() {
      const ids = [...sessions.keys()];
      const results = await Promise.allSettled(ids.map(disconnect));
      return results;
    }

    return Object.freeze({
      registry,
      connect,
      disconnect,
      disconnectAll,
      get,
      list,
      setActive,
      getActive,
      subscribe
    });
  }

  return Object.freeze({ createSessionManager });
});
