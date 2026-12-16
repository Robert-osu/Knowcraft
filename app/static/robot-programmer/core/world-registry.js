"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.WorldRegistry = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function createRegistry() {
    const factories = new Map();

    function register(type, factory, metadata = {}) {
      if (typeof type !== "string" || !type.trim()) throw new TypeError("World adapter type is required");
      if (typeof factory !== "function") throw new TypeError("World adapter factory must be a function");
      if (factories.has(type)) throw new Error("World adapter type already registered: " + type);
      factories.set(type, { factory, metadata: { ...metadata } });
    }

    function unregister(type) {
      return factories.delete(type);
    }

    function create(type, config = {}) {
      const entry = factories.get(type);
      if (!entry) throw new Error("Unknown world adapter type: " + type);
      const world = entry.factory(config);
      if (!world || typeof world.id !== "string" || !world.id.trim()) {
        throw new Error("World adapter must provide a stable id");
      }
      const required = ["getInfo", "getCapabilities", "connect", "disconnect", "run", "startLoop", "stop", "subscribe"];
      const missing = required.filter(method => typeof world[method] !== "function");
      if (missing.length) throw new Error("World adapter is missing methods: " + missing.join(", "));
      const info = world.getInfo();
      if (!info || typeof info.type !== "string" || !info.type.trim()) {
        throw new Error("World adapter getInfo() must provide a stable type");
      }
      if (typeof info.id !== "string" || !info.id.trim()) {
        throw new Error("World adapter getInfo() must provide a stable id");
      }
      if (info.id !== world.id) {
        throw new Error("World adapter info id must match its session id");
      }
      if (info.type !== type) {
        throw new Error("World adapter info type must match its registered type");
      }
      if (world.exclusive !== undefined && typeof world.exclusive !== "boolean") {
        throw new Error("World adapter exclusive flag must be boolean");
      }
      return world;
    }

    function list() {
      return [...factories.entries()].map(([type, entry]) => ({
        type,
        metadata: { ...entry.metadata }
      }));
    }

    function has(type) {
      return factories.has(type);
    }

    return Object.freeze({ register, unregister, create, list, has });
  }

  return Object.freeze({ createRegistry });
});
