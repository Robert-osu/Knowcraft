(() => {
  "use strict";
  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create() {
    const bases = new Map();

    function register(config = {}) {
      const id = String(config.id || "").trim();
      if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(id)) {
        throw new TypeError("BaseRegistry requires a stable base id");
      }
      if (bases.has(id)) throw new Error("Base is already registered: " + id);
      const record = {
        id,
        headquartersId: String(config.headquartersId || "headquarters"),
        ownerId: String(config.ownerId || "").trim() || null,
        controllerId: String(config.controllerId || "").trim() || null,
        controlMode: config.controlMode === "delegated" ? "delegated" : "independent",
        metadata: config.metadata && typeof config.metadata === "object" ? { ...config.metadata } : {}
      };
      bases.set(id, record);
      return get(id);
    }

    function get(id) {
      const base = bases.get(String(id || ""));
      return base ? Object.freeze({ ...base, metadata: { ...base.metadata } }) : null;
    }

    function list() {
      return [...bases.keys()].map(get);
    }

    function setController(id, controllerId, actorId) {
      const base = bases.get(String(id || ""));
      if (!base) throw new Error("Unknown base: " + id);
      const actor = String(actorId || "").trim();
      if (!actor || (actor !== base.ownerId && actor !== base.controllerId)) {
        throw new Error("Only the base owner or current controller may delegate control");
      }
      const nextController = String(controllerId || "").trim() || null;
      base.controllerId = nextController;
      base.controlMode = nextController ? "delegated" : "independent";
      return get(base.id);
    }

    function canControl(baseId, controllerId) {
      const base = bases.get(String(baseId || ""));
      const controller = String(controllerId || "").trim();
      if (!base || !controller) return false;
      if (base.controllerId) return base.controllerId === controller && base.controlMode === "delegated";
      return base.ownerId === controller && base.controlMode === "independent";
    }

    function unregister(id) {
      return bases.delete(String(id || ""));
    }

    return Object.freeze({ register, get, list, setController, canControl, unregister });
  }

  namespace.BaseRegistry = Object.freeze({ create });
})();