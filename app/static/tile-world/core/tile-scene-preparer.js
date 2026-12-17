((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileScenePreparer = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function createScenePreparer() {
    function getElevation(definition) {
      const value = Number(definition?.appearance?.elevation);
      return Number.isFinite(value) && value > 0 ? value : 0;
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
      const heap = scene.drawableQueryHeap || (scene.drawableQueryHeap = []);
      const stamp = (scene.drawableQueryStamp || 0) + 1;
      scene.drawableQueryStamp = stamp;
      scratch.length = 0;
      sources.length = 0;
      offsets.length = 0;
      heap.length = 0;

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

      // Merge the already depth-sorted chunk lists with a min-heap.
      // This reduces the per-item source scan from O(chunks) to O(log(chunks)).
      // Source index breaks equal-depth ties exactly like the former linear scan.
      const less = (leftIndex, rightIndex) => {
        const left = sources[leftIndex][offsets[leftIndex]];
        const right = sources[rightIndex][offsets[rightIndex]];
        return left.depth < right.depth ||
          (left.depth === right.depth && leftIndex < rightIndex);
      };
      const pushSource = sourceIndex => {
        let index = heap.length;
        heap.push(sourceIndex);
        while (index > 0) {
          const parent = (index - 1) >>> 1;
          if (!less(heap[index], heap[parent])) break;
          const value = heap[index];
          heap[index] = heap[parent];
          heap[parent] = value;
          index = parent;
        }
      };
      const siftRootDown = () => {
        let index = 0;
        while (true) {
          const left = index * 2 + 1;
          if (left >= heap.length) break;
          const right = left + 1;
          let smallest = left;
          if (right < heap.length && less(heap[right], heap[left])) smallest = right;
          if (!less(heap[smallest], heap[index])) break;
          const value = heap[index];
          heap[index] = heap[smallest];
          heap[smallest] = value;
          index = smallest;
        }
      };

      for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
        if (sources[sourceIndex].length) pushSource(sourceIndex);
      }
      while (heap.length) {
        const sourceIndex = heap[0];
        const bestItem = sources[sourceIndex][offsets[sourceIndex]++];
        if (offsets[sourceIndex] >= sources[sourceIndex].length) {
          const last = heap.pop();
          if (heap.length) {
            heap[0] = last;
            siftRootDown();
          }
        } else {
          siftRootDown();
        }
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


    function prepare(options) {
      const {
        map, registry, layerNames, sceneCacheEnabled,
        cacheStartX, cacheStartY, cacheEndX, cacheEndY,
        startX, startY, endX, endY, defaultTile,
        context, tileWidth, tileHeight, worldX, worldY,
        zoom, offsetX, offsetY, transformFor, drawTile,
        view, bitmapCache, mapSceneCaches, cacheKey
      } = options;
      let scene = null;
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
          bitmapCache.registerScene(scene);
          mapSceneCaches.set(cacheKey, scene);
          while (mapSceneCaches.size > 4) {
            const oldestKey = mapSceneCaches.keys().next().value;
            const oldestScene = mapSceneCaches.get(oldestKey);
            mapSceneCaches.delete(oldestKey);
            bitmapCache.releaseScene(oldestScene);
          }
        }
      }


      return scene;
    }

    return Object.freeze({ getElevation, getVisibleDrawables, prepare });
  }

  return Object.freeze({ createScenePreparer });
});
