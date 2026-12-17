((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileRenderer = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  function createRenderer(options) {
    const config = options || {};
    const background = config.background || "#78945f";
    const imageSmoothing = config.imageSmoothing !== false;
    const silhouetteCache = new WeakMap();
    const preparedSceneCaches = new WeakMap();
    const activePreparedScenes = new Set();

    // One renderer-wide budget covers bitmap variants across every prepared scene.
    // Pixel counts approximate RGBA backing-store memory (4 bytes per pixel).
    const BITMAP_CACHE_PIXEL_BUDGET = 12000000;
    let bitmapCachePixels = 0;
    let bitmapCacheClock = 0;

    function bitmapEntryPixels(entry) {
      return Math.max(0, Number(entry?.pixelCount) || 0);
    }

    function releaseBitmapEntry(entry) {
      if (!entry) return;
      const release = bitmap => {
        if (bitmap?.canvas) {
          bitmap.canvas.width = 0;
          bitmap.canvas.height = 0;
        }
      };
      if (entry.behind) {
        if (Array.isArray(entry.behind)) entry.behind.forEach(release);
        else release(entry.behind);
      }
      if (entry.front) {
        if (Array.isArray(entry.front)) entry.front.forEach(release);
        else release(entry.front);
      }
    }

    function touchSceneBitmapEntry(scene, entry) {
      entry.lastUsed = ++bitmapCacheClock;
    }

    function releasePreparedScene(scene) {
      if (!scene) return;
      for (const cacheName of ["shadowBitmapCache", "drawableBitmapCache"]) {
        const cache = scene[cacheName];
        if (!cache) continue;
        for (const entry of cache.values()) {
          const pixels = bitmapEntryPixels(entry);
          bitmapCachePixels = Math.max(0, bitmapCachePixels - pixels);
          scene.bitmapCachePixels = Math.max(0, (scene.bitmapCachePixels || 0) - pixels);
          releaseBitmapEntry(entry);
        }
        cache.clear();
      }
      activePreparedScenes.delete(scene);
    }

    function enforceBitmapCacheBudget(incomingPixels) {
      while (bitmapCachePixels + incomingPixels > BITMAP_CACHE_PIXEL_BUDGET) {
        let oldestScene = null;
        let oldestMap = null;
        let oldestKey = null;
        let oldestEntry = null;
        for (const scene of activePreparedScenes) {
          for (const cacheName of ["shadowBitmapCache", "drawableBitmapCache"]) {
            const cache = scene[cacheName];
            if (!cache) continue;
            for (const [key, entry] of cache) {
              if (!oldestEntry || (entry.lastUsed || 0) < (oldestEntry.lastUsed || 0)) {
                oldestScene = scene;
                oldestMap = cache;
                oldestKey = key;
                oldestEntry = entry;
              }
            }
          }
        }
        if (!oldestEntry) break;
        const pixels = bitmapEntryPixels(oldestEntry);
        oldestMap.delete(oldestKey);
        bitmapCachePixels = Math.max(0, bitmapCachePixels - pixels);
        oldestScene.bitmapCachePixels = Math.max(0, (oldestScene.bitmapCachePixels || 0) - pixels);
        releaseBitmapEntry(oldestEntry);
      }
      return bitmapCachePixels + incomingPixels <= BITMAP_CACHE_PIXEL_BUDGET;
    }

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

    function getElevation(definition) {
      const value = Number(definition?.appearance?.elevation);
      return Number.isFinite(value) && value > 0 ? value : 0;
    }

    function stableEdgeNoise(x, y, salt) {
      let hash = Math.imul(x ^ 0x9e3779b9, 0x85ebca6b);
      hash ^= Math.imul(y ^ (salt || 0xc2b2ae35), 0x27d4eb2f);
      hash ^= hash >>> 15;
      hash = Math.imul(hash, 0x2c1b3c6d);
      hash ^= hash >>> 12;
      return (hash >>> 0) / 4294967295;
    }

    function drawRockClusterShadow(context, cluster, tileWidth, tileHeight,
      zoom, worldX, worldY, offsetX, offsetY) {
      const elevation = cluster[0]?.elevation || 0;
      if (!cluster.length || elevation <= 0) return;
      context.save();
      for (let step = 5; step >= 1; step -= 1) {
        context.globalAlpha = 0.035 + (6 - step) * 0.018;
        context.fillStyle = "#171a20";
        context.beginPath();
        for (const cell of cluster) {
          const x = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX
            + elevation * zoom * 0.48 + step * tileWidth * 0.13;
          const y = (cell.y * tileHeight / zoom - worldY) * zoom + offsetY
            - elevation * zoom * 0.28 - step * tileHeight * 0.075;
          context.rect(x, y, tileWidth, tileHeight);
        }
        context.fill();
      }
      context.restore();
    }

    function createShadowBitmap(groups, tileWidth, tileHeight, zoom) {
      const cells = groups.flat();
      if (!cells.length) return null;

      const baseTileWidth = tileWidth / zoom;
      const baseTileHeight = tileHeight / zoom;
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const cell of cells) {
        const elevation = cell.elevation || 0;
        const x = cell.x * tileWidth + elevation * zoom * 0.48;
        const y = cell.y * tileHeight - elevation * zoom * 0.28;
        left = Math.min(left, x + tileWidth * 0.13);
        top = Math.min(top, y - tileHeight * 0.375);
        right = Math.max(right, x + tileWidth + tileWidth * 0.65);
        bottom = Math.max(bottom, y + tileHeight - tileHeight * 0.075);
      }

      const pixelLeft = Math.floor(left);
      const pixelTop = Math.floor(top);
      const pixelWidth = Math.max(1, Math.ceil(right) - pixelLeft);
      const pixelHeight = Math.max(1, Math.ceil(bottom) - pixelTop);
      // Keep shadow surfaces under the same memory ceiling as drawable caches.
      // The caller falls back to direct, viewport-clipped drawing when exceeded.
      if (pixelWidth * pixelHeight > 4000000) return null;
      const canvas = typeof OffscreenCanvas !== "undefined"
        ? new OffscreenCanvas(pixelWidth, pixelHeight)
        : (typeof document !== "undefined" ? document.createElement("canvas") : null);
      if (!canvas) return null;
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      const bitmapContext = canvas.getContext("2d");
      if (!bitmapContext) return null;
      bitmapContext.translate(-pixelLeft, -pixelTop);
      for (const group of groups) {
        drawRockClusterShadow(bitmapContext, group, tileWidth, tileHeight,
          zoom, 0, 0, 0, 0);
      }
      return { canvas, left: pixelLeft, top: pixelTop,
        width: pixelWidth, height: pixelHeight };
    }

    function createShadowBitmaps(groups, tileWidth, tileHeight, zoom) {
      // Split each connected silhouette by the cells' actual spatial position.
      // Grouping only by a cluster centroid still creates one enormous bitmap
      // for long connected rock formations, which disables the entire cache.
      const CHUNK_TILES = 16;
      const buckets = new Map();
      for (const group of groups) {
        const cellsByChunk = new Map();
        for (const cell of group) {
          const key = Math.floor(cell.x / CHUNK_TILES) + ":" +
            Math.floor(cell.y / CHUNK_TILES);
          let cells = cellsByChunk.get(key);
          if (!cells) {
            cells = [];
            cellsByChunk.set(key, cells);
          }
          cells.push(cell);
        }
        for (const [key, cells] of cellsByChunk) {
          let bucket = buckets.get(key);
          if (!bucket) {
            bucket = [];
            buckets.set(key, bucket);
          }
          bucket.push(cells);
        }
      }
      const bitmaps = [];
      const fallbackGroups = [];
      for (const bucket of buckets.values()) {
        const bitmap = createShadowBitmap(bucket, tileWidth, tileHeight, zoom);
        if (!bitmap) {
          fallbackGroups.push(...bucket);
          continue;
        }
        bitmaps.push(bitmap);
      }
      return { bitmaps, fallbackGroups };
    }

    function getCachedShadowBitmaps(scene, splitDepth, tileWidth, tileHeight, zoom) {
      const behindGroups = [];
      const frontGroups = [];
      // A sorted depth index makes the per-frame cache lookup logarithmic.
      // Cluster order itself is retained for cell.clusterIndex references.
      if (!scene.sortedClusterDepths) {
        scene.sortedClusterDepths = scene.clusters
          .map(cluster => cluster.depth)
          .sort((a, b) => a - b);
      }
      let low = 0;
      let high = scene.sortedClusterDepths.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (scene.sortedClusterDepths[middle] <= splitDepth) low = middle + 1;
        else high = middle;
      }
      const cacheKey = String(low);
      if (!scene.shadowBitmapCache) scene.shadowBitmapCache = new Map();
      let cached = scene.shadowBitmapCache.get(cacheKey);
      if (cached) {
        scene.shadowBitmapCache.delete(cacheKey);
        scene.shadowBitmapCache.set(cacheKey, cached);
        touchSceneBitmapEntry(scene, cached);
        return { ...cached, cacheHit: true };
      }

      for (const shadowGroup of scene.shadowGroups) {
        const behind = [];
        const front = [];
        for (const cell of shadowGroup) {
          const cluster = scene.clusters[cell.clusterIndex];
          if (!cluster) continue;
          (cluster.depth <= splitDepth ? behind : front).push(cell);
        }
        if (behind.length) behindGroups.push(behind);
        if (front.length) frontGroups.push(front);
      }
      const behindResult = createShadowBitmaps(behindGroups, tileWidth, tileHeight, zoom);
      const frontResult = createShadowBitmaps(frontGroups, tileWidth, tileHeight, zoom);
      const behindBitmaps = behindResult.bitmaps;
      const frontBitmaps = frontResult.bitmaps;
      const pixelCount = [...behindBitmaps, ...frontBitmaps]
        .reduce((total, bitmap) => total + bitmap.width * bitmap.height, 0);
      cached = {
        behind: behindBitmaps,
        front: frontBitmaps,
        fallbackBehind: behindResult.fallbackGroups,
        fallbackFront: frontResult.fallbackGroups,
        pixelCount
      };
      touchSceneBitmapEntry(scene, cached);
      if (enforceBitmapCacheBudget(pixelCount)) {
        scene.shadowBitmapCache.set(cacheKey, cached);
        scene.bitmapCachePixels = (scene.bitmapCachePixels || 0) + pixelCount;
        bitmapCachePixels += pixelCount;
      }
      return { ...cached, cacheHit: false };
    }

    function drawShadowBitmap(context, bitmap, width, height, zoom,
      worldX, worldY, offsetX, offsetY) {
      if (!context || !bitmap) return;
      // Composite only the part intersecting the viewport. Shadow bitmaps can
      // cover a much larger world region than the current screen.
      const viewportLeft = worldX * zoom;
      const viewportTop = worldY * zoom;
      const sourceLeft = Math.max(0, viewportLeft - bitmap.left);
      const sourceTop = Math.max(0, viewportTop - bitmap.top);
      const sourceRight = Math.min(bitmap.width, viewportLeft + width - bitmap.left);
      const sourceBottom = Math.min(bitmap.height, viewportTop + height - bitmap.top);
      const sourceWidth = sourceRight - sourceLeft;
      const sourceHeight = sourceBottom - sourceTop;
      if (sourceWidth <= 0 || sourceHeight <= 0) return;
      context.drawImage(bitmap.canvas,
        sourceLeft, sourceTop, sourceWidth, sourceHeight,
        offsetX + sourceLeft - (viewportLeft - bitmap.left),
        offsetY + sourceTop - (viewportTop - bitmap.top),
        sourceWidth, sourceHeight);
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
        touchSceneBitmapEntry(scene, cached);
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
      touchSceneBitmapEntry(scene, result);
      // Even a fully direct-drawn variant is cached as a decision, preventing
      // repeated bitmap allocation attempts for the same depth split.
      if (enforceBitmapCacheBudget(totalPixels)) {
        scene.drawableBitmapCache.set(cacheKey, result);
        scene.bitmapCachePixels = (scene.bitmapCachePixels || 0) + totalPixels;
        bitmapCachePixels += totalPixels;
      } else {
        // If the renderer-wide budget cannot retain this variant, keep this
        // frame's partial bitmaps but avoid destroying valid cached groups.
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

    function drawRockSideFaces(context, cluster, definition, source, tileWidth, tileHeight,
      zoom, worldX, worldY, offsetX, offsetY, elevationAt, transformFor) {
      const edges = [];
      for (const cell of cluster) {
        const lowerElevation = elevationAt(cell.x, cell.y + 1, cell.layerName);
        const depth = cell.elevation - lowerElevation;
        if (depth > 0) edges.push({ cell, depth });
      }
      if (!edges.length) return;

      const rows = new Map();
      for (const edge of edges) {
        const key = edge.cell.y + ":" + edge.depth;
        if (!rows.has(key)) rows.set(key, []);
        rows.get(key).push(edge.cell);
      }

      for (const row of rows.values()) {
        row.sort((a, b) => a.x - b.x);
        let run = [];
        const paintRun = () => {
          if (!run.length) return;
          const first = run[0];
          const last = run[run.length - 1];
          const left = (first.x * tileWidth / zoom - worldX) * zoom + offsetX;
          const right = ((last.x + 1) * tileWidth / zoom - worldX) * zoom + offsetX;
          const groundY = (first.y * tileHeight / zoom - worldY) * zoom + offsetY;
          const top = groundY + tileHeight - first.elevation * zoom;
          const faceHeight = (first.elevation - elevationAt(first.x, first.y + 1, first.layerName)) * zoom;
          const transform = transformFor(first.x, first.y) || {};
          const turns = Number.isInteger(transform.quarterTurns) ? transform.quarterTurns % 4 : 0;

          // A stable, low-amplitude contour breaks the perfectly rectangular
          // cliff silhouette without introducing frame-to-frame flicker.
          const contour = [{ x: left, y: top + faceHeight * (0.72 + stableEdgeNoise(first.x, first.y, 17) * 0.12) }];
          for (const cell of run) {
            const cellLeft = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
            const cellRight = ((cell.x + 1) * tileWidth / zoom - worldX) * zoom + offsetX;
            const n1 = stableEdgeNoise(cell.x, cell.y, 31);
            const n2 = stableEdgeNoise(cell.x + 1, cell.y, 31);
            contour.push({ x: (cellLeft + cellRight) / 2, y: top + faceHeight * (0.76 + n1 * 0.16) });
            contour.push({ x: cellRight, y: top + faceHeight * (0.72 + n2 * 0.12) });
          }

          context.save();
          context.beginPath();
          context.moveTo(left, top);
          context.lineTo(right, top);
          context.lineTo(contour[contour.length - 1].x, contour[contour.length - 1].y);
          for (let i = contour.length - 2; i >= 0; i -= 1) {
            context.lineTo(contour[i].x, contour[i].y);
          }
          context.closePath();
          context.clip();

          context.translate((left + right) / 2, top + faceHeight / 2);
          context.scale((right - left) / source.width, faceHeight / source.height);
          if (turns) context.rotate(turns * Math.PI / 2);
          context.scale(transform.flipX ? -1 : 1, 1);
          const cropHeight = Math.max(1, Math.floor(source.height * 0.38));
          context.drawImage(definition.texture,
            source.x, source.y + source.height - cropHeight, source.width, cropHeight,
            -source.width / 2, -source.height / 2, source.width, source.height);
          context.restore();

          // Darken toward the foot of the cliff; the gradient gives the face
          // depth while retaining detail from the original rock texture.
          context.save();
          context.beginPath();
          context.moveTo(left, top);
          context.lineTo(right, top);
          context.lineTo(contour[contour.length - 1].x, contour[contour.length - 1].y);
          for (let i = contour.length - 2; i >= 0; i -= 1) context.lineTo(contour[i].x, contour[i].y);
          context.closePath();
          context.clip();
          const shade = context.createLinearGradient(0, top, 0, top + faceHeight);
          shade.addColorStop(0, "rgba(15, 13, 12, 0.10)");
          shade.addColorStop(0.58, "rgba(15, 13, 12, 0.22)");
          shade.addColorStop(1, "rgba(8, 7, 6, 0.52)");
          context.fillStyle = shade;
          context.fillRect(left, top, right - left, faceHeight);
          context.restore();

          // Thin ledge shadow and a restrained highlight separate the upper
          // plane from the vertical face.
          context.strokeStyle = "rgba(12, 10, 9, 0.48)";
          context.lineWidth = Math.max(1, tileWidth * 0.045);
          context.beginPath();
          context.moveTo(left, top + 1);
          context.lineTo(right, top + 1);
          context.stroke();
          context.strokeStyle = "rgba(231, 218, 187, 0.28)";
          context.lineWidth = Math.max(0.7, tileWidth * 0.018);
          context.beginPath();
          context.moveTo(left, top - 0.5);
          context.lineTo(right, top - 0.5);
          context.stroke();

          // Small, deterministic cracks at cell joins add scale without
          // drawing seams between neighboring top surfaces.
          context.strokeStyle = "rgba(12, 10, 9, 0.16)";
          context.lineWidth = Math.max(0.6, tileWidth * 0.012);
          for (let i = 1; i < run.length; i += 1) {
            const cell = run[i];
            if (stableEdgeNoise(cell.x, cell.y, 53) < 0.42) continue;
            const x = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
            const y1 = top + faceHeight * 0.28;
            const y2 = top + faceHeight * (0.58 + stableEdgeNoise(cell.x, cell.y, 71) * 0.18);
            context.beginPath();
            context.moveTo(x, y1);
            context.lineTo(x + tileWidth * 0.025, y2);
            context.stroke();
          }
          run = [];
        };

        for (const cell of row) {
          const previous = run[run.length - 1];
          if (previous && (cell.x !== previous.x + 1 ||
              cell.elevation - elevationAt(cell.x, cell.y + 1, cell.layerName) !==
              previous.elevation - elevationAt(previous.x, previous.y + 1, previous.layerName))) {
            paintRun();
          }
          run.push(cell);
        }
        paintRun();
      }
    }

    function drawRockTop(context, cluster, definition, source, tileWidth, tileHeight,
      zoom, worldX, worldY, offsetX, offsetY) {
      const elevation = cluster[0].elevation;
      const rectangles = cluster.map(cell => {
        const x = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
        const groundY = (cell.y * tileHeight / zoom - worldY) * zoom + offsetY;
        return { x, y: groundY - elevation * zoom };
      });

      const bounds = rectangles.reduce((result, rect) => ({
        left: Math.min(result.left, rect.x),
        top: Math.min(result.top, rect.y),
        right: Math.max(result.right, rect.x + tileWidth),
        bottom: Math.max(result.bottom, rect.y + tileHeight)
      }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });

      context.save();
      context.beginPath();
      rectangles.forEach(rect => context.rect(rect.x, rect.y, tileWidth, tileHeight));
      context.clip();

      // Tile the source at a fixed world-space scale and origin. Neither the
      // cluster bounds nor its elevation can change the texture's size/phase.
      const patternWidth = source.width;
      const patternHeight = source.height;
      const firstWorldX = Math.floor((worldX + (bounds.left - offsetX) / zoom) / patternWidth) * patternWidth;
      const firstWorldY = Math.floor((worldY + (bounds.top - offsetY) / zoom) / patternHeight) * patternHeight;
      const lastWorldX = worldX + (bounds.right - offsetX) / zoom;
      const lastWorldY = worldY + (bounds.bottom - offsetY) / zoom;
      for (let y = firstWorldY; y < lastWorldY; y += patternHeight) {
        for (let x = firstWorldX; x < lastWorldX; x += patternWidth) {
          const screenX = (x - worldX) * zoom + offsetX;
          const screenY = (y - worldY) * zoom + offsetY;
          context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
            screenX, screenY, patternWidth * zoom, patternHeight * zoom);
        }
      }
      context.restore();
    }

    function getVisibleDrawables(scene, worldLeft, worldTop, worldRight, worldBottom) {
      const chunkSize = 16;
      const left = Math.floor(worldLeft / chunkSize);
      const top = Math.floor(worldTop / chunkSize);
      const right = Math.floor(worldRight / chunkSize);
      const bottom = Math.floor(worldBottom / chunkSize);
      const scratch = scene.drawableQueryScratch || (scene.drawableQueryScratch = []);
      const sources = scene.drawableQuerySources || (scene.drawableQuerySources = []);
      const offsets = scene.drawableQueryOffsets || (scene.drawableQueryOffsets = []);
      const stamp = (scene.drawableQueryStamp || 0) + 1;
      scene.drawableQueryStamp = stamp;
      scratch.length = 0;
      sources.length = 0;
      offsets.length = 0;

      const addSource = source => {
        if (!source || source.length === 0) return;
        sources.push(source);
        offsets.push(0);
      };

      addSource(scene.largeDrawableItems);
      for (let chunkY = top; chunkY <= bottom; chunkY += 1) {
        for (let chunkX = left; chunkX <= right; chunkX += 1) {
          addSource(scene.drawableChunks?.get(chunkX + ":" + chunkY));
        }
      }

      // Each spatial chunk is populated from the globally depth-sorted drawable
      // list. Merge those already-sorted lists instead of sorting all candidates
      // again on every fallback frame.
      while (true) {
        let bestSource = -1;
        let bestItem = null;
        for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
          const item = sources[sourceIndex][offsets[sourceIndex]];
          if (item && (!bestItem || item.depth < bestItem.depth)) {
            bestItem = item;
            bestSource = sourceIndex;
          }
        }
        if (bestSource < 0) break;
        offsets[bestSource] += 1;
        if (bestItem.drawableQueryStamp === stamp) continue;
        bestItem.drawableQueryStamp = stamp;
        const bounds = bestItem.bounds;
        if (bounds && bounds.maxX >= worldLeft && bounds.minX <= worldRight &&
            bounds.maxY >= worldTop && bounds.minY <= worldBottom) {
          scratch.push(bestItem);
        }
      }
      return scratch;
    }

    function drawVisibleShadowChunks(context, frontContext, scene, clusters,
      tileWidth, tileHeight, zoom, worldX, worldY, width, height, offsetX, offsetY, splitDepth) {
      const chunkSize = 16;
      const left = Math.floor((worldX - 2) / chunkSize);
      const top = Math.floor((worldY - 2) / chunkSize);
      const right = Math.floor((worldX + width / zoom + 2) / chunkSize);
      const bottom = Math.floor((worldY + height / zoom + 2) / chunkSize);
      const scratch = scene.shadowDrawScratch || (scene.shadowDrawScratch = {
        behindByCluster: new Map(),
        frontByCluster: new Map(),
        behindGroups: [],
        frontGroups: [],
        behindPool: [],
        frontPool: []
      });
      const behindByCluster = scratch.behindByCluster;
      const frontByCluster = scratch.frontByCluster;
      const behindGroups = scratch.behindGroups;
      const frontGroups = scratch.frontGroups;
      const behindPool = scratch.behindPool;
      const frontPool = scratch.frontPool;
      behindByCluster.clear();
      frontByCluster.clear();
      behindGroups.length = 0;
      frontGroups.length = 0;
      let behindPoolIndex = 0;
      let frontPoolIndex = 0;

      for (let chunkY = top; chunkY <= bottom; chunkY += 1) {
        for (let chunkX = left; chunkX <= right; chunkX += 1) {
          const chunk = scene.shadowChunks?.get(chunkX + ":" + chunkY);
          if (!chunk) continue;
          for (const cell of chunk.cells) {
            if (cell.x < worldX - 2 || cell.x > worldX + width / zoom + 2 ||
                cell.y < worldY - 2 || cell.y > worldY + height / zoom + 2) continue;
            const cluster = clusters[cell.clusterIndex];
            if (!cluster) continue;
            const isFront = splitDepth !== null && cluster.depth > splitDepth;
            const target = isFront ? frontByCluster : behindByCluster;
            const groups = isFront ? frontGroups : behindGroups;
            const pool = isFront ? frontPool : behindPool;
            let group = target.get(cell.clusterIndex);
            if (!group) {
              const poolIndex = isFront ? frontPoolIndex++ : behindPoolIndex++;
              group = pool[poolIndex] || (pool[poolIndex] = []);
              group.length = 0;
              target.set(cell.clusterIndex, group);
              groups.push(group);
            }
            group.push(cell);
          }
        }
      }

      for (const group of behindGroups) {
        drawRockClusterShadow(context, group, tileWidth, tileHeight,
          zoom, worldX, worldY, offsetX, offsetY);
      }
      for (const group of frontGroups) {
        drawRockClusterShadow(frontContext, group, tileWidth, tileHeight,
          zoom, worldX, worldY, offsetX, offsetY);
      }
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
        return getElevation(registry.get(neighbor.tileId));
      };

      if (!scene) {
        const rockCells = [];
        const propCells = [];
        const scanStartX = sceneCacheEnabled ? cacheStartX : startX;
        const scanStartY = sceneCacheEnabled ? cacheStartY : startY;
        const scanEndX = sceneCacheEnabled ? cacheEndX : endX;
        const scanEndY = sceneCacheEnabled ? cacheEndY : endY;

        for (let y = scanStartY; y < scanEndY; y += 1) {
          for (let x = scanStartX; x < scanEndX; x += 1) {
            const screenX = (x * map.tileWidth - worldX) * zoom + offsetX;
            const screenY = (y * map.tileHeight - worldY) * zoom + offsetY;
            const transform = transformFor(x, y);
            if (!sceneCacheEnabled && defaultTile && !map.getTile(x, y, "ground")) {
              drawTile(context, defaultTile, screenX, screenY, tileWidth, tileHeight, transform);
            }
            layerNames.forEach(layerName => {
              const cell = map.getTile(x, y, layerName);
              if (!cell) return;
              const definition = registry.get(cell.tileId);
              if (!definition) return;
              const elevation = getElevation(definition);
              if (elevation > 0) {
                if (view.skipElevated) return;
                rockCells.push({ x, y, cell, definition, layerName, elevation });
                return;
              }
              if (typeof view.tileFilter === "function" && !view.tileFilter(definition, cell, x, y, layerName)) return;
              if (definition.appearance?.renderMode === "prop") {
                propCells.push({ x, y, definition, layerName });
                return;
              }
              if (!sceneCacheEnabled) {
                drawTile(context, definition, screenX, screenY, tileWidth, tileHeight, transform);
              }
            });
          }
        }

        const pending = new Map(rockCells.map(item => [item.x + "," + item.y + "," + item.layerName, item]));
        const clusters = [];
        while (pending.size) {
          const first = pending.values().next().value;
          pending.delete(first.x + "," + first.y + "," + first.layerName);
          const cluster = [first];
          const queue = [first];
          while (queue.length) {
            const current = queue.pop();
            for (let direction = 0; direction < 4; direction += 1) {
              let nx = current.x;
              let ny = current.y;
              if (direction === 0) nx += 1;
              else if (direction === 1) nx -= 1;
              else if (direction === 2) ny += 1;
              else ny -= 1;
              const key = nx + "," + ny + "," + current.layerName;
              const neighbor = pending.get(key);
              if (neighbor && neighbor.cell.tileId === first.cell.tileId &&
                  neighbor.elevation === first.elevation) {
                pending.delete(key);
                cluster.push(neighbor);
                queue.push(neighbor);
              }
            }
          }
          const grouped = { cells: cluster, definition: first.definition };
          if (typeof view.clusterFilter !== "function" || view.clusterFilter(grouped)) {
            const clusterIndex = clusters.length;
            let maxY = -Infinity;
            for (const cell of cluster) {
              cell.clusterIndex = clusterIndex;
              if (cell.y > maxY) maxY = cell.y;
            }
            grouped.depth = maxY * map.tileHeight + map.tileHeight * 0.43;
            clusters.push(grouped);
          }
        }

        // Pre-group diagonal shadow silhouettes. During movement, groups are
        // only split into back/front cell lists; no flood-fill is repeated.
        const shadowPending = new Map();
        for (const cluster of clusters) {
          for (const cell of cluster.cells) {
            shadowPending.set(cell.x + "," + cell.y + "," + cell.layerName, cell);
          }
        }
        const shadowGroups = [];
        while (shadowPending.size) {
          const first = shadowPending.values().next().value;
          shadowPending.delete(first.x + "," + first.y + "," + first.layerName);
          const group = [first];
          const queue = [first];
          while (queue.length) {
            const current = queue.pop();
            for (let dy = -1; dy <= 1; dy += 1) {
              for (let dx = -1; dx <= 1; dx += 1) {
                if (dx === 0 && dy === 0) continue;
                const key = (current.x + dx) + "," + (current.y + dy) + "," + current.layerName;
                const neighbor = shadowPending.get(key);
                if (neighbor && neighbor.cell.tileId === first.cell.tileId &&
                    neighbor.elevation === first.elevation) {
                  shadowPending.delete(key);
                  group.push(neighbor);
                  queue.push(neighbor);
                }
              }
            }
          }
          shadowGroups.push(group);
        }

        // A connected rock formation may span hundreds of tiles. Keeping it
        // as one drawable makes its bounding box enormous, so the bitmap cache
        // rejects it and redraws the whole visible formation on every frame.
        // Split only the drawable representation into spatial pieces; the
        // original clusters remain intact for shadow grouping and depth logic.
        const DRAWABLE_FRAGMENT_TILES = 12;
        const rockDrawables = [];
        for (const cluster of clusters) {
          const fragments = new Map();
          for (const cell of cluster.cells) {
            const chunkX = Math.floor(cell.x / DRAWABLE_FRAGMENT_TILES);
            const chunkY = Math.floor(cell.y / DRAWABLE_FRAGMENT_TILES);
            const key = chunkX + ":" + chunkY;
            let cells = fragments.get(key);
            if (!cells) {
              cells = [];
              fragments.set(key, cells);
            }
            cells.push(cell);
          }
          for (const cells of fragments.values()) {
            rockDrawables.push({
              type: "rock",
              depth: cluster.depth * zoom,
              cluster: { ...cluster, cells }
            });
          }
        }
        const drawables = [
          ...rockDrawables,
          ...propCells.map(prop => ({
            type: "prop",
            depth: (prop.y * map.tileHeight + map.tileHeight * 0.5) * zoom,
            prop
          }))
        ].sort((a, b) => a.depth - b.depth);

        // Drawable bounds do not depend on the robot's depth split. Calculate
        // them once with the prepared scene instead of rescanning every cluster
        // whenever a new behind/front bitmap variant is needed.
        const drawableBounds = {
          minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
          maxElevation: 0
        };
        for (const item of drawables) {
          const itemBounds = {
            minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
            maxElevation: 0
          };
          if (item.type === "prop") {
            const prop = item.prop;
            itemBounds.minX = itemBounds.maxX = prop.x;
            itemBounds.minY = itemBounds.maxY = prop.y;
          } else {
            for (const cell of item.cluster.cells) {
              itemBounds.minX = Math.min(itemBounds.minX, cell.x);
              itemBounds.minY = Math.min(itemBounds.minY, cell.y);
              itemBounds.maxX = Math.max(itemBounds.maxX, cell.x);
              itemBounds.maxY = Math.max(itemBounds.maxY, cell.y);
              itemBounds.maxElevation = Math.max(itemBounds.maxElevation, cell.elevation || 0);
            }
          }
          item.bounds = itemBounds;
          drawableBounds.minX = Math.min(drawableBounds.minX, itemBounds.minX);
          drawableBounds.minY = Math.min(drawableBounds.minY, itemBounds.minY);
          drawableBounds.maxX = Math.max(drawableBounds.maxX, itemBounds.maxX);
          drawableBounds.maxY = Math.max(drawableBounds.maxY, itemBounds.maxY);
          drawableBounds.maxElevation = Math.max(drawableBounds.maxElevation, itemBounds.maxElevation);
        }
        // Index drawable bounds by spatial chunk. Very large objects are kept
        // separately so viewport fallback never scans every off-screen object.
        const DRAWABLE_CHUNK_TILES = 16;
        const MAX_DRAWABLE_CHUNKS_PER_ITEM = 256;
        const drawableChunks = new Map();
        const largeDrawableItems = [];
        for (const item of drawables) {
          const bounds = item.bounds;
          const minChunkX = Math.floor(bounds.minX / DRAWABLE_CHUNK_TILES);
          const minChunkY = Math.floor(bounds.minY / DRAWABLE_CHUNK_TILES);
          const maxChunkX = Math.floor(bounds.maxX / DRAWABLE_CHUNK_TILES);
          const maxChunkY = Math.floor(bounds.maxY / DRAWABLE_CHUNK_TILES);
          const chunkCount = (maxChunkX - minChunkX + 1) * (maxChunkY - minChunkY + 1);
          if (chunkCount > MAX_DRAWABLE_CHUNKS_PER_ITEM) {
            largeDrawableItems.push(item);
            continue;
          }
          for (let chunkY = minChunkY; chunkY <= maxChunkY; chunkY += 1) {
            for (let chunkX = minChunkX; chunkX <= maxChunkX; chunkX += 1) {
              const key = chunkX + ":" + chunkY;
              let chunk = drawableChunks.get(key);
              if (!chunk) {
                chunk = [];
                drawableChunks.set(key, chunk);
              }
              chunk.push(item);
            }
          }
        }

        // Index shadow cells spatially once. The bitmap fallback then visits only
        // chunks intersecting the viewport instead of scanning every shadow group
        // on every animation frame.
        const SHADOW_CHUNK_TILES = 16;
        const shadowChunks = new Map();
        for (const group of shadowGroups) {
          for (const cell of group) {
            const chunkX = Math.floor(cell.x / SHADOW_CHUNK_TILES);
            const chunkY = Math.floor(cell.y / SHADOW_CHUNK_TILES);
            const key = chunkX + ":" + chunkY;
            let chunk = shadowChunks.get(key);
            if (!chunk) {
              chunk = { x: chunkX, y: chunkY, cells: [] };
              shadowChunks.set(key, chunk);
            }
            chunk.cells.push(cell);
          }
        }
        scene = { clusters, propCells, shadowGroups, shadowChunks, drawables, drawableBounds,
          drawableChunks, largeDrawableItems, bitmapCachePixels: 0 };
        if (sceneCacheEnabled) {
          activePreparedScenes.add(scene);
          mapSceneCaches.set(cacheKey, scene);
          while (mapSceneCaches.size > 4) {
            const oldestKey = mapSceneCaches.keys().next().value;
            const oldestScene = mapSceneCaches.get(oldestKey);
            mapSceneCaches.delete(oldestKey);
            releasePreparedScene(oldestScene);
          }
        }
      }

      renderStats.prepareMs = scene ? (scene === (sceneCacheEnabled ? mapSceneCaches.get(cacheKey) : null) && renderStats.cacheHit ? 0 : clock() - prepareStartedAt) : clock() - prepareStartedAt;
      const { clusters, propCells, shadowGroups, drawables } = scene;
      renderStats.clusters = clusters.length;
      renderStats.shadowGroups = shadowGroups.length;
      renderStats.drawables = drawables.length;
      const shadowStartedAt = clock();
      if (sceneCacheEnabled) {
        const splitDepth = depthSplit ? (Number(depthSplit.splitY) || 0) : Infinity;
        const bitmaps = getCachedShadowBitmaps(scene, splitDepth, tileWidth, tileHeight, zoom);
        renderStats.shadowCacheHit = bitmaps.cacheHit;
        renderStats.shadowFallbackGroups = bitmaps.fallbackBehind.length + bitmaps.fallbackFront.length;
        renderStats.shadowBitmapCount = bitmaps.behind.length + bitmaps.front.length;
        if (bitmaps.behind && (!depthSplit || bitmaps.front || !frontContext)) {
          for (const bitmap of bitmaps.behind) {
            drawShadowBitmap(context, bitmap, width, height, zoom,
              worldX, worldY, offsetX, offsetY);
          }
          for (const group of bitmaps.fallbackBehind) {
            drawRockClusterShadow(context, group, tileWidth, tileHeight,
              zoom, worldX, worldY, offsetX, offsetY);
          }
          if (depthSplit) {
            for (const bitmap of bitmaps.front) {
              drawShadowBitmap(frontContext, bitmap, width, height, zoom,
                worldX, worldY, offsetX, offsetY);
            }
            for (const group of bitmaps.fallbackFront) {
              drawRockClusterShadow(frontContext, group, tileWidth, tileHeight,
                zoom, worldX, worldY, offsetX, offsetY);
            }
          }
        } else {
          // Oversized shadow surfaces use the spatial index, not a full-world scan.
          drawVisibleShadowChunks(context, frontContext, scene, clusters,
            tileWidth, tileHeight, zoom, worldX, worldY, width, height,
            offsetX, offsetY, depthSplit ? splitDepth : null);
        }
      } else {
        const splitDepth = depthSplit ? (Number(depthSplit.splitY) || 0) : null;
        drawVisibleShadowChunks(context, frontContext, scene, clusters,
          tileWidth, tileHeight, zoom, worldX, worldY, width, height,
          offsetX, offsetY, splitDepth);
      }

      renderStats.shadowMs = clock() - shadowStartedAt;
      const drawableStartedAt = clock();
      if (sceneCacheEnabled) {
        const splitDepth = depthSplit ? (Number(depthSplit.splitY) || 0) : Infinity;
        const bitmaps = getCachedDrawableBitmaps(scene, splitDepth, tileWidth, tileHeight,
          zoom, map, elevationAt, transformFor);
        if (bitmaps) {
          renderStats.drawableCacheHit = bitmaps.cacheHit;
          renderStats.drawableFallbackItems = bitmaps.fallbackBehind.length + bitmaps.fallbackFront.length;
          renderStats.drawableBitmapCount = bitmaps.behind.length + bitmaps.front.length;
          drawDrawableOperations(context, bitmaps.behindOps, frontContext,
            splitDepth, width, height, zoom, worldX, worldY, offsetX, offsetY,
            map, elevationAt, transformFor);
          if (depthSplit) {
            drawDrawableOperations(context, bitmaps.frontOps, frontContext,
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
          const visibleDrawables = getVisibleDrawables(scene, viewLeft, viewTop, viewRight, viewBottom);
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
            drawRockSideFaces(targetContext, cluster.cells, cluster.definition, source,
              tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, elevationAt, transformFor);
            drawRockTop(targetContext, cluster.cells, cluster.definition, source,
              tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY);
          }
        }
      } else {
        // Fallback for uncached renderer callers.
        const visibleDrawables = getVisibleDrawables(scene,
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
          drawRockSideFaces(targetContext, cluster.cells, cluster.definition, source,
            tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, elevationAt, transformFor);
          drawRockTop(targetContext, cluster.cells, cluster.definition, source,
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
