(() => {
  "use strict";

  function create() {
    function render(context, width, height, state) {
      if (!context) return;
      context.clearRect(0, 0, width, height);
      if (!state.tileWorld) {
        context.fillStyle = state.groundColor;
        context.fillRect(0, 0, width, height);
        return;
      }

      const { player, tileWorld } = state;
      const worldLeft = player.x - width / 2;
      const worldTop = player.y - height / 2;
      if (state.updateGroundLayer(width, height, worldLeft, worldTop)) {
        // Terrain buffer is composited into the same viewport canvas as
        // obstacles and the robot; each viewport retains its own ground state.
        state.groundLayerRenderer.draw(context, state.groundLayerState, worldLeft, worldTop);
      }
      const renderOptions = {
        width,
        height,
        worldX: worldLeft,
        worldY: worldTop,
        defaultTileId: "earth",
        variationProvider: tileWorld.variationProvider,
        sceneCacheRevision: state.obstacleSceneRevision
      };

      // Preserve the established draw order: ground effects, obstacle back
      // layer, explorer, obstacle foreground, upper scan and mining effects.
      state.worldEffectsRenderer.drawTrail(context, width, height, player, state.trailParticles);
      state.worldEffectsRenderer.drawScan(
        context, width, height, player, state.scanRipples, state.scanLifetime, false
      );

      const obstacleRenderResult = state.obstacleLayerRenderer.render({
        renderer: tileWorld.renderer,
        map: tileWorld.map,
        registry: tileWorld.registry,
        backContext: state.obstacleBackContext,
        frontContext: state.obstacleFrontContext,
        width,
        height,
        renderOptions,
        splitY: player.y
      });
      state.onObstacleRenderStats(obstacleRenderResult?.stats || null);
      state.obstacleLayerRenderer.drawBack(context, state.obstacleBackCanvas, width, height);

      if (state.explorerImage?.complete && state.explorerImage.naturalWidth > 0) {
        const size = state.tileSize;
        const centerX = width / 2;
        const centerY = height / 2;
        context.save();
        const walking = (state.pressedKeys.size > 0 || state.settling) && state.isActive();
        const bob = walking ? Math.sin(state.movementPhase * 2) * 1.15 : 0;
        const gait = walking ? Math.sin(state.movementPhase) * 0.045 : 0;
        const stretch = walking ? 1 + Math.sin(state.movementPhase * 2) * 0.025 : 1;
        context.translate(centerX, centerY + bob);
        context.rotate(player.facingAngle + gait);
        context.scale(stretch, 1 / stretch);
        context.drawImage(state.explorerImage, -size / 2, -size / 2, size, size);
        context.restore();
      }

      state.obstacleLayerRenderer.drawFront(context, state.obstacleFrontCanvas, width, height);
      state.worldEffectsRenderer.drawScan(
        context, width, height, player, state.scanRipples, state.scanLifetime, true
      );
      state.drawMiningEffects(width, height);
      state.drawDurabilityBars(width, height);
      state.worldEffectsRenderer.drawFlashlight(context, width, height);

      if (state.scanHeld && state.scanTarget && !state.inspectedEntity) {
        const progress = Math.min(1, state.scanProgress / state.scanDuration);
        const centerX = width / 2;
        const centerY = 64;
        context.save();
        context.fillStyle = "rgba(15, 20, 24, 0.9)";
        context.beginPath();
        context.arc(centerX, centerY, 29, 0, Math.PI * 2);
        context.fill();
        context.lineWidth = 4;
        context.strokeStyle = "rgba(140, 239, 255, 0.22)";
        context.beginPath();
        context.arc(centerX, centerY, 21, 0, Math.PI * 2);
        context.stroke();
        context.strokeStyle = "#8cefff";
        context.lineCap = "round";
        context.beginPath();
        context.arc(centerX, centerY, 21, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
        context.stroke();
        context.fillStyle = "#e8f7fa";
        context.font = "600 10px system-ui, sans-serif";
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText("SCAN", centerX, centerY);
        context.fillStyle = "#c6d5da";
        context.font = "11px system-ui, sans-serif";
        context.fillText("Сканирование породы...", centerX, centerY + 43);
        context.restore();
      }

      const inspectedEntity = state.inspectedEntity;
      if (inspectedEntity) {
        const panelWidth = Math.min(width - 32, 320);
        const panelX = (width - panelWidth) / 2;
        const panelY = 18;
        context.save();
        context.fillStyle = "rgba(15, 20, 24, 0.88)";
        context.beginPath();
        context.roundRect(panelX, panelY, panelWidth, 90, 10);
        context.fill();
        context.strokeStyle = "rgba(140, 239, 255, 0.55)";
        context.lineWidth = 1;
        context.stroke();
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillStyle = "#8cefff";
        context.font = "600 13px system-ui, sans-serif";
        context.fillText(`Перед тобой: ${inspectedEntity.name}`, width / 2, panelY + 15, panelWidth - 24);
        context.fillStyle = "#e8f7fa";
        context.font = "12px system-ui, sans-serif";
        context.fillText(`Клетка: X: ${inspectedEntity.tileX} · Y: ${inspectedEntity.tileY}`, width / 2, panelY + 34, panelWidth - 24);
        context.fillStyle = inspectedEntity.maxHitPoints
          ? (inspectedEntity.currentHitPoints <= 1 ? "#ff987f" : "#ffd15a")
          : "#c6d5da";
        context.font = "600 12px system-ui, sans-serif";
        const durabilityText = inspectedEntity.maxHitPoints
          ? `Прочность: ${inspectedEntity.currentHitPoints}/${inspectedEntity.maxHitPoints}`
          : "Прочность: не ограничена";
        context.fillText(durabilityText, width / 2, panelY + 53, panelWidth - 24);
        context.fillStyle = "#c6d5da";
        context.font = "11px system-ui, sans-serif";
        context.fillText(inspectedEntity.description, width / 2, panelY + 73, panelWidth - 24);
        context.restore();
      }
    }

    return Object.freeze({ render });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldSceneRenderer = Object.freeze({ create });
})();
