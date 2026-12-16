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
    const connecting = new Map();
    const connectingTasks = new Map();
    const disconnecting = new Map();
    let activeWorldId = null;

    async function connect(type, config = {}) {
      const world = registry.create(type, config);
      if (sessions.has(world.id) || connecting.has(world.id)) {
        throw new Error("World is already connected or connecting: " + world.id);
      }
      const sameTypeActive = [...sessions.values(), ...connecting.values()]
        .some(item => item.getInfo().type === world.getInfo().type);
      if (world.exclusive && sameTypeActive) {
        throw new Error("Only one session of this world adapter can be connected");
      }
      connecting.set(world.id, world);
      const task = Promise.resolve().then(async () => {
        try {
          await world.connect();
          const info = world.getInfo();
          if (!info || info.id !== world.id || info.type !== type) {
            throw new Error("Connected world returned inconsistent identity metadata");
          }
          sessions.set(world.id, world);
          if (!activeWorldId) activeWorldId = world.id;
          return info;
        } catch (error) {
          try { await world.disconnect(); } catch (_) {}
          throw error;
        } finally {
          connecting.delete(world.id);
          connectingTasks.delete(world.id);
        }
      });
      connectingTasks.set(world.id, task);
      return task;
    }

    async function disconnect(worldId) {
      if (disconnecting.has(worldId)) return disconnecting.get(worldId);
      const world = sessions.get(worldId);
      if (!world) return false;
      const operation = Promise.resolve().then(async () => {
        let stopError = null;
        try {
          await world.stop();
        } catch (error) {
          stopError = error;
        }
        try {
          await world.disconnect();
        } finally {
          sessions.delete(worldId);
          if (activeWorldId === worldId) activeWorldId = sessions.keys().next().value || null;
        }
        if (stopError) throw stopError;
        return true;
      });
      disconnecting.set(worldId, operation);
      try {
        return await operation;
      } finally {
        disconnecting.delete(worldId);
      }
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
      // Wait for in-flight handshakes before taking the final session snapshot.
      await Promise.allSettled([...connectingTasks.values()]);
      const ids = [...sessions.keys()];
      return Promise.allSettled(ids.map(disconnect));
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
