(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld ||= {};

  function create(options = {}) {
    const tileSize = Number(options.tileSize) || 32;
    const chunkTiles = Number(options.chunkTiles) || 32;
    const chunkSize = chunkTiles * tileSize;
    const getTileWorld = options.getTileWorld;
    const tileIdFor = options.tileIdFor;
    const crystalIdFor = typeof options.crystalIdFor === "function" ? options.crystalIdFor : () => null;
    const isCrystalBaseCell = typeof options.isCrystalBaseCell === "function"
      ? options.isCrystalBaseCell
      : () => false;
    const getObstacleSceneRevision = options.getObstacleSceneRevision;
    const setObstacleSceneRevision = options.setObstacleSceneRevision;
    const cache = options.groundChunkCache;
    const getRenderSurfaces = options.getRenderSurfaces;
    const getGroundLayerState = options.getGroundLayerState;
    const releaseCanvas = options.releaseCanvas;

    if (typeof getTileWorld !== "function" || typeof tileIdFor !== "function"
      || typeof getObstacleSceneRevision !== "function" || typeof setObstacleSceneRevision !== "function"
      || !cache || typeof getRenderSurfaces !== "function"
      || typeof getGroundLayerState !== "function" || typeof releaseCanvas !== "function") {
      throw new TypeError("GroundTerrainManager requires world, cache and surface accessors");
    }

    function ensureVisibleTiles(width, height, worldLeft, worldTop) {
      const tileWorld = getTileWorld();
      if (!tileWorld) return;
      const startX = Math.floor(worldLeft / tileSize) - 1;
      const startY = Math.floor(worldTop / tileSize) - 1;
      const endX = Math.ceil((worldLeft + width) / tileSize) + 1;
      const endY = Math.ceil((worldTop + height) / tileSize) + 1;
      let addedObstacle = false;
      for (let y = startY; y < endY; y += 1) {
        for (let x = startX; x < endX; x += 1) {
          if (tileWorld.authoritativeWorldBounds) continue;
          const existingGround = tileWorld.map.getTile(x, y, "ground");
          if (!existingGround) {
            const tileId = tileIdFor(x, y);
            tileWorld.map.setTile(x, y, tileId, "ground");
            if (tileId === "stone-cliff") addedObstacle = true;
          }
          if (!tileWorld.map.getTile(x, y, "resources")) {
            const resourceId = crystalIdFor(x, y);
            if (resourceId) {
              tileWorld.map.setTile(x, y, resourceId, "resources");
              addedObstacle = true;
            }
          }
          // Reconcile maps generated before the crystal-base rule: a rock may
          // already occupy one of the two foundation cells.
          if (isCrystalBaseCell(x, y) && existingGround?.tileId === "stone-cliff") {
            tileWorld.map.setTile(x, y, "earth", "ground");
            addedObstacle = true;
          }
        }
      }
      // The obstacle scene has its own cache and does not follow map.revision.
      if (addedObstacle) setObstacleSceneRevision(getObstacleSceneRevision() + 1);
    }

    function drawChunkRegion(bufferContext, region, bufferWorldLeft, bufferWorldTop, scale) {
      const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
      const startedAt = clock();
      const firstChunkX = Math.floor(region.x / chunkSize);
      const firstChunkY = Math.floor(region.y / chunkSize);
      const lastChunkX = Math.floor((region.x + region.width - 0.001) / chunkSize);
      const lastChunkY = Math.floor((region.y + region.height - 0.001) / chunkSize);
      let chunksRequested = 0;
      let chunksDrawn = 0;
      let cacheLookupMs = 0;
      let drawImageMs = 0;

      for (let chunkY = firstChunkY; chunkY <= lastChunkY; chunkY += 1) {
        for (let chunkX = firstChunkX; chunkX <= lastChunkX; chunkX += 1) {
          chunksRequested += 1;
          const lookupStartedAt = clock();
          const chunkCanvas = cache.get(chunkX, chunkY, scale);
          cacheLookupMs += clock() - lookupStartedAt;
          if (!chunkCanvas) continue;
          // Extend opaque edges by one physical pixel to avoid fractional-scale hairline gaps.
          const bleed = 1 / scale;
          const drawStartedAt = clock();
          bufferContext.drawImage(
            chunkCanvas,
            chunkX * chunkSize - bufferWorldLeft - bleed,
            chunkY * chunkSize - bufferWorldTop - bleed,
            chunkSize + bleed * 2,
            chunkSize + bleed * 2
          );
          drawImageMs += clock() - drawStartedAt;
          chunksDrawn += 1;
        }
      }
      // Prepare the immediate neighboring ring while the browser is idle so
      // camera movement is less likely to trigger a synchronous chunk build.
      for (let chunkY = firstChunkY - 1; chunkY <= lastChunkY + 1; chunkY += 1) {
        for (let chunkX = firstChunkX - 1; chunkX <= lastChunkX + 1; chunkX += 1) {
          if (chunkX >= firstChunkX && chunkX <= lastChunkX &&
              chunkY >= firstChunkY && chunkY <= lastChunkY) continue;
          cache.prefetch?.(chunkX, chunkY, scale);
        }
      }
      const profiler = window.KnowcraftWorldProfiler;
      profiler?.record("render.ground-chunk-region", clock() - startedAt, {
        chunksRequested, chunksDrawn, regionWidth: region.width, regionHeight: region.height
      });
      profiler?.record("render.ground-chunk-cache-lookup", cacheLookupMs, {
        chunksRequested, chunksDrawn
      });
      profiler?.record("render.ground-chunk-blit", drawImageMs, {
        chunksDrawn
      });
      profiler?.gauge("render.ground-region-chunks-requested", chunksRequested);
      profiler?.gauge("render.ground-region-chunks-drawn", chunksDrawn);
    }

    function invalidateChunk(tileX, tileY) {
      cache.invalidateTile(tileX, tileY);
      // Every viewport owns a separate composed ground buffer.
      for (const surface of getRenderSurfaces()) {
        releaseCanvas(surface.groundLayerState.buffer);
        surface.groundLayerState.buffer = null;
        surface.groundLayerState.bounds = null;
      }
      const state = getGroundLayerState();
      releaseCanvas(state.buffer);
      state.buffer = null;
      state.bounds = null;
    }

    return Object.freeze({ ensureVisibleTiles, drawChunkRegion, invalidateChunk });
  }

  namespace.GroundTerrainManager = Object.freeze({ create });
})();
