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

    function getVisibleDrawables(scene, worldLeft, worldTop, worldRight, worldBottom) {
      const chunkSize = 16;
      const left = Math.floor(worldLeft / chunkSize);
      const top = Math.floor(worldTop / chunkSize);
      const right = Math.floor(worldRight / chunkSize);
      const bottom = Math.floor(worldBottom / chunkSize);
      const scratch = scene.drawableQueryScratch || (scene.drawableQueryScratch = []);
      const sources = scene.drawableQuerySources || (scene.drawableQuerySources = []);
      const offsets = scene.drawableQueryOffsets || (scene.drawableQueryOffsets = []);
      const queryStats = {
        sources: 0, chunkSources: 0, largeSources: 0,
        mergeComparisons: 0, consumedItems: 0, duplicates: 0,
        boundsTests: 0, visibleItems: 0
      };
      const stamp = (scene.drawableQueryStamp || 0) + 1;
      scene.drawableQueryStamp = stamp;
      scratch.length = 0;
      sources.length = 0;
      offsets.length = 0;

      const addSource = (source, kind) => {
        if (!source || source.length === 0) return;
        sources.push(source);
        offsets.push(0);
        queryStats.sources += 1;
        if (kind === "large") queryStats.largeSources += 1;
        else queryStats.chunkSources += 1;
      };

      addSource(scene.largeDrawableItems, "large");
      for (let chunkY = top; chunkY <= bottom; chunkY += 1) {
        for (let chunkX = left; chunkX <= right; chunkX += 1) {
          addSource(scene.drawableChunks?.get(chunkX + ":" + chunkY), "chunk");
        }
      }

      // Each spatial chunk is populated from the globally depth-sorted drawable
      // list. Merge those already-sorted lists instead of sorting all candidates
      // again on every fallback frame.
      while (true) {
        let bestSource = -1;
        let bestItem = null;
        for (let sourceIndex = 0; sourceIndex < sources.length; sourceIndex += 1) {
          queryStats.mergeComparisons += 1;
          const item = sources[sourceIndex][offsets[sourceIndex]];
          if (item && (!bestItem || item.depth < bestItem.depth)) {
            bestItem = item;
            bestSource = sourceIndex;
          }
        }
        if (bestSource < 0) break;
        offsets[bestSource] += 1;
        queryStats.consumedItems += 1;
        if (bestItem.drawableQueryStamp === stamp) {
          queryStats.duplicates += 1;
          continue;
        }
        bestItem.drawableQueryStamp = stamp;
        queryStats.boundsTests += 1;
        const bounds = bestItem.bounds;
        if (bounds && bounds.maxX >= worldLeft && bounds.minX <= worldRight &&
            bounds.maxY >= worldTop && bounds.minY <= worldBottom) {
          scratch.push(bestItem);
          queryStats.visibleItems += 1;
        }
      }
      scene.drawableQueryStats = queryStats;
      return scratch;
    }


    function buildRockComponents(rockCells) {
      const pending = new Map();
      for (const item of rockCells) {
        pending.set(item.x + "," + item.y + "," + item.layerName, item);
      }

      const components = [];
      while (pending.size) {
        const first = pending.values().next().value;
        pending.delete(first.x + "," + first.y + "," + first.layerName);
        const cells = [first];
        const queue = [first];

        for (let index = 0; index < queue.length; index += 1) {
          const current = queue[index];
          const neighbors = [
            [current.x - 1, current.y],
            [current.x + 1, current.y],
            [current.x, current.y - 1],
            [current.x, current.y + 1]
          ];

          for (const [x, y] of neighbors) {
            const key = x + "," + y + "," + current.layerName;
            const neighbor = pending.get(key);
            if (!neighbor ||
                neighbor.cell.tileId !== first.cell.tileId ||
                neighbor.elevation !== first.elevation) continue;

            pending.delete(key);
            cells.push(neighbor);
            queue.push(neighbor);
          }
        }

        // Keep only cells that can connect this component to an adjacent
        // 16x16 region. Interior cells never participate in cross-region joins.
        const edgeCells = [];
        for (const cell of cells) {
          if (Math.floor(cell.x / 16) !== Math.floor((cell.x - 1) / 16) ||
              Math.floor(cell.x / 16) !== Math.floor((cell.x + 1) / 16) ||
              Math.floor(cell.y / 16) !== Math.floor((cell.y - 1) / 16) ||
              Math.floor(cell.y / 16) !== Math.floor((cell.y + 1) / 16)) {
            edgeCells.push(cell);
          }
        }
        components.push({ cells, edgeCells, definition: first.definition });
      }
      return components;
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
        const propCells = [];
        const scanStartX = sceneCacheEnabled ? cacheStartX : startX;
        const scanStartY = sceneCacheEnabled ? cacheStartY : startY;
        const scanEndX = sceneCacheEnabled ? cacheEndX : endX;
        const scanEndY = sceneCacheEnabled ? cacheEndY : endY;

        const collectCell = (x, y, layerName, cell, target) => {
          const definition = registry.get(cell.tileId);
          if (!definition) return;
          const elevation = getElevation(definition);
          // Resource tiles are rendered by the obstacle pass, but their ground
          // cell still needs the biome texture beneath them. Draw the selected
          // earth variant here before excluding the resource from this pass.
          if (view.drawFilteredTileUnderlay && layerName === "ground" && definition.id !== "earth" && defaultTile && !sceneCacheEnabled) {
            const screenX = (x * map.tileWidth - worldX) * zoom + offsetX;
            const screenY = (y * map.tileHeight - worldY) * zoom + offsetY;
            drawTile(context, defaultTile, screenX, screenY, tileWidth, tileHeight, transformFor(x, y));
          }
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
                const nextFeatures = { revision: regionRevision, rockCells: [], rockComponents: [], propCells: [] };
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
                features = nextFeatures;
                mapCache.set(regionKey, features);
              }
              if (!view.skipElevated) {
                for (const component of features.rockComponents || []) localRockComponents.push(component);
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
        // Cross-region connectivity can only occur between edge cells.
        // Avoid indexing or visiting every tile in every cached component.
        const boundaryOwners = new Map();
        for (let componentIndex = 0; componentIndex < componentCount; componentIndex += 1) {
          const component = localRockComponents[componentIndex];
          for (const cell of component.edgeCells || []) {
            boundaryOwners.set(cell.x + ',' + cell.y + ',' + cell.layerName, { componentIndex, cell });
          }
        }
        for (const owner of boundaryOwners.values()) {
          const cell = owner.cell;
          // Check only right/down links that actually cross a 16x16 region edge.
          const crossesRight = Math.floor(cell.x / 16) !== Math.floor((cell.x + 1) / 16);
          const crossesDown = Math.floor(cell.y / 16) !== Math.floor((cell.y + 1) / 16);
          const neighbors = [];
          if (crossesRight) neighbors.push(boundaryOwners.get((cell.x + 1) + ',' + cell.y + ',' + cell.layerName));
          if (crossesDown) neighbors.push(boundaryOwners.get(cell.x + ',' + (cell.y + 1) + ',' + cell.layerName));
          for (const neighbor of neighbors) {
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
        const layerOrder = new Map(layerNames.map((name, index) => [name, index]));
        for (const grouped of mergedComponents.values()) {
          if (typeof view.clusterFilter !== 'function' || view.clusterFilter(grouped)) {
            let maxY = -Infinity;
            let minY = Infinity;
            let minX = Infinity;
            let minLayer = Infinity;
            for (const cell of grouped.cells) {
              if (cell.y > maxY) maxY = cell.y;
              if (cell.y < minY || (cell.y === minY && cell.x < minX)) {
                minY = cell.y;
                minX = cell.x;
                minLayer = layerOrder.get(cell.layerName) ?? Infinity;
              } else if (cell.y === minY && cell.x === minX) {
                minLayer = Math.min(minLayer, layerOrder.get(cell.layerName) ?? Infinity);
              }
            }
            grouped.depth = maxY * map.tileHeight + map.tileHeight * 0.43;
            grouped.sortY = minY;
            grouped.sortX = minX;
            grouped.sortLayer = minLayer;
            clusters.push(grouped);
          }
        }
        // Restore the same row-major cluster order as the original full-map scan.
        clusters.sort((a, b) => a.sortY - b.sortY || a.sortX - b.sortX || a.sortLayer - b.sortLayer);
        for (let index = 0; index < clusters.length; index += 1) {
          for (const cell of clusters[index].cells) cell.clusterIndex = index;
        }
        // Pre-group diagonal shadow silhouettes. During movement, groups are
        // only split into back/front cell lists; no flood-fill is repeated.
        const shadowPending = new Map();
        for (const cluster of clusters) {
          for (const cell of cluster.cells) {
            shadowPending.set(cell.x + ',' + cell.y + ',' + cell.layerName, cell);
          }
        }
        const shadowGroups = [];
        while (shadowPending.size) {
          const first = shadowPending.values().next().value;
          shadowPending.delete(first.x + ',' + first.y + ',' + first.layerName);
          const group = [first];
          const queue = [first];
          while (queue.length) {
            const current = queue.pop();
            for (let dy = -1; dy <= 1; dy += 1) {
              for (let dx = -1; dx <= 1; dx += 1) {
                if (dx === 0 && dy === 0) continue;
                const key = (current.x + dx) + ',' + (current.y + dy) + ',' + current.layerName;
                const neighbor = shadowPending.get(key);
                if (neighbor && neighbor.cell.tileId === first.cell.tileId && neighbor.elevation === first.elevation) {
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
            depth: (prop.y * map.tileHeight + map.tileHeight * (prop.definition.appearance?.footprint?.height || 1)) * zoom,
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
            const footprint = prop.definition.appearance?.footprint || { width: 1, height: 1 };
            itemBounds.minX = prop.x;
            itemBounds.maxX = prop.x + footprint.width;
            itemBounds.minY = prop.y;
            itemBounds.maxY = prop.y + footprint.height;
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
