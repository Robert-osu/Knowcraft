"use strict";

(function (root, factory) {
  let schema = root?.RobotProgrammerCore?.ProgramSchema || null;
  if (typeof module !== "undefined" && module.exports) {
    schema = schema || require("./program-schema.js");
    module.exports = factory(schema);
  } else {
    const api = factory(schema);
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.ProgramStorage = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (ProgramSchema) {
  const DEFAULT_PREFIX = "knowcraft:robot-programmer:program:";

  function createStorageAdapter(options = {}) {
    const storage = options.storage || (typeof localStorage !== "undefined" ? localStorage : null);
    const prefix = options.prefix || DEFAULT_PREFIX;
    if (!storage) throw new Error("Storage provider is not available");

    function key(id) {
      if (typeof id !== "string" || !id.trim()) throw new TypeError("Program id is required");
      return prefix + encodeURIComponent(id);
    }

    function save(id, program) {
      const serialized = ProgramSchema.serialize(program);
      storage.setItem(key(id), serialized);
      return { id, savedAt: new Date().toISOString() };
    }

    function load(id) {
      const serialized = storage.getItem(key(id));
      if (serialized === null) return null;
      return ProgramSchema.normalize(serialized);
    }

    function remove(id) {
      storage.removeItem(key(id));
    }

    function list() {
      const items = [];
      for (let index = 0; index < storage.length; index++) {
        const storageKey = storage.key(index);
        if (!storageKey || !storageKey.startsWith(prefix)) continue;
        let id = storageKey.slice(prefix.length);
        try {
          id = decodeURIComponent(id);
          const result = load(id);
          if (result) items.push({ id, program: result.program, warnings: result.warnings });
        } catch (error) {
          items.push({ id, error: error.message });
        }
      }
      return items;
    }

    return Object.freeze({ save, load, remove, list });
  }

  return Object.freeze({ createStorageAdapter, DEFAULT_PREFIX });
});
