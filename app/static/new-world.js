(() => {
  "use strict";

  let canvas = document.getElementById("sidebar-world-canvas");
  const holder = canvas?.closest(".sidebar-island");
  if (!canvas || !holder) return;

  const IS_STANDALONE_GAME = document.documentElement.classList.contains("standalone-game");
  const STORAGE_KEY = "knowcraft-current-world";
  const ZOOM_STORAGE_KEY = "knowcraft-topdown-2d-expanded";
  const DIRECTION_STORAGE_KEY = "knowcraft-topdown-2d-direction";
  const DEFAULT_PLAYER_SPRITE = "/static/worlds/2d/characters/robot/robots.png";
  const GROUND_COLOR = "#5b3b28";
  const GROUND_TEXTURE_SOURCES = [
    "/static/worlds/2d/bg/bg-1.png",
    "/static/worlds/2d/bg/bg-2.png",
    "/static/worlds/2d/bg/bg-3.png",
    "/static/worlds/2d/bg/bg-4.png",
    "/static/worlds/2d/bg/bg-5.png"
  ];
  const TILE_SIZE = 32;
  const WORLD_SESSION_ID = globalThis.crypto?.randomUUID?.()
    || ("world-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2));
  let context = canvas.getContext("2d", { alpha: true });
  let obstacleBackCanvas = document.createElement("canvas");
  let obstacleFrontCanvas = document.createElement("canvas");
  let obstacleBackContext = obstacleBackCanvas.getContext("2d", { alpha: true });
  let obstacleFrontContext = obstacleFrontCanvas.getContext("2d", { alpha: true });
  let uiCanvas = document.createElement("canvas");
  uiCanvas.className = "sidebar-world-ui-canvas";
  uiCanvas.setAttribute("aria-hidden", "true");
  const originalNextSibling = canvas.nextSibling;
  holder.insertBefore(uiCanvas, originalNextSibling);
  let uiContext = uiCanvas.getContext("2d", { alpha: true });
  // Render surfaces are destinations only. World data, simulation and terrain
  // chunk cache are shared; each viewport owns its compositing canvases.
  const renderSurfaces = new WeakMap();
  // Keep iterable references so terrain edits invalidate every viewport's
  // composed ground buffer, not only whichever surface is active right now.
  const renderSurfaceSet = new Set();
  const primaryRenderSurface = {
    canvas, context, obstacleBackCanvas, obstacleFrontCanvas,
    obstacleBackContext, obstacleFrontContext, uiCanvas, uiContext,
    ownsUiCanvas: false, groundLayerState: { buffer: null, bounds: null, scale: 1 }
  };
  renderSurfaces.set(canvas, primaryRenderSurface);
  renderSurfaceSet.add(primaryRenderSurface);

  function createRenderSurface(targetCanvas, options = {}) {
    if (!(targetCanvas instanceof HTMLCanvasElement)) throw new TypeError("A target HTMLCanvasElement is required");
    const cached = renderSurfaces.get(targetCanvas);
    if (cached) return cached;
    const backCanvas = document.createElement("canvas");
    const frontCanvas = document.createElement("canvas");
    const backContext = backCanvas.getContext("2d", { alpha: true });
    const frontContext = frontCanvas.getContext("2d", { alpha: true });
    const suppliedUiCanvas = options.uiCanvas instanceof HTMLCanvasElement ? options.uiCanvas : null;
    const nextUiCanvas = options.uiCanvas === false ? null : suppliedUiCanvas || document.createElement("canvas");
    const ownsUiCanvas = Boolean(nextUiCanvas && !suppliedUiCanvas);
    const nextUiContext = nextUiCanvas?.getContext("2d", { alpha: true }) || null;
    const parent = targetCanvas.parentElement;
    const ownsParentPosition = Boolean(ownsUiCanvas && parent && getComputedStyle(parent).position === "static");
    const originalParentPosition = ownsParentPosition ? parent.style.position : null;
    if (ownsParentPosition) parent.style.position = "relative";
    if (ownsUiCanvas) {
      nextUiCanvas.className = "sidebar-world-ui-canvas";
      nextUiCanvas.setAttribute("aria-hidden", "true");
      targetCanvas.insertAdjacentElement("afterend", nextUiCanvas);
    }
    const surface = {
      canvas: targetCanvas, context: targetCanvas.getContext("2d", { alpha: true }),
      obstacleBackCanvas: backCanvas, obstacleFrontCanvas: frontCanvas,
      obstacleBackContext: backContext, obstacleFrontContext: frontContext,
      uiCanvas: nextUiCanvas, uiContext: nextUiContext, ownsUiCanvas,
      parent, ownsParentPosition, originalParentPosition,
      groundLayerState: { buffer: null, bounds: null, scale: 1 }
    };
    if (!surface.context || !backContext || !frontContext) {
      if (ownsUiCanvas) nextUiCanvas?.remove();
      throw new Error("Could not create all canvas rendering contexts");
    }
    renderSurfaces.set(targetCanvas, surface);
    renderSurfaceSet.add(surface);
    bindProfilerUiCanvas(nextUiCanvas);
    return surface;
  }

  function withRenderSurface(surface, callback) {
    const previous = {
      canvas, context, obstacleBackCanvas, obstacleFrontCanvas,
      obstacleBackContext, obstacleFrontContext, uiCanvas, uiContext,
      groundLayerState
    };
    canvas = surface.canvas;
    context = surface.context;
    obstacleBackCanvas = surface.obstacleBackCanvas;
    obstacleFrontCanvas = surface.obstacleFrontCanvas;
    obstacleBackContext = surface.obstacleBackContext;
    obstacleFrontContext = surface.obstacleFrontContext;
    uiCanvas = surface.uiCanvas;
    uiContext = surface.uiContext;
    groundLayerState = surface.groundLayerState;
    try {
      return callback();
    } finally {
      surface.groundLayerState = groundLayerState;
      canvas = previous.canvas;
      context = previous.context;
      obstacleBackCanvas = previous.obstacleBackCanvas;
      obstacleFrontCanvas = previous.obstacleFrontCanvas;
      obstacleBackContext = previous.obstacleBackContext;
      obstacleFrontContext = previous.obstacleFrontContext;
      uiCanvas = previous.uiCanvas;
      uiContext = previous.uiContext;
      groundLayerState = previous.groundLayerState;
    }
  }

  const viewportRenderer = window.KnowcraftTileWorld?.WorldViewportRenderer?.create({
    isStandalone: IS_STANDALONE_GAME,
    createSurface: createRenderSurface,
    withSurface: withRenderSurface,
    drawWorld: drawGround,
    drawUI,
    getVisibleCanvas: () => zoomed && zoomCanvas ? zoomCanvas : canvas,
    recordRender: elapsed => performanceMonitor.recordRender(elapsed),
    releaseCanvas,
    unregisterSurface: surface => {
      renderSurfaceSet.delete(surface);
      renderSurfaces.delete(surface.canvas);
    }
  });
  if (!viewportRenderer) {
    throw new Error("World viewport renderer module must load before the game renderer");
  }
  const getViewportPixelRatio = viewportRenderer.getPixelRatio;

  function createViewport(targetCanvas, options = {}) {
    return viewportRenderer.createViewport(targetCanvas, options);
  }

  function renderTo(targetCanvas, options = {}) {
    return viewportRenderer.renderTo(targetCanvas, options);
  }

  let activeViewport = holder;
  let zoomCanvas = null;
  let zoomViewport = null;
  let zoomed = false;
  let viewportLifecycle = null;
  let tileWorld = null;
  let worldReady = false;
  let resolveFirstViewportFrame;
  let rejectFirstViewportFrame;
  let firstViewportFrameTimeout = 0;
  const firstViewportFrameReady = new Promise((resolve, reject) => {
    resolveFirstViewportFrame = () => {
      window.clearTimeout(firstViewportFrameTimeout);
      resolve();
    };
    rejectFirstViewportFrame = error => {
      window.clearTimeout(firstViewportFrameTimeout);
      reject(error);
    };
  });

  function reportWorldLoading(progress, label) {
    window.dispatchEvent(new CustomEvent("knowcraft:world-loading-progress", {
      detail: { progress, label }
    }));
  }
  // Changes only when a rock/crystal obstacle is mined or otherwise edited.
  let obstacleSceneRevision = 0;
  let lastObstacleRenderStats = null;
  let groundLayerState = { buffer: null, bounds: null, scale: 1 };
  let explorerImage = null;
  let activePlayerSpritePath = DEFAULT_PLAYER_SPRITE;
  let activePlayerSpriteSize = TILE_SIZE;
  let savedFacingAngle = 0;
  try {
    const storedAngle = Number(localStorage.getItem(DIRECTION_STORAGE_KEY));
    if (Number.isFinite(storedAngle)) savedFacingAngle = storedAngle;
  } catch (_) { /* Storage may be unavailable. */ }
  const player = { x: TILE_SIZE / 2, y: TILE_SIZE / 2, facingAngle: savedFacingAngle };

  const depthResolverApi = window.KnowcraftTileWorld?.DepthResolver;
  const characterRegistryApi = window.KnowcraftTileWorld?.CharacterRegistry;
  if (!depthResolverApi || !characterRegistryApi) {
    throw new Error("Character registry and depth resolver modules must load before the game renderer");
  }
  const depthResolver = depthResolverApi.create();
  const characterRegistry = characterRegistryApi.create({ depthResolver });
  characterRegistry.register(player, {
    id: "player",
    kind: "robot",
    role: "player",
    primary: true,
    depthOffset: TILE_SIZE / 2
  });
  window.KnowcraftGameCharacters = characterRegistry;

  const botManagerApi = window.KnowcraftTileWorld?.BotManager;
  if (!botManagerApi) throw new Error("Bot manager module must load before the game renderer");
  const botManager = botManagerApi.create({
    registry: characterRegistry,
    getPlayer: () => player,
    tileSize: TILE_SIZE,
    onChange: () => {
      if (tileWorld) resize();
    }
  });
  window.KnowcraftBots = botManager;
  window.KnowcraftTileWorld.Bots = botManager;

  function setPlayerSprite(spritePath, spriteSize = TILE_SIZE) {
    if (typeof spritePath !== "string" || !spritePath.startsWith("/static/worlds/2d/characters/")) {
      spritePath = DEFAULT_PLAYER_SPRITE;
      spriteSize = TILE_SIZE;
    }
    activePlayerSpriteSize = Number.isFinite(Number(spriteSize))
      ? Math.max(TILE_SIZE, Math.min(TILE_SIZE * 2, Number(spriteSize)))
      : TILE_SIZE;
    activePlayerSpritePath = spritePath;
    if (!explorerImage) explorerImage = new Image();
    explorerImage.onload = () => { if (tileWorld) resize(); };
    explorerImage.onerror = () => {
      if (spritePath !== DEFAULT_PLAYER_SPRITE) setPlayerSprite(DEFAULT_PLAYER_SPRITE);
    };
    explorerImage.src = spritePath + (spritePath.includes("?") ? "&" : "?") + "v=player-sprite-4";
    if (tileWorld) resize();
  }

  // The initial-form chooser may switch only between the two starting robots.
  // Later evolution-stage cards must not replace the active player sprite.
  window.addEventListener("knowcraft:player-sprite-change", event => {
    const spritePath = event.detail?.sprite;
    const allowedSprites = new Set([
      DEFAULT_PLAYER_SPRITE,
      "/static/worlds/2d/characters/explorer.svg",
      "/static/worlds/2d/characters/square-robot.svg"
    ]);
    if (allowedSprites.has(spritePath)) setPlayerSprite(spritePath, TILE_SIZE);
  });

  const pressedKeys = new Set();
  let modalPaused = false;
  const worldHudApi = window.KnowcraftTileWorld?.WorldHud;
  if (!worldHudApi) throw new Error("World HUD module must load before the game renderer");
  const worldHudRenderer = worldHudApi.create();
  const profilerUiCanvases = new Set();
  let profilerCopyHovered = false;
  let profilerCopyPressed = false;

  function getProfilerCopyPointerHit(target, event) {
    const profiler = window.KnowcraftWorldProfiler;
    if (!profiler?.enabled) return false;
    const rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    return worldHudRenderer.hitTestProfilerCopy(
      target.getContext("2d"), rect.width, rect.height,
      { player, tileSize: TILE_SIZE, profilerEnabled: true },
      event.clientX - rect.left, event.clientY - rect.top
    );
  }

  function syncProfilerUiCanvasInput() {
    const enabled = Boolean(window.KnowcraftWorldProfiler?.enabled);
    for (const target of profilerUiCanvases) {
      // Viewport UI canvases are registered before they are attached to the
      // game frame. Keep them registered and apply input state immediately;
      // deleting detached canvases here permanently disables their hit area.
      if (target) target.style.pointerEvents = enabled ? "auto" : "none";
    }
  }

  function bindProfilerUiCanvas(target) {
    if (!target || profilerUiCanvases.has(target)) return;
    profilerUiCanvases.add(target);
    target.addEventListener("pointermove", event => {
      const hovered = getProfilerCopyPointerHit(target, event);
      if (hovered !== profilerCopyHovered) {
        profilerCopyHovered = hovered;
        target.style.cursor = hovered ? "pointer" : "";
        renderActiveUI();
      }
    });
    target.addEventListener("pointerleave", () => {
      if (profilerCopyHovered || profilerCopyPressed) {
        profilerCopyHovered = false;
        profilerCopyPressed = false;
        target.style.cursor = "";
        renderActiveUI();
      }
    });
    target.addEventListener("pointerdown", event => {
      if (!getProfilerCopyPointerHit(target, event)) return;
      profilerCopyPressed = true;
      renderActiveUI();
    });
    target.addEventListener("pointerup", () => {
      if (!profilerCopyPressed) return;
      profilerCopyPressed = false;
      renderActiveUI();
    });
    target.addEventListener("click", event => {
      const profiler = window.KnowcraftWorldProfiler;
      if (!profiler?.enabled) return;
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const hit = worldHudRenderer.hitTestProfilerCopy(
        target.getContext("2d"), rect.width, rect.height,
        { player, tileSize: TILE_SIZE, profilerEnabled: true }, x, y
      );
      if (!hit) return;
      event.preventDefault();
      event.stopPropagation();
      Promise.resolve(profiler.copyReport?.()).then(copied => {
        if (!copied) {
          console.warn("[WorldProfiler] Не удалось скопировать отчёт в буфер обмена.");
        } else {
          console.info("[WorldProfiler] Отчёт скопирован в буфер обмена.");
        }
      }).catch(error => {
        console.warn("[WorldProfiler] Ошибка копирования отчёта:", error);
      });
    });
    syncProfilerUiCanvasInput();
  }

  bindProfilerUiCanvas(uiCanvas);
  window.addEventListener("knowcraft:world-profiler-state-change", () => {
    syncProfilerUiCanvasInput();
    resizeUI();
  });

  const performanceMonitorApi = window.KnowcraftTileWorld?.WorldPerformanceMonitor;
  if (!performanceMonitorApi) throw new Error("World performance monitor module must load before the game renderer");
  const performanceMonitor = performanceMonitorApi.create({
    isPaused: () => modalPaused && miningState.mode === "off", isActive,
    isZoomed: () => zoomed, getZoomViewport: () => zoomViewport,
    renderUI: () => resizeUI()
  });

  let movementPhase = 0;
  let settling = false;
  let settleTargetX = 0;
  let settleTargetY = 0;
  let lastMoveDx = 0;
  let lastMoveDy = 1;
  let collisionReturn = null;
  let collisionBlockedDirection = null;
  let trailClock = 0;
  const trailParticles = [];
  const SPAWN_EFFECT_LIFETIME = 0.95;
  let spawnEffect = null;
  function triggerSpawnEffect() {
    spawnEffect = { age: 0 };
    startMovementLoop();
    resize();
  }
  window.addEventListener("knowcraft:robot-spawned", triggerSpawnEffect);
  const TRAIL_LIFETIME = 0.48;
  const scanRipples = [];
  const miningEffects = [];
  const MINING_INTERVAL = 3;
  const MINING_TRANSITION_DURATION = 3;
  const miningState = { mode: "off", transitionEndsAt: 0, transitionDuration: MINING_TRANSITION_DURATION, nextMiningAt: 0 };
  const durabilityState = window.KnowcraftTileWorld?.WorldDurability?.create({
    chunkTiles: 32
  });
  if (!durabilityState) {
    throw new Error("World durability module must load before the game renderer");
  }
  const MINING_EFFECT_LIFETIME = 0.72;
  const miningEffectsRenderer = window.KnowcraftTileWorld?.MiningEffectsRenderer?.create({
    tileSize: TILE_SIZE,
    effectLifetime: MINING_EFFECT_LIFETIME
  });
  if (!miningEffectsRenderer) {
    throw new Error("Mining effects renderer module must load before the game renderer");
  }
  const miningAction = window.KnowcraftTileWorld?.MiningAction?.create({
    tileSize: TILE_SIZE,
    mineableIds: ["stone-cliff", "crystal-cluster"]
  });
  if (!miningAction) {
    throw new Error("Mining action module must load before the game renderer");
  }
  const worldEffectsRenderer = window.KnowcraftTileWorld?.WorldEffectsRenderer?.create();
  if (!worldEffectsRenderer) {
    throw new Error("World effects renderer module must load before the game renderer");
  }
  const robotAttributes = window.KnowcraftTileWorld?.RobotAttributes?.instance;
  if (!robotAttributes) {
    throw new Error("Robot attributes module must load before the game renderer");
  }

  const SCAN_LIFETIME = 0.62;
  const SCAN_DURATION = 2.0;
  const scanState = { held: false, clock: 0, progress: 0, target: null, inspectedEntity: null };

  function isActive() {
    if (IS_STANDALONE_GAME) return true;
    try { return localStorage.getItem(STORAGE_KEY) !== "island-3d"; }
    catch (_) { return true; }
  }

  const tileDistribution = window.KnowcraftTileWorld?.TileDistribution;
  if (!tileDistribution) {
    throw new Error("Tile distribution module must load before the game renderer");
  }
  let buildingSystem = null;
  let groundVariationProvider = null;
  const BUILDING_CLEARANCE_RADIUS = 3;
  const isBuildingClearance = (x, y) => Boolean(
    buildingSystem?.at(x, y) ||
    buildingSystem?.isWithinClearance(x, y, BUILDING_CLEARANCE_RADIUS)
  );
  const groundVariantAt = (x, y) => groundVariationProvider?.getGroundVariant(x, y) ?? 0;
  const crystalIdFor = (x, y) => {
    // Keep the complete 2x2 artwork clear of buildings.
    for (let offsetY = 0; offsetY < 2; offsetY += 1) {
      for (let offsetX = 0; offsetX < 2; offsetX += 1) {
        if (isBuildingClearance(x + offsetX, y + offsetY)) return null;
      }
    }
    return tileDistribution.getCrystalId(x, y, groundVariantAt(x, y), groundVariantAt);
  };
  const isCrystalBaseCell = (x, y) =>
    crystalIdFor(x, y - 1) === "crystal-cluster" ||
    crystalIdFor(x - 1, y - 1) === "crystal-cluster";
  const tileIdFor = (x, y) => isBuildingClearance(x, y) || isCrystalBaseCell(x, y)
    ? "earth"
    : tileDistribution.getTileId(x, y, groundVariantAt(x, y), groundVariantAt);

  function releaseCanvas(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  // The cache renderer calls back into the terrain manager after initialization.
  // Cache creation itself is lazy, so the manager exists before the first chunk render.
  let groundTerrainManager = null;
  const groundChunkCache = window.KnowcraftTileWorld?.GroundChunkCache?.create({
    tileSize: TILE_SIZE,
    chunkTiles: 16,
    pixelBudget: 8000000,
    groundColor: GROUND_COLOR,
    createCanvas: () => document.createElement("canvas"),
    renderChunk: (chunkContext, worldLeft, worldTop, chunkSize) => {
      groundTerrainManager.ensureVisibleTiles(chunkSize, chunkSize, worldLeft, worldTop);
      tileWorld.renderer.render(chunkContext, tileWorld.map, tileWorld.registry, {
        width: chunkSize,
        height: chunkSize,
        worldX: worldLeft,
        worldY: worldTop,
        defaultTileId: "earth",
        variationProvider: tileWorld.variationProvider,
        tileFilter: definition => definition.id !== "stone-cliff" && definition.id !== "crystal-cluster",
        drawFilteredTileUnderlay: true,
        skipElevated: true,
        clearBackground: false
      });
    }
  });
  if (!groundChunkCache) {
    throw new Error("Ground chunk cache module must load before the game renderer");
  }
  const groundTerrainApi = window.KnowcraftTileWorld?.GroundTerrainManager;
  if (!groundTerrainApi) {
    throw new Error("Ground terrain manager module must load before the game renderer");
  }
  groundTerrainManager = groundTerrainApi.create({
    tileSize: TILE_SIZE,
    chunkTiles: 16,
    getTileWorld: () => tileWorld,
    tileIdFor,
    crystalIdFor,
    isCrystalBaseCell,
    getObstacleSceneRevision: () => obstacleSceneRevision,
    setObstacleSceneRevision: value => { obstacleSceneRevision = value; },
    groundChunkCache,
    getRenderSurfaces: () => renderSurfaceSet,
    getGroundLayerState: () => groundLayerState,
    releaseCanvas
  });
  const drawGroundChunkRegion = groundTerrainManager.drawChunkRegion;
  const invalidateGroundChunk = groundTerrainManager.invalidateChunk;
  const ensureVisibleTiles = groundTerrainManager.ensureVisibleTiles;

  const obstacleLayerRenderer = window.KnowcraftTileWorld?.ObstacleLayerRenderer?.create();
  if (!obstacleLayerRenderer) {
    throw new Error("Obstacle layer renderer module must load before the game renderer");
  }

  const groundLayerRenderer = window.KnowcraftTileWorld?.GroundLayerRenderer?.create({
    createCanvas: () => document.createElement("canvas"),
    releaseCanvas,
    groundColor: GROUND_COLOR,
    pixelBudget: 8000000,
    drawChunkRegion: drawGroundChunkRegion
  });
  if (!groundLayerRenderer) {
    throw new Error("Ground layer renderer module must load before the game renderer");
  }

  function updateGroundLayer(width, height, worldLeft, worldTop) {
    return groundLayerRenderer.update(groundLayerState, {
      width, height, worldLeft, worldTop,
      ratio: getViewportPixelRatio(width, height),
      playerX: player.x, playerY: player.y,
      tileSize: TILE_SIZE
    });
  }

  const worldSceneRenderer = window.KnowcraftTileWorld?.WorldSceneRenderer?.create();
  if (!worldSceneRenderer) {
    throw new Error("World scene renderer module must load before the game renderer");
  }
  const scanControllerApi = window.KnowcraftTileWorld?.WorldScanController;
  if (!scanControllerApi) throw new Error("World scan controller module must load before the game renderer");
  const scanController = scanControllerApi.create({
    state: scanState, player, getTileWorld: () => tileWorld,
    canScan: () => miningState.mode === "off" && pressedKeys.size === 0 && !settling && !collisionReturn,
    tileSize: TILE_SIZE, tileIdFor, durabilityState,
    scanDuration: SCAN_DURATION, scanLifetime: SCAN_LIFETIME,
    scanRipples, startMovementLoop: () => startMovementLoop(), resize: () => resize()
  });

  const sceneFrameState = {
    tileWorld: null,
    groundColor: GROUND_COLOR,
    player,
    characters: [],
    depthResolver,
    updateGroundLayer,
    groundLayerRenderer,
    groundLayerState,
    obstacleSceneRevision: 0,
    worldEffectsRenderer,
    trailParticles,
    scanRipples,
    scanLifetime: SCAN_LIFETIME,
    obstacleLayerRenderer,
    obstacleBackContext,
    obstacleFrontContext,
    obstacleBackCanvas,
    obstacleFrontCanvas,
    onObstacleRenderStats: stats => { lastObstacleRenderStats = stats; },
    explorerImage: null,
    tileSize: TILE_SIZE,
    pressedKeys,
    settling: false,
    isActive,
    movementPhase: 0,
    drawMiningEffects,
    drawDurabilityBars,
    scanHeld: scanState.held,
    scanTarget: scanState.target,
    scanProgress: scanState.progress,
    scanDuration: SCAN_DURATION,
    inspectedEntity: scanState.inspectedEntity
  };

  function drawGround(width, height) {
    // The standalone /game route renders into the expanded viewport's own
    // canvas surface. Keep the scene state synchronized with the surface that
    // WorldViewportRenderer has activated for this frame.
    sceneFrameState.groundLayerState = groundLayerState;
    sceneFrameState.obstacleBackContext = obstacleBackContext;
    sceneFrameState.obstacleFrontContext = obstacleFrontContext;
    sceneFrameState.obstacleBackCanvas = obstacleBackCanvas;
    sceneFrameState.obstacleFrontCanvas = obstacleFrontCanvas;
    sceneFrameState.tileWorld = tileWorld;
    sceneFrameState.obstacleSceneRevision = obstacleSceneRevision;
    sceneFrameState.explorerImage = explorerImage;
    sceneFrameState.spawnEffect = spawnEffect;
    sceneFrameState.playerSpritePath = activePlayerSpritePath;
    sceneFrameState.playerSpriteSize = activePlayerSpriteSize;
    sceneFrameState.settling = settling;
    sceneFrameState.movementPhase = movementPhase;
    sceneFrameState.scanHeld = scanState.held;
    sceneFrameState.scanTarget = scanState.target;
    sceneFrameState.scanProgress = scanState.progress;
    sceneFrameState.inspectedEntity = scanState.inspectedEntity;
    characterRegistry.update("player", {
      visual: {
        image: explorerImage,
        spritePath: activePlayerSpritePath,
        spriteSize: activePlayerSpriteSize,
        movementPhase,
        pressedKeys,
        settling,
        spawnEffect,
        active: isActive()
      }
    });
    sceneFrameState.characters = characterRegistry.getRenderList();
    worldSceneRenderer.render(context, width, height, sceneFrameState);
    const profiler = window.KnowcraftWorldProfiler;
    profiler?.gauge("cache.ground-cache-MB", groundChunkCache.cachedPixels * 4 / 1048576);
    profiler?.gauge("cache.ground-cache-chunks", groundChunkCache.size);
  }


  let miningTraceContext = {};
  let agentMiner = null;
  function startMining(onComplete) {
    const hitMineable = miningAction.strike({
      player,
      tileWorld,
      tileIdFor,
      durabilityState,
      effects: miningEffects,
      onObstacleChanged: () => { obstacleSceneRevision += 1; },
      invalidateGroundChunk,
      damagePerHit: robotAttributes.get("power") ?? 1,
      onComplete,
      onDiagnostic: diagnostic => {
        window.KnowcraftGameActionTrace?.record({
          source: "mining-action",
          ...miningTraceContext,
          ...diagnostic,
          timestamp: new Date().toISOString()
        });
        if (diagnostic.stage === "strike-resolved") {
          agentMiner?.notifyStrikeResolved(diagnostic, miningTraceContext);
        }
      },
      onObservation: observation => {
        window.KnowcraftTileWorld?.GameEvents?.emit("rock_hit", 1, {
          ...observation,
          worldSessionId: WORLD_SESSION_ID,
          eventId: globalThis.crypto?.randomUUID?.()
            || ("event-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)),
          observedAt: new Date().toISOString()
        });
      }
    });
    if (typeof onComplete === "function" &&
        !miningEffects.some(effect => effect.onComplete === onComplete)) {
      // A strike with no valid facing direction creates no visual effect.
      // Do not leave the mining controller waiting for a completion that cannot arrive.
      onComplete();
    }
    if (hitMineable) {
      fetch("/api/game/skills/rock_destruction/award", { method: "POST" })
        .then(response => {
          if (!response.ok) throw new Error("Не удалось начислить опыт навыка");
          return response.json();
        })
        .then(data => {
          robotAttributes.set("power", data.power);
        })
        .catch(error => console.error("[2D world] Skill XP award failed:", error));
    }
  }


  function drawDurabilityBars(width, height) {
    miningEffectsRenderer.drawDurabilityBars(
      context, durabilityState, player, tileWorld, tileIdFor, width, height, miningEffects
    );
  }

  function drawMiningEffects(width, height) {
    miningEffectsRenderer.drawMiningEffects(context, miningEffects, player, width, height);
  }

  function emitTrail(dx, dy) {
    trailParticles.push({
      // Start just beyond the round rear edge of the robot.
      x: player.x - dx * 14,
      y: player.y - dy * 14,
      dx,
      dy,
      age: 0
    });
    if (trailParticles.length > 12) trailParticles.shift();
  }

  function findAvailableBuildingSpawnPoint(buildingId = "headquarters") {
    if (!buildingSystem || !tileWorld) return null;
    return buildingSystem.getRandomAvailableSpawnPoint(buildingId, point => {
      if (!tileWorld.navigation.isTileWalkable(point.x, point.y)) return true;
      return characterRegistry.list().some(record =>
        Math.floor(Number(record.character.x) / TILE_SIZE) === point.x &&
        Math.floor(Number(record.character.y) / TILE_SIZE) === point.y
      );
    });
  }

  // Shared spawn lookup for every character type. The caller should register
  // the character immediately so the next allocation sees its occupied tile.
  window.KnowcraftSpawnService = Object.freeze({
    findAvailableSpawnPoint: findAvailableBuildingSpawnPoint
  });

  async function initializeTileWorld() {
    const loadingTiming = window.KnowcraftWorldLoadingTiming;
    const completeWorldPhase = loadingTiming?.begin("Полная инициализация мира");
    const importsPhase = loadingTiming?.begin("Описания сущностей и система зданий");
    reportWorldLoading(28, "Загрузка описаний мира");
    const entityModule = await import("/static/worlds/2d/world-entities.js?v=crystal-collision-grid-1");
    const entityRegistry = entityModule.createWorldEntityRegistry();
    const { createBuildingSystem } = await import("/static/tile-world/core/building-system.js?v=building-spawn-allocation-1");
    buildingSystem = createBuildingSystem({
      tileSize: TILE_SIZE,
      groupPlacements: [
        // The headquarters is the anchor; terminal remains three tiles west and two south.
        { id: "starting_base", x: 10, y: 10 }
      ],
      onReady: () => { if (tileWorld) resize(); }
    });
    loadingTiming?.end(importsPhase);
    reportWorldLoading(34, "Загрузка текстур и спрайтов");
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
      ...GROUND_TEXTURE_SOURCES
    ])];
    const texturesPhase = loadingTiming?.begin("Текстуры мира и штаба");
    const [textureEntries] = await Promise.all([
      Promise.all(textureSources.map(async src => [
        src,
        await loader.load(src + "?v=entity-textures-2")
      ])),
      buildingSystem.ready
    ]);
    const loadedTextures = new Map(textureEntries);
    loadingTiming?.end(texturesPhase);

    const playerSpritePhase = loadingTiming?.begin("Спрайт робота");
    setPlayerSprite(DEFAULT_PLAYER_SPRITE, TILE_SIZE);
    await new Promise((resolve, reject) => {
      if (explorerImage.complete) {
        if (explorerImage.naturalWidth > 0) resolve();
        else reject(new Error("Не удалось загрузить спрайт робота: " + DEFAULT_PLAYER_SPRITE));
        return;
      }
      explorerImage.addEventListener("load", resolve, { once: true });
      explorerImage.addEventListener("error", () => reject(
        new Error("Не удалось загрузить спрайт робота: " + DEFAULT_PLAYER_SPRITE)
      ), { once: true });
    });
    loadingTiming?.end(playerSpritePhase);
    reportWorldLoading(58, "Создание игрового мира");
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
    groundVariationProvider = api.TileVariationGenerator.create({ seed: 20261216 });
    const map = api.TileMap.create({ tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    // Keep the explorer on the original earth tile, away from scattered rock.
    map.setTile(0, 0, "earth", "ground");
    const navigation = api.TileNavigation.createNavigation({
      map,
      entityRegistry,
      defaultTileIdAt: tileIdFor
    });
    const baseNavigation = navigation;
    const isTileWalkable = (x, y) =>
      !buildingSystem.isBlocked(x, y) && baseNavigation.isTileWalkable(x, y);
    // Use the robot's solid body footprint rather than the full transparent
    // sprite canvas. This leaves a small, realistic side clearance in a
    // one-tile corridor without changing or expanding obstacle geometry.
    const playerHalfSize = TILE_SIZE / 2 - 2;
    const collisionEpsilon = 0.001;
    const isPositionWalkable = (worldX, worldY) => {
      if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) return false;
      const left = Math.floor((worldX - playerHalfSize + collisionEpsilon) / TILE_SIZE);
      const right = Math.floor((worldX + playerHalfSize - collisionEpsilon) / TILE_SIZE);
      // Allow the robot to approach obstacles 10 px closer from below.
      // Only the north-facing footprint changes; other sides stay unchanged.
      const top = Math.floor((worldY - playerHalfSize + 10 + collisionEpsilon) / TILE_SIZE);
      const bottom = Math.floor((worldY + playerHalfSize - collisionEpsilon) / TILE_SIZE);
      for (let tileY = top; tileY <= bottom; tileY += 1) {
        for (let tileX = left; tileX <= right; tileX += 1) {
          if (!isTileWalkable(tileX, tileY)) return false;
        }
      }
      return true;
    };
    tileWorld = {
      map,
      registry,
      variationProvider: groundVariationProvider,
      renderer: api.TileRenderer.createRenderer({
        background: GROUND_COLOR,
        groundTextures: GROUND_TEXTURE_SOURCES.map(src => loadedTextures.get(src)).filter(Boolean)
      }),
      entityRegistry,
      buildings: buildingSystem,
      navigation: Object.freeze({ isTileWalkable, isPositionWalkable })
    };

    // All character types share the headquarters spawn allocator. Select
    // randomly among walkable, currently unoccupied spawn tiles.
    const initialSpawn = findAvailableBuildingSpawnPoint("headquarters");
    if (!initialSpawn) {
      throw new Error("Headquarters has no available walkable robot spawn point");
    }
    player.x = (initialSpawn.x + 0.5) * TILE_SIZE;
    player.y = (initialSpawn.y + 0.5) * TILE_SIZE;

    // The first base bot uses the same allocator, so it takes the other free
    // headquarters spawn tile instead of appearing beside the player.
    const initialBotSpawn = findAvailableBuildingSpawnPoint("headquarters");
    if (initialBotSpawn) {
      botManager.createBot({
        x: (initialBotSpawn.x + 0.5) * TILE_SIZE,
        y: (initialBotSpawn.y + 0.5) * TILE_SIZE
      });
    } else {
      console.warn("[2D world] No free headquarters spawn tile for the initial bot.");
    }
    // Face the camera (the atlas' front/down view) whenever the robot spawns.
    player.facingAngle = 0;
    savedFacingAngle = 0;
    lastMoveDx = 0;
    lastMoveDy = 1;
    try {
      localStorage.setItem(DIRECTION_STORAGE_KEY, "0");
    } catch (_) { /* Storage may be unavailable. */ }

    triggerSpawnEffect();
    loadingTiming?.end(worldBuildPhase);
    reportWorldLoading(72, "Подготовка стартовой области");
    loadingTiming?.end(completeWorldPhase);
  }

  function drawUI(width, height) {
    const playerTileX = Math.floor(player.x / TILE_SIZE);
    const playerTileY = Math.floor(player.y / TILE_SIZE);
    const interactionPrompt = buildingSystem?.getInteractionAt(playerTileX, playerTileY) || null;
    worldHudRenderer.render(uiContext, width, height, {
      ...performanceMonitor.getSnapshot(),
      interactionPrompt,
      lastObstacleRenderStats,
      player,
      tileSize: TILE_SIZE,
      miningMode: miningState.mode,
      miningTransitionEndsAt: miningState.transitionEndsAt,
      miningTransitionDuration: miningState.transitionDuration,
      miningInterval: MINING_INTERVAL,
      nextMiningAt: miningState.nextMiningAt,
      profilerEnabled: Boolean(window.KnowcraftWorldProfiler?.enabled),
      profilerCopyHovered,
      profilerCopyPressed
    });
  }

  let miningUiFrameId = 0;

  function renderActiveUI() {
    if (zoomed && zoomViewport) {
      zoomViewport.renderUI();
      return;
    }
    if (primaryRenderSurface) viewportRenderer.renderUI(primaryRenderSurface);
  }

  function updateMiningUI() {
    miningUiFrameId = 0;
    if (document.hidden) return;
    if (miningState.mode === "off" || !activeViewport) {
      renderActiveUI();
      return;
    }
    renderActiveUI();
    miningUiFrameId = requestAnimationFrame(updateMiningUI);
  }

  function resizeUI() {
    if (document.hidden || !activeViewport) return;
    if (miningState.mode !== "off") {
      if (!miningUiFrameId) miningUiFrameId = requestAnimationFrame(updateMiningUI);
      return;
    }
    if (miningUiFrameId) {
      cancelAnimationFrame(miningUiFrameId);
      miningUiFrameId = 0;
    }
    renderActiveUI();
  }

  function resize() {
    if (zoomed && zoomViewport) {
      const rendered = zoomViewport.render();
      resizeUI();
      return rendered;
    }
    if (!activeViewport || !primaryRenderSurface) return false;
    const rendered = viewportRenderer.render(primaryRenderSurface);
    resizeUI();
    return rendered;
  }

  function isTypingTarget(target) {
    return target instanceof HTMLElement && (
      target.isContentEditable ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
    );
  }

  const miningControllerApi = window.KnowcraftTileWorld?.WorldMiningController;
  if (!miningControllerApi) throw new Error("World mining controller module must load before the game renderer");
  const miningController = miningControllerApi.create({
    state: miningState,
    transitionDuration: MINING_TRANSITION_DURATION,
    interval: MINING_INTERVAL,
    freezeMovement: () => {
      pressedKeys.clear();
      settling = false;
      collisionReturn = null;
    },
    startMining,
    startMovementLoop: () => startMovementLoop(),
    resize: () => resize()
  });

  const worldLoop = window.KnowcraftTileWorld?.WorldLoop?.create({
    // A blocking modal pauses the whole simulation clock. Retain active
    // effects and their completion callbacks, then resume them when it closes.
    isPaused: () => modalPaused,
    isActive,
    hasWork: () => pressedKeys.size > 0 || settling || collisionReturn || scanState.held ||
      miningState.mode !== "off" || trailParticles.length > 0 || scanRipples.length > 0 ||
      miningEffects.length > 0 || Boolean(spawnEffect) || Boolean(buildingSystem.hasAnimation?.()),
    // Static world animation is refreshed at its own cadence instead of
    // forcing the expensive full scene renderer to run at display refresh rate.
    getFrameIntervalMs: () => {
      const hasDynamicWork = pressedKeys.size > 0 || settling || collisionReturn || scanState.held ||
        miningState.mode !== "off" || trailParticles.length > 0 || scanRipples.length > 0 ||
        miningEffects.length > 0 || Boolean(spawnEffect);
      return hasDynamicWork ? 0 : 1050;
    },
    onFrame: (delta, _timestamp, effectDelta) => updateWorldFrame(delta, effectDelta),
    onInactive: () => {
      trailParticles.length = 0;
      scanRipples.length = 0;
      collisionReturn = null;
    }
  });
  if (!worldLoop) throw new Error("World loop module must load before the game renderer");

  function stopMovementLoop() {
    worldLoop.stop();
  }

  function startMovementLoop() {
    worldLoop.start();
  }

  const playerControllerState = {
    get player() { return player; },
    set player(value) { player = value; },
    get pressedKeys() { return pressedKeys; },
    set pressedKeys(value) { pressedKeys = value; },
    get tileWorld() { return tileWorld; },
    set tileWorld(value) { tileWorld = value; },
    get settling() { return settling; },
    set settling(value) { settling = value; },
    get settleTargetX() { return settleTargetX; },
    set settleTargetX(value) { settleTargetX = value; },
    get settleTargetY() { return settleTargetY; },
    set settleTargetY(value) { settleTargetY = value; },
    get lastMoveDx() { return lastMoveDx; },
    set lastMoveDx(value) { lastMoveDx = value; },
    get lastMoveDy() { return lastMoveDy; },
    set lastMoveDy(value) { lastMoveDy = value; },
    get collisionReturn() { return collisionReturn; },
    set collisionReturn(value) { collisionReturn = value; },
    get collisionBlockedDirection() { return collisionBlockedDirection; },
    set collisionBlockedDirection(value) { collisionBlockedDirection = value; },
    get movementPhase() { return movementPhase; },
    set movementPhase(value) { movementPhase = value; },
    get trailClock() { return trailClock; },
    set trailClock(value) { trailClock = value; },
    get agentMovementTarget() { return agentMovementTarget; },
    set agentMovementTarget(value) { agentMovementTarget = value; }
  };
  const playerController = window.KnowcraftTileWorld?.PlayerController?.create({
    state: playerControllerState,
    tileSize: TILE_SIZE,
    getMoveSpeed: () => robotAttributes.get("movement_speed"),
    directionStorageKey: DIRECTION_STORAGE_KEY,
    onMovementLoop: () => startMovementLoop(),
    onResize: () => resize(),
    emitTrail: (dx, dy) => emitTrail(dx, dy)
  });
  if (!playerController) throw new Error("Player controller module must load before the game renderer");

  let pendingCenteredAction = null;
  let scanRequested = false;
  let agentMovementTarget = null;

  function runAfterCentering(action) {
    pressedKeys.clear();
    collisionReturn = null;
    collisionBlockedDirection = null;
    settling = false;
    const needsAlignment = playerController.prepareActionAlignment();
    if (!needsAlignment) {
      pendingCenteredAction = null;
      action();
      resize();
      return;
    }
    pendingCenteredAction = action;
    startMovementLoop();
  }

  function requestMiningToggle() {
    if (miningState.mode !== "off") {
      miningController.toggleMode();
      return;
    }
    runAfterCentering(() => {
      if (miningState.mode === "off") miningController.toggleMode();
    });
  }

  function requestScanStart() {
    scanRequested = true;
    runAfterCentering(() => {
      if (scanRequested && miningState.mode === "off") scanController.start();
    });
  }

  function requestScanEnd() {
    scanRequested = false;
    scanController.stop();
  }

  function updateWorldFrame(delta, effectDelta) {
    performanceMonitor.recordWorldFrame();
    const profiler = window.KnowcraftWorldProfiler;
    if (profiler?.enabled) profiler.measure("simulation.mining-controller", () => miningController.update(Date.now()));
    else miningController.update(Date.now());
    let dx = 0;
    let dy = 0;
    if (pressedKeys.has("a")) dx -= 1;
    if (pressedKeys.has("d")) dx += 1;
    if (pressedKeys.has("w")) dy -= 1;
    if (pressedKeys.has("s")) dy += 1;

    let settleDistance = 0;
    const collisionReturning = Boolean(collisionReturn);
    const hasMovementInput = Boolean(dx || dy);
    if (collisionReturning) {
      dx = collisionReturn.x - player.x;
      dy = collisionReturn.y - player.y;
      settleDistance = Math.hypot(dx, dy);
    } else if (dx || dy) {
      const inputLength = Math.hypot(dx, dy);
      const inputX = dx / inputLength;
      const inputY = dy / inputLength;
      if (collisionBlockedDirection &&
          inputX * collisionBlockedDirection.x + inputY * collisionBlockedDirection.y > 0.98) {
        dx = 0;
        dy = 0;
      } else {
        collisionBlockedDirection = null;
      }
    } else {
      collisionBlockedDirection = null;
    }

    if (!collisionReturning && (dx || dy)) {
      settling = false;
      const inputLength = Math.hypot(dx, dy);
      lastMoveDx = dx / inputLength;
      lastMoveDy = dy / inputLength;
    } else if (!collisionReturning && !scanState.held && settling) {
      // Keep the snap target fixed: move forward into the next tile,
      // while correcting only the sideways offset toward its center.
      dx = settleTargetX - player.x;
      dy = settleTargetY - player.y;
      settleDistance = Math.hypot(dx, dy);
      if (settleDistance <= 0.75) {
        player.x = settleTargetX;
        player.y = settleTargetY;
        settling = false;
        dx = 0;
        dy = 0;
      }
    }

    let expiredEffects = false;
    for (let i = trailParticles.length - 1; i >= 0; i -= 1) {
      trailParticles[i].age += effectDelta;
      if (trailParticles[i].age >= TRAIL_LIFETIME) {
        trailParticles.splice(i, 1);
        expiredEffects = true;
      }
    }
    if (spawnEffect) {
      spawnEffect.age += effectDelta;
      if (spawnEffect.age >= SPAWN_EFFECT_LIFETIME) {
        spawnEffect = null;
        expiredEffects = true;
      }
    }
    scanController.update(delta);
    for (let i = scanRipples.length - 1; i >= 0; i -= 1) {
      scanRipples[i].age += effectDelta;
      if (scanRipples[i].age >= SCAN_LIFETIME) {
        scanRipples.splice(i, 1);
        expiredEffects = true;
      }
    }
    for (let i = miningEffects.length - 1; i >= 0; i -= 1) {
      const effect = miningEffects[i];
      effect.age += effectDelta;
      expiredEffects = true;
      // The tile is removed as soon as its final hit point is consumed.
      // Keep the lightning and debris animation purely visual.
      if (effect.age >= MINING_EFFECT_LIFETIME) {
        const onComplete = effect.onComplete;
        effect.onComplete = null;
        miningEffects.splice(i, 1);
        onComplete?.();
        expiredEffects = true;
      }
    }
    const movement = playerController.advance({
      dx, dy, delta, collisionReturning, hasMovementInput, settleDistance
    });
    if (pendingCenteredAction && !settling && !collisionReturn) {
      const action = pendingCenteredAction;
      pendingCenteredAction = null;
      action();
    }
    if (document.hidden) {
      // Keep simulation and agent actions alive in background, but do not
      // repaint canvases or schedule UI animation frames for an unseen world.
      return;
    }
    if (movement.moved || movement.facingChanged) {
      resize();
    } else if (trailParticles.length || scanRipples.length || miningEffects.length || spawnEffect || expiredEffects) {
      // World effects still require a world redraw; the mining indicator does not.
      resize();
    } else if (miningState.mode !== "off") {
      // Progress-only UI frames update the transparent overlay without repainting the world.
      resizeUI();
    } else if (buildingSystem.hasAnimation?.()) {
      // Idle animated buildings still need an explicit world redraw at the
      // throttled world-loop cadence; keeping the loop alive alone is not enough.
      resize();
    }
  }

  const worldInput = window.KnowcraftTileWorld?.WorldInput?.create({
    playerController,
    isEnabled: () => zoomed && isActive(),
    isZoomed: () => zoomed,
    isTypingTarget,
    onTypingStart: () => {
      pressedKeys.clear();
      settling = false;
      collisionReturn = null;
      collisionBlockedDirection = null;
      if (miningState.mode === "off") stopMovementLoop();
      else startMovementLoop();
    },
    getMiningMode: () => miningState.mode,
    toggleMiningMode: requestMiningToggle,
    onScanStart: requestScanStart,
    onScanEnd: requestScanEnd,
    getInteraction: () => {
      const tileX = Math.floor(player.x / TILE_SIZE);
      const tileY = Math.floor(player.y / TILE_SIZE);
      return buildingSystem?.getInteractionAt(tileX, tileY) || null;
    },
    onInteract: interaction => {
      window.dispatchEvent(new CustomEvent("knowcraft:building-interact", { detail: interaction }));
    },
    onPlayerInput: detail => {
      // Every new manual action supersedes pending centered actions and scans,
      // not only movement. The selected action is scheduled immediately after
      // this callback returns.
      pendingCenteredAction = null;
      scanRequested = false;
      return worldAgent.interruptForPlayerInput(detail);
    },
    onReset: detail => {
      pressedKeys.clear();
      pendingCenteredAction = null;
      scanRequested = false;
      settling = false;
      collisionReturn = null;
      if (!detail?.preserveMining) miningController.stopImmediately();
      scanController.reset();
      if (miningState.mode !== "off") startMovementLoop();
      else stopMovementLoop();
    }
  });
  if (!worldInput) throw new Error("World input module must load before the game renderer");

  const worldAgentBridgeApi = window.KnowcraftTileWorld?.WorldAgentBridge;
  if (!worldAgentBridgeApi) throw new Error("World agent bridge must load before the game renderer");
  const worldAgent = worldAgentBridgeApi.create({
    getPlayer: () => player,
    getTileWorld: () => tileWorld,
    getMiningMode: () => miningState.mode,
    isScanning: () => scanState.held,
    getAttributes: () => robotAttributes.getAll(),
    getTileId: tileIdFor,
    mapRadius: 16,
    executeMoveTo: (args, context) => agentMovement.moveTo(args, context),
    executeMine: (args, context) => agentMiner.mineNearest(args, context),
    stopWorldActions: () => {
      pressedKeys.clear();
      settling = false;
      collisionReturn = null;
      collisionBlockedDirection = null;
      // Agent intent is cancelled immediately, but the robot's current
      // mining strike and normal shutdown cooldown must complete before movement
      // control is handed back to the player.
      const miningShutdown = miningController.stopAndWait();
      scanController.stop();
      if (miningState.mode !== "off") startMovementLoop();
      else stopMovementLoop();
      resize();
      return miningShutdown;
    }
  });

  const agentTaskPlannerApi = window.KnowcraftTileWorld?.AgentTaskPlanner;
  if (!agentTaskPlannerApi) throw new Error("Agent task planner must load before the game renderer");
  const agentTaskPlanner = agentTaskPlannerApi.create({
    getAvailableActions: () => worldAgent.getActions(),
    maxSteps: 8
  });

  const agentPathfinderApi = window.KnowcraftTileWorld?.AgentPathfinder;
  if (!agentPathfinderApi) throw new Error("Agent pathfinder must load before the game renderer");
  const agentPathfinder = agentPathfinderApi.create();

  const agentTargetFinderApi = window.KnowcraftTileWorld?.AgentTargetFinder;
  if (!agentTargetFinderApi) throw new Error("Agent target finder must load before the game renderer");
  const agentTargetFinder = agentTargetFinderApi.create();

  const agentMovementApi = window.KnowcraftTileWorld?.AgentMovement;
  if (!agentMovementApi) throw new Error("Agent movement must load before the game renderer");
  const agentMovement = agentMovementApi.create({
    getState: () => worldAgent.getState(),
    getVisibleResources: () => getVisibleResourcesSnapshot(),
    getControlRevision: () => worldAgent.getControlRevision(),
    getPlayer: () => player,
    getTileSize: () => TILE_SIZE,
    findPath: (map, start, goal) => agentPathfinder.findPath(map, start, goal),
    setDirection: (dx, dy) => {
      pressedKeys.clear();
      const key = dx > 0 ? "d" : dx < 0 ? "a" : dy > 0 ? "s" : "w";
      pressedKeys.add(key);
      lastMoveDx = dx;
      lastMoveDy = dy;
      player.facingAngle = Math.atan2(-dx, dy);
    },
    stopMovement: () => {
      pressedKeys.clear();
      settling = false;
      collisionReturn = null;
      collisionBlockedDirection = null;
      agentMovementTarget = null;
      stopMovementLoop();
      resize();
    },
    startMovementLoop: () => startMovementLoop(),
    subscribeFrame: listener => worldLoop.subscribeFrame(listener),
    setMovementTarget: (x, y) => {
      agentMovementTarget = x == null || y == null ? null : { x: Number(x), y: Number(y) };
    },
    isWalkable: (x, y) => Boolean(tileWorld.navigation?.isTileWalkable(x, y))
  });

  const agentMiningApi = window.KnowcraftTileWorld?.AgentMining;
  if (!agentMiningApi) throw new Error("Agent mining must load before the game renderer");
  agentMiner = agentMiningApi.create({
    getState: () => worldAgent.getState(),
    getControlRevision: () => worldAgent.getControlRevision(),
    findNearestResource: (map, start, types) =>
      agentTargetFinder.findNearestResource(map, start, { types }),
    moveTo: (args, context) => agentMovement.moveTo(args, context),
    getPlayer: () => player,
    getTileIdAt: (x, y) => {
      const map = tileWorld?.map;
      const registry = tileWorld?.entityRegistry;
      if (!map || !registry) return null;
      for (const layerName of ["resources", "ground"]) {
        for (let offsetY = 0; offsetY < 2; offsetY += 1) {
          for (let offsetX = 0; offsetX < 2; offsetX += 1) {
            const anchorX = x - offsetX, anchorY = y - offsetY;
            const stored = map.getTile(anchorX, anchorY, layerName);
            const id = stored?.tileId || (layerName === "ground" && !stored ? tileIdFor(anchorX, anchorY) : null);
            if (id !== "crystal-cluster" && id !== "stone-cliff") continue;
            const entity = registry.get(id);
            const footprint = entity?.appearance?.collisionFootprint || entity?.appearance?.footprint || { width: 1, height: 1 };
            const offset = entity?.appearance?.collisionOffset || { x: 0, y: 0 };
            const left = anchorX + (Number(offset.x) || 0), top = anchorY + (Number(offset.y) || 0);
            if (x < left || x >= left + footprint.width || y < top || y >= top + footprint.height) continue;
            const grid = entity?.appearance?.collisionGrid;
            if (Array.isArray(grid) && grid[y - top]?.[x - left] !== true) continue;
            return id;
          }
        }
      }
      return null;
    },
    getResourceAtAnchor: target => {
      const map = tileWorld?.map;
      if (!map || !target || !Number.isInteger(target.x) || !Number.isInteger(target.y)) return null;
      const resourcesCell = map.getTile(target.x, target.y, "resources");
      const groundCell = map.getTile(target.x, target.y, "ground");
      const generatedId = tileIdFor(target.x, target.y);
      const selected = resourcesCell
        ? { tileId: resourcesCell.tileId, layerName: "resources", cell: resourcesCell, selectedSource: "resources-layer" }
        : groundCell
          ? { tileId: groundCell.tileId, layerName: "ground", cell: groundCell, selectedSource: "ground-layer" }
          : generatedId === "stone-cliff"
            ? { tileId: generatedId, layerName: "ground", cell: null, selectedSource: "procedural-ground" }
            : null;
      return selected ? {
        ...selected,
        revision: map.revision ?? null,
        resourcesTileId: resourcesCell?.tileId ?? null,
        groundTileId: groundCell?.tileId ?? null,
        generatedTileId: generatedId
      } : {
        tileId: null,
        layerName: null,
        cell: null,
        revision: map.revision ?? null,
        resourcesTileId: resourcesCell?.tileId ?? null,
        groundTileId: groundCell?.tileId ?? null,
        generatedTileId: generatedId,
        selectedSource: "empty"
      };
    },
    setMiningActive: details => {
      miningTraceContext = details && typeof details === "object" ? details : {};
      window.KnowcraftGameActionTrace?.record({
        source: "world-mining",
        stage: "mining-mode-requested",
        ...miningTraceContext,
        miningModeBefore: miningState.mode
      });
      miningController.setMode("preparing");
      window.KnowcraftGameActionTrace?.record({
        source: "world-mining",
        stage: "mining-mode-set",
        ...miningTraceContext,
        miningModeAfter: miningState.mode,
        transitionEndsAt: miningState.transitionEndsAt
      });
      startMovementLoop();
    },
    stopMining: () => miningController.stopAndWait(),
    timeoutMs: 660000
  });

  function getVisibleResourcesSnapshot() {
    const visibleCanvas=zoomed&&zoomCanvas?zoomCanvas:canvas;
    if (!tileWorld?.map || !player || !visibleCanvas?.getBoundingClientRect) {
      return { ready:false, reason:"world-not-ready", scope:"viewport", counts:{ rocks:0, crystals:0, total:0 }, objects:[] };
    }
    const bounds=visibleCanvas.getBoundingClientRect();
    if (!(bounds.width>0) || !(bounds.height>0)) {
      return { ready:false, reason:"viewport-unavailable", scope:"viewport", counts:{ rocks:0, crystals:0, total:0 }, objects:[] };
    }
    // WorldSceneRenderer presents the simulation at half scale (2x canvas
    // scale), with the player kept at the center of the active viewport.
    const renderScale=2;
    const halfWidth=bounds.width/(2*renderScale);
    const halfHeight=bounds.height/(2*renderScale);
    const left=Math.floor((player.x-halfWidth)/TILE_SIZE);
    const top=Math.floor((player.y-halfHeight)/TILE_SIZE);
    const right=Math.floor((player.x+halfWidth-0.001)/TILE_SIZE);
    const bottom=Math.floor((player.y+halfHeight-0.001)/TILE_SIZE);
    const objects=[];
    let rocks=0,crystals=0;
    for(let y=top;y<=bottom;y++){
      for(let x=left;x<=right;x++){
        const crystal=tileWorld.map.getTile(x,y,"resources");
        const stored=tileWorld.map.getTile(x,y,"ground");
        const groundId=stored?.tileId||tileIdFor(x,y);
        if(groundId==="stone-cliff"){
          rocks+=1;
          objects.push({type:"rock",tileX:x,tileY:y});
        }
        if(crystal?.tileId==="crystal-cluster"){
          crystals+=1;
          objects.push({type:"crystal",tileX:x,tileY:y});
        }
      }
    }
    return {
      ready:true,
      scope:"current-viewport",
      mapRevision:Number.isInteger(tileWorld.map.revision)?tileWorld.map.revision:null,
      bounds:{left,top,right,bottom},
      counts:{rocks,crystals,total:rocks+crystals},
      objects
    };
  }

  // Public, deliberately narrow API for the assistant and future task planner.
  window.KnowcraftGameAgent = Object.freeze({
    getState: () => worldAgent.getState(),
    getControlRevision: () => worldAgent.getControlRevision(),
    submitTask: (action, args = {}) => worldAgent.submitTask(action, args),
    saveLocation: name => worldAgent.saveLocation(name),
    moveTo: (x, y) => worldAgent.submitTask("move_to", { x, y }),
    mineNearest: (types = ["crystal", "rock"]) => worldAgent.submitTask("mine", { types }),
    cancel: () => worldAgent.cancel(),
    getStatus: () => worldAgent.getStatus(),
    playSpawnEffect: triggerSpawnEffect,
    waitForIdle: () => worldAgent.waitForIdle(),
    getActions: () => worldAgent.getActions(),
    findPath: goal => {
      const state = worldAgent.getState();
      if (!state.ready) return { found: false, path: [], cost: null, reason: "state-not-ready" };
      return agentPathfinder.findPath(state.worldMap, { x: state.player.tileX, y: state.player.tileY }, goal);
    },
    findNearestResource: (types = ["crystal", "rock"]) => {
      const state = worldAgent.getState();
      if (!state.ready) {
        return { found: false, target: null, approach: null, path: [], cost: null, reason: "state-not-ready" };
      }
      return agentTargetFinder.findNearestResource(
        state.worldMap,
        { x: state.player.tileX, y: state.player.tileY },
        { types }
      );
    },
    validatePlan: plan => agentTaskPlanner.validate(plan)
  });

  window.dispatchEvent(new CustomEvent("knowcraft:game-agent-ready", {
    detail: { actions: worldAgent.getActions(), state: worldAgent.getState() }
  }));

  function syncModalPause(open, detail = {}) {
    const modals = Array.isArray(detail.modals)
      ? detail.modals
      : (open && window.AppModalManager ? window.AppModalManager.getOpenModals() : []);
    const modalContent = viewportLifecycle?.getGameFrame() || canvas;
    const nextPaused = Boolean(open && (window.AppModalManager?.hasBlockingModal
      ? window.AppModalManager.hasBlockingModal(modalContent, modals)
      : modals.some(modal => modal !== modalContent && !modal.contains(modalContent))));
    if (nextPaused === modalPaused) return;
    modalPaused = nextPaused;
    if (modalPaused) {
      worldInput.reset({ reason: "modal-pause", preserveMining: true });
      trailParticles.length = 0;
      scanRipples.length = 0;
      // Keep mining effects intact: their age and completion callbacks are
      // paused by WorldLoop and must continue after the modal closes.
      resize();
      if (miningState.mode === "off") stopMovementLoop();
      else startMovementLoop();
      performanceMonitor.stop();
    } else {
      worldLoop.resetClock();
      worldLoop.start();
      performanceMonitor.start();
    }
  }

  if (window.AppModalManager) {
    window.AppModalManager.subscribe(syncModalPause);
    syncModalPause(window.AppModalManager.isOpen());
  }

  viewportLifecycle = window.KnowcraftTileWorld?.WorldViewportLifecycle?.create({
    isReady: () => worldReady,
    onViewportReady: () => resolveFirstViewportFrame?.(),
    onViewportError: error => rejectFirstViewportFrame?.(error),
    holder,
    canvas,
    uiCanvas,
    originalNextSibling,
    createViewport,
    resize,
    isActive,
    isStandalone: IS_STANDALONE_GAME,
    zoomStorageKey: ZOOM_STORAGE_KEY,
    onZoomStateChange: value => { zoomed = value; },
    onActiveViewportChange: value => { activeViewport = value; },
    onZoomViewportCreated: (nextCanvas, viewport) => {
      zoomCanvas = nextCanvas;
      zoomViewport = viewport;
    },
    onClose: () => {
      pressedKeys.clear();
      settling = false;
      collisionReturn = null;
      miningController.stopImmediately();
      scanController.reset({ clearInspected: true });
      stopMovementLoop();
    }
  });
  if (!viewportLifecycle) throw new Error("World viewport lifecycle module must load before the game renderer");

  window.DevRoadmapTopDownWorld = window.DevRoadmapTopDownWorld || {};
  window.DevRoadmapTopDownWorld.setProgrammerHost = viewportLifecycle.setProgrammerHost;
  window.DevRoadmapTopDownWorld.createViewport = createViewport;
  window.DevRoadmapTopDownWorld.renderTo = renderTo;

  window.addEventListener("knowcraft:current-world-change", event => {
    const { active, zoomed: expanded } = viewportLifecycle.handleWorldChange(event);
    if (active) {
      if (!expanded) requestAnimationFrame(resize);
      performanceMonitor.start();
      viewportLifecycle.restoreExpandedView();
    } else performanceMonitor.stop();
  });
  canvas.hidden = !isActive();
  uiCanvas.hidden = !isActive();
  holder.classList.toggle("is-2d-world", isActive());
  performanceMonitor.start();

  // Do not expose the game viewport until required assets and world state are
  // ready. The lifecycle then renders the full-screen scene behind the loader.
  window.KnowcraftWorldReady = (async () => {
    try {
      await initializeTileWorld();
      worldReady = true;
      // Bound only the viewport-opening phase, not the potentially longer
      // asset and world-generation phase that precedes it.
      firstViewportFrameTimeout = window.setTimeout(() => {
        rejectFirstViewportFrame(new Error("Игровая область не отобразила первый кадр за 15 секунд."));
      }, 15000);
      reportWorldLoading(78, "Построение видимой области");
      const firstFramePhase = window.KnowcraftWorldLoadingTiming?.begin("Открытие viewport и первый полный кадр");
      viewportLifecycle.restoreExpandedView();
      await firstViewportFrameReady;
      window.KnowcraftWorldLoadingTiming?.end(firstFramePhase);
      reportWorldLoading(100, "Мир готов");
      window.dispatchEvent(new Event("knowcraft:world-ready"));
      return true;
    } catch (error) {
      console.error("[TileWorld] World initialization failed:", error);
      window.dispatchEvent(new CustomEvent("knowcraft:world-loading-error", {
        detail: { message: String(error?.message || error) }
      }));
      throw error;
    }
  })();
})();