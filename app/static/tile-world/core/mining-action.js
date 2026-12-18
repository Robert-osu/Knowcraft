(() => {
  "use strict";

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};

  function createMiningAction(options = {}) {
    const tileSize = Number(options.tileSize) || 32;
    const mineableIds = new Set(options.mineableIds || ["stone-cliff", "crystal-cluster"]);

    function strike({
      player,
      tileWorld,
      tileIdFor,
      durabilityState,
      effects,
      onObstacleChanged,
      invalidateGroundChunk,
      damagePerHit = 1
    }) {
      const forwardX = -Math.sin(player.facingAngle);
      const forwardY = Math.cos(player.facingAngle);
      const directionX = Math.abs(forwardX) > 0.25 ? Math.sign(forwardX) : 0;
      const directionY = Math.abs(forwardY) > 0.25 ? Math.sign(forwardY) : 0;
      if (!directionX && !directionY) return;

      const tileX = Math.floor(player.x / tileSize) + directionX;
      const tileY = Math.floor(player.y / tileSize) + directionY;
      const targetX = tileX * tileSize + tileSize / 2;
      const targetY = tileY * tileSize + tileSize / 2;
      let breaks = false;
      let hitMineable = false;
      let remainingHitPoints = null;
      let maxHitPoints = null;
      let damageDealt = 0;

      if (tileWorld?.map && tileWorld?.entityRegistry) {
        const storedTile = tileWorld.map.getTile(tileX, tileY, "ground");
        const entityId = storedTile?.tileId || tileIdFor(tileX, tileY);
        const entity = tileWorld.entityRegistry.get(entityId);
        if (entity?.properties?.mineable && mineableIds.has(entityId)) {
          hitMineable = true;
          maxHitPoints = durabilityState.getMaxHitPoints(tileX, tileY, entityId, entity);
          const currentHitPoints = durabilityState.getHitPoints(tileX, tileY, maxHitPoints);
          const requestedDamage = Math.max(0, Number(damagePerHit) || 1);
          damageDealt = Math.min(currentHitPoints, requestedDamage);
          remainingHitPoints = Math.max(0, currentHitPoints - damageDealt);
          if (remainingHitPoints < 1e-9) remainingHitPoints = 0;
          durabilityState.setHitPoints(tileX, tileY, remainingHitPoints);
          breaks = remainingHitPoints === 0;
          if (breaks) {
            tileWorld.map.setTile(tileX, tileY, "earth", "ground");
            onObstacleChanged?.(tileX, tileY);
            invalidateGroundChunk?.(tileX, tileY);
            durabilityState.clearTile(tileX, tileY);
          }
        }
      }

      effects.push({
        x: targetX,
        y: targetY,
        tileX,
        tileY,
        angle: player.facingAngle,
        age: 0,
        breaks,
        applied: false,
        remainingHitPoints,
        maxHitPoints,
        damageDealt,
        seed: (tileX * 73856093) ^ (tileY * 19349663)
      });
      if (effects.length > 8) effects.shift();
      return hitMineable;
    }

    return Object.freeze({ strike });
  }

  window.KnowcraftTileWorld.MiningAction = Object.freeze({
    create: createMiningAction
  });
})();
