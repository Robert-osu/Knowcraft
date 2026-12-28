((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) { root.KnowcraftTileWorld = root.KnowcraftTileWorld || {}; root.KnowcraftTileWorld.WorldScanController = api; }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  function create(options) {
    const config = options || {}, state = config.state, player = config.player;
    const gameEvents = (typeof window !== "undefined" ? window.KnowcraftTileWorld?.GameEvents : null);
    const worldSessionId = String(config.worldSessionId || "tile-world:unknown");
    const getTileWorld = typeof config.getTileWorld === "function" ? config.getTileWorld : () => null;
    const tileSize = Number(config.tileSize) || 32;
    const tileIdFor = typeof config.tileIdFor === "function" ? config.tileIdFor : () => null;
    const durabilityState = config.durabilityState;
    const scanDuration = window.KnowcraftTileWorld?.WorldSkills?.getOperationDurationSeconds("scan_cell");
    if (!Number.isFinite(scanDuration) || scanDuration <= 0) throw new Error("World scan skill timing must load before the scan controller");
    const scanInterval = (Number(config.scanLifetime) || 0.62) / 5;
    const scanRipples = config.scanRipples || [];
    const startMovementLoop = typeof config.startMovementLoop === "function" ? config.startMovementLoop : () => {};
    const resize = typeof config.resize === "function" ? config.resize : () => {};
    const canScan = typeof config.canScan === "function" ? config.canScan : () => true;
    let inspectTimeout = 0;
    if (!state || !player || !durabilityState) throw new TypeError("Scan controller requires state, player and durability state");
    function publishScanEvent(name, data) {
      gameEvents?.publish?.(name, { worldSessionId, ...data });
    }
    function emitScan() {
      const dx = -Math.sin(player.facingAngle), dy = Math.cos(player.facingAngle);
      scanRipples.push({ startX: player.x, startY: player.y, directionX: dx, directionY: dy, age: 0, radius: 3.5 });
      if (scanRipples.length > 12) scanRipples.shift();
    }
    function inspectCurrentTile() {
      const tileWorld = getTileWorld();
      if (!tileWorld?.entityRegistry) return null;
      const forwardX = -Math.sin(player.facingAngle), forwardY = Math.cos(player.facingAngle);
      const directionX = Math.abs(forwardX) > 0.25 ? Math.sign(forwardX) : 0;
      const directionY = Math.abs(forwardY) > 0.25 ? Math.sign(forwardY) : 0;
      const tileX = Math.floor(player.x / tileSize) + directionX;
      const tileY = Math.floor(player.y / tileSize) + directionY;
      // Resource anchors are the top-left of their artwork, not every occupied
      // cell. Resolve the whole footprint before falling back to the ground.
      let anchorX = tileX, anchorY = tileY, entityId = null;
      for (let offsetY = 0; offsetY < 2 && !entityId; offsetY += 1) {
        for (let offsetX = 0; offsetX < 2 && !entityId; offsetX += 1) {
          const x = tileX - offsetX, y = tileY - offsetY;
          const resource = tileWorld.map.getTile(x, y, "resources");
          if (!resource || resource.tileId === "depleted-crystal") continue;
          const definition = tileWorld.entityRegistry.get(resource.tileId);
          const appearance = definition?.appearance;
          const footprint = appearance?.collisionFootprint || appearance?.footprint || { width: 1, height: 1 };
          const offset = appearance?.collisionOffset || { x: 0, y: 0 };
          const localX = offsetX - (Number(offset.x) || 0);
          const localY = offsetY - (Number(offset.y) || 0);
          if (localX < 0 || localY < 0 || localX >= footprint.width || localY >= footprint.height) continue;
          if (Array.isArray(appearance?.collisionGrid) && appearance.collisionGrid[localY]?.[localX] !== true) continue;
          anchorX = x; anchorY = y; entityId = resource.tileId;
        }
      }
      if (!entityId) {
        const ground = tileWorld.map.getTile(tileX, tileY, "ground");
        entityId = ground?.tileId || tileIdFor(tileX, tileY);
      }
      const entity = tileWorld.entityRegistry.get(entityId) || { name: "Неизвестная сущность", description: "Для этого участка мира пока нет описания." };
      const maxHitPoints = durabilityState.getMaxHitPoints(anchorX, anchorY, entityId, entity);
      const currentHitPoints = durabilityState.getHitPoints(anchorX, anchorY, maxHitPoints);
      return { ...entity, tileX, tileY, anchorX, anchorY, maxHitPoints, currentHitPoints };
    }
    function start() {
      if (!canScan()) { stop("unavailable"); return; }
      const wasHeld = state.held;
      state.held = true; state.clock = 0; state.progress = 0;
      state.inspectedEntity = null; state.target = inspectCurrentTile();
      if (inspectTimeout) { window.clearTimeout(inspectTimeout); inspectTimeout = 0; }
      emitScan();
      if (!wasHeld) publishScanEvent("scan.started", {
        tileX: state.target?.tileX ?? Math.floor(player.x / tileSize),
        tileY: state.target?.tileY ?? Math.floor(player.y / tileSize)
      });
      startMovementLoop();
    }
    function stop(reason = "released") {
      const wasHeld = state.held;
      state.held = false; state.clock = 0; state.progress = 0; state.target = null;
      if (wasHeld) publishScanEvent("scan.stopped", { reason: String(reason || "stopped") });
      startMovementLoop();
    }
    function reset(options) {
      const resetOptions = options || {};
      const wasHeld = state.held;
      state.held = false; state.clock = 0; state.progress = 0; state.target = null;
      if (wasHeld) publishScanEvent("scan.stopped", {
        reason: String(resetOptions.reason || "reset")
      });
      if (resetOptions.clearInspected) state.inspectedEntity = null;
    }
    function update(delta) {
      if (!state.held) return;
      if (!canScan()) { stop("unavailable"); return; }
      state.progress = Math.min(scanDuration, state.progress + delta);
      if (state.progress >= scanDuration && state.target) {
        state.inspectedEntity = state.target;
        publishScanEvent("scan.completed", { target: {
          tileX: state.target.tileX,
          tileY: state.target.tileY,
          anchorX: state.target.anchorX,
          anchorY: state.target.anchorY,
          entityId: String(state.target.id || state.target.tileId || "unknown"),
          entityName: String(state.target.name || "unknown")
        } });
        state.target = null;
        if (inspectTimeout) window.clearTimeout(inspectTimeout);
        inspectTimeout = window.setTimeout(() => {
          state.inspectedEntity = null; inspectTimeout = 0; resize();
        }, 3600);
      }
      state.clock += delta;
      while (state.clock >= scanInterval) { emitScan(); state.clock -= scanInterval; }
    }
    return Object.freeze({ start, stop, reset, update });
  }
  return Object.freeze({ create });
});
