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
      const source = definition.getSourceRect
        ? definition.getSourceRect()
        : { x: definition.sourceX || 0, y: definition.sourceY || 0, width: definition.width, height: definition.height };
      const variation = transform || {};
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
          context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
            -tileWidth / 2 + column * patchWidth,
            -tileHeight / 2 + row * patchHeight,
            patchWidth, patchHeight);
        }
      }
      context.restore();
    }

    function drawProp(context, definition, screenX, screenY, tileWidth, tileHeight) {
      const appearance = definition.appearance || {};
      const source = definition.getSourceRect
        ? definition.getSourceRect()
        : { x: definition.sourceX || 0, y: definition.sourceY || 0,
            width: definition.width, height: definition.height };
      const scaleX = tileWidth / 32;
      const scaleY = tileHeight / 32;
      const width = (Number.isFinite(appearance.width) ? appearance.width : 48) * scaleX;
      const height = (Number.isFinite(appearance.height) ? appearance.height : 48) * scaleY;
      const offsetX = (Number.isFinite(appearance.offsetX) ? appearance.offsetX : 0) * scaleX;
      const offsetY = (Number.isFinite(appearance.offsetY) ? appearance.offsetY : -10) * scaleY;
      const centerX = screenX + tileWidth / 2 + offsetX;
      const baseY = screenY + tileHeight + offsetY;

      context.save();
      const shadow = getSilhouette(definition.texture, source);
      if (shadow) {
        const shadowX = centerX - width / 2 + width * 0.30;
        const shadowY = baseY - height * 0.54 - height * 0.42;
        const shadowWidth = width * 1.02;
        const shadowHeight = height * 0.72;
        // Layered crisp silhouettes create a directional shadow, not an oval.
        for (let step = 4; step >= 1; step -= 1) {
          context.globalAlpha = 0.045 + (5 - step) * 0.018;
          context.drawImage(shadow, shadowX + step * width * 0.105,
            shadowY - step * height * 0.035, shadowWidth, shadowHeight);
        }
        context.globalAlpha = 1;
      }
      context.imageSmoothingEnabled = true;
      context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
        centerX - width / 2, baseY - height, width, height);
      context.restore();
    }

    function render(context, map, registry, viewport) {
      if (!context || !map || !registry) throw new TypeError("Canvas context, tile map and registry are required");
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

      const depthSplit = view.depthSplit && view.depthSplit.frontContext
        ? view.depthSplit
        : null;
      const frontContext = depthSplit ? depthSplit.frontContext : context;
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
      const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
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
      const { clusters, propCells, shadowGroups, drawables } = scene;
      renderStats.clusters = clusters.length;
      renderStats.shadowGroups = shadowGroups.length;
      renderStats.drawables = drawables.length;
      const shadowStartedAt = clock();
      if (sceneCacheEnabled) {
        const splitDepth = depthSplit ? (Number(depthSplit.splitY) || 0) : Infinity;
        const bitmaps = shadowRenderer.getCachedShadowBitmaps(scene, splitDepth, tileWidth, tileHeight, zoom);
        renderStats.shadowCacheHit = bitmaps.cacheHit;
        if (bitmaps.overflow) {
          // A rejected bitmap variant stays on the spatially clipped path until
          // the scene or depth split changes, instead of rebuilding it every frame.
          shadowRenderer.drawVisibleShadowChunks(context, frontContext, scene, clusters,
            tileWidth, tileHeight, zoom, worldX, worldY, width, height,
            offsetX, offsetY, depthSplit ? splitDepth : null);
        } else {
          renderStats.shadowFallbackGroups = bitmaps.fallbackBehind.length + bitmaps.fallbackFront.length;
          renderStats.shadowBitmapCount = bitmaps.behind.length + bitmaps.front.length;
          if (bitmaps.behind && (!depthSplit || bitmaps.front || !frontContext)) {
          for (const bitmap of bitmaps.behind) {
            shadowRenderer.drawShadowBitmap(context, bitmap, width, height, zoom,
              worldX, worldY, offsetX, offsetY);
          }
          for (const group of bitmaps.fallbackBehind) {
            shadowRenderer.drawRockClusterShadow(context, group, tileWidth, tileHeight,
              zoom, worldX, worldY, offsetX, offsetY);
          }
          if (depthSplit) {
            for (const bitmap of bitmaps.front) {
              shadowRenderer.drawShadowBitmap(frontContext, bitmap, width, height, zoom,
                worldX, worldY, offsetX, offsetY);
            }
            for (const group of bitmaps.fallbackFront) {
              shadowRenderer.drawRockClusterShadow(frontContext, group, tileWidth, tileHeight,
                zoom, worldX, worldY, offsetX, offsetY);
            }
          }
          } else {
            // Oversized shadow surfaces use the spatial index, not a full-world scan.
            shadowRenderer.drawVisibleShadowChunks(context, frontContext, scene, clusters,
              tileWidth, tileHeight, zoom, worldX, worldY, width, height,
              offsetX, offsetY, depthSplit ? splitDepth : null);
          }
        }
      } else {
        const splitDepth = depthSplit ? (Number(depthSplit.splitY) || 0) : null;
        shadowRenderer.drawVisibleShadowChunks(context, frontContext, scene, clusters,
          tileWidth, tileHeight, zoom, worldX, worldY, width, height,
          offsetX, offsetY, splitDepth);
      }

      renderStats.shadowMs = clock() - shadowStartedAt;
      const drawableStartedAt = clock();
      if (sceneCacheEnabled) {
        const splitDepth = depthSplit ? (Number(depthSplit.splitY) || 0) : Infinity;
        const bitmaps = drawableRenderer.getCachedDrawableBitmaps(scene, splitDepth, tileWidth, tileHeight,
          zoom, map, elevationAt, transformFor);
        if (bitmaps) {
          renderStats.drawableCacheHit = bitmaps.cacheHit;
          renderStats.drawableFallbackItems = bitmaps.fallbackBehind.length + bitmaps.fallbackFront.length;
          renderStats.drawableBitmapCount = bitmaps.behind.length + bitmaps.front.length;
          drawableRenderer.drawDrawableOperations(context, bitmaps.behindOps, frontContext,
            splitDepth, width, height, zoom, worldX, worldY, offsetX, offsetY,
            map, elevationAt, transformFor);
          if (depthSplit) {
            drawableRenderer.drawDrawableOperations(context, bitmaps.frontOps, frontContext,
              splitDepth, width, height, zoom, worldX, worldY, offsetX, offsetY,
              map, elevationAt, transformFor);
          }
        } else {
          // Oversized scenes stay correct: render directly instead of allocating
          // an unbounded offscreen surface or silently omitting obstacles.
          const viewLeft = worldX - 2;
          const viewTop = worldY - 2;
          const viewRight = worldX + width / zoom + 2;
          const viewBottom = worldY + height / zoom + 2;
          const visibleDrawables = scenePreparer.getVisibleDrawables(scene, viewLeft, viewTop, viewRight, viewBottom);
          for (const item of visibleDrawables) {
            const targetContext = depthSplit && item.depth > splitDepth ? frontContext : context;
            if (item.type === "prop") {
              const prop = item.prop;
              drawProp(targetContext, prop.definition,
                (prop.x * map.tileWidth - worldX) * zoom + offsetX,
                (prop.y * map.tileHeight - worldY) * zoom + offsetY,
                tileWidth, tileHeight);
              continue;
            }
            const cluster = item.cluster;
            const source = cluster.definition.getSourceRect
              ? cluster.definition.getSourceRect()
              : { x: cluster.definition.sourceX || 0, y: cluster.definition.sourceY || 0,
                  width: cluster.definition.width, height: cluster.definition.height };
            rockSurfaceRenderer.drawRockSideFaces(targetContext, cluster.cells, cluster.definition, source,
              tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, elevationAt, transformFor);
            rockSurfaceRenderer.drawRockTop(targetContext, cluster.cells, cluster.definition, source,
              tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY);
          }
        }
      } else {
        // Fallback for uncached renderer callers.
        const visibleDrawables = scenePreparer.getVisibleDrawables(scene,
          worldX - 2, worldY - 2, worldX + width / zoom + 2, worldY + height / zoom + 2);
        for (const item of visibleDrawables) {
          const targetContext = depthSplit && item.depth > (Number(depthSplit.splitY) || 0)
            ? frontContext
            : context;
          if (item.type === "prop") {
            const prop = item.prop;
            const propScreenX = (prop.x * map.tileWidth - worldX) * zoom + offsetX;
            const propScreenY = (prop.y * map.tileHeight - worldY) * zoom + offsetY;
            drawProp(targetContext, prop.definition, propScreenX, propScreenY, tileWidth, tileHeight);
            continue;
          }
          const cluster = item.cluster;
          const source = cluster.definition.getSourceRect
            ? cluster.definition.getSourceRect()
            : { x: cluster.definition.sourceX || 0, y: cluster.definition.sourceY || 0,
                width: cluster.definition.width, height: cluster.definition.height };
          rockSurfaceRenderer.drawRockSideFaces(targetContext, cluster.cells, cluster.definition, source,
            tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, elevationAt, transformFor);
          rockSurfaceRenderer.drawRockTop(targetContext, cluster.cells, cluster.definition, source,
            tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY);
        }
      }
      renderStats.drawableMs = clock() - drawableStartedAt;
      if (frontContext !== context) frontContext.restore();
      context.restore();
      return { startX, startY, endX, endY, stats: renderStats };
    }
    return Object.freeze({ render });
  }
  return Object.freeze({ createRenderer });
});
