((root, factory) => {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.ShadowRenderer = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  function createRenderer(options) {
    const bitmapCache = options?.bitmapCache;
    const lighting = root?.KnowcraftTileWorld?.Lighting;
    if (!lighting) throw new Error("Lighting config must load before shadow renderer");
    if (!bitmapCache) throw new Error("Shadow renderer requires the shared bitmap cache");

      function drawRockClusterShadow(context, cluster, tileWidth, tileHeight,
        zoom, worldX, worldY, offsetX, offsetY, frontContext, splitDepth, shadowMaskContext) {
        const elevation = cluster[0]?.elevation || 0;
        if (!cluster.length || elevation <= 0) return;
        const direction = lighting.getShadowDirection();
        let maxCellY = -Infinity;
        for (const cell of cluster) maxCellY = Math.max(maxCellY, cell.y);
        const sourceDepth = (maxCellY * tileHeight / zoom + tileHeight / zoom * 0.43) * zoom;
        for (let step = 8; step >= 1; step -= 1) {
          const shadowDepth = sourceDepth +
            direction.y * (elevation * zoom * 0.42 + step * tileHeight * 0.17);
          const target = splitDepth !== null && shadowDepth > splitDepth ? frontContext : context;
          const targets = shadowMaskContext && shadowMaskContext !== target
            ? [target, shadowMaskContext] : [target];
          for (const drawContext of targets) {
            if (!drawContext) continue;
            drawContext.save();
            drawContext.globalAlpha = 0.025 + (9 - step) * 0.012;
            drawContext.fillStyle = "#171a20";
            drawContext.beginPath();
            for (const cell of cluster) {
              const x = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX
                + direction.x * (elevation * zoom * 0.72 + step * tileWidth * 0.17);
              const y = (cell.y * tileHeight / zoom - worldY) * zoom + offsetY
                + direction.y * (elevation * zoom * 0.42 + step * tileHeight * 0.17);
              drawContext.rect(x, y, tileWidth, tileHeight);
            }
            drawContext.fill();
            drawContext.restore();
          }
        }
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
        const direction = lighting.getShadowDirection();
        for (const cell of cells) {
          const elevation = cell.elevation || 0;
          const x = cell.x * tileWidth;
          const y = cell.y * tileHeight;
          const shadowX = direction.x * (elevation * zoom * 0.48 + 5 * tileWidth * 0.13);
          const shadowY = direction.y * (elevation * zoom * 0.28 + 5 * tileHeight * 0.075);
          left = Math.min(left, x, x + shadowX);
          top = Math.min(top, y, y + shadowY);
          right = Math.max(right, x + tileWidth, x + shadowX + tileWidth);
          bottom = Math.max(bottom, y + tileHeight, y + shadowY + tileHeight);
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

      function getCachedShadowBitmaps(scene, tileWidth, tileHeight, zoom) {
        // Prepare immutable shadow groups by their source depth. The player's
        // depth is consulted only while compositing each cached group.
        const cacheKey = "sun-" + lighting.sunAngleDegrees;
        if (!scene.shadowBitmapCache) scene.shadowBitmapCache = new Map();
        const existing = scene.shadowBitmapCache.get(cacheKey);
        if (existing) {
          scene.shadowBitmapCache.delete(cacheKey);
          scene.shadowBitmapCache.set(cacheKey, existing);
          bitmapCache.touch(existing);
          return { ...existing, cacheHit: true };
        }

        const CHUNK_TILES = 16;
        const bucketsByDepth = new Map();
        for (const shadowGroup of scene.shadowGroups) {
          const depthGroups = new Map();
          for (const cell of shadowGroup) {
            const cluster = scene.clusters[cell.clusterIndex];
            if (!cluster) continue;
            let cells = depthGroups.get(cluster.depth);
            if (!cells) {
              cells = [];
              depthGroups.set(cluster.depth, cells);
            }
            cells.push(cell);
          }
          for (const [depth, cells] of depthGroups) {
            const chunkGroups = new Map();
            for (const cell of cells) {
              const key = Math.floor(cell.x / CHUNK_TILES) + ":" +
                Math.floor(cell.y / CHUNK_TILES);
              let chunk = chunkGroups.get(key);
              if (!chunk) {
                chunk = [];
                chunkGroups.set(key, chunk);
              }
              chunk.push(cell);
            }
            let buckets = bucketsByDepth.get(depth);
            if (!buckets) {
              buckets = new Map();
              bucketsByDepth.set(depth, buckets);
            }
            for (const [key, chunk] of chunkGroups) {
              let bucket = buckets.get(key);
              if (!bucket) {
                bucket = { depth, groups: [] };
                buckets.set(key, bucket);
              }
              // Preserve the original shadow-group boundary: elevation and
              // silhouette compositing are performed per original group.
              bucket.groups.push(chunk);
            }
          }
        }

        const operations = [];
        const bitmaps = [];
        const fallbackGroups = [];
        let pixelCount = 0;
        for (const buckets of bucketsByDepth.values()) {
          for (const bucket of buckets.values()) {
            const bitmap = createShadowBitmap(bucket.groups, tileWidth, tileHeight, zoom);
            if (bitmap) {
              bitmap.depth = bucket.depth;
              bitmaps.push(bitmap);
              operations.push({ bitmap, depth: bucket.depth });
              pixelCount += bitmap.width * bitmap.height;
            } else {
              for (const group of bucket.groups) {
                const fallback = { cells: group, depth: bucket.depth };
                fallbackGroups.push(fallback);
                operations.push({ group: fallback, depth: bucket.depth });
              }
            }
          }
        }
        operations.sort((a, b) => a.depth - b.depth);
        const cached = { bitmaps, fallbackGroups, operations, pixelCount };
        if (!bitmapCache.retain(scene, "shadowBitmapCache", cacheKey, cached)) {
          for (const bitmap of bitmaps) {
            bitmap.canvas.width = 0;
            bitmap.canvas.height = 0;
          }
          cached.bitmaps = [];
          cached.pixelCount = 0;
          cached.operations = [];
          for (const buckets of bucketsByDepth.values()) {
            for (const bucket of buckets.values()) {
              for (const group of bucket.groups) {
                const fallback = { cells: group, depth: bucket.depth };
                cached.fallbackGroups.push(fallback);
                cached.operations.push({ group: fallback, depth: bucket.depth });
              }
            }
          }
          cached.operations.sort((a, b) => a.depth - b.depth);
          scene.shadowBitmapCache.set(cacheKey, cached);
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

      function buildShadowPathChunks(scene, clusters) {
        if (typeof Path2D === "undefined") return null;
        const pathsByChunk = new Map();
        for (const [chunkKey, chunk] of scene.shadowChunks || []) {
          const byClusterRow = new Map();
          for (const cell of chunk.cells) {
            const clusterIndex = cell.clusterIndex;
            const cluster = clusters[clusterIndex];
            if (!cluster || !cluster.cells?.length) continue;
            const rowKey = clusterIndex + ":" + cell.y;
            let pathEntry = byClusterRow.get(rowKey);
            if (!pathEntry) {
              pathEntry = {
                clusterIndex,
                rowY: cell.y,
                minX: cell.x,
                maxX: cell.x,
                path: new Path2D()
              };
              byClusterRow.set(rowKey, pathEntry);
            }
            pathEntry.minX = Math.min(pathEntry.minX, cell.x);
            pathEntry.maxX = Math.max(pathEntry.maxX, cell.x);
            pathEntry.path.rect(cell.x, cell.y, 1, 1);
          }
          if (!byClusterRow.size) continue;
          const entries = [];
          const [chunkX, chunkY] = chunkKey.split(":").map(Number);
          for (const pathEntry of byClusterRow.values()) {
            const cluster = clusters[pathEntry.clusterIndex];
            entries.push({
              clusterIndex: pathEntry.clusterIndex,
              chunkX,
              chunkY,
              minX: pathEntry.minX,
              maxX: pathEntry.maxX,
              cellWidth: pathEntry.maxX - pathEntry.minX + 1,
              maxY: pathEntry.rowY,
              rowY: pathEntry.rowY,
              elevation: cluster.cells[0]?.elevation || 0,
              path: pathEntry.path
            });
          }
          pathsByChunk.set(chunkKey, entries);
        }
        scene.shadowPathChunks = pathsByChunk;
        return pathsByChunk;
      }

      function getShadowSilhouetteCache(scene, pathChunks, tileWidth, tileHeight, zoom) {
        const baseTileWidth = tileWidth / zoom;
        const baseTileHeight = tileHeight / zoom;
        const cacheKey = [
          "silhouette-v1",
          lighting.sunAngleDegrees,
          baseTileWidth.toFixed(3),
          baseTileHeight.toFixed(3)
        ].join(":");
        if (!scene.shadowBitmapCache) scene.shadowBitmapCache = new Map();
        const existing = scene.shadowBitmapCache.get(cacheKey);
        if (existing) {
          bitmapCache.touch(existing);
          return existing;
        }

        const bitmaps = [];
        let pixelCount = 0;
        const createCanvas = (width, height) => {
          if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
          if (typeof document !== "undefined") {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            return canvas;
          }
          return null;
        };

        for (const entries of pathChunks.values()) {
          for (const entry of entries) {
            const pixelWidth = Math.max(1, Math.ceil(entry.cellWidth * baseTileWidth));
            const pixelHeight = Math.max(1, Math.ceil(baseTileHeight));
            if (pixelWidth * pixelHeight > 4000000) continue;
            const canvas = createCanvas(pixelWidth, pixelHeight);
            if (!canvas) continue;
            const bitmapContext = canvas.getContext("2d");
            if (!bitmapContext) {
              canvas.width = 0;
              canvas.height = 0;
              continue;
            }
            bitmapContext.scale(baseTileWidth, baseTileHeight);
            bitmapContext.translate(-entry.minX, -entry.rowY);
            bitmapContext.fillStyle = "#171a20";
            bitmapContext.fill(entry.path);
            const bitmap = { canvas, pixelWidth, pixelHeight };
            entry.shadowSilhouette = bitmap;
            bitmaps.push(bitmap);
            pixelCount += pixelWidth * pixelHeight;
          }
        }

        const cached = { bitmaps, pixelCount };
        if (!bitmapCache.retain(scene, "shadowBitmapCache", cacheKey, cached)) {
          for (const bitmap of bitmaps) {
            bitmap.canvas.width = 0;
            bitmap.canvas.height = 0;
          }
          for (const entries of pathChunks.values()) {
            for (const entry of entries) entry.shadowSilhouette = null;
          }
          return null;
        }
        return cached;
      }

      function drawShadowPathTarget(target, entry, tileWidth, tileHeight, zoom,
        worldX, worldY, offsetX, offsetY, direction, splitDepth, targetLayer, stats) {
        if (!target) return;
        const elevation = entry.elevation;
        target.save();
        target.scale(tileWidth, tileHeight);
        target.translate(
          (offsetX - worldX * zoom + direction.x * (elevation * zoom * 0.72 + 8 * tileWidth * 0.17)) / tileWidth,
          (offsetY - worldY * zoom + direction.y * (elevation * zoom * 0.42 + 8 * tileHeight * 0.17)) / tileHeight
        );
        target.fillStyle = "#171a20";
        for (let step = 8; step >= 1; step -= 1) {
          const shadowDepth =
            (entry.maxY * tileHeight / zoom + tileHeight / zoom * 0.43) * zoom +
            direction.y * (elevation * zoom * 0.42 + step * tileHeight * 0.17);
          const stepIsFront = splitDepth !== null && shadowDepth > splitDepth;
          const includeStep = targetLayer === "all" || splitDepth === null ||
            (targetLayer === "front" ? stepIsFront : !stepIsFront);
          if (includeStep) {
            target.globalAlpha = 0.025 + (9 - step) * 0.012;
            target.fill(entry.path);
            stats.drawCalls += 1;
          }
          if (step > 1) target.translate(-direction.x * 0.17, -direction.y * 0.17);
        }
        target.restore();
        stats.targetPasses += 1;
      }

      function drawShadowPath(context, frontContext, maskContext, entry,
        tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, splitDepth, stats) {
        if (!entry || entry.elevation <= 0) return;
        const direction = lighting.getShadowDirection();
        const bitmap = entry.shadowSilhouette;
        if (!bitmap?.canvas || bitmap.canvas.width <= 0 || bitmap.canvas.height <= 0) {
          const hasSplitLayer = splitDepth !== null && frontContext && frontContext !== context;
          const backLayer = maskContext === context ? "all" : "back";
          drawShadowPathTarget(context, entry, tileWidth, tileHeight, zoom,
            worldX, worldY, offsetX, offsetY, direction, splitDepth, backLayer, stats);
          if (hasSplitLayer) {
            const frontLayer = maskContext === frontContext ? "all" : "front";
            drawShadowPathTarget(frontContext, entry, tileWidth, tileHeight, zoom,
              worldX, worldY, offsetX, offsetY, direction, splitDepth, frontLayer, stats);
          }
          if (maskContext && maskContext !== context && maskContext !== frontContext) {
            drawShadowPathTarget(maskContext, entry, tileWidth, tileHeight, zoom,
              worldX, worldY, offsetX, offsetY, direction, null, "all", stats);
          }
          return;
        }

        const baseTileWidth = tileWidth / zoom;
        const baseTileHeight = tileHeight / zoom;
        const worldScreenX = (entry.minX * baseTileWidth - worldX) * zoom + offsetX;
        const worldScreenY = (entry.rowY * baseTileHeight - worldY) * zoom + offsetY;
        const drawStep = (target, step) => {
          if (!target) return;
          const alpha = 0.025 + (9 - step) * 0.012;
          target.globalAlpha = alpha;
          target.drawImage(bitmap.canvas,
            worldScreenX + direction.x * (entry.elevation * zoom * 0.72 + step * tileWidth * 0.17),
            worldScreenY + direction.y * (entry.elevation * zoom * 0.42 + step * tileHeight * 0.17),
            entry.cellWidth * tileWidth, tileHeight);
          stats.drawCalls += 1;
          stats.targetPasses += 1;
        };

        const hasSplitLayer = splitDepth !== null && frontContext && frontContext !== context;
        for (let step = 8; step >= 1; step -= 1) {
          const shadowDepth =
            (entry.maxY * tileHeight / zoom + tileHeight / zoom * 0.43) * zoom +
            direction.y * (entry.elevation * zoom * 0.42 + step * tileHeight * 0.17);
          const target = hasSplitLayer && shadowDepth > splitDepth ? frontContext : context;
          target.save();
          drawStep(target, step);
          target.restore();
          if (maskContext && maskContext !== target) {
            maskContext.save();
            drawStep(maskContext, step);
            maskContext.restore();
          }
        }
      }

      function drawVisibleShadowChunks(context, frontContext, scene, clusters,
        tileWidth, tileHeight, zoom, worldX, worldY, width, height, offsetX, offsetY, splitDepth, shadowMaskContext) {
        const chunkSize = 16;
        // Spatial shadow chunks and cell positions are in tiles, while camera
        // offsets are pixels and tileWidth/tileHeight already include zoom.
        const baseTileWidth = tileWidth / zoom;
        const baseTileHeight = tileHeight / zoom;
        const worldLeftTile = worldX / baseTileWidth;
        const worldTopTile = worldY / baseTileHeight;
        const viewRightTile = worldLeftTile + width / tileWidth;
        const viewBottomTile = worldTopTile + height / tileHeight;
        const left = Math.floor((worldLeftTile - 2) / chunkSize);
        const top = Math.floor((worldTopTile - 2) / chunkSize);
        const right = Math.floor((viewRightTile + 2) / chunkSize);
        const bottom = Math.floor((viewBottomTile + 2) / chunkSize);

        // Path2D retains shadow geometry in world-tile coordinates. It is not a
        // bitmap cache: camera movement and player depth only affect transforms
        // and the target layer. The paths live as long as the prepared scene.
        const profiler = root?.KnowcraftWorldProfiler;
        const pathBuildStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
        const hadPathChunks = Boolean(scene.shadowPathChunks);
        const pathChunks = scene.shadowPathChunks || buildShadowPathChunks(scene, clusters);
        const pathBuildMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - pathBuildStartedAt;
        if (!hadPathChunks && pathChunks) {
          profiler?.record("render.rock-shadow-path-build", pathBuildMs, {
            chunks: pathChunks.size, sourceClusters: clusters.length
          });
          if (silhouetteCache) {
            profiler?.gauge("render.shadow-silhouette-cache-bitmaps", silhouetteCache.bitmaps.length);
            profiler?.gauge("render.shadow-silhouette-cache-pixels", silhouetteCache.pixelCount);
          }
        }
        if (pathChunks) {
          const silhouetteCache = getShadowSilhouetteCache(scene, pathChunks, tileWidth, tileHeight, zoom);
          const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
          const pathDrawStartedAt = clock();
          const scratch = scene.shadowPathDrawScratch || (scene.shadowPathDrawScratch = []);
          scratch.length = 0;
          const queryStartedAt = clock();
          for (let chunkY = top; chunkY <= bottom; chunkY += 1) {
            for (let chunkX = left; chunkX <= right; chunkX += 1) {
              const entries = pathChunks.get(chunkX + ":" + chunkY);
              if (!entries) continue;
              for (const entry of entries) scratch.push(entry);
            }
          }
          profiler?.record("render.rock-shadow-path-query", clock() - queryStartedAt, {
            visiblePathEntries: scratch.length, visitedChunks: Math.max(0, right - left + 1) * Math.max(0, bottom - top + 1)
          });
          // Keep each cluster's pieces together, matching the former
          // per-cluster compositing order while avoiding per-frame cell grouping.
          const sortStartedAt = clock();
          scratch.sort((a, b) =>
            a.clusterIndex - b.clusterIndex ||
            a.chunkY - b.chunkY || a.chunkX - b.chunkX
          );
          profiler?.record("render.rock-shadow-path-sort", clock() - sortStartedAt, {
            visiblePathEntries: scratch.length
          });
          const drawStats = { drawCalls: 0, targetPasses: 0 };
          const compositeStartedAt = clock();
          for (const entry of scratch) {
            drawShadowPath(context, frontContext, shadowMaskContext, entry,
              tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, splitDepth, drawStats);
          }
          profiler?.record("render.rock-shadow-path-composite", clock() - compositeStartedAt, {
            visiblePathEntries: scratch.length, drawCalls: drawStats.drawCalls,
            targetPasses: drawStats.targetPasses
          });
          profiler?.record("render.rock-shadow-path-draw", clock() - pathDrawStartedAt,
            { visiblePathEntries: scratch.length, pathChunks: pathChunks.size,
              drawCalls: drawStats.drawCalls, targetPasses: drawStats.targetPasses });
          profiler?.gauge("render.visible-shadow-path-entries", scratch.length);
          profiler?.gauge("render.shadow-path-draw-calls", drawStats.drawCalls);
          profiler?.gauge("render.shadow-path-target-passes", drawStats.targetPasses);
          profiler?.gauge("render.shadow-path-chunks", pathChunks.size);
          return;
        }

        // Compatibility fallback for browsers without Path2D.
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
              if (cell.x < worldLeftTile - 2 || cell.x > viewRightTile + 2 ||
                  cell.y < worldTopTile - 2 || cell.y > viewBottomTile + 2) continue;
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
            zoom, worldX, worldY, offsetX, offsetY, frontContext, splitDepth, shadowMaskContext);
        }
        for (const group of frontGroups) {
          drawRockClusterShadow(context, group, tileWidth, tileHeight,
            zoom, worldX, worldY, offsetX, offsetY, frontContext, splitDepth, shadowMaskContext);
        }
      }

    return Object.freeze({
      drawRockClusterShadow,
      getCachedShadowBitmaps,
      drawShadowBitmap,
      drawVisibleShadowChunks
    });
  }

  return Object.freeze({ createRenderer });
});
