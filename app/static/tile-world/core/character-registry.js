(() => {
  "use strict";

  function create(options = {}) {
    const depthResolver = options.depthResolver || null;
    const characters = new Map();
    let primaryId = null;

    function normalizeOptionalId(value) {
      const text = String(value ?? "").trim();
      return text || null;
    }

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

      const now = Date.now();
      const record = {
        id,
        kind: String(metadata.kind || "character"),
        actorType: String(metadata.actorType || metadata.role || "npc"),
        role: String(metadata.role || "npc"),
        name: String(metadata.name || id).trim().slice(0, 80),
        baseId: normalizeOptionalId(metadata.baseId),
        ownerId: normalizeOptionalId(metadata.ownerId),
        controllerId: normalizeOptionalId(metadata.controllerId),
        status: String(metadata.status || "active"),
        alive: metadata.alive !== false,
        createdAt: now,
        updatedAt: now,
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
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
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
      delete characterPatch.kind;
      delete characterPatch.actorType;
      delete characterPatch.role;
      delete characterPatch.name;
      delete characterPatch.baseId;
      delete characterPatch.ownerId;
      delete characterPatch.controllerId;
      delete characterPatch.status;
      delete characterPatch.alive;
      Object.assign(record.character, characterPatch);
      record.depthOffset = nextDepthOffset;
      record.renderOrder = nextRenderOrder;
      if (patch.visual && typeof patch.visual === "object") {
        Object.assign(record.visual, patch.visual);
      }
      if (patch.baseId !== undefined) record.baseId = normalizeOptionalId(patch.baseId);
      if (patch.ownerId !== undefined) record.ownerId = normalizeOptionalId(patch.ownerId);
      if (patch.controllerId !== undefined) record.controllerId = normalizeOptionalId(patch.controllerId);
      if (patch.status !== undefined) record.status = String(patch.status || "unknown");
      if (patch.alive !== undefined) record.alive = Boolean(patch.alive);
      record.updatedAt = Date.now();
      return record;
    }

    function updateMetadata(id, patch = {}) {
      const record = characters.get(String(id));
      if (!record) return null;
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        throw new TypeError("Character metadata update must be an object");
      }
      const allowed = ["kind", "actorType", "role", "name", "baseId", "ownerId", "controllerId", "status", "alive"];
      for (const key of Object.keys(patch)) {
        if (!allowed.includes(key)) throw new TypeError("Unsupported character metadata field: " + key);
      }
      if (patch.kind !== undefined) record.kind = String(patch.kind);
      if (patch.actorType !== undefined) record.actorType = String(patch.actorType);
      if (patch.role !== undefined) record.role = String(patch.role);
      if (patch.name !== undefined) record.name = String(patch.name).trim().slice(0, 80);
      if (patch.baseId !== undefined) record.baseId = normalizeOptionalId(patch.baseId);
      if (patch.ownerId !== undefined) record.ownerId = normalizeOptionalId(patch.ownerId);
      if (patch.controllerId !== undefined) record.controllerId = normalizeOptionalId(patch.controllerId);
      if (patch.status !== undefined) record.status = String(patch.status || "unknown");
      if (patch.alive !== undefined) record.alive = Boolean(patch.alive);
      record.updatedAt = Date.now();
      return record;
    }

    function snapshot(record) {
      if (!record) return null;
      return Object.freeze({
        id: record.id,
        kind: record.kind,
        actorType: record.actorType,
        role: record.role,
        name: record.name,
        baseId: record.baseId,
        ownerId: record.ownerId,
        controllerId: record.controllerId,
        status: record.status,
        alive: record.alive,
        position: Object.freeze({ x: Number(record.character.x), y: Number(record.character.y) }),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt
      });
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

    function getSnapshot(id) {
      return snapshot(get(id));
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

    function listSnapshots(filter = {}) {
      const baseId = filter.baseId == null ? null : String(filter.baseId);
      const actorType = filter.actorType == null ? null : String(filter.actorType);
      const role = filter.role == null ? null : String(filter.role);
      const alive = filter.alive == null ? null : Boolean(filter.alive);
      return list().filter(record =>
        (baseId === null || record.baseId === baseId) &&
        (actorType === null || record.actorType === actorType) &&
        (role === null || record.role === role) &&
        (alive === null || record.alive === alive)
      ).map(snapshot);
    }

    function listByBase(baseId) {
      return list().filter(record => record.baseId === String(baseId || ""));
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
      register, update, updateMetadata, remove, get, getSnapshot,
      getPrimary, setPrimary, list, listSnapshots, listByBase, getRenderList,
      get size() { return characters.size; }
    });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.CharacterRegistry = Object.freeze({ create });
})();