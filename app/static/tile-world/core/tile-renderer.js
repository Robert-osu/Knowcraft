((root, factory) => {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileRenderer = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";
  function createRenderer(options) {
    const config = options || {};
    const background = config.background || "#78945f";
    const imageSmoothing = config.imageSmoothing !== false;
    const groundTextures = Array.isArray(config.groundTextures)
      ? config.groundTextures.filter(texture => texture && (texture.naturalWidth || texture.width))
      : [];
    const lighting = root?.KnowcraftTileWorld?.Lighting;
    if (!lighting) throw new Error("Lighting config must load before tile renderer");
    const silhouetteCache = new WeakMap();
    const preparedSceneCaches = new WeakMap();
    const bitmapCacheApi = root?.KnowcraftTileWorld?.BitmapCache;
    if (!bitmapCacheApi) throw new Error("Bitmap cache module must load before tile renderer");
    const bitmapCache = bitmapCacheApi.create({ pixelBudget: 12000000 });
    const rockSurfaceApi = root?.KnowcraftTileWorld?.RockSurfaceRenderer;
    if (!rockSurfaceApi) throw new Error("Rock surface renderer module must load before tile renderer");
    const rockSurfaceRenderer = rockSurfaceApi.createRenderer();
    const shadowRendererApi = root?.KnowcraftTileWorld?.ShadowRenderer;
    if (!shadowRendererApi) throw new Error("Shadow renderer module must load before tile renderer");
    const shadowRenderer = shadowRendererApi.createRenderer({ bitmapCache });
    const drawableRendererApi = root?.KnowcraftTileWorld?.DrawableRenderer;
    if (!drawableRendererApi) throw new Error("Drawable renderer module must load before tile renderer");
    const drawableRenderer = drawableRendererApi.createRenderer({
      bitmapCache,
      imageSmoothing,
      drawProp,
      drawRockSideFaces: (...args) => rockSurfaceRenderer.drawRockSideFaces(...args),
      drawRockTop: (...args) => rockSurfaceRenderer.drawRockTop(...args)
    });
    const scenePreparerApi = root?.KnowcraftTileWorld?.TileScenePreparer;
    if (!scenePreparerApi) throw new Error("Tile scene preparer module must load before tile renderer");
    const scenePreparer = scenePreparerApi.createScenePreparer();

    function getSilhouette(texture, source) {
      if (!texture || typeof texture !== "object") return null;
      let entries = silhouetteCache.get(texture);
      if (!entries) {
        entries = new Map();
        silhouetteCache.set(texture, entries);
      }
      const key = [source.x, source.y, source.width, source.height].join(":");
      if (entries.has(key)) return entries.get(key);
      const canvas = typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(source.width, source.height)
        : (typeof document !== "undefined" ? document.createElement("canvas") : null);
      if (!canvas) return null;
      canvas.width = source.width;
      canvas.height = source.height;
      const silhouetteContext = canvas.getContext("2d");
      if (!silhouetteContext) return null;
      silhouetteContext.drawImage(texture, source.x, source.y, source.width, source.height,
        0, 0, source.width, source.height);
      silhouetteContext.globalCompositeOperation = "source-in";
      silhouetteContext.fillStyle = "#171a20";
      silhouetteContext.fillRect(0, 0, source.width, source.height);
      entries.set(key, canvas);
      return canvas;
    }

    function drawTile(context, definition, screenX, screenY, tileWidth, tileHeight, transform) {
      const variation = transform || {};
      const isGround = definition.id === "earth" && groundTextures.length > 0;
      const texture = isGround
        ? groundTextures[((variation.groundVariant || 0) % groundTextures.length + groundTextures.length) % groundTextures.length]
        : definition.texture;
      const source = isGround
        ? { x: 0, y: 0, width: texture.naturalWidth || texture.width, height: texture.naturalHeight || texture.height }
        : (definition.getSourceRect
          ? definition.getSourceRect()
          : { x: definition.sourceX || 0, y: definition.sourceY || 0, width: definition.width, height: definition.height });
      const turns = Number.isInteger(variation.quarterTurns) ? variation.quarterTurns % 4 : 0;
      context.save();
      context.translate(screenX + tileWidth / 2, screenY + tileHeight / 2);
      if (turns) context.rotate(turns * Math.PI / 2);
      context.scale(variation.flipX ? -1 : 1, 1);
      const repeat = Number.isInteger(definition.repeat) ? Math.max(1, Math.min(4, definition.repeat)) : 1;
      const patchWidth = tileWidth / repeat;
      const patchHeight = tileHeight / repeat;
      for (let row = 0; row < repeat; row += 1) {
        for (let column = 0; column < repeat; column += 1) {
          context.drawImage(texture, source.x, source.y, source.width, source.height,
            -tileWidth / 2 + column * patchWidth,
            -tileHeight / 2 + row * patchHeight,
            patchWidth, patchHeight);
        }
      }
      context.restore();
    }

    function drawProp(context, definition, screenX, screenY, tileWidth, tileHeight, shadowMaskContext = null, tileX = 0, tileY = 0, shadowOnly = false, drawShadow = true) {
      const appearance = definition.appearance || {};
      const baseSource = definition.getSourceRect
        ? definition.getSourceRect()
        : { x: definition.sourceX || 0, y: definition.sourceY || 0,
            width: definition.width, height: definition.height };
      const spriteSheet = appearance.spriteSheet;
      let source = baseSource;
      if (spriteSheet && Number.isInteger(spriteSheet.columns) && Number.isInteger(spriteSheet.rows)) {
        let hash = Math.imul(tileX | 0, 73856093) ^ Math.imul(tileY | 0, 19349663);
        hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
        const frame = (hash >>> 0) % (spriteSheet.columns * spriteSheet.rows);
        const cellWidth = (definition.texture.naturalWidth || definition.texture.width) / spriteSheet.columns;
        const cellHeight = (definition.texture.naturalHeight || definition.texture.height) / spriteSheet.rows;
        source = {
          x: (frame % spriteSheet.columns) * cellWidth,
          y: Math.floor(frame / spriteSheet.columns) * cellHeight,
          width: cellWidth,
          height: cellHeight
        };
      }
      const scaleX = tileWidth / 32;
      const scaleY = tileHeight / 32;
      const footprint = appearance.footprint || { width: 1, height: 1 };
      const width = (Number.isFinite(appearance.width) ? appearance.width : 48) * scaleX;
      const height = (Number.isFinite(appearance.height) ? appearance.height : 48) * scaleY;
      const offsetX = (Number.isFinite(appearance.offsetX) ? appearance.offsetX : 0) * scaleX;
      const offsetY = (Number.isFinite(appearance.offsetY) ? appearance.offsetY : -10) * scaleY;
      const centerX = screenX + tileWidth * footprint.width / 2 + offsetX;
      const baseY = screenY + tileHeight * footprint.height + offsetY;

      context.save();
      const shadow = drawShadow ? getSilhouette(definition.texture, source) : null;
      if (shadow) {
        const direction = lighting.getShadowDirection();
        const shadowX = centerX - width / 2 + direction.x * width * 0.30;
        // Crystal shadows are intentionally cast horizontally to the left.
        // Do not inherit the sun's vertical component for this prop type.
        const isCrystal = /crystal/i.test(String(definition.id || ""));
        const shadowDirectionY = isCrystal ? 0 : direction.y;
        const shadowWidth = width * 1.02;
        const shadowHeight = height * 0.72;
        // Keep crystal shadow on the ground plane: its lower edge meets the
        // prop base instead of floating above it. Other props retain old anchor.
        const shadowY = isCrystal
          ? baseY - shadowHeight
          : baseY - height * 0.96 + shadowDirectionY * height * 0.30;
        // Layered crisp silhouettes create a directional shadow, not an oval.
        const shadowTargets = shadowMaskContext && shadowMaskContext !== context
          ? [context, shadowMaskContext] : [context];
        for (let step = 4; step >= 1; step -= 1) {
          for (const target of shadowTargets) {
            target.globalAlpha = 0.045 + (5 - step) * 0.018;
            target.drawImage(shadow,
              shadowX + direction.x * step * width * 0.105,
              shadowY + shadowDirectionY * step * height * 0.105,
              shadowWidth, shadowHeight);
          }
        }
        for (const target of shadowTargets) target.globalAlpha = 1;
      }
      if (shadowOnly) {
        context.restore();
        return;
      }
      context.imageSmoothingEnabled = true;
      context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
        centerX - width / 2, baseY - height, width, height);
      context.restore();
    }

    function render(context, map, registry, viewport) {
      if (!context || !map || !registry) throw new TypeError("Canvas context, tile map and registry are required");
      const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
      const profileStartedAt = clock();
      const profiler = window.KnowcraftWorldProfiler;
      const view = viewport || {};
      const zoom = Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1;
      const tileWidth = map.tileWidth * zoom;
      const tileHeight = map.tileHeight * zoom;
      const width = Math.max(0, Number(view.width) || 0);
      const height = Math.max(0, Number(view.height) || 0);
      const worldX = Number(view.worldX) || 0;
      const worldY = Number(view.worldY) || 0;
      const offsetX = Number(view.offsetX) || 0;
      const offsetY = Number(view.offsetY) || 0;
      const variationProvider = view.variationProvider || null;

      function transformFor(x, y) {
        return variationProvider && typeof variationProvider.getTransform === "function"
          ? variationProvider.getTransform(x, y, map.tileWidth, map.tileHeight)
          : null;
      }

      const commandSink = typeof view.commandSink === "function" ? view.commandSink : null;
      const depthSplit = !commandSink && view.depthSplit && view.depthSplit.frontContext
        ? view.depthSplit
        : null;
      const frontContext = depthSplit ? depthSplit.frontContext : context;
      const shadowMaskContext = view.shadowMaskContext || depthSplit?.shadowMaskContext || null;
      context.save();
      if (frontContext !== context) frontContext.save();
      if (view.clearBackground !== false) {
        context.fillStyle = view.background || background;
        context.fillRect(0, 0, width, height);
      }
      context.imageSmoothingEnabled = imageSmoothing;
      if (imageSmoothing && "imageSmoothingQuality" in context) context.imageSmoothingQuality = "high";
      if (frontContext !== context) {
        frontContext.imageSmoothingEnabled = imageSmoothing;
        if (imageSmoothing && "imageSmoothingQuality" in frontContext) frontContext.imageSmoothingQuality = "high";
      }
      const startX = map.width === null ? Math.floor(worldX / map.tileWidth) : Math.max(0, Math.floor(worldX / map.tileWidth));
      const startY = map.height === null ? Math.floor(worldY / map.tileHeight) : Math.max(0, Math.floor(worldY / map.tileHeight));
      const endX = map.width === null ? Math.ceil((worldX + width / zoom) / map.tileWidth)
        : Math.min(map.width, Math.ceil((worldX + width / zoom) / map.tileWidth));
      const endY = map.height === null ? Math.ceil((worldY + height / zoom) / map.tileHeight)
        : Math.min(map.height, Math.ceil((worldY + height / zoom) / map.tileHeight));
      const layerNames = map.getLayers();
      const defaultTileId = view.defaultTileId || null;
      const defaultTile = defaultTileId ? registry.get(defaultTileId) : null;
      const sceneCacheEnabled = typeof view.sceneCacheKey === "string" && view.sceneCacheKey.length > 0;
      // Keep a modest world-space margin around the viewport. A 32-tile
      // margin made each combined obstacle bitmap enormous, often exceeding
      // the 4M-pixel cache limit and forcing every obstacle to redraw each frame.
      // Align to 16-tile regions so nearby camera movement still reuses scenes.
      const sceneCachePadding = 8;
      const sceneCacheRegionSize = 16;
      const cacheStartX = sceneCacheEnabled
        ? Math.floor((startX - sceneCachePadding) / sceneCacheRegionSize) * sceneCacheRegionSize
        : startX;
      const cacheStartY = sceneCacheEnabled
        ? Math.floor((startY - sceneCachePadding) / sceneCacheRegionSize) * sceneCacheRegionSize
        : startY;
      const cacheEndX = sceneCacheEnabled
        ? Math.ceil((endX + sceneCachePadding) / sceneCacheRegionSize) * sceneCacheRegionSize
        : endX;
      const cacheEndY = sceneCacheEnabled
        ? Math.ceil((endY + sceneCachePadding) / sceneCacheRegionSize) * sceneCacheRegionSize
        : endY;
      const cacheKey = [
        view.sceneCacheKey || "uncached",
        Number.isFinite(Number(view.sceneCacheRevision))
          ? Number(view.sceneCacheRevision)
          : (Number(map.revision) || 0),
        cacheStartX, cacheStartY, cacheEndX, cacheEndY,
        zoom
      ].join(":");
      let mapSceneCaches = sceneCacheEnabled ? preparedSceneCaches.get(map) : null;
      if (sceneCacheEnabled && !mapSceneCaches) {
        mapSceneCaches = new Map();
        preparedSceneCaches.set(map, mapSceneCaches);
      }
      let scene = sceneCacheEnabled ? mapSceneCaches.get(cacheKey) : null;
      if (scene && mapSceneCaches) {
        // Refresh insertion order on hits so the four-scene limit behaves as
        // LRU rather than evicting a frequently revisited region by age alone.
        mapSceneCaches.delete(cacheKey);
        mapSceneCaches.set(cacheKey, scene);
      }
      const renderStats = {
        cacheHit: Boolean(scene),
        shadowCacheHit: false,
        drawableCacheHit: false,
        shadowFallbackGroups: 0,
        drawableFallbackItems: 0,
        shadowBitmapCount: 0,
        drawableBitmapCount: 0,
        prepareMs: 0,
        shadowMs: 0,
        drawableMs: 0,
        clusters: 0,
        shadowGroups: 0,
        drawables: 0
      };
      const prepareStartedAt = clock();

      const elevationAt = (x, y, layerName) => {
        const neighbor = map.getTile(x, y, layerName);
        if (!neighbor) return 0;
        return scenePreparer.getElevation(registry.get(neighbor.tileId));
      };

      if (!scene) {
        scene = scenePreparer.prepare({
          map, registry, layerNames, sceneCacheEnabled,
          cacheStartX, cacheStartY, cacheEndX, cacheEndY,
          startX, startY, endX, endY, defaultTile,
          context, tileWidth, tileHeight, worldX, worldY,
          zoom, offsetX, offsetY, transformFor, drawTile,
          view, bitmapCache, mapSceneCaches, cacheKey
        });
      }

      renderStats.prepareMs = scene ? (scene === (sceneCacheEnabled ? mapSceneCaches.get(cacheKey) : null) && renderStats.cacheHit ? 0 : clock() - prepareStartedAt) : clock() - prepareStartedAt;
      profiler?.record("render.scene-prepare", renderStats.prepareMs, { cacheHit: Boolean(renderStats.cacheHit) });
      const { clusters, propCells, shadowGroups, drawables } = scene;
      renderStats.clusters = clusters.length;
      renderStats.shadowGroups = shadowGroups.length;
      renderStats.drawables = drawables.length;
      const shadowStartedAt = clock();
      // Draw shadows directly from visible spatial chunks. Bypass bitmap
      // preparation/compositing while keeping shadow groups and scene caches.
      renderStats.shadowCacheHit = false;
      renderStats.shadowFallbackGroups = 0;
      renderStats.shadowBitmapCount = 0;
      const splitDepth = depthSplit ? (Number(depthSplit.splitY) || 0) : null;
      // Split rock shadows at the player's depth just like the rock surfaces:
      // shadows from formations in front of the explorer must render above it.
      const shadowDiagnostics = shadowRenderer.drawVisibleShadowChunks(context, frontContext, scene, clusters,
        tileWidth, tileHeight, zoom, worldX, worldY, width, height,
        offsetX, offsetY, splitDepth, shadowMaskContext);
      renderStats.shadowMs = clock() - shadowStartedAt;
      profiler?.record("render.rock-shadows", renderStats.shadowMs, {
        clusters: clusters.length,
        shadowGroups: shadowGroups.length,
        ...(shadowDiagnostics || { mode: "unknown" })
      });
      const drawableStartedAt = clock();
      // Draw rocks and props directly. Keep scene preparation and shadow handling
      // unchanged, but bypass the drawable bitmap cache entirely.
      renderStats.drawableCacheHit = false;
      renderStats.drawableFallbackItems = 0;
      renderStats.drawableBitmapCount = 0;
      // Spatial drawable indexes use tile coordinates; camera offsets are pixels.
      const worldLeftTile = worldX / map.tileWidth;
      const worldTopTile = worldY / map.tileHeight;
      const viewWidthTiles = width / tileWidth;
      const viewHeightTiles = height / tileHeight;
      const queryStartedAt = clock();
      const visibleDrawables = scenePreparer.getVisibleDrawables(scene,
        worldLeftTile - 2, worldTopTile - 2,
        worldLeftTile + viewWidthTiles + 2, worldTopTile + viewHeightTiles + 2);
      profiler?.record("render.drawable-query", clock() - queryStartedAt, {
        visible: visibleDrawables.length,
        sceneItems: scene.drawables.length,
        ...(scene.drawableQueryStats || {})
      });
      let visibleProps = 0;
      let visibleRockFragments = 0;
      let visibleRockCells = 0;
      let sideFaceMs = 0;
      let rockTopMs = 0;
      let propsMs = 0;
      const sideGeometryStats = {
        rows: 0, runs: 0, visibleRuns: 0, culledRuns: 0,
        textureDraws: 0, clipCalls: 0, contextSaves: 0, crackSegments: 0
      };
      const topGeometryStats = { cells: 0, textureDraws: 0, clipCalls: 0, contextSaves: 0 };
      function addStats(target, source) {
        if (!source) return;
        for (const key of Object.keys(target)) target[key] += Number(source[key]) || 0;
      }
      if (commandSink) {
        // Populate the shared character-shadow mask before depth-sorted sprites
        // are flushed. Prop artwork itself is emitted as an ordered command.
        const propMaskStartedAt = clock();
        let propShadowCount = 0;
        for (const item of visibleDrawables) {
          if (item.type !== "prop") continue;
          const prop = item.prop;
          drawProp(context, prop.definition,
            (prop.x * map.tileWidth - worldX) * zoom + offsetX,
            (prop.y * map.tileHeight - worldY) * zoom + offsetY,
            tileWidth, tileHeight, shadowMaskContext, prop.x, prop.y, true);
          propShadowCount += 1;
        }
        profiler?.record("render.prop-shadow-mask", clock() - propMaskStartedAt, {
          props: propShadowCount
        });
      }
      const commandBuildStartedAt = clock();
      for (const item of visibleDrawables) {
        const targetContext = depthSplit && item.depth > splitDepth ? frontContext : context;
        if (commandSink) {
          if (item.type === "prop") {
            const prop = item.prop;
            commandSink({
              id: "prop:" + prop.definition.id + ":" + prop.x + ":" + prop.y,
              profileName: "render.command.prop",
              profileDetails: { propId: prop.definition.id },
              depth: item.depth / zoom,
              renderOrder: -2,
              draw: target => drawProp(target, prop.definition,
                (prop.x * map.tileWidth - worldX) * zoom + offsetX,
                (prop.y * map.tileHeight - worldY) * zoom + offsetY,
                tileWidth, tileHeight, null, prop.x, prop.y, false, false)
            });
            visibleProps += 1;
            continue;
          }
          const cluster = item.cluster;
          const source = cluster.definition.getSourceRect
            ? cluster.definition.getSourceRect()
            : { x: cluster.definition.sourceX || 0, y: cluster.definition.sourceY || 0,
                width: cluster.definition.width, height: cluster.definition.height };
          commandSink({
            id: "rock:" + cluster.cells[0]?.x + ":" + cluster.cells[0]?.y + ":" + cluster.cells.length,
            profileName: "render.command.rock",
            profileDetails: { cells: cluster.cells.length },
            depth: item.depth / zoom,
            renderOrder: -1,
            draw: target => {
              const sideStartedAt = clock();
              const sideStats = rockSurfaceRenderer.drawRockSideFaces(target, target, null, cluster.cells,
                cluster.definition, source, tileWidth, tileHeight, zoom, worldX, worldY,
                offsetX, offsetY, elevationAt, transformFor, width, height);
              profiler?.record("render.rock-side-faces", clock() - sideStartedAt,
                { fragments: 1, cells: cluster.cells.length, deferred: true, ...sideStats });
              const topStartedAt = clock();
              const topStats = rockSurfaceRenderer.drawRockTop(target, cluster.cells, cluster.definition, source,
                tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY);
              profiler?.record("render.rock-top", clock() - topStartedAt,
                { fragments: 1, cells: cluster.cells.length, deferred: true, ...topStats });
            }
          });
          visibleRockFragments += 1;
          visibleRockCells += cluster.cells.length;
          continue;
        }
        if (item.type === "prop") {
          const propStartedAt = clock();
          const prop = item.prop;
          drawProp(targetContext, prop.definition,
            (prop.x * map.tileWidth - worldX) * zoom + offsetX,
            (prop.y * map.tileHeight - worldY) * zoom + offsetY,
            tileWidth, tileHeight, shadowMaskContext,
            prop.x, prop.y);
          propsMs += clock() - propStartedAt;
          visibleProps += 1;
          continue;
        }
        const cluster = item.cluster;
        const source = cluster.definition.getSourceRect
          ? cluster.definition.getSourceRect()
          : { x: cluster.definition.sourceX || 0, y: cluster.definition.sourceY || 0,
              width: cluster.definition.width, height: cluster.definition.height };
        const sideStartedAt = clock();
        const sideStats = rockSurfaceRenderer.drawRockSideFaces(context, frontContext, splitDepth, cluster.cells,
          cluster.definition, source, tileWidth, tileHeight, zoom, worldX, worldY,
          offsetX, offsetY, elevationAt, transformFor, width, height);
        addStats(sideGeometryStats, sideStats);
        sideFaceMs += clock() - sideStartedAt;
        const topStartedAt = clock();
        const topStats = rockSurfaceRenderer.drawRockTop(targetContext, cluster.cells, cluster.definition, source,
          tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY);
        addStats(topGeometryStats, topStats);
        rockTopMs += clock() - topStartedAt;
        visibleRockFragments += 1;
        visibleRockCells += cluster.cells.length;
      }
      renderStats.drawableMs = clock() - drawableStartedAt;
      if (!commandSink) {
        profiler?.record("render.rock-side-faces", sideFaceMs, {
          fragments: visibleRockFragments, cells: visibleRockCells, deferred: false, ...sideGeometryStats
        });
        profiler?.record("render.rock-top", rockTopMs, {
          fragments: visibleRockFragments, cells: visibleRockCells, deferred: false, ...topGeometryStats
        });
        profiler?.record("render.props", propsMs, { visibleProps });
        profiler?.record("render.rocks-and-props", renderStats.drawableMs, { drawables: visibleDrawables.length, clusters: clusters.length });
      } else {
        profiler?.record("render.obstacle-command-build", clock() - commandBuildStartedAt, {
          drawables: visibleDrawables.length, clusters: visibleRockFragments, props: visibleProps,
          rockCells: visibleRockCells
        });
      }
      // Gauges describe the most recent obstacle pass; count() would accumulate
      // these values across the profiler session and misrepresent visible load.
      profiler?.gauge("render.visible-drawables", visibleDrawables.length);
      profiler?.gauge("render.visible-rock-fragments", visibleRockFragments);
      profiler?.gauge("render.visible-rock-cells", visibleRockCells);
      profiler?.gauge("render.visible-props", visibleProps);
      profiler?.gauge("render.scene-rock-clusters", clusters.length);
      profiler?.gauge("render.scene-shadow-groups", shadowGroups.length);
      profiler?.gauge("render.scene-drawables", drawables.length);
      if (frontContext !== context) frontContext.restore();
      context.restore();
      profiler?.record(commandSink ? "render.tile-obstacles-prepare-and-enqueue" : "render.tile-obstacles-total", clock() - profileStartedAt, {
        sceneCacheHit: Boolean(renderStats.cacheHit),
        clusters: clusters.length,
        shadowGroups: shadowGroups.length,
        drawables: visibleDrawables.length,
        visibleProps,
        visibleRockFragments,
        visibleRockCells,
        shadowMode: shadowDiagnostics?.mode || "unknown"
      });
      return { startX, startY, endX, endY, stats: renderStats };
    }
    let destroyed = false;
    function destroy() {
      if (destroyed) return;
      destroyed = true;
      bitmapCache.destroy?.();
    }

    return Object.freeze({ render, destroy });
  }
  return Object.freeze({ createRenderer });
});
