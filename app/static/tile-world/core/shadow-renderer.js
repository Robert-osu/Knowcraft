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
    // Reusable viewport surfaces for the normal and compatibility routes.
    let shadowOutputViewportCanvas = null;
    let shadowCompositeBatchCanvas = null;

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
          // Avoid rebuilding and rejecting the same over-budget cache every frame.
          scene.shadowBitmapCache.set(cacheKey, { bitmaps: [], pixelCount: 0, disabled: true });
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

      function createShadowCanvas(width, height) {
        if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
        if (typeof document !== "undefined") {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          return canvas;
        }
        return null;
      }

      function getShadowComposite(scene, entry, silhouette, tileWidth, tileHeight,
        zoom, splitDepth, frontContext, direction, stats) {
        const baseTileWidth = tileWidth / zoom;
        const baseTileHeight = tileHeight / zoom;
        const hasDepthSplit = splitDepth !== null && frontContext;
        // In the common no-depth-split route, the composite signature is
        // independent of the eight per-step offsets. Reuse the entry-local
        // reference before rebuilding those offsets or looking up the Map.
        if (!hasDepthSplit) {
          const sunAngle = lighting.sunAngleDegrees;
          const retained = entry.shadowComposite;
          // The path entry itself identifies its cluster/chunk/row. Compare only
          // the mutable rendering parameters here, avoiding a per-frame key
          // array, string formatting, and Map lookup for the common cache hit.
          if (entry.shadowCompositeSunAngle === sunAngle &&
              entry.shadowCompositeBaseTileWidth === baseTileWidth &&
              entry.shadowCompositeBaseTileHeight === baseTileHeight &&
              entry.shadowCompositeZoom === zoom &&
              retained?.back?.width > 0 && retained.back.height > 0) {
            bitmapCache.touch(retained);
            stats.compositeCacheHits += 1;
            stats.compositeCachePixels += retained.pixelCount;
            return retained;
          }
          const fastCacheKey = [
            "shadow-composite-v1",
            sunAngle,
            baseTileWidth.toFixed(3),
            baseTileHeight.toFixed(3),
            zoom.toFixed(3),
            entry.chunkX,
            entry.chunkY,
            entry.clusterIndex,
            entry.rowY,
            "00000000"
          ].join(":");
          const cached = scene.shadowCompositeCache?.get(fastCacheKey);
          if (cached) {
            bitmapCache.touch(cached);
            entry.shadowCompositeCacheKey = fastCacheKey;
            entry.shadowComposite = cached;
            entry.shadowCompositeSunAngle = sunAngle;
            entry.shadowCompositeBaseTileWidth = baseTileWidth;
            entry.shadowCompositeBaseTileHeight = baseTileHeight;
            entry.shadowCompositeZoom = zoom;
            stats.compositeCacheHits += 1;
            stats.compositeCachePixels += cached.pixelCount;
            return cached;
          }
        }
        const steps = [];
        let minOffsetX = Infinity;
        let minOffsetY = Infinity;
        let maxOffsetX = -Infinity;
        let maxOffsetY = -Infinity;
        let splitKey = "";

        for (let step = 8; step >= 1; step -= 1) {
          const offsetX = direction.x * (entry.elevation * 0.72 + step * baseTileWidth * 0.17);
          const offsetY = direction.y * (entry.elevation * 0.42 + step * baseTileHeight * 0.17);
          const shadowDepth =
            (entry.maxY * tileHeight / zoom + tileHeight / zoom * 0.43) * zoom +
            direction.y * (entry.elevation * zoom * 0.42 + step * tileHeight * 0.17);
          const isFront = Boolean(hasDepthSplit && shadowDepth > splitDepth);
          steps.push({ step, offsetX, offsetY, isFront });
          splitKey += isFront ? "1" : "0";
          minOffsetX = Math.min(minOffsetX, offsetX);
          minOffsetY = Math.min(minOffsetY, offsetY);
          maxOffsetX = Math.max(maxOffsetX, offsetX);
          maxOffsetY = Math.max(maxOffsetY, offsetY);
        }

        const cacheKey = [
          "shadow-composite-v1",
          lighting.sunAngleDegrees,
          baseTileWidth.toFixed(3),
          baseTileHeight.toFixed(3),
          zoom.toFixed(3),
          entry.chunkX,
          entry.chunkY,
          entry.clusterIndex,
          entry.rowY,
          splitKey
        ].join(":");
        if (!scene.shadowCompositeCache) scene.shadowCompositeCache = new Map();
        const cached = scene.shadowCompositeCache.get(cacheKey);
        if (cached) {
          bitmapCache.touch(cached);
          entry.shadowCompositeCacheKey = cacheKey;
          entry.shadowComposite = cached;
          stats.compositeCacheHits += 1;
          stats.compositeCachePixels += cached.pixelCount;
          return cached;
        }

        const buildStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
        const pixelWidth = Math.max(1, Math.ceil(
          entry.cellWidth * baseTileWidth + maxOffsetX - minOffsetX
        ));
        const pixelHeight = Math.max(1, Math.ceil(
          baseTileHeight + maxOffsetY - minOffsetY
        ));
        if (pixelWidth * pixelHeight > 4000000) return null;

        const createLayer = () => {
          const canvas = createShadowCanvas(pixelWidth, pixelHeight);
          if (!canvas) return null;
          const context = canvas.getContext("2d");
          if (!context) {
            canvas.width = 0;
            canvas.height = 0;
            return null;
          }
          return { canvas, context, pixelWidth, pixelHeight };
        };
        const hasFrontSteps = steps.some(item => item.isFront);
        const hasBackSteps = steps.some(item => !item.isFront);
        const allLayer = createLayer();
        // Without a depth split, the complete shadow and its back layer are
        // identical. Reuse one bitmap instead of retaining a duplicate.
        const backLayer = hasDepthSplit ? createLayer() : allLayer;
        const frontLayer = hasFrontSteps ? createLayer() : null;
        if (!allLayer || !backLayer || (hasFrontSteps && !frontLayer)) {
          for (const layer of new Set([allLayer, backLayer, frontLayer])) {
            if (layer?.canvas) {
              layer.canvas.width = 0;
              layer.canvas.height = 0;
            }
          }
          return null;
        }

        for (const stepInfo of steps) {
          const { step, offsetX, offsetY, isFront } = stepInfo;
          const drawInto = layer => {
            if (!layer) return;
            layer.context.globalAlpha = 0.025 + (9 - step) * 0.012;
            layer.context.drawImage(
              silhouette.canvas,
              offsetX - minOffsetX,
              offsetY - minOffsetY,
              entry.cellWidth * baseTileWidth,
              baseTileHeight
            );
          };
          drawInto(allLayer);
          const targetLayer = isFront ? frontLayer : backLayer;
          if (targetLayer !== allLayer) drawInto(targetLayer);
        }

        const bitmaps = Array.from(new Set([allLayer, backLayer, frontLayer].filter(Boolean)));
        const pixelCount = bitmaps.reduce((sum, layer) =>
          sum + layer.pixelWidth * layer.pixelHeight, 0);
        const composite = {
          bitmaps,
          pixelCount,
          all: allLayer.canvas,
          back: hasBackSteps ? backLayer.canvas : null,
          front: frontLayer?.canvas || null,
          minOffsetX,
          minOffsetY,
          drawWidth: (entry.cellWidth * baseTileWidth + maxOffsetX - minOffsetX) * zoom,
          drawHeight: (baseTileHeight + maxOffsetY - minOffsetY) * zoom
        };
        if (!bitmapCache.retain(scene, "shadowCompositeCache", cacheKey, composite)) {
          for (const layer of bitmaps) {
            layer.canvas.width = 0;
            layer.canvas.height = 0;
          }
          return null;
        }
        entry.shadowCompositeCacheKey = cacheKey;
        entry.shadowComposite = composite;
        entry.shadowCompositeSunAngle = lighting.sunAngleDegrees;
        entry.shadowCompositeBaseTileWidth = baseTileWidth;
        entry.shadowCompositeBaseTileHeight = baseTileHeight;
        entry.shadowCompositeZoom = zoom;
        stats.compositeCacheBuilds += 1;
        stats.compositeCachePixels += pixelCount;
        stats.compositeBuildMs +=
          (typeof performance !== "undefined" ? performance.now() : Date.now()) - buildStartedAt;
        return composite;
      }

      function drawShadowPath(context, frontContext, maskContext, scene, entry,
        tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, splitDepth, stats) {
        if (!entry || entry.elevation <= 0) return;
        const direction = lighting.getShadowDirection();
        const bitmap = entry.shadowSilhouette;
        if (bitmap?.canvas && bitmap.canvas.width > 0 && bitmap.canvas.height > 0) {
          const hasDepthSplit = splitDepth !== null && frontContext && frontContext !== context;
          const hasSeparateMask = maskContext &&
            maskContext !== context && maskContext !== frontContext;
          if (!maskContext || hasSeparateMask) {
            const composite = getShadowComposite(scene, entry, bitmap, tileWidth, tileHeight,
              zoom, hasDepthSplit ? splitDepth : null, hasDepthSplit ? frontContext : null,
              direction, stats);
            if (composite) {
              const baseTileWidth = tileWidth / zoom;
              const baseTileHeight = tileHeight / zoom;
              const worldScreenX = (entry.minX * baseTileWidth - worldX) * zoom + offsetX;
              const worldScreenY = (entry.rowY * baseTileHeight - worldY) * zoom + offsetY;
              const drawLayer = (target, canvas) => {
                if (!target || !canvas || canvas.width <= 0 || canvas.height <= 0) return;
                target.save();
                target.drawImage(canvas,
                  worldScreenX + composite.minOffsetX * zoom,
                  worldScreenY + composite.minOffsetY * zoom,
                  composite.drawWidth, composite.drawHeight);
                target.restore();
                stats.drawCalls += 1;
                stats.targetPasses += 1;
              };
              drawLayer(context, composite.back);
              if (hasDepthSplit) drawLayer(frontContext, composite.front);
              if (hasSeparateMask) drawLayer(maskContext, composite.all);
              return;
            }
          }
        }

        // Compatibility path for missing silhouettes, unavailable offscreen
        // canvases, and shared mask/scene targets.
        const drawShadowPathTarget = (target, targetLayer) => {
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
        };

        const hasSplitLayer = splitDepth !== null && frontContext && frontContext !== context;
        const backLayer = maskContext === context ? "all" : "back";
        drawShadowPathTarget(context, backLayer);
        if (hasSplitLayer) {
          const frontLayer = maskContext === frontContext ? "all" : "front";
          drawShadowPathTarget(frontContext, frontLayer);
        }
        if (maskContext && maskContext !== context && maskContext !== frontContext) {
          drawShadowPathTarget(maskContext, "all");
        }
      }

      function drawShadowPathBatchFallback(target, entry, tileWidth, tileHeight,
        zoom, worldX, worldY, offsetX, offsetY, direction, stats, trackFallback = true) {
        if (!target || !entry || entry.elevation <= 0) return false;
        const elevation = entry.elevation;
        target.save();
        target.scale(tileWidth, tileHeight);
        target.translate(
          (offsetX - worldX * zoom + direction.x * (elevation * zoom * 0.72 + 8 * tileWidth * 0.17)) / tileWidth,
          (offsetY - worldY * zoom + direction.y * (elevation * zoom * 0.42 + 8 * tileHeight * 0.17)) / tileHeight
        );
        target.fillStyle = "#171a20";
        for (let step = 8; step >= 1; step -= 1) {
          target.globalAlpha = 0.025 + (9 - step) * 0.012;
          target.fill(entry.path);
          stats.drawCalls += 1;
          if (step > 1) target.translate(-direction.x * 0.17, -direction.y * 0.17);
        }
        target.restore();
        stats.targetPasses += 1;
        if (trackFallback) stats.directFallbackEntries = (stats.directFallbackEntries || 0) + 1;
        return true;
      }

      function getShadowOutputChunkIndex(scene, pathChunks, baseTileWidth, baseTileHeight) {
        const direction = lighting.getShadowDirection();
        const signature = [lighting.sunAngleDegrees, baseTileWidth.toFixed(3), baseTileHeight.toFixed(3)].join(":");
        const existing = scene.shadowOutputChunkIndex;
        if (existing?.signature === signature) return existing.chunks;
        const chunkSize = 16;
        const chunks = new Map();
        for (const entries of pathChunks.values()) {
          for (const entry of entries) {
            if (!entry || entry.elevation <= 0) continue;
            let minOffsetX = Infinity, minOffsetY = Infinity;
            let maxOffsetX = -Infinity, maxOffsetY = -Infinity;
            for (let step = 8; step >= 1; step -= 1) {
              const offsetX = direction.x * (entry.elevation * 0.72 + step * baseTileWidth * 0.17);
              const offsetY = direction.y * (entry.elevation * 0.42 + step * baseTileHeight * 0.17);
              minOffsetX = Math.min(minOffsetX, offsetX);
              minOffsetY = Math.min(minOffsetY, offsetY);
              maxOffsetX = Math.max(maxOffsetX, offsetX);
              maxOffsetY = Math.max(maxOffsetY, offsetY);
            }
            const bounds = {
              minX: entry.minX + minOffsetX / baseTileWidth,
              minY: entry.rowY + minOffsetY / baseTileHeight,
              maxX: entry.minX + entry.cellWidth + maxOffsetX / baseTileWidth,
              maxY: entry.rowY + 1 + maxOffsetY / baseTileHeight
            };
            entry.shadowOutputBounds = bounds;
            const minChunkX = Math.floor(bounds.minX / chunkSize);
            const minChunkY = Math.floor(bounds.minY / chunkSize);
            const maxChunkX = Math.ceil(bounds.maxX / chunkSize) - 1;
            const maxChunkY = Math.ceil(bounds.maxY / chunkSize) - 1;
            for (let chunkY = minChunkY; chunkY <= maxChunkY; chunkY += 1) {
              for (let chunkX = minChunkX; chunkX <= maxChunkX; chunkX += 1) {
                const key = chunkX + ":" + chunkY;
                let bucket = chunks.get(key);
                if (!bucket) {
                  bucket = { x: chunkX, y: chunkY, entries: [] };
                  chunks.set(key, bucket);
                }
                bucket.entries.push(entry);
              }
            }
          }
        }
        for (const bucket of chunks.values()) {
          bucket.entries.sort((a, b) => a.clusterIndex - b.clusterIndex || a.chunkY - b.chunkY || a.chunkX - b.chunkX);
        }
        scene.shadowOutputChunkIndex = { signature, chunks };
        return chunks;
      }

      function getShadowOutputChunk(scene, chunk, tileWidth, tileHeight, zoom,
        baseTileWidth, baseTileHeight, stats) {
        const cacheKey = [
          "shadow-output-chunk-v1", lighting.sunAngleDegrees,
          baseTileWidth.toFixed(3), baseTileHeight.toFixed(3),
          zoom.toFixed(3), chunk.x, chunk.y
        ].join(":");
        if (!scene.shadowOutputChunkCache) scene.shadowOutputChunkCache = new Map();
        const cached = scene.shadowOutputChunkCache.get(cacheKey);
        if (cached?.canvas?.width > 0 && cached.canvas.height > 0) {
          bitmapCache.touch(cached);
          stats.chunkCacheHits = (stats.chunkCacheHits || 0) + 1;
          return cached;
        }
        if (cached) {
          scene.shadowOutputChunkCache.delete(cacheKey);
          stats.chunkCacheInvalidations = (stats.chunkCacheInvalidations || 0) + 1;
        } else {
          stats.chunkCacheMisses = (stats.chunkCacheMisses || 0) + 1;
        }

        const chunkSize = 16;
        const pixelWidth = Math.max(1, Math.ceil(chunkSize * tileWidth));
        const pixelHeight = Math.max(1, Math.ceil(chunkSize * tileHeight));
        if (pixelWidth * pixelHeight > 4000000) return null;
        let canvas = null;
        try { canvas = createShadowCanvas(pixelWidth, pixelHeight); } catch (_) { return null; }
        if (!canvas) return null;
        const target = canvas.getContext("2d");
        if (!target) { canvas.width = 0; canvas.height = 0; return null; }

        const buildStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
        const direction = lighting.getShadowDirection();
        const chunkWorldX = chunk.x * chunkSize * baseTileWidth;
        const chunkWorldY = chunk.y * chunkSize * baseTileHeight;
        // Build the final chunk directly from retained Path2D geometry. This
        // avoids per-entry composite bitmaps and preserves painter order.
        for (const entry of chunk.entries) {
          drawShadowPathBatchFallback(target, entry, tileWidth, tileHeight,
            zoom, chunkWorldX, chunkWorldY, 0, 0, direction, stats, false);
        }
        const chunkEntry = {
          bitmaps: [{ canvas, pixelWidth, pixelHeight }],
          pixelCount: pixelWidth * pixelHeight,
          canvas, x: chunk.x, y: chunk.y, cacheKey
        };
        stats.chunkBuildMs = (stats.chunkBuildMs || 0) +
          ((typeof performance !== "undefined" ? performance.now() : Date.now()) - buildStartedAt);
        stats.chunkCacheBuilds = (stats.chunkCacheBuilds || 0) + 1;
        // Defer retention until every visible chunk has been prepared and
        // drawn. Otherwise the shared LRU could evict an earlier visible chunk
        // while a later one is still being built.
        chunkEntry.cached = false;
        return chunkEntry;
      }

      function drawVisibleShadowOutputChunks(context, maskContext, scene, pathChunks,
        tileWidth, tileHeight, zoom, worldX, worldY, width, height, offsetX, offsetY, stats) {
        const chunkSize = 16;
        const baseTileWidth = tileWidth / zoom;
        const baseTileHeight = tileHeight / zoom;
        const index = getShadowOutputChunkIndex(scene, pathChunks, baseTileWidth, baseTileHeight);
        const worldLeftTile = worldX / baseTileWidth;
        const worldTopTile = worldY / baseTileHeight;
        const viewRightTile = worldLeftTile + width / tileWidth;
        const viewBottomTile = worldTopTile + height / tileHeight;
        const left = Math.floor(worldLeftTile / chunkSize);
        const top = Math.floor(worldTopTile / chunkSize);
        const right = Math.ceil(viewRightTile / chunkSize) - 1;
        const bottom = Math.ceil(viewBottomTile / chunkSize) - 1;
        const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
        const lookupStartedAt = clock();
        const visible = scene.shadowOutputChunkScratch || (scene.shadowOutputChunkScratch = []);
        visible.length = 0;
        let chunkCandidates = 0;
        let outputEntryReferences = 0;
        for (let chunkY = top; chunkY <= bottom; chunkY += 1) {
          for (let chunkX = left; chunkX <= right; chunkX += 1) {
            chunkCandidates += 1;
            const chunk = index.get(chunkX + ":" + chunkY);
            if (!chunk?.entries?.length) continue;
            // Entries can overlap multiple output chunks; this counts references,
            // not unique source paths.
            outputEntryReferences += chunk.entries.length;
            const bitmap = getShadowOutputChunk(scene, chunk, tileWidth, tileHeight, zoom,
              baseTileWidth, baseTileHeight, stats);
            if (!bitmap?.canvas || bitmap.canvas.width <= 0 || bitmap.canvas.height <= 0) {
              for (const item of visible) {
                if (item.cached === false) { item.canvas.width = 0; item.canvas.height = 0; }
              }
              visible.length = 0;
              const fallbackEntries = scene.shadowOutputFallbackScratch ||
                (scene.shadowOutputFallbackScratch = []);
              fallbackEntries.length = 0;
              const seenEntries = new Set();
              for (let fallbackY = top; fallbackY <= bottom; fallbackY += 1) {
                for (let fallbackX = left; fallbackX <= right; fallbackX += 1) {
                  const fallbackChunk = index.get(fallbackX + ":" + fallbackY);
                  if (!fallbackChunk) continue;
                  for (const entry of fallbackChunk.entries) {
                    if (seenEntries.has(entry)) continue;
                    seenEntries.add(entry);
                    fallbackEntries.push(entry);
                  }
                }
              }
              fallbackEntries.sort((a, b) =>
                a.clusterIndex - b.clusterIndex || a.chunkY - b.chunkY || a.chunkX - b.chunkX
              );
              return false;
            }
            visible.push(bitmap);
          }
        }
        stats.chunkLookupMs = (stats.chunkLookupMs || 0) + clock() - lookupStartedAt;
        stats.chunkCandidates = chunkCandidates;
        stats.outputEntryReferences = outputEntryReferences;
        const chunkDrawStartedAt = clock();
        // Rasterize each visible output chunk once into a viewport surface.
        // The completed pixels are then copied identically to the world and
        // character-shadow mask, avoiding a separate chunk blit for each target.
        const pixelWidth = Math.max(1, Math.ceil(width));
        const pixelHeight = Math.max(1, Math.ceil(height));
        let viewportCanvas = shadowOutputViewportCanvas;
        if (!viewportCanvas) {
          try { viewportCanvas = createShadowCanvas(pixelWidth, pixelHeight); } catch (_) { viewportCanvas = null; }
          shadowOutputViewportCanvas = viewportCanvas;
        }
        const prepareFallbackEntries = () => {
          for (const item of visible) {
            if (item.cached === false) { item.canvas.width = 0; item.canvas.height = 0; }
          }
          visible.length = 0;
          const fallbackEntries = scene.shadowOutputFallbackScratch ||
            (scene.shadowOutputFallbackScratch = []);
          fallbackEntries.length = 0;
          const seenEntries = new Set();
          for (let fallbackY = top; fallbackY <= bottom; fallbackY += 1) {
            for (let fallbackX = left; fallbackX <= right; fallbackX += 1) {
              const fallbackChunk = index.get(fallbackX + ":" + fallbackY);
              if (!fallbackChunk) continue;
              for (const entry of fallbackChunk.entries) {
                if (seenEntries.has(entry)) continue;
                seenEntries.add(entry);
                fallbackEntries.push(entry);
              }
            }
          }
          fallbackEntries.sort((a, b) =>
            a.clusterIndex - b.clusterIndex || a.chunkY - b.chunkY || a.chunkX - b.chunkX
          );
        };
        if (!viewportCanvas) {
          prepareFallbackEntries();
          return false;
        }
        if (viewportCanvas.width !== pixelWidth) viewportCanvas.width = pixelWidth;
        if (viewportCanvas.height !== pixelHeight) viewportCanvas.height = pixelHeight;
        const viewportContext = viewportCanvas.getContext("2d");
        if (!viewportContext) {
          prepareFallbackEntries();
          return false;
        }
        viewportContext.setTransform(1, 0, 0, 1, 0, 0);
        viewportContext.globalAlpha = 1;
        viewportContext.globalCompositeOperation = "source-over";
        viewportContext.clearRect(0, 0, pixelWidth, pixelHeight);
        for (const bitmap of visible) {
          const screenX = (bitmap.x * chunkSize * baseTileWidth - worldX) * zoom + offsetX;
          const screenY = (bitmap.y * chunkSize * baseTileHeight - worldY) * zoom + offsetY;
          const drawWidth = chunkSize * tileWidth;
          const drawHeight = chunkSize * tileHeight;
          const visibleLeft = Math.max(0, screenX);
          const visibleTop = Math.max(0, screenY);
          const visibleRight = Math.min(width, screenX + drawWidth);
          const visibleBottom = Math.min(height, screenY + drawHeight);
          const visibleWidth = visibleRight - visibleLeft;
          const visibleHeight = visibleBottom - visibleTop;
          if (visibleWidth <= 0 || visibleHeight <= 0) continue;
          const sourceX = (visibleLeft - screenX) * bitmap.canvas.width / drawWidth;
          const sourceY = (visibleTop - screenY) * bitmap.canvas.height / drawHeight;
          const sourceWidth = visibleWidth * bitmap.canvas.width / drawWidth;
          const sourceHeight = visibleHeight * bitmap.canvas.height / drawHeight;
          viewportContext.drawImage(bitmap.canvas, sourceX, sourceY, sourceWidth, sourceHeight,
            visibleLeft, visibleTop, visibleWidth, visibleHeight);
          stats.outputChunksDrawn = (stats.outputChunksDrawn || 0) + 1;
        }
        stats.chunkViewportBuildMs = clock() - chunkDrawStartedAt;
        const worldDrawStartedAt = clock();
        context.save();
        context.globalAlpha = 1;
        context.drawImage(viewportCanvas, 0, 0, width, height);
        context.restore();
        stats.chunkWorldDrawMs = (stats.chunkWorldDrawMs || 0) + clock() - worldDrawStartedAt;
        const maskDrawStartedAt = clock();
        maskContext.save();
        maskContext.globalAlpha = 1;
        maskContext.drawImage(viewportCanvas, 0, 0, width, height);
        maskContext.restore();
        stats.chunkMaskDrawMs = (stats.chunkMaskDrawMs || 0) + clock() - maskDrawStartedAt;
        stats.drawCalls += visible.length + 2;
        stats.targetPasses += visible.length + 2;
        stats.chunkDrawMs = (stats.chunkDrawMs || 0) + clock() - chunkDrawStartedAt;
        // All visible chunks have now been drawn. Retain them only afterwards,
        // so LRU eviction cannot invalidate a canvas still needed this frame.
        const chunkRetainStartedAt = clock();
        for (const bitmap of visible) {
          if (bitmap.cached !== false) continue;
          if (bitmapCache.retain(scene, "shadowOutputChunkCache", bitmap.cacheKey, bitmap)) {
            bitmap.cached = true;
            stats.chunkCacheRetains = (stats.chunkCacheRetains || 0) + 1;
          } else {
            stats.chunkCacheRetainFailures = (stats.chunkCacheRetainFailures || 0) + 1;
            bitmap.canvas.width = 0;
            bitmap.canvas.height = 0;
          }
        }
        stats.chunkCacheEntries = scene.shadowOutputChunkCache?.size || 0;
        stats.chunkCachePixels = scene.bitmapCachePixels || 0;
        stats.chunkRetainMs = (stats.chunkRetainMs || 0) + clock() - chunkRetainStartedAt;
        return true;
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
        if (pathChunks) {
          const canBatchShadowTargets = shadowMaskContext &&
            shadowMaskContext !== context && shadowMaskContext !== frontContext &&
            splitDepth === null;
          // Final output chunks are rasterized directly from Path2D. Per-entry
          // silhouettes are retained only for the legacy non-batched routes.
          const silhouetteCache = canBatchShadowTargets
            ? null
            : getShadowSilhouetteCache(scene, pathChunks, tileWidth, tileHeight, zoom);
          if (!hadPathChunks) {
            profiler?.record("render.rock-shadow-path-build", pathBuildMs, {
              chunks: pathChunks.size, sourceClusters: clusters.length
            });
          }
          // Gauges are reset with the profiler; refresh them even when the
          // scene and its silhouette cache were prepared before that reset.
          profiler?.gauge("render.shadow-silhouette-cache-bitmaps", silhouetteCache?.bitmaps?.length || 0);
          profiler?.gauge("render.shadow-silhouette-cache-pixels", silhouetteCache?.pixelCount || 0);
          const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
          const pathDrawStartedAt = clock();
          // The output-chunk renderer queries its own output-space index.
          // Gather and sort source Path2D entries only on non-batched routes.
          const scratch = scene.shadowPathDrawScratch || (scene.shadowPathDrawScratch = []);
          scratch.length = 0;
          if (!canBatchShadowTargets) {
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
            // Preserve cluster/chunk painter order for the compatibility renderer.
            const sortStartedAt = clock();
            scratch.sort((a, b) =>
              a.clusterIndex - b.clusterIndex ||
              a.chunkY - b.chunkY || a.chunkX - b.chunkX
            );
            profiler?.record("render.rock-shadow-path-sort", clock() - sortStartedAt, {
              visiblePathEntries: scratch.length
            });
          }
          const drawStats = {
            drawCalls: 0, targetPasses: 0, compositeCacheHits: 0,
            compositeCacheBuilds: 0, compositeBuildMs: 0, compositeCachePixels: 0
          };
          const compositeStartedAt = clock();
          // Unique source-path count is unavailable on the chunk route without
          // rebuilding the redundant source list. Output references are reported separately.
          let visiblePathEntries = canBatchShadowTargets ? null : scratch.length;
          if (canBatchShadowTargets) {
            const chunked = drawVisibleShadowOutputChunks(context, shadowMaskContext,
              scene, pathChunks, tileWidth, tileHeight, zoom, worldX, worldY,
              width, height, offsetX, offsetY, drawStats);
            profiler?.record("render.shadow-output-chunk-lookup-build",
              drawStats.chunkLookupMs || 0, {
                candidates: drawStats.chunkCandidates || 0,
                outputEntryReferences: drawStats.outputEntryReferences || 0,
                cacheBuilds: drawStats.chunkCacheBuilds || 0,
                cacheBuildMs: drawStats.chunkBuildMs || 0,
                cacheMisses: drawStats.chunkCacheMisses || 0,
                invalidations: drawStats.chunkCacheInvalidations || 0,
                retainFailures: drawStats.chunkCacheRetainFailures || 0,
                cacheEntries: drawStats.chunkCacheEntries || 0,
                sceneCachePixels: drawStats.chunkCachePixels || 0
              });
            profiler?.gauge("render.shadow-output-chunk-cache-entries",
              drawStats.chunkCacheEntries || 0);
            profiler?.gauge("render.shadow-output-chunk-cache-pixels",
              drawStats.chunkCachePixels || 0);
            profiler?.gauge("render.shadow-output-chunk-cache-retain-failures",
              drawStats.chunkCacheRetainFailures || 0);
            profiler?.record("render.shadow-output-chunk-draw",
              drawStats.chunkDrawMs || 0, {
                chunksDrawn: drawStats.outputChunksDrawn || 0,
                drawCalls: drawStats.drawCalls
              });
            profiler?.record("render.shadow-output-viewport-build",
              drawStats.chunkViewportBuildMs || 0, { chunksDrawn: drawStats.outputChunksDrawn || 0 });
            profiler?.record("render.shadow-output-world-draw",
              drawStats.chunkWorldDrawMs || 0, { chunksDrawn: drawStats.outputChunksDrawn || 0 });
            profiler?.record("render.shadow-output-mask-draw",
              drawStats.chunkMaskDrawMs || 0, { chunksDrawn: drawStats.outputChunksDrawn || 0 });
            profiler?.record("render.shadow-output-chunk-retain",
              drawStats.chunkRetainMs || 0, { cacheBuilds: drawStats.chunkCacheBuilds || 0 });
            if (!chunked) {
            const fallbackEntries = scene.shadowOutputFallbackScratch || scratch;
            visiblePathEntries = fallbackEntries.length;
            // Compatibility path: if an output chunk cannot be allocated,
            // retain the viewport batch renderer and its direct-geometry fallback.
            // Accumulate in painter order on a viewport-sized surface. The
            // completed result is then copied once to the world and mask
            // targets, preserving their identical no-depth-split shadow image.
            const pixelWidth = Math.max(1, Math.ceil(width));
            const pixelHeight = Math.max(1, Math.ceil(height));
            let batchCanvas = shadowCompositeBatchCanvas;
            if (!batchCanvas) {
              batchCanvas = createShadowCanvas(pixelWidth, pixelHeight);
              shadowCompositeBatchCanvas = batchCanvas;
            }
            if (batchCanvas && batchCanvas.width > 0 && batchCanvas.height > 0) {
              if (batchCanvas.width !== pixelWidth) batchCanvas.width = pixelWidth;
              if (batchCanvas.height !== pixelHeight) batchCanvas.height = pixelHeight;
              const batchContext = batchCanvas.getContext("2d");
              if (batchContext) {
                // An empty visible set must be a true no-op. In particular, do
                // not clear and blit a full-viewport transparent canvas twice
                // when the prepared scene has no shadow path entries.
                if (fallbackEntries.length > 0) {
                  batchContext.setTransform(1, 0, 0, 1, 0, 0);
                  batchContext.globalAlpha = 1;
                  batchContext.globalCompositeOperation = "source-over";
                  batchContext.clearRect(0, 0, pixelWidth, pixelHeight);
                  let hasBatchedShadows = false;
                  const shadowDirection = lighting.getShadowDirection();
                  for (const entry of fallbackEntries) {
                    if (!entry || entry.elevation <= 0) continue;
                    const silhouette = entry.shadowSilhouette;
                    const hasSilhouette = silhouette?.canvas &&
                      silhouette.canvas.width > 0 && silhouette.canvas.height > 0;
                    const composite = hasSilhouette
                      ? getShadowComposite(scene, entry, silhouette,
                        tileWidth, tileHeight, zoom, null, null, shadowDirection, drawStats)
                      : null;
                    if (composite?.back?.width > 0 && composite.back.height > 0) {
                      const worldScreenX = (entry.minX * (tileWidth / zoom) - worldX) * zoom + offsetX;
                      const worldScreenY = (entry.rowY * (tileHeight / zoom) - worldY) * zoom + offsetY;
                      batchContext.save();
                      batchContext.globalAlpha = 1;
                      batchContext.drawImage(composite.back,
                        worldScreenX + composite.minOffsetX * zoom,
                        worldScreenY + composite.minOffsetY * zoom,
                        composite.drawWidth, composite.drawHeight);
                      batchContext.restore();
                      drawStats.drawCalls += 1;
                      drawStats.targetPasses += 1;
                    } else {
                      // Keep the entry in painter order when its silhouette or
                      // cached composite cannot be allocated or retained.
                      drawShadowPathBatchFallback(batchContext, entry,
                        tileWidth, tileHeight, zoom, worldX, worldY,
                        offsetX, offsetY, shadowDirection, drawStats);
                    }
                    hasBatchedShadows = true;
                  }
                  if (hasBatchedShadows) {
                    context.drawImage(batchCanvas, 0, 0, width, height);
                    shadowMaskContext.drawImage(batchCanvas, 0, 0, width, height);
                    drawStats.drawCalls += 2;
                    drawStats.targetPasses += 2;
                  }
                }
              } else {
                for (const entry of fallbackEntries) {
                  drawShadowPath(context, frontContext, shadowMaskContext, scene, entry,
                    tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, splitDepth, drawStats);
                }
              }
            } else {
              for (const entry of fallbackEntries) {
                drawShadowPath(context, frontContext, shadowMaskContext, scene, entry,
                  tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, splitDepth, drawStats);
              }
            }
            }
          } else {
            for (const entry of scratch) {
              drawShadowPath(context, frontContext, shadowMaskContext, scene, entry,
                tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, splitDepth, drawStats);
            }
          }
          profiler?.record("render.rock-shadow-path-composite", clock() - compositeStartedAt, {
            visiblePathEntries, drawCalls: drawStats.drawCalls,
            targetPasses: drawStats.targetPasses,
            compositeCacheHits: drawStats.compositeCacheHits,
            compositeCacheBuilds: drawStats.compositeCacheBuilds,
            compositeBuildMs: drawStats.compositeBuildMs,
            compositeCachePixels: drawStats.compositeCachePixels,
            outputChunkCacheHits: drawStats.chunkCacheHits || 0,
            outputChunkCacheBuilds: drawStats.chunkCacheBuilds || 0,
            outputChunksDrawn: drawStats.outputChunksDrawn || 0,
            outputEntryReferences: drawStats.outputEntryReferences || 0,
            outputChunkBuildMs: drawStats.chunkBuildMs || 0,
            directFallbackEntries: drawStats.directFallbackEntries || 0
          });
          profiler?.record("render.rock-shadow-path-draw", clock() - pathDrawStartedAt, {
            mode: "Path2D",
            visiblePathEntries,
            pathChunks: pathChunks.size,
            drawCalls: drawStats.drawCalls,
            targetPasses: drawStats.targetPasses,
            compositeCacheHits: drawStats.compositeCacheHits,
            compositeCacheBuilds: drawStats.compositeCacheBuilds,
            compositeBuildMs: drawStats.compositeBuildMs,
            compositeCachePixels: drawStats.compositeCachePixels,
            silhouetteCache: Boolean(silhouetteCache),
            silhouetteBitmaps: silhouetteCache?.bitmaps?.length || 0,
            silhouettePixels: silhouetteCache?.pixelCount || 0
          });
          // -1 means unavailable (batch route), not zero visible paths.
          profiler?.gauge("render.visible-shadow-path-entries", visiblePathEntries ?? -1);
          profiler?.gauge("render.shadow-output-entry-references", drawStats.outputEntryReferences || 0);
          profiler?.gauge("render.shadow-path-draw-calls", drawStats.drawCalls);
          profiler?.gauge("render.shadow-path-target-passes", drawStats.targetPasses);
          profiler?.gauge("render.shadow-composite-cache-hits", drawStats.compositeCacheHits);
          profiler?.gauge("render.shadow-composite-cache-builds", drawStats.compositeCacheBuilds);
          profiler?.gauge("render.shadow-composite-visible-pixels", drawStats.compositeCachePixels);
          profiler?.record("render.shadow-composite-cache-build", drawStats.compositeBuildMs, {
            builds: drawStats.compositeCacheBuilds, hits: drawStats.compositeCacheHits
          });
          profiler?.gauge("render.shadow-path-chunks", pathChunks.size);
          return {
            mode: "Path2D",
            visiblePathEntries,
            pathChunks: pathChunks.size,
            drawCalls: drawStats.drawCalls,
            targetPasses: drawStats.targetPasses,
            compositeCacheHits: drawStats.compositeCacheHits,
            compositeCacheBuilds: drawStats.compositeCacheBuilds,
            compositeBuildMs: drawStats.compositeBuildMs,
            compositeCachePixels: drawStats.compositeCachePixels,
            outputChunkCacheHits: drawStats.chunkCacheHits || 0,
            outputChunkCacheBuilds: drawStats.chunkCacheBuilds || 0,
            outputChunksDrawn: drawStats.outputChunksDrawn || 0,
            outputEntryReferences: drawStats.outputEntryReferences || 0,
            outputChunkBuildMs: drawStats.chunkBuildMs || 0,
            directFallbackEntries: drawStats.directFallbackEntries || 0
          };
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
        let visibleCells = 0;
        const fallbackStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();

        for (let chunkY = top; chunkY <= bottom; chunkY += 1) {
          for (let chunkX = left; chunkX <= right; chunkX += 1) {
            const chunk = scene.shadowChunks?.get(chunkX + ":" + chunkY);
            if (!chunk) continue;
            for (const cell of chunk.cells) {
              if (cell.x < worldLeftTile - 2 || cell.x > viewRightTile + 2 ||
                  cell.y < worldTopTile - 2 || cell.y > viewBottomTile + 2) continue;
              const cluster = clusters[cell.clusterIndex];
              if (!cluster) continue;
              visibleCells += 1;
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
        const fallbackDuration = (typeof performance !== "undefined" ? performance.now() : Date.now()) - fallbackStartedAt;
        const fallbackStats = {
          mode: "cell-fallback",
          visibleCells,
          behindGroups: behindGroups.length,
          frontGroups: frontGroups.length,
          visitedChunks: Math.max(0, right - left + 1) * Math.max(0, bottom - top + 1)
        };
        profiler?.record("render.rock-shadow-path-fallback", fallbackDuration, fallbackStats);
        return fallbackStats;
      }

    return Object.freeze({
      drawRockClusterShadow,
      drawVisibleShadowChunks
    });
  }

  return Object.freeze({ createRenderer });
});
