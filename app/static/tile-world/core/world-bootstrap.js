/**
 * ROLE: build client presentation from the authenticated server's immutable published World.
 * FLOW: receive Region catalog + active snapshots -> load versioned assets -> build and stream map Regions.
 * LEVELS: L1 = client projection of World; L2 = asset/world presentation bootstrap; L3 = WorldBootstrap.
 * STATUS: PARTIAL — active Region terrain/resources are resident; committed actor projections remain
 * server-authoritative. Bootstrap owns and releases its client-side map, renderer, building system,
 * texture loader, entity registry, and Region event subscriptions.
 * NEXT: stream deltas for mutable object placements and add memory/replication bounds for long sessions.
 * LIMITS: this module must not become the world-creation authority or write gameplay state.
 */
(() => {
  "use strict";
  function create(options = {}) {
    const tileSize = Math.max(1, Number(options.tileSize) || 32);
    const groundColor = String(options.groundColor || "#5b3b28");
    const groundTextureSources = Array.isArray(options.groundTextureSources) ? options.groundTextureSources : [];
    const defaultPlayerSprite = String(options.defaultPlayerSprite || "");
    const getLoadingTiming = typeof options.getLoadingTiming === "function" ? options.getLoadingTiming : () => null;
    const reportProgress = typeof options.reportProgress === "function" ? options.reportProgress : () => {};
    const setBuildingSystem = typeof options.setBuildingSystem === "function" ? options.setBuildingSystem : () => {};
    const setGroundVariationProvider = typeof options.setGroundVariationProvider === "function" ? options.setGroundVariationProvider : () => {};
    const setTileWorld = typeof options.setTileWorld === "function" ? options.setTileWorld : () => {};
    const getTileWorld = typeof options.getTileWorld === "function" ? options.getTileWorld : () => null;
    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const setPlayerSprite = typeof options.setPlayerSprite === "function" ? options.setPlayerSprite : () => {};
    const getPlayerSpriteImage = typeof options.getPlayerSpriteImage === "function" ? options.getPlayerSpriteImage : () => null;
    const getTileIdAt = typeof options.getTileIdAt === "function" ? options.getTileIdAt : () => "earth";
    const findAvailableSpawnPoint = typeof options.findAvailableSpawnPoint === "function" ? options.findAvailableSpawnPoint : () => null;
    const reserveAvailableSpawnPoint = typeof options.reserveAvailableSpawnPoint === "function" ? options.reserveAvailableSpawnPoint : () => null;
    const reserveSpecificSpawnPoint = typeof options.reserveSpecificSpawnPoint === "function" ? options.reserveSpecificSpawnPoint : () => null;
    const releaseSpawnPoint = typeof options.releaseSpawnPoint === "function" ? options.releaseSpawnPoint : () => false;
    const onHeadquartersDiscovered = typeof options.onHeadquartersDiscovered === "function" ? options.onHeadquartersDiscovered : () => {};
    const resetPlayerFacing = typeof options.resetPlayerFacing === "function" ? options.resetPlayerFacing : () => {};
    const triggerSpawnEffect = typeof options.triggerSpawnEffect === "function" ? options.triggerSpawnEffect : () => {};
    const onBuildingsReady = typeof options.onBuildingsReady === "function" ? options.onBuildingsReady : () => {};
    const getWorldSnapshot = typeof options.getWorldSnapshot === "function" ? options.getWorldSnapshot : async () => null;

    let destroyed = false;
    let initializationPromise = null;
    const abortController = new AbortController();
    let textureLoader = null;
    let entityRegistry = null;
    let buildingSystem = null;
    let tileMap = null;
    let tileRegistry = null;
    let tileRenderer = null;
    let tileWorld = null;
    let regionLoadedHandler = null;
    let regionUnloadedHandler = null;

    function assertActive() {
      if (destroyed) throw new Error("WorldBootstrap was destroyed during initialization");
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      abortController.abort();
      if (regionLoadedHandler) window.removeEventListener("knowcraft:world-region-loaded", regionLoadedHandler);
      if (regionUnloadedHandler) window.removeEventListener("knowcraft:world-region-unloaded", regionUnloadedHandler);
      regionLoadedHandler = null;
      regionUnloadedHandler = null;
      tileRenderer?.destroy?.();
      tileRenderer = null;
      buildingSystem?.destroy?.();
      buildingSystem = null;
      textureLoader?.destroy?.();
      textureLoader = null;
      tileMap?.clear?.();
      tileMap = null;
      tileRegistry?.destroy?.();
      tileRegistry = null;
      entityRegistry?.destroy?.();
      entityRegistry = null;
      if (getTileWorld() === tileWorld) setTileWorld(null);
      tileWorld = null;
      setBuildingSystem(null);
      setGroundVariationProvider(null);
    }

    async function initialize() {
      if (destroyed) throw new Error("WorldBootstrap is destroyed");
      if (initializationPromise) return initializationPromise;
      initializationPromise = initializeWorld();
      return initializationPromise;
    }

    async function initializeWorld() {
      const player = getPlayer();
      const loadingTiming = getLoadingTiming();
      const completeWorldPhase = loadingTiming?.begin("Полная инициализация мира");
      const snapshotPhase = loadingTiming?.begin("Получение авторитетного снимка мира");
      reportProgress(24, "Получение мира с сервера");
      const serverSnapshot = await getWorldSnapshot({ signal: abortController.signal });
      assertActive();
      const snapshotWorld = serverSnapshot?.world;
      const snapshotRegions = serverSnapshot?.regions;
      const regionCatalog = serverSnapshot?.regionCatalog;
      if (!snapshotWorld || !Array.isArray(snapshotRegions) ||
          snapshotRegions.length < 1 || snapshotRegions.length > snapshotWorld.region_count ||
          !Array.isArray(regionCatalog) || regionCatalog.length !== snapshotWorld.region_count ||
          !Number.isInteger(snapshotWorld.region_width_tiles) ||
          !Number.isInteger(snapshotWorld.region_height_tiles) ||
          snapshotWorld.region_width_tiles < 1 || snapshotWorld.region_height_tiles < 1 ||
          typeof snapshotWorld.manifest_digest !== "string") {
        throw new Error("Авторитетный снимок активной области опубликованного мира не получен или повреждён.");
      }
      const regionCatalogById = new Map();
      for (const item of regionCatalog) {
        if (!item || typeof item.region_id !== "string" ||
            !Number.isInteger(item.region_x) || !Number.isInteger(item.region_y) ||
            regionCatalogById.has(item.region_id)) {
          throw new Error("Каталог мира содержит некорректную идентичность Region.");
        }
        regionCatalogById.set(item.region_id, item);
      }
      if (snapshotRegions.some(region => {
        const catalogEntry = regionCatalogById.get(region?.region_id);
        return !catalogEntry ||
          region.region_x !== catalogEntry.region_x ||
          region.region_y !== catalogEntry.region_y;
      })) {
        throw new Error("Снимок содержит Region, отсутствующий в каталоге мира.");
      }
      loadingTiming?.end(snapshotPhase);
      const importsPhase = loadingTiming?.begin("Описания сущностей и система зданий");
      reportProgress(28, "Загрузка описаний мира");
      const entityModule = await import("/static/worlds/2d/world-entities.js?v=world-bootstrap-disposal-2");
      entityRegistry = entityModule.createWorldEntityRegistry();
      assertActive();
      const { createBuildingSystem } = await import("/static/tile-world/core/building-system.js?v=world-bootstrap-disposal-2");
      const buildingDefinitions = {};
      const groupDefinitions = {};
      const groupAnchors = new Map();
      const standalonePlacements = [];
      const objectElements = serverSnapshot.objects;
      if (!Array.isArray(objectElements)) {
        throw new Error("Каталог статических объектов опубликованного мира отсутствует или повреждён.");
      }
      const groupedElements = new Map();
      for (const element of objectElements) {
        const properties = element.properties || {};
        const shadow = properties.shadow || null;
        const animation = properties.animation || null;
        const definition = {
          id: element.type_id,
          name: properties.name || element.type_id,
          src: properties.asset,
          width: element.footprint_width,
          height: element.footprint_height,
          visualWidth: properties.visual_width_tiles,
          centerPoint: properties.center_point,
          visualOffsetX: properties.visual_offset_x,
          visualOffsetY: properties.visual_offset_y,
          shadow: shadow ? {
            opacity: shadow.opacity,
            length: shadow.length,
            flatten: shadow.flatten,
            blur: shadow.blur,
            cropBottom: shadow.crop_bottom
          } : null,
          animation: animation ? {
            frames: animation.frames,
            frameDurationMs: animation.frame_duration_ms
          } : null,
          collisionGrid: properties.collision_grid,
          occlusionGrid: properties.occlusion_grid,
          spawnPoints: properties.spawn_points,
          interactionPoints: properties.interaction_points
        };
        if (!definition.src || !Array.isArray(definition.collisionGrid) ||
            !Array.isArray(definition.occlusionGrid)) {
          throw new Error("Опубликованный объект не содержит полного описания отображения и коллизий: " + element.type_id);
        }
        buildingDefinitions[element.type_id] = definition;
        const groupId = properties.group_id;
        if (groupId) {
          const anchorType = properties.group_anchor;
          const offset = properties.group_offset;
          if (typeof anchorType !== "string" || !Number.isInteger(offset?.x) ||
              !Number.isInteger(offset?.y)) {
            throw new Error("Опубликованная группа здания содержит некорректную привязку.");
          }
          if (!groupedElements.has(groupId)) groupedElements.set(groupId, []);
          groupedElements.get(groupId).push({ element, properties, offset });
          if (element.type_id === anchorType) groupAnchors.set(groupId, element);
        } else {
          standalonePlacements.push({ id: element.type_id, x: element.world_x, y: element.world_y });
        }
      }
      const groupPlacements = [];
      for (const [groupId, members] of groupedElements) {
        const anchor = groupAnchors.get(groupId);
        if (!anchor) throw new Error("Опубликованная группа не содержит anchor: " + groupId);
        const groupMembers = members.map(({ element, offset }) => {
          if (element.world_x !== anchor.world_x + offset.x ||
              element.world_y !== anchor.world_y + offset.y) {
            throw new Error("Координаты участника группы расходятся с опубликованным offset: " + element.element_id);
          }
          return { buildingId: element.type_id, offset };
        });
        groupDefinitions[groupId] = {
          id: groupId,
          name: members[0].properties.name || groupId,
          anchor: anchor.type_id,
          members: groupMembers
        };
        groupPlacements.push({ id: groupId, x: anchor.world_x, y: anchor.world_y });
      }
      const nextBuildingSystem = createBuildingSystem({
        tileSize: tileSize,
        definitions: buildingDefinitions,
        placements: standalonePlacements,
        groupDefinitions,
        groupPlacements,
        onReady: () => { if (getTileWorld()) onBuildingsReady(); }
      });
      buildingSystem = nextBuildingSystem;
      setBuildingSystem(nextBuildingSystem);
      assertActive();
      loadingTiming?.end(importsPhase);
      reportProgress(34, "Загрузка текстур и спрайтов");
      const api = window.KnowcraftTileWorld;
      if (!api?.TextureLoader || !api?.TileDefinition || !api?.TileRegistry || !api?.TileMap || !api?.TileRenderer || !api?.TileVariationGenerator || !api?.TileNavigation) {
        throw new Error("Tile World Core modules are not available");
      }
      textureLoader = api.TextureLoader.createTextureLoader();
      const loader = textureLoader;
      const entityDefinitions = entityRegistry.list();
      const textureSources = [...new Set([
        ...entityDefinitions.flatMap(entity => [
          entity.texture?.src,
          ...(entity.rockSurfaceTextures?.top || []),
          ...(entity.rockSurfaceTextures?.side || [])
        ]).filter(Boolean),
        ...groundTextureSources
      ])];
      const texturesPhase = loadingTiming?.begin("Текстуры мира и штаба");
      const [textureEntries] = await Promise.all([
        Promise.all(textureSources.map(async src => [
          src,
          await loader.load(src + "?v=entity-textures-2")
        ])),
        nextBuildingSystem.ready
      ]);
      assertActive();
      const loadedTextures = new Map(textureEntries);
      loadingTiming?.end(texturesPhase);
  
      const playerSpritePhase = loadingTiming?.begin("Спрайт робота");
      setPlayerSprite(defaultPlayerSprite, tileSize);
      const explorerImage = getPlayerSpriteImage();
      await new Promise((resolve, reject) => {
        if (explorerImage.complete) {
          if (explorerImage.naturalWidth > 0) resolve();
          else reject(new Error("Не удалось загрузить спрайт робота: " + defaultPlayerSprite));
          return;
        }
        const cleanup = () => {
          explorerImage.removeEventListener("load", handleLoad);
          explorerImage.removeEventListener("error", handleError);
          abortController.signal.removeEventListener("abort", handleAbort);
        };
        const handleLoad = () => { cleanup(); resolve(); };
        const handleError = () => {
          cleanup();
          reject(new Error("Не удалось загрузить спрайт робота: " + defaultPlayerSprite));
        };
        const handleAbort = () => {
          cleanup();
          const error = new Error("World bootstrap was destroyed while waiting for the player sprite");
          error.name = "AbortError";
          reject(error);
        };
        explorerImage.addEventListener("load", handleLoad, { once: true });
        explorerImage.addEventListener("error", handleError, { once: true });
        abortController.signal.addEventListener("abort", handleAbort, { once: true });
        if (abortController.signal.aborted) handleAbort();
      });
      assertActive();
      loadingTiming?.end(playerSpritePhase);
      reportProgress(58, "Создание игрового мира");
      const worldBuildPhase = loadingTiming?.begin("Карта, навигация, здания и стартовая позиция");
      const registry = api.TileRegistry.createRegistry();
      tileRegistry = registry;
      entityDefinitions.forEach(entity => {
        const source = entity.texture;
        if (!source) return;
        const texture = loadedTextures.get(source.src);
        registry.register(api.TileDefinition.create({
          id: entity.id,
          texture,
          sourceX: source.sourceX || 0,
          sourceY: source.sourceY || 0,
          width: source.width,
          height: source.height,
          repeat: source.repeat,
          appearance: entity.appearance,
          rockSurfaceTextures: entity.rockSurfaceTextures
            ? {
                top: entity.rockSurfaceTextures.top.map(src => loadedTextures.get(src)).filter(Boolean),
                side: entity.rockSurfaceTextures.side.map(src => loadedTextures.get(src)).filter(Boolean)
              }
            : null
        }));
      });
      const nextGroundVariationProvider = api.TileVariationGenerator.create({
        seed: snapshotRegions[0]?.terrain?.terrain_seed ?? 0
      });
      setGroundVariationProvider(nextGroundVariationProvider);
      const map = api.TileMap.create({ tileWidth: tileSize, tileHeight: tileSize });
      tileMap = map;
      const occupiedRegionCoordinates = new Set();
      const loadedRegionIds = new Set();
      const minRegionX = Math.min(...regionCatalog.map(region => region.region_x));
      const minRegionY = Math.min(...regionCatalog.map(region => region.region_y));
      const maxRegionX = Math.max(...regionCatalog.map(region => region.region_x));
      const maxRegionY = Math.max(...regionCatalog.map(region => region.region_y));
      const authoritativeWorldBounds = Object.freeze({
        minX: minRegionX * snapshotWorld.region_width_tiles,
        minY: minRegionY * snapshotWorld.region_height_tiles,
        maxX: (maxRegionX + 1) * snapshotWorld.region_width_tiles - 1,
        maxY: (maxRegionY + 1) * snapshotWorld.region_height_tiles - 1
      });
      const applyRegionSnapshot = region => {
        const catalogEntry = regionCatalogById.get(region?.region_id);
        if (!catalogEntry || region.region_x !== catalogEntry.region_x ||
            region.region_y !== catalogEntry.region_y ||
            !Array.isArray(region.terrain?.tiles) ||
            region.terrain.tiles.length !== snapshotWorld.region_width_tiles * snapshotWorld.region_height_tiles ||
            !Array.isArray(region.layers) || loadedRegionIds.has(region.region_id)) {
          throw new Error("Потоковый снимок Region имеет неверную геометрию или идентичность.");
        }
        const regionKey = region.region_x + ":" + region.region_y;
        if (occupiedRegionCoordinates.has(regionKey)) {
          throw new Error("Снимок содержит повторяющиеся координаты Region.");
        }
        const regionMinX = region.region_x * snapshotWorld.region_width_tiles;
        const regionMinY = region.region_y * snapshotWorld.region_height_tiles;
        const seenTiles = new Set();
        for (const tile of region.terrain.tiles) {
          if (!Number.isInteger(tile.world_x) || !Number.isInteger(tile.world_y) ||
              tile.world_x < regionMinX || tile.world_x >= regionMinX + snapshotWorld.region_width_tiles ||
              tile.world_y < regionMinY || tile.world_y >= regionMinY + snapshotWorld.region_height_tiles ||
              !["earth", "stone-cliff"].includes(tile.tile_id)) {
            throw new Error("Серверный снимок содержит неизвестный тип или координату terrain.");
          }
          const tileKey = tile.world_x + ":" + tile.world_y;
          if (seenTiles.has(tileKey)) throw new Error("Region snapshot contains duplicate terrain cells.");
          seenTiles.add(tileKey);
          map.setTile(tile.world_x, tile.world_y, tile.tile_id, "ground");
        }
        for (const layer of region.layers) {
          if (layer.layer_kind !== "resource") continue;
          for (const element of layer.payload?.elements || []) {
            const resourceId = element.type_id === "crystal" ? "crystal-cluster" : element.type_id;
            if (resourceId !== "crystal-cluster" ||
                !Number.isInteger(element.world_x) || !Number.isInteger(element.world_y)) {
              throw new Error("Неизвестный тип или координата опубликованного ресурса: " + element.type_id);
            }
            map.setTile(element.world_x, element.world_y, resourceId, "resources");
          }
        }
        occupiedRegionCoordinates.add(regionKey);
        loadedRegionIds.add(region.region_id);
      };
      const removeRegionSnapshot = regionId => {
        const catalogEntry = regionCatalogById.get(regionId);
        if (!catalogEntry || !loadedRegionIds.has(regionId)) return false;
        const startX = catalogEntry.region_x * snapshotWorld.region_width_tiles;
        const startY = catalogEntry.region_y * snapshotWorld.region_height_tiles;
        for (let y = startY; y < startY + snapshotWorld.region_height_tiles; y += 1) {
          for (let x = startX; x < startX + snapshotWorld.region_width_tiles; x += 1) {
            map.removeTile(x, y, "ground");
            map.removeTile(x, y, "resources");
          }
        }
        occupiedRegionCoordinates.delete(catalogEntry.region_x + ":" + catalogEntry.region_y);
        loadedRegionIds.delete(regionId);
        return true;
      };
      for (const region of snapshotRegions) applyRegionSnapshot(region);
      const navigation = api.TileNavigation.createNavigation({
        map,
        entityRegistry,
        defaultTileIdAt: getTileIdAt
      });
      const baseNavigation = navigation;
      const isTileWalkable = (x, y) =>
        x >= authoritativeWorldBounds.minX && x <= authoritativeWorldBounds.maxX &&
        y >= authoritativeWorldBounds.minY && y <= authoritativeWorldBounds.maxY &&
        occupiedRegionCoordinates.has(
          Math.floor(x / snapshotWorld.region_width_tiles) + ":" +
          Math.floor(y / snapshotWorld.region_height_tiles)
        ) &&
        !nextBuildingSystem.isBlocked(x, y) && baseNavigation.isTileWalkable(x, y);
      // Use the robot's solid body footprint rather than the full transparent
      // sprite canvas. This leaves a small, realistic side clearance in a
      // one-tile corridor without changing or expanding obstacle geometry.
      const playerHalfSize = tileSize / 2 - 2;
      const collisionEpsilon = 0.001;
      const isPositionWalkable = (worldX, worldY) => {
        if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) return false;
        const left = Math.floor((worldX - playerHalfSize + collisionEpsilon) / tileSize);
        const right = Math.floor((worldX + playerHalfSize - collisionEpsilon) / tileSize);
        // Allow the robot to approach obstacles 10 px closer from below.
        // Only the north-facing footprint changes; other sides stay unchanged.
        const top = Math.floor((worldY - playerHalfSize + 10 + collisionEpsilon) / tileSize);
        const bottom = Math.floor((worldY + playerHalfSize - collisionEpsilon) / tileSize);
        for (let tileY = top; tileY <= bottom; tileY += 1) {
          for (let tileX = left; tileX <= right; tileX += 1) {
            if (!isTileWalkable(tileX, tileY)) return false;
          }
        }
        return true;
      };
      tileRenderer = api.TileRenderer.createRenderer({
        background: groundColor,
        groundTextures: groundTextureSources.map(src => loadedTextures.get(src)).filter(Boolean)
      });
      const nextTileWorld = {
        map,
        registry,
        variationProvider: nextGroundVariationProvider,
        renderer: tileRenderer,
        entityRegistry,
        buildings: nextBuildingSystem,
        authoritativeWorld: Object.freeze({
          worldId: snapshotWorld.world_id,
          definitionVersion: snapshotWorld.definition_version,
          manifestDigest: snapshotWorld.manifest_digest
        }),
        authoritativeWorldBounds,
        navigation: Object.freeze({ isTileWalkable, isPositionWalkable })
      };
  
      tileWorld = nextTileWorld;
      setTileWorld(nextTileWorld);
      regionLoadedHandler = event => {
        const detail = event.detail || {};
        if (detail.worldId !== snapshotWorld.world_id || !detail.region) return;
        applyRegionSnapshot(detail.region);
      };
      window.addEventListener("knowcraft:world-region-loaded", regionLoadedHandler);
      regionUnloadedHandler = event => {
        const detail = event.detail || {};
        if (detail.worldId !== snapshotWorld.world_id) return;
        removeRegionSnapshot(detail.regionId);
      };
      window.addEventListener("knowcraft:world-region-unloaded", regionUnloadedHandler);
  
      const headquartersGroups = nextBuildingSystem.listGroups().filter(group =>
        group.members.some(member => member.buildingId === "headquarters")
      );
      if (!headquartersGroups.length) {
        throw new Error("World has no registered headquarters building groups");
      }
      headquartersGroups.forEach(group => onHeadquartersDiscovered(group, { spawnBot: false }));

      // The server actor is created and committed before the snapshot is sent.
      // Never choose a local fallback spawn or synthesize client-only bots.
      const playerSpawnPoint = {
        x: Math.floor(player.x / tileSize),
        y: Math.floor(player.y / tileSize)
      };
      if (typeof player.actorId !== "string" || typeof player.playerId !== "string" ||
          typeof player.regionId !== "string" ||
          !snapshotRegions.some(region => region.region_id === player.regionId) ||
          player.x !== (playerSpawnPoint.x + 0.5) * tileSize ||
          player.y !== (playerSpawnPoint.y + 0.5) * tileSize ||
          !isTileWalkable(playerSpawnPoint.x, playerSpawnPoint.y)) {
        throw new Error("Committed server player actor does not occupy a walkable tile in the published World.");
      }
      // Face the camera (the atlas' front/down view) whenever the robot spawns.
      assertActive();
      resetPlayerFacing();
  
      triggerSpawnEffect();
      loadingTiming?.end(worldBuildPhase);
      reportProgress(72, "Подготовка стартовой области");
      loadingTiming?.end(completeWorldPhase);
    }
    return Object.freeze({ initialize, destroy, get destroyed() { return destroyed; } });
  }
  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldBootstrap = Object.freeze({ create });
})();
