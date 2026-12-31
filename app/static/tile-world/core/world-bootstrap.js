/**
 * ROLE: prepare the browser-side tile registry, textures, navigation, buildings, and initial presentation.
 * FLOW: load client definitions/assets -> build local TileMap/renderers -> place local preview actors.
 * LEVELS: L1 = client projection of World; L2 = client asset/world presentation bootstrap; L3 = WorldBootstrap.
 * STATUS: PARTIAL — initializes a local client world from hard-coded starting configuration; it does not
 * create or persist a server World, Chunk, Region, Entity, or authoritative spawn reservation.
 * NEXT: accept a validated server WorldManifest and initial snapshots; use shared versioned generation
 * inputs for deterministic client presentation and keep server-owned state read-only.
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
    const spawnBaseBot = typeof options.spawnBaseBot === "function" ? options.spawnBaseBot : () => null;
    const resetPlayerFacing = typeof options.resetPlayerFacing === "function" ? options.resetPlayerFacing : () => {};
    const triggerSpawnEffect = typeof options.triggerSpawnEffect === "function" ? options.triggerSpawnEffect : () => {};
    const onBuildingsReady = typeof options.onBuildingsReady === "function" ? options.onBuildingsReady : () => {};

    async function initialize() {
      const player = getPlayer();
      const loadingTiming = getLoadingTiming();
      const completeWorldPhase = loadingTiming?.begin("Полная инициализация мира");
      const importsPhase = loadingTiming?.begin("Описания сущностей и система зданий");
      reportProgress(28, "Загрузка описаний мира");
      const entityModule = await import("/static/worlds/2d/world-entities.js?v=crystal-collision-grid-1");
      const entityRegistry = entityModule.createWorldEntityRegistry();
      const { createBuildingSystem } = await import("/static/tile-world/core/building-system.js?v=building-operational-center-2");
      const nextBuildingSystem = createBuildingSystem({
        tileSize: tileSize,
        groupPlacements: [
          // The headquarters is the anchor; terminal remains three tiles west and two south.
          { id: "starting_base", x: 10, y: 10 }
        ],
        onReady: () => { if (getTileWorld()) onBuildingsReady(); }
      });
      setBuildingSystem(nextBuildingSystem);
      loadingTiming?.end(importsPhase);
      reportProgress(34, "Загрузка текстур и спрайтов");
      const api = window.KnowcraftTileWorld;
      if (!api?.TextureLoader || !api?.TileDefinition || !api?.TileRegistry || !api?.TileMap || !api?.TileRenderer || !api?.TileVariationGenerator || !api?.TileNavigation) {
        throw new Error("Tile World Core modules are not available");
      }
      const loader = api.TextureLoader.createTextureLoader();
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
        explorerImage.addEventListener("load", resolve, { once: true });
        explorerImage.addEventListener("error", () => reject(
          new Error("Не удалось загрузить спрайт робота: " + defaultPlayerSprite)
        ), { once: true });
      });
      loadingTiming?.end(playerSpritePhase);
      reportProgress(58, "Создание игрового мира");
      const worldBuildPhase = loadingTiming?.begin("Карта, навигация, здания и стартовая позиция");
      const registry = api.TileRegistry.createRegistry();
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
      const nextGroundVariationProvider = api.TileVariationGenerator.create({ seed: 20261216 });
      setGroundVariationProvider(nextGroundVariationProvider);
      const map = api.TileMap.create({ tileWidth: tileSize, tileHeight: tileSize });
      // Keep the explorer on the original earth tile, away from scattered rock.
      map.setTile(0, 0, "earth", "ground");
      const navigation = api.TileNavigation.createNavigation({
        map,
        entityRegistry,
        defaultTileIdAt: getTileIdAt
      });
      const baseNavigation = navigation;
      const isTileWalkable = (x, y) =>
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
      const nextTileWorld = {
        map,
        registry,
        variationProvider: nextGroundVariationProvider,
        renderer: api.TileRenderer.createRenderer({
          background: groundColor,
          groundTextures: groundTextureSources.map(src => loadedTextures.get(src)).filter(Boolean)
        }),
        entityRegistry,
        buildings: nextBuildingSystem,
        navigation: Object.freeze({ isTileWalkable, isPositionWalkable })
      };
  
      setTileWorld(nextTileWorld);
  
      // All character types share the headquarters spawn allocator. Select
      // randomly among walkable, currently unoccupied spawn tiles.
      const headquartersGroups = nextBuildingSystem.listGroups().filter(group =>
        group.members.some(member => member.buildingId === "headquarters")
      );
      if (!headquartersGroups.length) {
        throw new Error("World has no registered headquarters building groups");
      }
      headquartersGroups.forEach(group => onHeadquartersDiscovered(group, { spawnBot: false }));
      const playerBase = headquartersGroups.find(group => group.id === "starting_base") || headquartersGroups[0];
      const playerSpawnPoints = nextBuildingSystem.getSpawnPoints("headquarters", playerBase.id);
      const playerSpawnPoint = playerSpawnPoints.slice().sort((a, b) => b.x - a.x)[0];
      const initialReservation = playerSpawnPoint
        ? reserveSpecificSpawnPoint(playerSpawnPoint)
        : null;
      if (!initialReservation) {
        throw new Error("Headquarters has no available walkable robot spawn point");
      }
      try {
        player.x = (initialReservation.point.x + 0.5) * tileSize;
        player.y = (initialReservation.point.y + 0.5) * tileSize;
      } finally {
        releaseSpawnPoint(initialReservation.token);
      }
  
      // Every headquarters gets its own bot manager and local spawn allocation.
      headquartersGroups.forEach(group => {
        const spawned = spawnBaseBot({ baseId: group.id, headquartersGroupId: group.id });
        if (!spawned) {
          console.warn("[2D world] No free headquarters spawn tile for base: " + group.id);
        }
      });
      // Face the camera (the atlas' front/down view) whenever the robot spawns.
      resetPlayerFacing();
  
      triggerSpawnEffect();
      loadingTiming?.end(worldBuildPhase);
      reportProgress(72, "Подготовка стартовой области");
      loadingTiming?.end(completeWorldPhase);
    }
    return Object.freeze({ initialize });
  }
  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldBootstrap = Object.freeze({ create });
})();
