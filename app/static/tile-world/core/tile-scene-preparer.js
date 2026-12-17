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
    const regionFeatureCaches = new WeakMap();
    function getElevation(definition) {
      const value = Number(definition?.appearance?.elevation);
      return Number.isFinite(value) && value > 0 ? value : 0;
    }

    function buildShadowComponents(rockCells) {
      const pending = new Map(rockCells.map(item => [item.x + ',' + item.y + ',' + item.layerName, item]));
      const components = [];
      while (pending.size) {
        const first = pending.values().next().value;
        pending.delete(first.x + ',' + first.y + ',' + first.layerName);
        const cells = [first]; const queue = [first];
        while (queue.length) {
          const current = queue.pop();
          for (let dy = -1; dy <= 1; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              if (dx === 0 && dy === 0) continue;
              const key = (current.x + dx) + ',' + (current.y + dy) + ',' + current.layerName;
              const neighbor = pending.get(key);
              if (neighbor && neighbor.cell.tileId === first.cell.tileId && neighbor.elevation === first.elevation) {
                pending.delete(key); cells.push(neighbor); queue.push(neighbor);
              }
            }
          }
        }
        components.push({ cells, tileId: first.cell.tileId, elevation: first.elevation, layerName: first.layerName });
      }
      return components;
    }
    function buildRockComponents(rockCells) {
      const pending = new Map(rockCells.map(item => [item.x + ',' + item.y + ',' + item.layerName, item]));
      const components = [];
      while (pending.size) {
        const first = pending.values().next().value; pending.delete(first.x + ',' + first.y + ',' + first.layerName);
        const cells = [first]; const queue = [first];
        while (queue.length) {
          const current = queue.pop();
          for (let direction = 0; direction < 4; direction += 1) {
            const nx = current.x + (direction === 0 ? 1 : direction === 1 ? -1 : 0);
            const ny = current.y + (direction === 2 ? 1 : direction === 3 ? -1 : 0);
            const key = nx + ',' + ny + ',' + current.layerName; const neighbor = pending.get(key);
            if (neighbor && neighbor.cell.tileId === first.cell.tileId && neighbor.elevation === first.elevation) {
              pending.delete(key); cells.push(neighbor); queue.push(neighbor);
            }
          }
        }
        components.push({ cells, tileId: first.cell.tileId, elevation: first.elevation, layerName: first.layerName, definition: first.definition });
      }
      return components;
    }
    function buildShadowComponents(rockCells) {
      const pending = new Map(rockCells.map(item => [item.x + ',' + item.y + ',' + item.layerName, item]));
      const components = [];
      while (pending.size) {
        const first = pending.values().next().value; pending.delete(first.x + ',' + first.y + ',' + first.layerName);
        const cells = [first]; const queue = [first];
        while (queue.length) {
          const current = queue.pop();
          for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            const key = (current.x + dx) + ',' + (current.y + dy) + ',' + current.layerName; const neighbor = pending.get(key);
            if (neighbor && neighbor.cell.tileId === first.cell.tileId && neighbor.elevation === first.elevation) {
              pending.delete(key); cells.push(neighbor); queue.push(neighbor);
            }
          }
        }
        components.push({ cells, tileId: first.cell.tileId, elevation: first.elevation, layerName: first.layerName });
      }
      return components;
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
        const localRockComponents = [];
        const localShadowComponents = [];
        const propCells = [];
        const scanStartX = sceneCacheEnabled ? cacheStartX : startX;
        const scanStartY = sceneCacheEnabled ? cacheStartY : startY;
        const scanEndX = sceneCacheEnabled ? cacheEndX : endX;
        const scanEndY = sceneCacheEnabled ? cacheEndY : endY;

        const collectCell = (x, y, layerName, cell, target) => {
          const definition = registry.get(cell.tileId);
          if (!definition) return;
          const elevation = getElevation(definition);
          if (elevation > 0) {
            if (!view.skipElevated) target.rockCells.push({ x, y, cell, definition, layerName, elevation });
            return;
          }
          if (typeof view.tileFilter === "function" && !view.tileFilter(definition, cell, x, y, layerName)) return;
          if (definition.appearance?.renderMode === "prop") {
            target.propCells.push({ x, y, definition, layerName });
            return;
          }
          if (!sceneCacheEnabled) {
            const screenX = (x * map.tileWidth - worldX) * zoom + offsetX;
            const screenY = (y * map.tileHeight - worldY) * zoom + offsetY;
            drawTile(context, definition, screenX, screenY, tileWidth, tileHeight, transformFor(x, y));
          }
        };

        if (sceneCacheEnabled && typeof map.getRegionRevision === "function") {
          let mapCache = regionFeatureCaches.get(map);
          if (!mapCache) {
            mapCache = new Map();
            regionFeatureCaches.set(map, mapCache);
          }
          const REGION_SIZE = 16;
          const layerKey = layerNames.join("|");
          for (let regionY = Math.floor(scanStartY / REGION_SIZE); regionY < Math.ceil(scanEndY / REGION_SIZE); regionY += 1) {
            for (let regionX = Math.floor(scanStartX / REGION_SIZE); regionX < Math.ceil(scanEndX / REGION_SIZE); regionX += 1) {
              const regionStartX = regionX * REGION_SIZE;
              const regionStartY = regionY * REGION_SIZE;
              const regionKey = layerKey + ":" + regionX + ":" + regionY;
              const regionRevision = map.getRegionRevision(regionStartX, regionStartY, REGION_SIZE);
              let features = mapCache.get(regionKey);
              if (!features || features.revision !== regionRevision) {
                const nextFeatures = { revision: regionRevision, rockCells: [], rockComponents: [], shadowComponents: [], propCells: [] };
                const regionEndX = regionStartX + REGION_SIZE;
                const regionEndY = regionStartY + REGION_SIZE;
                for (let y = regionStartY; y < regionEndY; y += 1) {
                  for (let x = regionStartX; x < regionEndX; x += 1) {
                    layerNames.forEach(layerName => {
                      const cell = map.getTile(x, y, layerName);
                      if (!cell) return;
                      const definition = registry.get(cell.tileId);
                      if (!definition) return;
                      const elevation = getElevation(definition);
                      if (elevation > 0) nextFeatures.rockCells.push({ x, y, cell, definition, layerName, elevation });
                      else if (definition.appearance?.renderMode === "prop") nextFeatures.propCells.push({ x, y, definition, layerName });
                    });
                  }
                }
                nextFeatures.rockComponents = buildRockComponents(nextFeatures.rockCells);
                nextFeatures.shadowComponents = buildShadowComponents(nextFeatures.rockCells);
                features = nextFeatures;
                mapCache.set(regionKey, features);
              }
              if (!view.skipElevated) {
                for (const component of features.rockComponents || []) localRockComponents.push(component);
                for (const component of features.shadowComponents || []) localShadowComponents.push(component);
              }
              for (const item of features.propCells) {
                const cell = item.cell || map.getTile(item.x, item.y, item.layerName);
                if (typeof view.tileFilter !== "function" ||
                    view.tileFilter(item.definition, cell, item.x, item.y, item.layerName)) {
                  propCells.push(item);
                }
              }
            }
          }
          while (mapCache.size > 256) mapCache.delete(mapCache.keys().next().value);
        } else {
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
                collectCell(x, y, layerName, cell, { rockCells, propCells });
              });
            }
          }
        }

        if (!sceneCacheEnabled && rockCells.length) {
          localRockComponents.push(...buildRockComponents(rockCells));
          localShadowComponents.push(...buildShadowComponents(rockCells));
        }

        // Region-local flood fills are cached. Join only components that touch
        // across region borders; cached region interiors are never flood-filled again.
        const componentCount = localRockComponents.length;
        const parent = new Int32Array(componentCount);
        const rank = new Uint8Array(componentCount);
        for (let i = 0; i < componentCount; i += 1) parent[i] = i;
        const findRoot = value => {
          let root = value;
          while (parent[root] !== root) root = parent[root];
          while (parent[value] !== value) { const next = parent[value]; parent[value] = root; value = next; }
          return root;
        };
        const union = (a, b) => {
          let rootA = findRoot(a); let rootB = findRoot(b);
          if (rootA === rootB) return;
          if (rank[rootA] < rank[rootB]) { const swap = rootA; rootA = rootB; rootB = swap; }
          parent[rootB] = rootA;
          if (rank[rootA] === rank[rootB]) rank[rootA] += 1;
        };
        const cellOwners = new Map();
        for (let componentIndex = 0; componentIndex < componentCount; componentIndex += 1) {
          const component = localRockComponents[componentIndex];
          for (const cell of component.cells) cellOwners.set(cell.x + ',' + cell.y + ',' + cell.layerName, { componentIndex, cell });
        }
        for (const owner of cellOwners.values()) {
          const cell = owner.cell;
          const right = cellOwners.get((cell.x + 1) + ',' + cell.y + ',' + cell.layerName);
          const down = cellOwners.get(cell.x + ',' + (cell.y + 1) + ',' + cell.layerName);
          for (const neighbor of [right, down]) {
            if (neighbor && neighbor.componentIndex !== owner.componentIndex &&
                neighbor.cell.cell.tileId === cell.cell.tileId && neighbor.cell.elevation === cell.elevation) {
              union(owner.componentIndex, neighbor.componentIndex);
            }
          }
        }
        const mergedComponents = new Map();
        for (let i = 0; i < componentCount; i += 1) {
          const rootIndex = findRoot(i);
          let merged = mergedComponents.get(rootIndex);
          if (!merged) { merged = { cells: [], definition: localRockComponents[i].definition }; mergedComponents.set(rootIndex, merged); }
          merged.cells.push(...localRockComponents[i].cells);
        }
        const clusters = [];
        for (const grouped of mergedComponents.values()) {
          if (typeof view.clusterFilter !== 'function' || view.clusterFilter(grouped)) {
            const clusterIndex = clusters.length;
            let maxY = -Infinity;
            for (const cell of grouped.cells) { cell.clusterIndex = clusterIndex; if (cell.y > maxY) maxY = cell.y; }
            grouped.depth = maxY * map.tileHeight + map.tileHeight * 0.43;
            clusters.push(grouped);
          }
        }
        // Pre-group diagonal shadow silhouettes. During movement, groups are
        // only split into back/front cell lists; no flood-fill is repeated.
        let shadowGroups = [];
        if (sceneCacheEnabled && typeof view.clusterFilter !== 'function') {
          // Cached 8-neighbour groups are joined only where they meet across
          // region boundaries, avoiding a full-scene shadow flood fill.
          const shadowCount = localShadowComponents.length;
          const shadowParent = new Int32Array(shadowCount);
          const shadowRank = new Uint8Array(shadowCount);
          for (let i = 0; i < shadowCount; i += 1) shadowParent[i] = i;
          const findShadowRoot = value => {
            let root = value; while (shadowParent[root] !== root) root = shadowParent[root];
            while (shadowParent[value] !== value) { const next = shadowParent[value]; shadowParent[value] = root; value = next; }
            return root;
          };
          const unionShadow = (a, b) => {
            let ra = findShadowRoot(a); let rb = findShadowRoot(b); if (ra === rb) return;
            if (shadowRank[ra] < shadowRank[rb]) { const swap = ra; ra = rb; rb = swap; }
            shadowParent[rb] = ra; if (shadowRank[ra] === shadowRank[rb]) shadowRank[ra] += 1;
          };
          const shadowOwners = new Map();
          for (let i = 0; i < shadowCount; i += 1) {
            for (const cell of localShadowComponents[i].cells) shadowOwners.set(cell.x + ',' + cell.y + ',' + cell.layerName, { componentIndex: i, cell });
          }
          const seamOffsets = [[1, -1], [1, 0], [-1, 1], [0, 1]];
          for (const owner of shadowOwners.values()) {
            const cell = owner.cell;
            for (const [dx, dy] of seamOffsets) {
              const neighbor = shadowOwners.get((cell.x + dx) + ',' + (cell.y + dy) + ',' + cell.layerName);
              if (neighbor && neighbor.componentIndex !== owner.componentIndex &&
                  neighbor.cell.cell.tileId === cell.cell.tileId && neighbor.cell.elevation === cell.elevation) {
                unionShadow(owner.componentIndex, neighbor.componentIndex);
              }
            }
          }
          const mergedShadows = new Map();
          for (let i = 0; i < shadowCount; i += 1) {
            const rootIndex = findShadowRoot(i);
            let group = mergedShadows.get(rootIndex);
            if (!group) { group = []; mergedShadows.set(rootIndex, group); }
            group.push(...localShadowComponents[i].cells);
          }
          shadowGroups = Array.from(mergedShadows.values());
        } else {
          const shadowPending = new Map();
          for (const cluster of clusters) for (const cell of cluster.cells) {
            shadowPending.set(cell.x + ',' + cell.y + ',' + cell.layerName, cell);
          }
          while (shadowPending.size) {
            const first = shadowPending.values().next().value;
            shadowPending.delete(first.x + ',' + first.y + ',' + first.layerName);
            const group = [first]; const queue = [first];
            while (queue.length) {
              const current = queue.pop();
              for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
                if (dx === 0 && dy === 0) continue;
                const key = (current.x + dx) + ',' + (current.y + dy) + ',' + current.layerName;
                const neighbor = shadowPending.get(key);
                if (neighbor && neighbor.cell.tileId === first.cell.tileId && neighbor.elevation === first.elevation) {
                  shadowPending.delete(key); group.push(neighbor); queue.push(neighbor);
                }
              }
            }
            shadowGroups.push(group);
          }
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
