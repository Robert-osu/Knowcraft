(() => {
  "use strict";

  function create(options = {}) {
    const depthResolver = options.depthResolver || null;
    const characters = new Map();
    let primaryId = null;

    function register(character, metadata = {}) {
      if (!character || typeof character !== "object") {
        throw new TypeError("A character object is required");
      }
      const id = String(metadata.id || "").trim();
      if (!id) throw new TypeError("A stable character id is required");
      if (characters.has(id)) throw new Error("Character is already registered: " + id);
      if (!Number.isFinite(Number(character.x)) || !Number.isFinite(Number(character.y))) {
        throw new TypeError("Character coordinates must be finite numbers");
      }

      const record = {
        id,
        kind: String(metadata.kind || "character"),
        actorType: String(metadata.actorType || metadata.role || "npc"),
        role: String(metadata.role || "npc"),
        character,
        visual: metadata.visual && typeof metadata.visual === "object" ? metadata.visual : {},
        depthOffset: Number.isFinite(Number(metadata.depthOffset)) ? Number(metadata.depthOffset) : 0,
        renderOrder: Number.isFinite(Number(metadata.renderOrder)) ? Number(metadata.renderOrder) : 0
      };
      characters.set(id, record);
      if (metadata.primary === true || primaryId === null) primaryId = id;
      return record;
    }

    function update(id, patch = {}) {
      const record = characters.get(String(id));
      if (!record) return null;
      if (!patch || typeof patch !== "object") {
        throw new TypeError("Character update must be an object");
      }
      if (patch.character && patch.character !== record.character) {
        throw new Error("A registered character reference cannot be replaced");
      }

      const nextX = patch.x === undefined ? Number(record.character.x) : Number(patch.x);
      const nextY = patch.y === undefined ? Number(record.character.y) : Number(patch.y);
      const nextDepthOffset = patch.depthOffset === undefined
        ? record.depthOffset
        : Number(patch.depthOffset);
      const nextRenderOrder = patch.renderOrder === undefined
        ? record.renderOrder
        : Number(patch.renderOrder);
      if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) {
        throw new TypeError("Character coordinates must remain finite numbers");
      }
      if (!Number.isFinite(nextDepthOffset)) throw new TypeError("Character depth offset must be finite");
      if (!Number.isFinite(nextRenderOrder)) throw new TypeError("Character render order must be finite");

      const characterPatch = { ...patch };
      delete characterPatch.visual;
      delete characterPatch.depthOffset;
      delete characterPatch.renderOrder;
      delete characterPatch.character;
      Object.assign(record.character, characterPatch);
      record.depthOffset = nextDepthOffset;
      record.renderOrder = nextRenderOrder;
      if (patch.visual && typeof patch.visual === "object") {
        Object.assign(record.visual, patch.visual);
      }
      return record;
    }

    function remove(id) {
      const key = String(id);
      const removed = characters.delete(key);
      if (removed && primaryId === key) {
        primaryId = characters.keys().next().value || null;
      }
      return removed;
    }

    function get(id) {
      return characters.get(String(id)) || null;
    }

    function getPrimary() {
      return primaryId ? get(primaryId) : null;
    }

    function setPrimary(id) {
      const key = String(id);
      if (!characters.has(key)) return false;
      primaryId = key;
      return true;
    }

    function list() {
      return [...characters.values()];
    }

    function getRenderList() {
      const records = list();
      return depthResolver?.sort ? depthResolver.sort(records) : records.sort((a, b) => {
        const depthA = Number(a.character.y) + a.depthOffset;
        const depthB = Number(b.character.y) + b.depthOffset;
        return depthA - depthB || a.renderOrder - b.renderOrder || a.id.localeCompare(b.id);
      });
    }

    return Object.freeze({
      register, update, remove, get, getPrimary, setPrimary,
      list, getRenderList, get size() { return characters.size; }
    });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.CharacterRegistry = Object.freeze({ create });
})();
