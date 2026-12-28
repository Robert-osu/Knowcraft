(() => {
  "use strict";
  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const baseRegistry = options.baseRegistry;
    const controllerId = String(options.controllerId || "complex").trim();
    if (!baseRegistry || typeof baseRegistry.canControl !== "function") {
      throw new Error("Base bot system requires BaseRegistry");
    }
    const systems = new Map();
    let movementFactory = null;

    function register(baseId, manager) {
      const id = String(baseId || "").trim();
      if (!baseRegistry.get(id)) throw new Error("Cannot attach bots to an unknown base: " + id);
      if (!manager || manager.baseId !== id || typeof manager.getBot !== "function" || typeof manager.moveTo !== "function") {
        throw new TypeError("Base bot system requires a BotManager instance");
      }
      if (systems.has(id)) throw new Error("A bot system is already registered for base: " + id);
      systems.set(id, manager);
      if (movementFactory) manager.setMovementFactory(movementFactory);
      return getSystem(id);
    }

    function unregister(baseId, options = {}) {
      const id = String(baseId || "");
      const manager = systems.get(id);
      if (!manager) return false;
      systems.delete(id);
      if (options.destroy !== false) manager.destroy();
      return true;
    }

    function getSystem(baseId) {
      const manager = systems.get(String(baseId || ""));
      if (!manager) return null;
      const base = baseRegistry.get(baseId);
      return Object.freeze({
        base,
        count: manager.size,
        bots: manager.listBots()
      });
    }

    function listSystems() {
      return [...systems.keys()].map(getSystem);
    }

    function findBot(actorId) {
      for (const [baseId, manager] of systems) {
        const bot = manager.getBot(actorId);
        if (bot) return { baseId, manager, bot };
      }
      return null;
    }

    function moveTo(actorId, x, y, context = {}) {
      const found = findBot(actorId);
      if (!found) throw new Error("Unknown bot actor: " + actorId);
      if (!baseRegistry.canControl(found.baseId, controllerId)) {
        throw new Error("Controller is not authorized to command base: " + found.baseId);
      }
      return found.manager.moveTo(actorId, x, y, context);
    }

    function setMovementFactory(factory) {
      if (typeof factory !== "function") throw new TypeError("Base bot movement factory must be a function");
      movementFactory = factory;
      for (const manager of systems.values()) manager.setMovementFactory(factory);
      return true;
    }

    function updateMovement(delta) {
      let moved = false;
      for (const manager of systems.values()) {
        if (manager.updateMovement(delta)) moved = true;
      }
      return moved;
    }

    function hasMovingMovement() {
      for (const manager of systems.values()) if (manager.hasMovingMovement()) return true;
      return false;
    }

    function getBots(options = {}) {
      const controlledOnly = options.controlledOnly === true;
      const result = [];
      for (const [baseId, manager] of systems) {
        if (controlledOnly && !baseRegistry.canControl(baseId, controllerId)) continue;
        result.push(...manager.listBots());
      }
      return result;
    }

    return Object.freeze({ register, unregister, getSystem, listSystems, findBot, moveTo, getBots, setMovementFactory, updateMovement, hasMovingMovement });
  }

  namespace.BaseBotSystem = Object.freeze({ create });
})();