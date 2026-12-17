((root, factory) => {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.DrawableRenderer = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function createRenderer(options) {
    const config = options || {};
    const bitmapCache = config.bitmapCache;
    const imageSmoothing = config.imageSmoothing !== false;
    const drawProp = config.drawProp;
    const drawRockSideFaces = config.drawRockSideFaces;
    const drawRockTop = config.drawRockTop;
    if (!bitmapCache || typeof drawProp !== "function" ||
        typeof drawRockSideFaces !== "function" || typeof drawRockTop !== "function") {
      throw new Error("Drawable renderer dependencies are incomplete");
    }

      function createDrawableBitmap(items, tileWidth, tileHeight, zoom, map,
        originX, originY, pixelWidth, pixelHeight, elevationAt, transformFor) {
        if (!items.length || pixelWidth * pixelHeight > 4000000) return null;
        const canvas = typeof OffscreenCanvas !== "undefined"
          ? new OffscreenCanvas(pixelWidth, pixelHeight)
          : (typeof document !== "undefined" ? document.createElement("canvas") : null);
        if (!canvas) return null;
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
        const bitmapContext = canvas.getContext("2d");
        if (!bitmapContext) return null;
        bitmapContext.imageSmoothingEnabled = imageSmoothing;
  
        for (const item of items) {
          if (item.type === "prop") {
            const prop = item.prop;
            const screenX = (prop.x * map.tileWidth - originX) * zoom;
            const screenY = (prop.y * map.tileHeight - originY) * zoom;
            drawProp(bitmapContext, prop.definition, screenX, screenY, tileWidth, tileHeight);
            continue;
          }
          const cluster = item.cluster;
          const source = cluster.definition.getSourceRect
            ? cluster.definition.getSourceRect()
            : { x: cluster.definition.sourceX || 0, y: cluster.definition.sourceY || 0,
                width: cluster.definition.width, height: cluster.definition.height };
          drawRockSideFaces(bitmapContext, cluster.cells, cluster.definition, source,
            tileWidth, tileHeight, zoom, originX, originY, 0, 0, elevationAt, transformFor);
          drawRockTop(bitmapContext, cluster.cells, cluster.definition, source,
            tileWidth, tileHeight, zoom, originX, originY, 0, 0);
        }
        return { canvas, originX, originY, width: pixelWidth, height: pixelHeight };
      }

      function drawDrawableItems(context, items, splitSide, splitDepth, width, height, zoom,
        worldX, worldY, offsetX, offsetY, map, elevationAt, transformFor) {
        if (!context || !items?.length) return;
        const viewLeft = worldX - 2;
        const viewTop = worldY - 2;
        const viewRight = worldX + width / zoom + 2;
        const viewBottom = worldY + height / zoom + 2;
        const visible = items.filter(item => {
          const bounds = item.bounds;
          return bounds && bounds.maxX >= viewLeft && bounds.minX <= viewRight &&
            bounds.maxY >= viewTop && bounds.minY <= viewBottom;
        }).sort((a, b) => a.depth - b.depth);
        for (const item of visible) {
          const targetContext = splitSide && item.depth > splitDepth ? splitSide : context;
          if (item.type === "prop") {
            const prop = item.prop;
            drawProp(targetContext, prop.definition,
              (prop.x * map.tileWidth - worldX) * zoom + offsetX,
              (prop.y * map.tileHeight - worldY) * zoom + offsetY,
              map.tileWidth * zoom, map.tileHeight * zoom);
            continue;
          }
          const cluster = item.cluster;
          // Large connected formations can contain thousands of cells even when
          // only a small part is on screen. Keep a small border for cliff faces,
          // but avoid rebuilding paths and texture clips for off-screen cells.
          let visibleCluster = cluster;
          if (cluster.cells.length > 128) {
            const cells = cluster.cells.filter(cell =>
              cell.x >= viewLeft - 1 && cell.x <= viewRight + 1 &&
              cell.y >= viewTop - 1 && cell.y <= viewBottom + 1);
            if (!cells.length) continue;
            visibleCluster = { ...cluster, cells };
          }
          const source = cluster.definition.getSourceRect
            ? cluster.definition.getSourceRect()
            : { x: cluster.definition.sourceX || 0, y: cluster.definition.sourceY || 0,
                width: cluster.definition.width, height: cluster.definition.height };
          drawRockSideFaces(targetContext, visibleCluster.cells, cluster.definition, source,
            map.tileWidth * zoom, map.tileHeight * zoom, zoom, worldX, worldY,
            offsetX, offsetY, elevationAt, transformFor);
          drawRockTop(targetContext, visibleCluster.cells, cluster.definition, source,
            map.tileWidth * zoom, map.tileHeight * zoom, zoom, worldX, worldY, offsetX, offsetY);
        }
      }

      function drawDrawableOperations(context, operations, frontContext, splitDepth,
        width, height, zoom, worldX, worldY, offsetX, offsetY, map, elevationAt, transformFor) {
        if (!operations?.length) return;
        for (const operation of operations) {
          if (operation.bitmap) {
            const target = operation.depth > splitDepth && frontContext ? frontContext : context;
            drawDrawableBitmap(target, [operation.bitmap], width, height, zoom,
              worldX, worldY, offsetX, offsetY);
          } else {
            drawDrawableItems(context, operation.items, frontContext, splitDepth,
              width, height, zoom, worldX, worldY, offsetX, offsetY,
              map, elevationAt, transformFor);
          }
        }
      }

      function getCachedDrawableBitmaps(scene, splitDepth, tileWidth, tileHeight, zoom,
        map, elevationAt, transformFor) {
        // Keep the depth lookup logarithmic, then build compact spatial groups.
        // A scene-wide bitmap scales with the entire visible world and can exceed
        // the canvas limit even when each local group is small.
        let low = 0;
        let high = scene.drawables.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (scene.drawables[middle].depth <= splitDepth) low = middle + 1;
          else high = middle;
        }
        const splitIndex = low;
        const cacheKey = String(splitIndex);
        if (!scene.drawableBitmapCache) scene.drawableBitmapCache = new Map();
        const cached = scene.drawableBitmapCache.get(cacheKey);
        if (cached) {
          scene.drawableBitmapCache.delete(cacheKey);
          scene.drawableBitmapCache.set(cacheKey, cached);
          bitmapCache.touch(cached);
          return { ...cached, cacheHit: true };
        }
  
        const CHUNK_TILES = 16;
        const MAX_BITMAP_PIXELS = 4000000;
        const MAX_VARIANT_PIXELS = 8000000;
        const groups = { behind: new Map(), front: new Map() };
        const addToGroup = (side, item) => {
          const bounds = item.bounds;
          if (!bounds || !Number.isFinite(bounds.minX)) return;
          const centerX = (bounds.minX + bounds.maxX) * 0.5;
          const centerY = (bounds.minY + bounds.maxY) * 0.5;
          const chunkX = Math.floor(centerX / CHUNK_TILES);
          const chunkY = Math.floor(centerY / CHUNK_TILES);
          const key = chunkX + ":" + chunkY;
          let group = groups[side].get(key);
          if (!group) {
            group = {
              items: [], minX: Infinity, minY: Infinity,
              maxX: -Infinity, maxY: -Infinity, maxElevation: 0
            };
            groups[side].set(key, group);
          }
          group.items.push(item);
          group.minX = Math.min(group.minX, bounds.minX);
          group.minY = Math.min(group.minY, bounds.minY);
          group.maxX = Math.max(group.maxX, bounds.maxX);
          group.maxY = Math.max(group.maxY, bounds.maxY);
          group.maxElevation = Math.max(group.maxElevation, bounds.maxElevation || 0);
        };
        for (let i = 0; i < scene.drawables.length; i += 1) {
          addToGroup(i < splitIndex ? "behind" : "front", scene.drawables[i]);
        }
  
        let totalPixels = 0;
        const buildSide = side => {
          const bitmaps = [];
          const fallbackItems = [];
          const operations = [];
          for (const group of groups[side].values()) {
            const originX = (group.minX - 2) * map.tileWidth;
            const originY = (group.minY - 2) * map.tileHeight - group.maxElevation;
            const pixelWidth = Math.max(1, Math.ceil((group.maxX - group.minX + 5) * tileWidth));
            const pixelHeight = Math.max(1, Math.ceil(
              ((group.maxY - group.minY + 5) * map.tileHeight + group.maxElevation) * zoom
            ));
            const pixels = pixelWidth * pixelHeight;
            // Keep every group that fits. A single oversized or over-budget
            // group must not discard the bitmaps already built for this side.
            if (pixels > MAX_BITMAP_PIXELS || totalPixels + pixels > MAX_VARIANT_PIXELS) {
              fallbackItems.push(...group.items);
              operations.push({ items: group.items, depth: group.items[0]?.depth ?? 0 });
              continue;
            }
            const bitmap = createDrawableBitmap(group.items, tileWidth, tileHeight, zoom, map,
              originX, originY, pixelWidth, pixelHeight, elevationAt, transformFor);
            if (!bitmap) {
              fallbackItems.push(...group.items);
              operations.push({ items: group.items, depth: group.items[0]?.depth ?? 0 });
              continue;
            }
            bitmaps.push(bitmap);
            operations.push({ bitmap, depth: group.items[0]?.depth ?? 0 });
            totalPixels += pixels;
          }
          operations.sort((a, b) => a.depth - b.depth);
          return { bitmaps, fallbackItems, operations };
        };
        const behindResult = buildSide("behind");
        const frontResult = buildSide("front");
        const result = {
          behind: behindResult.bitmaps,
          front: frontResult.bitmaps,
          fallbackBehind: behindResult.fallbackItems,
          fallbackFront: frontResult.fallbackItems,
          behindOps: behindResult.operations,
          frontOps: frontResult.operations,
          pixelCount: totalPixels
        };
        // Even a fully direct-drawn variant is cached as a decision, preventing
        // repeated bitmap allocation attempts for the same depth split.
        // If the renderer-wide budget is full, keep this frame's partial bitmaps
        // without retaining the variant.
        if (!bitmapCache.retain(scene, "drawableBitmapCache", cacheKey, result)) {
          // Do not recreate large offscreen canvases every frame when the shared
          // cache cannot retain this depth variant. Keep a lightweight direct-
          // draw decision in the scene cache instead.
          for (const bitmap of [...result.behind, ...result.front]) {
            bitmap.canvas.width = 0;
            bitmap.canvas.height = 0;
          }
          const behindItems = scene.drawables.slice(0, splitIndex);
          const frontItems = scene.drawables.slice(splitIndex);
          result = {
            behind: [],
            front: [],
            fallbackBehind: behindItems,
            fallbackFront: frontItems,
            behindOps: behindItems.length
              ? [{ items: behindItems, depth: behindItems[0].depth }]
              : [],
            frontOps: frontItems.length
              ? [{ items: frontItems, depth: frontItems[0].depth }]
              : [],
            pixelCount: 0
          };
          scene.drawableBitmapCache.set(cacheKey, result);
        }
        return { ...result, cacheHit: false };
      }

      function drawDrawableBitmap(context, bitmaps, width, height, zoom,
        worldX, worldY, offsetX, offsetY) {
        if (!context || !bitmaps?.length) return;
        for (const bitmap of bitmaps) {
          const screenX = (bitmap.originX - worldX) * zoom + offsetX;
          const screenY = (bitmap.originY - worldY) * zoom + offsetY;
          // Skip cached spatial groups that do not intersect this viewport.
          if (screenX >= width || screenY >= height ||
              screenX + bitmap.width <= 0 || screenY + bitmap.height <= 0) continue;
          context.drawImage(bitmap.canvas, screenX, screenY, bitmap.width, bitmap.height);
        }
      }

    return Object.freeze({
      drawDrawableItems,
      drawDrawableOperations,
      getCachedDrawableBitmaps,
      drawDrawableBitmap
    });
  }

  return Object.freeze({ createRenderer });
});
