((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileRegistry = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  function createRegistry() {
    const definitions = new Map();
    function validate(definition) {
      if (!definition || typeof definition.id !== "string" || !definition.id.trim()) throw new TypeError("A valid tile definition is required");
      if (!definition.texture || !Number.isInteger(definition.width) || !Number.isInteger(definition.height)) {
        throw new TypeError("Tile definition is incomplete");
      }
    }
    function register(definition) {
      validate(definition);
      if (definitions.has(definition.id)) throw new Error("Tile is already registered: " + definition.id);
      definitions.set(definition.id, definition);
      return definition;
    }
    function replace(definition) {
      validate(definition);
      definitions.set(definition.id, definition);
      return definition;
    }
    function get(id) { return definitions.get(id) || null; }
    function has(id) { return definitions.has(id); }
    function remove(id) { return definitions.delete(id); }
    function list() { return Array.from(definitions.values()); }
    function destroy() { definitions.clear(); }
    return Object.freeze({ register, replace, get, has, remove, list, destroy });
  }
  return Object.freeze({ createRegistry });
});
