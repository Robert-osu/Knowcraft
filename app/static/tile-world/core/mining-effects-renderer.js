(() => {
  "use strict";

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};

  function createMiningEffectsRenderer(options = {}) {
    const tileSize = Number(options.tileSize) || 32;
    const effectLifetime = Number(options.effectLifetime) || 0.72;

    function drawMiningEffects(context, effects, player, width, height) {
      if (!context || !effects?.length) return;
      const worldLeft = player.x - width / 2;
      const worldTop = player.y - height / 2;
      context.save();
      context.lineCap = "round";
      context.lineJoin = "round";

      for (const effect of effects) {
        const progress = Math.min(effect.age / 0.34, 1);
        const fade = Math.max(0, 1 - effect.age / effectLifetime);
        const cx = effect.x - worldLeft;
        const cy = effect.y - worldTop;
        const reach = tileSize * (0.3 + progress * 0.42);

        context.save();
        context.translate(cx, cy);
        context.rotate(effect.angle);

        for (let bolt = 0; bolt < 3; bolt += 1) {
          const side = bolt - 1;
          const startX = side * 7;
          const endX = side * 5 + Math.sin(effect.age * 42 + bolt * 2) * 4;
          const startY = -reach * 0.75;
          const endY = reach * 0.7;
          context.beginPath();
          context.moveTo(startX, startY);
          for (let step = 1; step < 6; step += 1) {
            const t = step / 6;
            const jitter = Math.sin(effect.age * 55 + bolt * 9 + step * 13) * (5 + progress * 3);
            context.lineTo(startX + (endX - startX) * t + jitter, startY + (endY - startY) * t);
          }
          context.lineTo(endX, endY);
          context.globalAlpha = fade * (0.72 + 0.28 * Math.sin(effect.age * 38 + bolt));
          context.strokeStyle = "#ffbd32";
          context.shadowColor = "#ff9d16";
          context.shadowBlur = 13;
          context.lineWidth = 3.2;
          context.stroke();
          context.shadowBlur = 0;
          context.strokeStyle = "#fff4b0";
          context.lineWidth = 1.05;
          context.stroke();
        }

        const burst = Math.min(effect.age / 0.12, 1);
        context.globalAlpha = fade;
        context.fillStyle = "#fff2a0";
        context.shadowColor = "#ffb51f";
        context.shadowBlur = 16;
        context.beginPath();
        context.arc(0, 0, 3 + Math.sin(effect.age * 45) * 1.5, 0, Math.PI * 2);
        context.fill();
        context.shadowBlur = 0;

        for (let shard = 0; shard < 9; shard += 1) {
          const shardAngle = (Math.PI * 2 * shard) / 9 + (effect.seed % 17) * 0.04;
          const distance = 5 + burst * 18 + (shard % 3) * 3;
          const sx = Math.cos(shardAngle) * distance;
          const sy = Math.sin(shardAngle) * distance;
          context.beginPath();
          context.moveTo(sx, sy);
          context.lineTo(sx - Math.cos(shardAngle) * 3, sy - Math.sin(shardAngle) * 3);
          context.strokeStyle = "#ffd34e";
          context.lineWidth = 1.8;
          context.globalAlpha = fade * (0.9 - burst * 0.25);
          context.stroke();
        }
        context.restore();
      }
      context.restore();
    }

    function drawDurabilityBars(context, state, player, tileWorld, tileIdFor, width, height, effects = []) {
      if (!context || !state?.size || !tileWorld?.map || !tileWorld?.entityRegistry) return;
      const worldLeft = player.x - width / 2;
      const worldTop = player.y - height / 2;
      context.save();
      context.font = "600 9px system-ui, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";

      const minTileX = Math.floor((worldLeft - 24) / tileSize);
      const minTileY = Math.floor((worldTop - 32) / tileSize);
      const maxTileX = Math.ceil((worldLeft + width + 24) / tileSize);
      const maxTileY = Math.ceil((worldTop + height + 24) / tileSize);
      state.forEachInBounds(minTileX, minTileY, maxTileX, maxTileY,
        (tileX, tileY, hitPoints) => {
          if (hitPoints <= 0) return;
          const storedTile = tileWorld.map.getTile(tileX, tileY, "resources") ||
            tileWorld.map.getTile(tileX, tileY, "ground");
          const entityId = storedTile?.tileId || tileIdFor(tileX, tileY);
          const entity = tileWorld.entityRegistry.get(entityId);
          const footprint = entity?.appearance?.footprint;
          const footprintWidth = Math.max(1, Number(footprint?.width) || 1);
          const centerX = (tileX + footprintWidth / 2) * tileSize - worldLeft;
          const centerY = tileY * tileSize + tileSize / 2 - worldTop;
          const maxHitPoints = state.getMaxHitPoints(tileX, tileY, entityId, entity);
          const barWidth = footprintWidth > 1 ? 40 : 24;
          const barX = centerX - barWidth / 2;
          const barY = centerY - 23;

          context.fillStyle = "rgba(12, 16, 20, 0.82)";
          context.fillRect(barX - 1, barY - 1, barWidth + 2, 5);
          context.fillStyle = hitPoints <= 1 ? "#ff765e" : "#ffd15a";
          context.fillRect(barX, barY, barWidth * hitPoints / maxHitPoints, 3);
        });

      for (const effect of effects) {
        if (!(effect.damageDealt > 0)) continue;
        const fade = Math.max(0, 1 - effect.age / effectLifetime);
        if (fade <= 0) continue;
        const storedTile = tileWorld.map.getTile(effect.tileX, effect.tileY, "resources") ||
          tileWorld.map.getTile(effect.tileX, effect.tileY, "ground");
        const entityId = storedTile?.tileId || tileIdFor(effect.tileX, effect.tileY);
        const entity = tileWorld.entityRegistry.get(entityId);
        const footprintWidth = Math.max(1, Number(entity?.appearance?.footprint?.width) || 1);
        const centerX = (effect.tileX + footprintWidth / 2) * tileSize - worldLeft;
        const centerY = effect.tileY * tileSize + tileSize / 2 - worldTop;
        const barWidth = footprintWidth > 1 ? 40 : 24;
        const barY = centerY - 23 + 1.5;
        const damageText = Number(effect.damageDealt.toFixed(2)).toString();
        context.save();
        context.globalAlpha = fade;
        context.font = "700 8px system-ui, sans-serif";
        context.textAlign = "left";
        context.textBaseline = "middle";
        context.lineWidth = 2.5;
        context.strokeStyle = "rgba(5, 12, 20, 0.95)";
        const damageX = centerX + barWidth / 2 + 6;
        context.strokeText(damageText, damageX, barY);
        context.fillStyle = "#8cefff";
        context.fillText(damageText, damageX, barY);
        context.restore();
      }
      context.restore();
    }

    return Object.freeze({ drawMiningEffects, drawDurabilityBars });
  }

  window.KnowcraftTileWorld.MiningEffectsRenderer = Object.freeze({
    create: createMiningEffectsRenderer
  });
})();
