(() => {
  "use strict";

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};

  function create(options = {}) {
    const endpoint = options.endpoint || "/api/game/attributes";
    const gameEvents = options.gameEvents || window.KnowcraftTileWorld.GameEvents;
    if (!gameEvents || typeof gameEvents.on !== "function") {
      throw new TypeError("Robot attributes require the game event bus");
    }
    const values = new Map();
    const listeners = new Set();
    let loaded = false;

    function get(attributeId) {
      return values.has(attributeId) ? values.get(attributeId) : null;
    }

    function set(attributeId, value) {
      if (typeof attributeId !== "string" || !attributeId) {
        throw new TypeError("An attribute id is required");
      }
      const normalized = value == null ? null : Number(value);
      if (normalized !== null && !Number.isFinite(normalized)) {
        throw new TypeError("Attribute value must be a finite number or null");
      }
      values.set(attributeId, normalized);
      listeners.forEach(listener => listener(attributeId, normalized));
      return normalized;
    }

    function setMany(attributes) {
      if (!attributes || typeof attributes !== "object" || Array.isArray(attributes)) return;
      Object.entries(attributes).forEach(([attributeId, value]) => set(attributeId, value));
    }

    async function load() {
      const response = await fetch(endpoint);
      if (!response.ok) throw new Error("Не удалось загрузить характеристики робота");
      const data = await response.json();
      setMany(data.attributes);
      loaded = true;
      return getAll();
    }

    function getAll() {
      return Object.fromEntries(values);
    }

    function subscribe(listener) {
      if (typeof listener !== "function") throw new TypeError("A listener function is required");
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    const unsubscribeGameEvent = gameEvents.on("robot.attributes.updated", event => {
      setMany(event.data?.attributes);
    });

    function destroy() {
      unsubscribeGameEvent();
      listeners.clear();
    }

    return Object.freeze({
      get,
      set,
      setMany,
      getAll,
      load,
      subscribe,
      destroy,
      get loaded() { return loaded; }
    });
  }

  const instance = create({ gameEvents: window.KnowcraftTileWorld.GameEvents });
  const ready = instance.load();
  ready.catch(error => console.error("[2D world] Robot attributes load failed:", error));

  window.KnowcraftTileWorld.RobotAttributes = Object.freeze({ create, instance, ready });
})();
