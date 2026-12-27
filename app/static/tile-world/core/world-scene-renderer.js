(() => {
  "use strict";

  function create() {
    let shadowMaskCanvas = null;
    let playerShadowCanvas = null;
    const renderQueueApi = window.KnowcraftTileWorld?.RenderCommandQueue;
    const depthResolverApi = window.KnowcraftTileWorld?.DepthResolver;
    if (!renderQueueApi || !depthResolverApi) {
      throw new Error("Depth resolver and render command queue must load before the world scene renderer");
    }
    const profiler = window.KnowcraftWorldProfiler;
    const renderQueue = renderQueueApi.create({ depthResolver: depthResolverApi.create(), profiler });

    function ensureCanvas(canvas, width, height) {
      const pixelWidth = Math.max(1, Math.ceil(width));
      const pixelHeight = Math.max(1, Math.ceil(height));
      if (!canvas) {
        canvas = typeof OffscreenCanvas !== "undefined"
          ? new OffscreenCanvas(pixelWidth, pixelHeight)
          : document.createElement("canvas");
      }
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      return canvas;
    }

    function render(context, width, height, state) {
      if (!context) return;
      const profiler = window.KnowcraftWorldProfiler;
      context.clearRect(0, 0, width, height);
      if (!state.tileWorld) {
        context.fillStyle = state.groundColor;
        context.fillRect(0, 0, width, height);
        return;
      }

      // Experimental 2x world presentation: keep simulation/map coordinates
      // at 32px per tile, but render a half-sized world viewport and scale it
      // to the canvas. This reduces visible tile/rock work without changing
      // movement, collision, mining or map data.
      const WORLD_RENDER_SCALE = 2;
      const viewWidth = width / WORLD_RENDER_SCALE;
      const viewHeight = height / WORLD_RENDER_SCALE;
      const { player, tileWorld } = state;
      context.save();
      context.scale(WORLD_RENDER_SCALE, WORLD_RENDER_SCALE);

      const worldLeft = player.x - viewWidth / 2;
      const worldTop = player.y - viewHeight / 2;
      const updateGround = () => {
        if (state.updateGroundLayer(viewWidth, viewHeight, worldLeft, worldTop)) {
          state.groundLayerRenderer.draw(context, state.groundLayerState, worldLeft, worldTop, viewWidth, viewHeight);
        }
      };
      if (profiler?.enabled) profiler.measure("render.ground-layer", updateGround);
      else updateGround();
      shadowMaskCanvas = ensureCanvas(shadowMaskCanvas, viewWidth, viewHeight);
      const shadowMaskContext = shadowMaskCanvas.getContext("2d");
      shadowMaskContext.clearRect(0, 0, shadowMaskCanvas.width, shadowMaskCanvas.height);

      const renderOptions = {
        width: viewWidth,
        height: viewHeight,
        worldX: worldLeft,
        worldY: worldTop,
        defaultTileId: "earth",
        variationProvider: tileWorld.variationProvider,
        sceneCacheRevision: state.obstacleSceneRevision
      };

      state.worldEffectsRenderer.drawScan(
        context, viewWidth, viewHeight, player, state.scanRipples, state.scanLifetime, false
      );

      const obstacleCommands = [];
      const renderObstacles = () => state.obstacleLayerRenderer.render({
        renderer: tileWorld.renderer,
        map: tileWorld.map,
        registry: tileWorld.registry,
        context,
        width: viewWidth,
        height: viewHeight,
        renderOptions,
        shadowMaskContext,
        commandSink: command => obstacleCommands.push(command)
      });
      const obstacleRenderResult = profiler?.enabled
        ? profiler.measure("render.obstacle-layer", renderObstacles)
        : renderObstacles();
      state.onObstacleRenderStats(obstacleRenderResult?.stats || null);
      if (state.spawnEffect) {
        const progress = Math.max(0, Math.min(1, state.spawnEffect.age / 0.95));
        const fade = 1 - progress;
        const spread = 5 + progress * 28;
        const puffCount = 12;
        context.save();
        context.globalCompositeOperation = "source-over";
        for (let i = 0; i < puffCount; i += 1) {
          const side = i % 2 === 0 ? -1 : 1;
          const lane = Math.floor(i / 2);
          const stagger = lane / 5;
          const localProgress = Math.max(0, Math.min(1, progress - stagger * 0.12));
          const x = viewWidth / 2 + side * (spread * (0.22 + lane * 0.16));
          const y = viewHeight / 2 + 5 - localProgress * (4 + (lane % 3) * 2);
          const radiusX = 3.5 + localProgress * (4 + lane % 3);
          const radiusY = 2.8 + localProgress * 3.2;
          context.globalAlpha = fade * (0.28 + (lane % 3) * 0.035);
          context.fillStyle = lane % 2 === 0 ? "#dce5e8" : "#aebdc4";
          context.beginPath();
          context.ellipse(x, y, radiusX, radiusY, side * 0.12, 0, Math.PI * 2);
          context.fill();
        }
        context.restore();
      }

      const registeredCharacters = Array.isArray(state.characters) && state.characters.length
        ? state.characters
        : [{
            id: "player",
            role: "player",
            character: player,
            depthOffset: (Number(state.tileSize) || 32) / 2,
            visual: {
              image: state.explorerImage,
              spritePath: state.playerSpritePath,
              spriteSize: state.playerSpriteSize,
              movementPhase: state.movementPhase,
              pressedKeys: state.pressedKeys,
              settling: state.settling,
              spawnEffect: state.spawnEffect,
              active: state.isActive?.() !== false
            }
          }];
      const orderedCharacters = state.depthResolver?.sort
        ? state.depthResolver.sort(registeredCharacters)
        : registeredCharacters.slice().sort((a, b) =>
            (Number(a.character?.y) + (Number(a.depthOffset) || 0)) -
            (Number(b.character?.y) + (Number(b.depthOffset) || 0)) ||
            String(a.id).localeCompare(String(b.id))
          );

      const queueEnqueueStartedAt = profiler?.enabled ? performance.now() : 0;
      renderQueue.clear();
      // Keep the trail in the same painter sequence: it follows the world
      // surface at the player's feet, but remains underneath the robot sprite.
      renderQueue.push({
        id: "character-trail:player",
        profileName: "render.command.trail",
        depth: player.y + (Number(state.tileSize) || 32) / 2 - 0.1,
        renderOrder: -5,
        draw: target => {
          if (profiler?.enabled) profiler.measure("render.trails", () =>
            state.worldEffectsRenderer.drawTrail(target, viewWidth, viewHeight, player, state.trailParticles));
          else state.worldEffectsRenderer.drawTrail(target, viewWidth, viewHeight, player, state.trailParticles);
        }
      });
      for (const command of obstacleCommands) renderQueue.push(command);
      const buildingCommands = tileWorld.buildings?.getRenderCommands?.({
        worldX: worldLeft, worldY: worldTop, width: viewWidth, height: viewHeight
      }) || [];
      for (const command of buildingCommands) renderQueue.push(command);

      for (const record of orderedCharacters) {
        const actor = record.character;
        const visual = record.visual || {};
        const image = visual.image || (record.role === "player" ? state.explorerImage : null);
        if (!actor || !image?.complete || image.naturalWidth <= 0) continue;

        const size = Number(visual.spriteSize) || state.tileSize;
        const centerX = actor.x - worldLeft;
        const centerY = actor.y - worldTop;
        const active = visual.active !== false;
        const walking = Boolean(visual.pressedKeys?.size || visual.settling) && active;
        const movementPhase = Number(visual.movementPhase) || 0;
        const bob = walking ? Math.sin(movementPhase * 2) * 1.15 : 0;
        const gait = walking ? Math.sin(movementPhase) * 0.045 : 0;
        const stretch = walking ? 1 + Math.sin(movementPhase * 2) * 0.025 : 1;
        const spawnEffect = visual.spawnEffect || null;
        const spritePath = visual.spritePath || "";
        const drawSprite = (target, originX = 0, originY = 0) => {
          target.save();
          target.translate(centerX - originX, centerY + bob - originY);
          const spawnProgress = spawnEffect
            ? Math.max(0, Math.min(1, spawnEffect.age / 0.34))
            : 1;
          const spawnScale = spawnEffect ? 0.72 + spawnProgress * 0.28 : 1;
          target.globalAlpha *= spawnEffect ? spawnProgress : 1;
          target.scale(stretch * spawnScale, (1 / stretch) * spawnScale);

          if (spritePath === "/static/worlds/2d/characters/robot/robots.png") {
            // Atlas cells: down, up, up-right, right, down-right; cell six is unused.
            const angle = Math.atan2(Math.sin(actor.facingAngle || 0), Math.cos(actor.facingAngle || 0));
            const absAngle = Math.abs(angle);
            let cell = 0;
            let mirror = false;
            if (absAngle > Math.PI * 7 / 8) {
              cell = 1;
            } else if (absAngle > Math.PI * 5 / 8) {
              cell = 2;
              mirror = angle > 0;
            } else if (absAngle > Math.PI * 3 / 8) {
              cell = 3;
              mirror = angle > 0;
            } else if (absAngle > Math.PI / 8) {
              cell = 4;
              mirror = angle > 0;
            }

            const columns = 3;
            const cellWidth = image.naturalWidth / columns;
            const cellHeight = image.naturalHeight / 2;
            const sourceX = (cell % columns) * cellWidth;
            const sourceY = Math.floor(cell / columns) * cellHeight;
            const drawHeight = size * Math.min(cellHeight / cellWidth, 1);
            if (mirror) target.scale(-1, 1);
            target.drawImage(
              image,
              sourceX, sourceY, cellWidth, cellHeight,
              -size / 2, -drawHeight / 2, size, drawHeight
            );
          } else {
            target.rotate((Number(actor.facingAngle) || 0) + gait);
            target.drawImage(image, -size / 2, -size / 2, size, size);
          }
          target.restore();
        };

        renderQueue.push({
          id: "character:" + record.id,
          profileName: "render.command.character",
          profileDetails: { role: record.role || "unknown" },
          depth: state.depthResolver?.getDepth
            ? state.depthResolver.getDepth(record)
            : actor.y + (Number(record.depthOffset) || 0),
          renderOrder: record.renderOrder,
          draw: targetContext => {
            drawSprite(targetContext);

            if (visual.castShadow !== false) {
              const shadowStartedAt = profiler?.enabled ? performance.now() : 0;
              // Composite only the sprite's rotated bounds, not the entire viewport.
              const shadowHalfSize = Math.ceil(size * 0.75 + 2);
              const shadowSize = shadowHalfSize * 2;
              const shadowLeft = centerX - shadowHalfSize;
              const shadowTop = centerY + bob - shadowHalfSize;
              playerShadowCanvas = ensureCanvas(playerShadowCanvas, shadowSize, shadowSize);
              const overlayContext = playerShadowCanvas.getContext("2d");
              overlayContext.clearRect(0, 0, shadowSize, shadowSize);
              drawSprite(overlayContext, shadowLeft, shadowTop);
              overlayContext.globalCompositeOperation = "destination-in";
              overlayContext.drawImage(shadowMaskCanvas,
                shadowLeft, shadowTop, shadowSize, shadowSize,
                0, 0, shadowSize, shadowSize);
              overlayContext.globalCompositeOperation = "source-atop";
              overlayContext.fillStyle = "rgba(12, 16, 22, 0.42)";
              overlayContext.fillRect(0, 0, shadowSize, shadowSize);
              overlayContext.globalCompositeOperation = "source-over";
              targetContext.drawImage(playerShadowCanvas, shadowLeft, shadowTop);
              if (profiler?.enabled) profiler.record("render.character-shadow-composite",
                performance.now() - shadowStartedAt, { pixels: shadowSize * shadowSize });
            }
          }
        });
      }
      if (profiler?.enabled) profiler.record("render.scene-queue-enqueue",
        performance.now() - queueEnqueueStartedAt, {
          obstacleCommands: obstacleCommands.length,
          buildingCommands: buildingCommands.length,
          characters: orderedCharacters.length,
          totalCommands: renderQueue.size
        });
      if (profiler?.enabled) profiler.measure("render.scene-queue-flush", () => renderQueue.flush(context));
      else renderQueue.flush(context);
      state.worldEffectsRenderer.drawScan(
        context, viewWidth, viewHeight, player, state.scanRipples, state.scanLifetime, true
      );
      if (profiler?.enabled) profiler.measure("render.mining-effects-and-bars", () => {
        state.drawMiningEffects(viewWidth, viewHeight);
        state.drawDurabilityBars(viewWidth, viewHeight);
      });
      else {
        state.drawMiningEffects(viewWidth, viewHeight);
        state.drawDurabilityBars(viewWidth, viewHeight);
      }
      state.worldEffectsRenderer.drawFlashlight(context, viewWidth, viewHeight);
      // Restore every world canvas before drawing screen-space scan UI.
      // This keeps the progress ring and completed scan panel centered and
      // sized in CSS pixels, independent of WORLD_RENDER_SCALE.
      context.restore();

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
        const displayedCurrentHitPoints = Math.ceil(inspectedEntity.currentHitPoints);
        const displayedMaxHitPoints = Math.ceil(inspectedEntity.maxHitPoints);
        context.fillStyle = inspectedEntity.maxHitPoints
          ? (displayedCurrentHitPoints <= 1 ? "#ff987f" : "#ffd15a")
          : "#c6d5da";
        context.font = "600 12px system-ui, sans-serif";
        const durabilityText = inspectedEntity.maxHitPoints
          ? `Прочность: ${displayedCurrentHitPoints}/${displayedMaxHitPoints}`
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
