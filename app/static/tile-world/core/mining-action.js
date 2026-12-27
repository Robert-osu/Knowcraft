(() => {
  "use strict";

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};

  function createMiningAction(options = {}) {
    const tileSize = Number(options.tileSize) || 32;
    const mineableIds = new Set(options.mineableIds || ["stone-cliff", "crystal-cluster"]);

    function strikeInternal({
      player,
      tileWorld,
      tileIdFor,
      durabilityState,
      effects,
      onObstacleChanged,
      invalidateGroundChunk,
      damagePerHit = 1,
      onComplete,
      onObservation,
      onDiagnostic
    }) {
      const forwardX = -Math.sin(player.facingAngle);
      const forwardY = Math.cos(player.facingAngle);
      const directionX = Math.abs(forwardX) > 0.25 ? Math.sign(forwardX) : 0;
      const directionY = Math.abs(forwardY) > 0.25 ? Math.sign(forwardY) : 0;
      if (!directionX && !directionY) {
        onDiagnostic?.({
          stage: "strike-no-direction",
          player: { x: player.x, y: player.y },
          facingAngle: player.facingAngle,
          forward: { x: forwardX, y: forwardY },
          direction: { x: directionX, y: directionY },
          mapRevision: tileWorld?.map?.revision ?? null
        });
        return;
      }

      let tileX = Math.floor(player.x / tileSize) + directionX;
      let tileY = Math.floor(player.y / tileSize) + directionY;
      const struckX = tileX;
      const struckY = tileY;
      let breaks = false;
      let hitMineable = false;
      let remainingHitPoints = null;
      let maxHitPoints = null;
      let damageDealt = 0;
      let hitEntityId = null;
      const mapRevisionBefore = tileWorld?.map?.revision ?? null;
      let resolvedEntityId = null;
      let storedLayer = null;

      if (tileWorld?.map && tileWorld?.entityRegistry) {
        let storedTile = null;
        // Crystal art spans 2x2 tiles, but only its 1x2 collision column
        // participates in mining. Check the resource layer before the ground.
        for (const layerName of ["resources", "ground"]) {
          for (let offsetY = 0; offsetY < 2 && !storedTile; offsetY += 1) {
            for (let offsetX = 0; offsetX < 2 && !storedTile; offsetX += 1) {
              const candidateX = struckX - offsetX;
              const candidateY = struckY - offsetY;
              const storedCandidate = tileWorld.map.getTile(candidateX, candidateY, layerName);
              const candidateId = storedCandidate?.tileId ||
                (layerName === "ground" && !storedCandidate ? tileIdFor(candidateX, candidateY) : null);
              const candidate = candidateId
                ? (storedCandidate || { x: candidateX, y: candidateY, tileId: candidateId, layerName })
                : null;
              // Empty cells are not collision candidates; do not inspect their coordinates.
              if (!candidate) continue;
              const candidateEntity = tileWorld.entityRegistry.get(candidate.tileId);
              const footprint = candidateEntity?.appearance?.collisionFootprint ||
                candidateEntity?.appearance?.footprint;
              const collisionOffset = candidateEntity?.appearance?.collisionOffset || { x: 0, y: 0 };
              const collisionX = candidate.x + (Number(collisionOffset.x) || 0);
              const collisionY = candidate.y + (Number(collisionOffset.y) || 0);
              if (footprint && struckX >= collisionX && struckX < collisionX + footprint.width &&
                  struckY >= collisionY && struckY < collisionY + footprint.height) {
                storedTile = { ...candidate, layerName };
              }
            }
          }
          if (storedTile) break;
        }
        if (!storedTile) {
          const groundCell = tileWorld.map.getTile(tileX, tileY, "ground");
          storedTile = groundCell ? { ...groundCell, layerName: "ground" } : null;
        }
        if (storedTile) {
          tileX = storedTile.x;
          tileY = storedTile.y;
        }
        const entityId = storedTile?.tileId || tileIdFor(tileX, tileY);
        resolvedEntityId = entityId;
        storedLayer = storedTile?.layerName || null;
        const entity = tileWorld.entityRegistry.get(entityId);
        const footprint = entity?.appearance?.collisionFootprint || entity?.appearance?.footprint;
        const collisionGrid = entity?.appearance?.collisionGrid;
        const collisionOffset = entity?.appearance?.collisionOffset || { x: 0, y: 0 };
        const collisionX = tileX + (Number(collisionOffset.x) || 0);
        const collisionY = tileY + (Number(collisionOffset.y) || 0);
        const isBlockedFootprintCell = footprint && Array.isArray(collisionGrid)
          ? collisionGrid[struckY - collisionY]?.[struckX - collisionX] === true
          : true;
        if (entity?.properties?.mineable && mineableIds.has(entityId) &&
            (!footprint || !Array.isArray(collisionGrid) || isBlockedFootprintCell)) {
          hitMineable = true;
          hitEntityId = entityId;
          maxHitPoints = durabilityState.getMaxHitPoints(tileX, tileY, entityId, entity);
          const currentHitPoints = durabilityState.getHitPoints(tileX, tileY, maxHitPoints);
          const requestedDamage = Math.max(0, Number(damagePerHit) || 1);
          damageDealt = Math.min(currentHitPoints, requestedDamage);
          remainingHitPoints = Math.max(0, currentHitPoints - damageDealt);
          if (remainingHitPoints < 1e-9) remainingHitPoints = 0;
          durabilityState.setHitPoints(tileX, tileY, remainingHitPoints);
          breaks = remainingHitPoints === 0;
          if (breaks) {
            if (storedTile?.layerName === "resources") {
              // Keep a non-rendering tombstone in the resource layer. The
              // terrain manager deterministically generates crystals, so a
              // plain removal would cause this same crystal to respawn on
              // the next visibility pass.
              tileWorld.map.setTile(tileX, tileY, "depleted-crystal", "resources");
            } else {
              tileWorld.map.setTile(tileX, tileY, "earth", "ground");
            }
            onObstacleChanged?.(tileX, tileY);
            invalidateGroundChunk?.(tileX, tileY);
            durabilityState.clearTile(tileX, tileY);
          }
        }
      }

      const postResourcesCell = tileWorld?.map?.getTile(tileX, tileY, "resources") || null;
      const postGroundCell = tileWorld?.map?.getTile(tileX, tileY, "ground") || null;
      onDiagnostic?.({
        stage: "strike-resolved",
        player: { x: player.x, y: player.y, tileX: Math.floor(player.x / tileSize), tileY: Math.floor(player.y / tileSize) },
        facingAngle: player.facingAngle,
        direction: { x: directionX, y: directionY },
        struckCell: { x: struckX, y: struckY },
        resolvedAnchor: { x: tileX, y: tileY },
        resolvedEntityId,
        storedLayer,
        hitMineable,
        hitEntityId,
        damagePerHit,
        damageDealt,
        maxHitPoints,
        remainingHitPoints,
        breaks,
        mapRevisionBefore,
        mapRevisionAfter: tileWorld?.map?.revision ?? null,
        postWrite: {
          resourcesTileId: postResourcesCell?.tileId ?? null,
          groundTileId: postGroundCell?.tileId ?? null,
          resourcesCell: postResourcesCell ? { x: postResourcesCell.x, y: postResourcesCell.y, tileId: postResourcesCell.tileId } : null,
          groundCell: postGroundCell ? { x: postGroundCell.x, y: postGroundCell.y, tileId: postGroundCell.tileId } : null
        }
      });
      if (hitMineable) {
        onObservation?.({
          resourceId: hitEntityId,
          tileX,
          tileY,
          hitPointsRemaining: remainingHitPoints,
          maxHitPoints,
          damageDealt,
          depleted: breaks
        });
      }

      effects.push({
        // Keep the visual impact on the exact cell the robot struck. For a
        // multi-tile crystal this is the lower collision cell, not the
        // entity's top-left artwork origin.
        x: struckX * tileSize + tileSize / 2,
        y: struckY * tileSize + tileSize / 2,
        tileX,
        tileY,
        angle: player.facingAngle,
        age: 0,
        breaks,
        applied: false,
        remainingHitPoints,
        maxHitPoints,
        damageDealt,
        onComplete: typeof onComplete === "function" ? onComplete : null,
        seed: (tileX * 73856093) ^ (tileY * 19349663)
      });
      // Effects own completion callbacks used by the mining controller.
      // Never evict an unfinished effect: its callback would be lost and the
      // controller could remain in the stopping state indefinitely.
      return hitMineable;
    }

    function strike(options) {
      const profiler = window.KnowcraftWorldProfiler;
      return profiler?.enabled
        ? profiler.measure("game.mining-strike", () => strikeInternal(options))
        : strikeInternal(options);
    }

    return Object.freeze({ strike });
  }

  window.KnowcraftTileWorld.MiningAction = Object.freeze({
    create: createMiningAction
  });
})();
