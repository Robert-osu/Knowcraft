((root, factory) => {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.ShadowRenderer = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function createRenderer(options) {
    const bitmapCache = options?.bitmapCache;
    if (!bitmapCache) throw new Error("Shadow renderer requires the shared bitmap cache");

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
          bitmapCache.touch(cached);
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
        if (!bitmapCache.retain(scene, "shadowBitmapCache", cacheKey, cached)) {
          // An oversized variant cannot fit the shared bitmap budget. Remember
          // the direct-draw fallback so we do not rebuild and discard the same
          // large offscreen canvases on every animation frame.
          for (const bitmap of [...behindBitmaps, ...frontBitmaps]) {
            bitmap.canvas.width = 0;
            bitmap.canvas.height = 0;
          }
          cached = {
            behind: [],
            front: [],
            fallbackBehind: behindGroups.flat(),
            fallbackFront: frontGroups.flat(),
            pixelCount: 0
          };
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

    return Object.freeze({
      drawRockClusterShadow,
      getCachedShadowBitmaps,
      drawShadowBitmap,
      drawVisibleShadowChunks
    });
  }

  return Object.freeze({ createRenderer });
});
