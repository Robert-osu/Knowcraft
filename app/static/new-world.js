/**
 * ROLE: compose browser presentation, input, local projections, and render loop over a server World.
 * FLOW: authenticated Gateway snapshot -> WorldBootstrap presentation -> frame loop; actor identity is server supplied.
 * LEVELS: L1 = client presentation boundary; L2 = game entry/bootstrap; L3 = this browser entry point.
 * STATUS: PARTIAL — player WASD submits direction-only commands; same-server Region transfer commits atomically; client terrain and player projections follow the active Region window.
 * NEXT: add cross-server Region-owner routing, mutable object-placement deltas, broader gameplay commands, and server-authoritative autonomous tasks.
 * LIMITS: WORLD_SESSION_ID is a transient client session identifier. It is not world_id; localStorage
 * here stores presentation preferences, not authoritative world state. Never treat this module as
 * the authority for world identity, initial domain state, resource generation, or gameplay outcomes.
 */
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
  const renderSurfaceManagerApi = window.KnowcraftTileWorld?.WorldRenderSurfaceManager;
  if (!renderSurfaceManagerApi) {
    throw new Error("World render surface manager must load before the game renderer");
  }
  const renderSurfaceManager = renderSurfaceManagerApi.create({
    primaryCanvas: canvas,
    primaryContext: context,
    obstacleBackCanvas,
    obstacleFrontCanvas,
    obstacleBackContext,
    obstacleFrontContext,
    uiCanvas,
    uiContext,
    ownsPrimaryUiCanvas: true,
    bindUiCanvas: target => profilerUi.bindCanvas(target)
  });
  const primaryRenderSurface = renderSurfaceManager.primary;
  const renderSurfaceSet = renderSurfaceManager.getAll();
  const createRenderSurface = renderSurfaceManager.createSurface;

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
      renderSurfaceManager.unregister(surface);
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
  const serverMovementTargets = [];
  const pendingLocalTransferEvents = [];
  let lastMovementCommandAt = 0;

  // The server's committed actor projection is the only source of player identity
  // and spawn position once the authenticated Gateway connection is established.
  function applyServerActor(actor) {
    const position = actor?.position;
    if (actor?.kind !== "player" || !Number.isSafeInteger(position?.x) ||
        !Number.isSafeInteger(position?.y) || typeof actor.actor_id !== "string" ||
        typeof actor.player_id !== "string" || typeof actor.region_id !== "string") return;
    player.x = (position.x + 0.5) * TILE_SIZE;
    player.y = (position.y + 0.5) * TILE_SIZE;
    serverMovementTargets.length = 0;
    pendingLocalTransferEvents.length = 0;
    player.actorId = actor.actor_id;
    player.playerId = actor.player_id;
    player.regionId = actor.region_id;
    window.dispatchEvent(new CustomEvent("knowcraft:server-actor-applied", {
      detail: { actorId: actor.actor_id, regionId: actor.region_id }
    }));
  }
  function handleServerActorReady(event) {
    applyServerActor(event.detail?.actor);
  }
  window.addEventListener("knowcraft:server-actor-ready", handleServerActorReady);
  const movementAngles = {
    north: Math.PI, south: 0, east: -Math.PI / 2, west: Math.PI / 2
  };
  function applyLocalCommittedPosition(payload, reason) {
    const position = payload?.position;
    if (!Number.isSafeInteger(position?.x) || !Number.isSafeInteger(position?.y)) return false;
    if (Number.isFinite(movementAngles[payload.direction])) {
      player.facingAngle = movementAngles[payload.direction];
    }
    serverMovementTargets.push({
      x: (position.x + 0.5) * TILE_SIZE,
      y: (position.y + 0.5) * TILE_SIZE
    });
    startMovementLoop(reason);
    return true;
  }
  function flushPendingLocalTransferEvents() {
    let progressed = true;
    while (progressed) {
      progressed = false;
      const index = pendingLocalTransferEvents.findIndex(item =>
        item.payload.source_region_id === player.regionId
      );
      if (index < 0) continue;
      const [item] = pendingLocalTransferEvents.splice(index, 1);
      if (item.payload.destination_region_id === player.regionId) continue;
      if (item.payload.destination_region_id !== item.event.region_id) continue;
      player.regionId = item.payload.destination_region_id;
      if (applyLocalCommittedPosition(item.payload, "server-committed-player-region-transfer")) {
        progressed = true;
      }
    }
  }
  function handleCommittedWorldEvent(event) {
    const committed = event.detail;
    const payload = committed?.payload;
    const isMove = committed?.event_type === "player.actor.moved";
    const isTransferIn = committed?.event_type === "player.actor.transferred_in";
    if (
      (!isMove && !isTransferIn) ||
      payload?.actor_id !== player.actorId ||
      payload?.player_id !== player.playerId
    ) return;
    if (isMove) {
      if (payload.region_id !== player.regionId) return;
      applyLocalCommittedPosition(payload, "server-committed-player-movement");
      return;
    }
    if (
      typeof payload.source_region_id !== "string" ||
      typeof payload.destination_region_id !== "string" ||
      payload.destination_region_id !== committed.region_id ||
      !Object.prototype.hasOwnProperty.call(movementAngles, payload.direction) ||
      !Number.isSafeInteger(payload.position?.x) ||
      !Number.isSafeInteger(payload.position?.y) ||
      payload.source_region_id === payload.destination_region_id
    ) return;
    if (payload.destination_region_id === player.regionId) return;
    if (payload.source_region_id === player.regionId) {
      player.regionId = payload.destination_region_id;
      applyLocalCommittedPosition(payload, "server-committed-player-region-transfer");
      flushPendingLocalTransferEvents();
      return;
    }
    if (!pendingLocalTransferEvents.some(item => item.event.event_id === committed.event_id)) {
      pendingLocalTransferEvents.push({ event: committed, payload });
      if (pendingLocalTransferEvents.length > 32) pendingLocalTransferEvents.shift();
    }
    flushPendingLocalTransferEvents();
  }
  window.addEventListener("knowcraft:world-event", handleCommittedWorldEvent);
  applyServerActor(window.KnowcraftGatewayClient?.getPlayerActor?.());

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
    actorType: "player",
    role: "player",
    name: "Игрок",
    baseId: "starting_base",
    ownerId: "player",
    controllerId: "player-input",
    status: "active",
    primary: true,
    depthOffset: TILE_SIZE / 2
  });
  window.KnowcraftGameCharacters = characterRegistry;

  // Other players are read-only character projections from committed Region
  // snapshots. The local actor's position is changed only by server movement
  // events and presentation interpolation between those committed positions.
  const serverActorCharacterIds = new Map();
  function syncServerActorCharacters() {
    const client = window.KnowcraftGatewayClient;
    const runtimeSnapshot = client?.getRuntimeWorldSnapshot?.();
    if (!runtimeSnapshot || !Array.isArray(runtimeSnapshot.regions)) return false;
    let changed = false;
    const seenActorIds = new Set();
    for (const region of runtimeSnapshot.regions) {
      if (!Array.isArray(region?.actors)) continue;
      for (const actor of region.actors) {
        if (actor?.kind !== "player" || typeof actor.actor_id !== "string" ||
            actor.actor_id === player.actorId ||
            !Number.isSafeInteger(actor.position?.x) ||
            !Number.isSafeInteger(actor.position?.y) ||
            actor.region_id !== region.region_id) continue;
        seenActorIds.add(actor.actor_id);
        const recordId = "server-player:" + actor.actor_id;
        const position = {
          x: (actor.position.x + 0.5) * TILE_SIZE,
          y: (actor.position.y + 0.5) * TILE_SIZE
        };
        const visual = {
          image: explorerImage,
          spritePath: activePlayerSpritePath,
          spriteSize: activePlayerSpriteSize,
          movementPhase: 0,
          pressedKeys: EMPTY_ACTOR_KEYS,
          settling: false,
          active: true
        };
        const existingId = serverActorCharacterIds.get(actor.actor_id);
        if (existingId && characterRegistry.get(existingId)) {
          characterRegistry.update(existingId, {
            ...position,
            actorId: actor.actor_id,
            playerId: actor.player_id,
            regionId: actor.region_id,
            visual
          });
        } else {
          characterRegistry.register({
            ...position,
            facingAngle: 0,
            actorId: actor.actor_id,
            playerId: actor.player_id,
            regionId: actor.region_id
          }, {
            id: recordId,
            kind: "robot",
            actorType: "player",
            role: "player",
            name: "Игрок",
            ownerId: actor.player_id,
            status: "world-projection",
            depthOffset: TILE_SIZE / 2,
            visual
          });
          serverActorCharacterIds.set(actor.actor_id, recordId);
        }
        changed = true;
      }
    }
    for (const [actorId, recordId] of serverActorCharacterIds) {
      if (seenActorIds.has(actorId)) continue;
      characterRegistry.remove(recordId);
      serverActorCharacterIds.delete(actorId);
      changed = true;
    }
    if (changed && worldReady) resize();
    return changed;
  }
  const EMPTY_ACTOR_KEYS = new Set();
  window.addEventListener("knowcraft:world-event", syncServerActorCharacters);
  window.addEventListener("knowcraft:world-runtime-snapshot-ready", syncServerActorCharacters);
  syncServerActorCharacters();


  const baseRegistryApi = window.KnowcraftTileWorld?.BaseRegistry;
  const baseBotSystemApi = window.KnowcraftTileWorld?.BaseBotSystem;
  const botManagerApi = window.KnowcraftTileWorld?.BotManager;
  const baseCoordinationCenterApi = window.KnowcraftTileWorld?.BaseCoordinationCenter;
  if (!baseRegistryApi || !baseBotSystemApi || !botManagerApi || !baseCoordinationCenterApi) {
    throw new Error("Base management and coordination modules must load before the game renderer");
  }
  const baseRegistry = baseRegistryApi.create();
  const baseCoordinationCenters = new Map();
  const sourceConnections = new Map();
  const executorConnections = new Map();
  const headquartersDispatchers = new Map();
  const botResourceWorkers = new Map();
  const headquartersReturnPoints = new Map();

  function getBaseCoordinationCenter(baseId) {
    const id = String(baseId || "").trim();
    return baseCoordinationCenters.get(id) || null;
  }

  function getTerminalReportPosition(baseId) {
    const point = buildingSystem?.getInteractionPoints?.("terminal", String(baseId || "").trim())?.[0];
    return point && Number.isInteger(point.x) && Number.isInteger(point.y)
      ? { x: point.x, y: point.y } : null;
  }

  function connectBaseInformationSource(baseId, config = {}) {
    const center = getBaseCoordinationCenter(baseId);
    if (!center) throw new Error("No coordination center is registered for base: " + baseId);
    const sourceId = String(config.id || "").trim();
    const key = String(baseId) + ":" + sourceId;
    const existing = sourceConnections.get(key);
    if (existing) return existing;
    const connection = center.registerSource(config);
    sourceConnections.set(key, connection);
    return connection;
  }

  function disconnectBaseInformationSource(baseId, sourceId) {
    const key = String(baseId) + ":" + String(sourceId || "");
    const executorDisconnect = executorConnections.get(key);
    if (executorDisconnect) {
      executorConnections.delete(key);
      executorDisconnect();
    }
    const connection = sourceConnections.get(key);
    if (!connection) return Boolean(executorDisconnect);
    sourceConnections.delete(key);
    return connection.disconnect();
  }
  const baseBotSystem = baseBotSystemApi.create({
    baseRegistry,
    createManager: ({ baseId: managerBaseId }) => botManagerApi.create({
      registry: characterRegistry,
      baseId: managerBaseId,
      getPlayer: () => player,
      tileSize: TILE_SIZE,
      communicationCenter: getBaseCoordinationCenter(managerBaseId),
      getHeadquartersReturnPosition: () => headquartersReturnPoints.get(managerBaseId) || null,
      onChange: () => {
        if (tileWorld) resize();
      }
    })
  });

  // F3 reads only assignment records maintained by each headquarters.
  window.KnowcraftWorldProfiler?.setAssignmentSource?.(() =>
    [...headquartersDispatchers.values()].flatMap(dispatcher => dispatcher.getAssignments?.() || [])
  );
  const basesWithSpawnedBots = new Set();

  function registerHeadquarters(group, options = {}) {
    const baseId = String(group?.id || "").trim();
    if (!baseId || !Array.isArray(group?.members) ||
      !group.members.some(member => member.buildingId === "headquarters")) {
      throw new TypeError("A base requires a building group containing a headquarters");
    }
    if (!baseRegistry.get(baseId)) {
      const isPlayerBase = baseId === "starting_base";
      const ownerId = group.ownerId || (isPlayerBase ? "player" : null);
      const controllerId = group.controllerId && group.controllerId !== "complex"
        ? group.controllerId
        : null;
      const controlMode = controllerId && group.controlMode === "delegated"
        ? "delegated"
        : "independent";
      baseRegistry.register({
        id: baseId,
        headquartersId: "headquarters",
        ownerId,
        controllerId,
        controlMode,
        metadata: { groupId: baseId, headquartersX: group.x, headquartersY: group.y }
      });
    }
    if (!baseCoordinationCenters.has(baseId)) {
      const center = baseCoordinationCenterApi.create({
        baseId,
        headquartersPosition: (() => {
          const headquarters = buildingSystem?.list?.().find(building =>
            building.groupId === baseId && building.id === "headquarters");
          if (headquarters?.centerPoint &&
              Number.isInteger(headquarters.centerPoint.x) &&
              Number.isInteger(headquarters.centerPoint.y)) {
            return { ...headquarters.centerPoint };
          }
          // Keep the coordination center on the same integer tile used by the
          // headquarters map if the building instance is not yet available.
          return {
            x: Number(group.x) + 2,
            y: Number(group.y) + 3
          };
        })(),
        communicationRadiusTiles: group.communicationRadiusTiles,
        reportPosition: getTerminalReportPosition(baseId),
        onChange: detail => {
          const eventDetail = { baseId, ...detail };
          window.dispatchEvent(new CustomEvent("knowcraft:base-coordination-changed", { detail: eventDetail }));
          headquartersDispatchers.get(baseId)?.handle(eventDetail);
        }
      });
      baseCoordinationCenters.set(baseId, center);
    }
    const center = getBaseCoordinationCenter(baseId);
    const manager = baseBotSystem.createForBase(baseId);
    if (!headquartersDispatchers.has(baseId)) {
      const dispatcherApi = window.KnowcraftTileWorld?.HeadquartersResourceDispatcher;
      const knowledgeMapApi = window.KnowcraftTileWorld?.HeadquartersKnowledgeMap;
      if (!dispatcherApi || !knowledgeMapApi) throw new Error("Headquarters knowledge modules must load before the game renderer");
      headquartersDispatchers.set(baseId, dispatcherApi.create({
        baseId,
        worldSessionId: WORLD_SESSION_ID,
        getCenter: () => center,
        getBots: () => manager.listBotIds().map(id => ({ id })),
        getSurveyOrigin: () => headquartersReturnPoints.get(baseId) || null,
        getHeadquartersReturnPosition: () => getTerminalReportPosition(baseId),
        tileSize: TILE_SIZE,
        scanRadius: 16,
        assignTask: config => center.terminal.assignTask(config),
        onChange: detail => {
          if (detail?.error) console.warn("[Headquarters] Bot task dispatch failed:", detail, detail.error);
          window.dispatchEvent(new CustomEvent("knowcraft:headquarters-work-changed", { detail }));
        }
      }));
    }
    if (!botResourceWorkers.has(baseId)) {
      const workerApi = window.KnowcraftTileWorld?.BotResourceWorker;
      if (!workerApi) throw new Error("Bot resource worker must load before the game renderer");
      botResourceWorkers.set(baseId, workerApi.create({
        manager,
        communicationCenter: center,
        getHeadquartersReturnPosition: () => headquartersReturnPoints.get(baseId) || null,
        getTerminalReportPosition: () => getTerminalReportPosition(baseId),
        findWorldRoute: (start, goal) => spawnService.findRoute(start, goal),
        scanRadius: 16,
        tileSize: TILE_SIZE,
        getResourceAtAnchor: target => resourceQuery.getResourceAtAnchor(target),
        startMining: (onComplete, actor, onDiagnostic, actorContext) => miningService.startMining(onComplete, actor, onDiagnostic, actorContext),
        subscribeFrame: listener => worldLoop.subscribeFrame(listener, "bot-resource-worker"),
        startMovementLoop: () => startMovementLoop("bot-resource-worker")
      }));
    }
    if (options.spawnBot !== false) spawnBaseBot({ baseId, headquartersGroupId: baseId });
    return manager;
  }

    function spawnBaseBot({ baseId }) {
    if (basesWithSpawnedBots.has(baseId)) return null;
    const manager = baseBotSystem.getManager(baseId);
    if (!manager) return null;
    const terminalPosition = getTerminalReportPosition(baseId);
    if (!terminalPosition) {
      console.warn("[Headquarters] Cannot register a bot: terminal report point is unavailable:", { baseId });
      return null;
    }

    // Spawn and terminal communication are separate world positions:
    // allocate a free headquarters spawn tile, while keeping the terminal
    // exclusively as the bot's return/report destination.
    const reservation = spawnService.reserveAvailableSpawnPoint("headquarters", baseId);
    if (!reservation) {
      console.warn("[Headquarters] No free spawn tile is available for bot:", { baseId });
      return null;
    }

    headquartersReturnPoints.set(baseId, { ...terminalPosition });
    try {
      const bot = manager.createBot({
        x: (reservation.point.x + 0.5) * TILE_SIZE,
        y: (reservation.point.y + 0.5) * TILE_SIZE
      });
      if (!bot) return null;
      basesWithSpawnedBots.add(baseId);
      return bot;
    } finally {
      spawnService.releaseSpawnPoint(reservation.token);
    }
  }
  function handleBuildingPlaced(event) {
    const detail = event.detail || {};
    if (detail.buildingId !== "headquarters" || !detail.group) return;
    registerHeadquarters(detail.group);
  }
  window.addEventListener("knowcraft:building-placed", handleBuildingPlaced);
  function handleBuildingRemoved(event) {
    const groupId = String(event.detail?.groupId || "").trim();
    if (!groupId || !baseRegistry.get(groupId)) return;
    baseBotSystem.unregister(groupId);
    headquartersDispatchers.get(groupId)?.destroy();
    baseCoordinationCenters.get(groupId)?.terminal?.destroy?.();
    headquartersDispatchers.delete(groupId);
    botResourceWorkers.delete(groupId);
    headquartersReturnPoints.delete(groupId);
    baseCoordinationCenters.delete(groupId);
    for (const key of [...sourceConnections.keys()]) {
      if (key.startsWith(groupId + ":")) sourceConnections.delete(key);
    }
    for (const key of [...executorConnections.keys()]) {
      if (key.startsWith(groupId + ":")) executorConnections.delete(key);
    }
    baseRegistry.unregister(groupId);
    basesWithSpawnedBots.delete(groupId);
  }
  window.addEventListener("knowcraft:building-removed", handleBuildingRemoved);

  function handleBotsChanged(event) {
    const detail = event.detail || {};
    const center = getBaseCoordinationCenter(detail.baseId);
    if (!center || !detail.sourceId) return;
    if (detail.type === "state" && detail.taskId &&
        ["returning_to_headquarters", "returning_to_terminal", "return_failed", "reporting"].includes(detail.taskPhase)) {
      headquartersDispatchers.get(detail.baseId)?.handle({
        baseId: detail.baseId,
        type: "bot-task-phase",
        botId: detail.sourceId,
        taskId: detail.taskId,
        phase: detail.taskPhase,
        details: detail.taskPhaseDetails || {}
      });
    } else if (detail.type === "created" && detail.bot) {
      const source = connectBaseInformationSource(detail.baseId, {
        id: detail.sourceId,
        type: "bot",
        name: detail.bot.name
      });
      // Bot registration is local; observations require a timed radio transmission.
      const key = detail.baseId + ":" + detail.sourceId;
      if (!executorConnections.has(key)) {
        const manager = baseBotSystem.getManager(detail.baseId);
        const disconnect = center.registerExecutor({
          id: detail.sourceId,
          execute: task => {
            if (!manager) throw new Error("Bot manager is no longer available");
            return manager.executeTask(detail.sourceId, task, async acceptedTask => {
              if (acceptedTask.action === "scout_area" || acceptedTask.action === "gather_resource") {
                const worker = botResourceWorkers.get(detail.baseId);
                if (!worker) throw new Error("Headquarters bot behavior executor is unavailable");
                return worker.execute(acceptedTask);
              }
              if (acceptedTask.action !== "move_to") {
                throw new Error("Unsupported bot command: " + acceptedTask.action);
              }
              const x = acceptedTask.payload?.x;
              const y = acceptedTask.payload?.y;
              if (!Number.isInteger(x) || !Number.isInteger(y)) {
                throw new TypeError("Bot move_to command requires integer tile coordinates");
              }
              const movement = await manager.moveTo(detail.sourceId, x, y, {
                baseId: detail.baseId, route: acceptedTask.payload?.route || null
              });
              if (movement?.blocked) {
                const error = new Error("Assigned route was blocked; bot returned to headquarters and queued a report");
                error.code = "ROUTE_BLOCKED";
                throw error;
              }
              return { accepted: true, action: "move_to", target: { x, y }, movement };
            });
          }
        });
        executorConnections.set(key, disconnect);
        // A newly spawned bot has no assignment yet: its default idle behavior
        // is to travel to the Terminal and wait for instructions there.
        const worker = botResourceWorkers.get(detail.baseId);
        if (worker?.returnIdleBotToTerminal) {
          worker.returnIdleBotToTerminal(detail.sourceId).catch(error => {
            console.warn("[Headquarters] Idle bot could not return to the Terminal:", {
              baseId: detail.baseId, botId: detail.sourceId, error
            });
          });
        }
      }
    } else if (detail.type === "removed") {
      disconnectBaseInformationSource(detail.baseId, detail.sourceId);
    }
  }
  window.addEventListener("knowcraft:bots-changed", handleBotsChanged);

  window.KnowcraftBaseCoordination = Object.freeze({
    get: baseId => {
      const center = getBaseCoordinationCenter(baseId);
      if (!center) return null;
      return Object.freeze({
        baseId: center.baseId,
        connectSource: config => connectBaseInformationSource(baseId, config),
        disconnectSource: sourceId => disconnectBaseInformationSource(baseId, sourceId),
        registerExecutor: center.registerExecutor,
        assignTask: config => center.terminal.assignTask(config),
        getOverview: center.getOverview,
        getReports: center.getReports,
        sendBotReport: botId => {
          const manager = baseBotSystem.getManager(baseId);
          if (!manager) throw new Error("No bot manager is registered for base: " + baseId);
          return manager.sendReport(botId);
        },
        getCommunicationStatus: center.getCommunicationStatus,
        getTask: center.getTask
      });
    },
    listBaseIds: () => [...baseCoordinationCenters.keys()]
  });

  // Keep manager and registry mutation APIs private to the world runtime.
  // Public consumers receive snapshots and operations scoped to bases controlled
  // by Комплекс; player-specific permissions will be supplied by a later access
  // control layer rather than inferred from a shared "player" identity.
  const canComplexControlBase = baseId => baseRegistry.canControl(baseId, "complex");
  const getControlledSystem = baseId =>
    canComplexControlBase(baseId) ? baseBotSystem.getSystem(baseId) : null;
  const listControlledSystems = () =>
    baseBotSystem.listSystems().filter(system => canComplexControlBase(system.base.id));
  const listControlledBots = () => baseBotSystem.getBots({ controlledOnly: true });

  function createBotForBase(baseId, config = {}) {
    if (!canComplexControlBase(baseId)) return null;
    const manager = baseBotSystem.getManager(baseId);
    return manager ? manager.createBot(config) : null;
  }

  function getControlledBot(actorId) {
    const found = baseBotSystem.findBot(actorId);
    return found && canComplexControlBase(found.baseId) ? found.bot : null;
  }

  function moveControlledBot(actorId, x, y, context = {}) {
    const found = baseBotSystem.findBot(actorId);
    if (!found || !canComplexControlBase(found.baseId)) return false;
    return baseBotSystem.moveTo(actorId, x, y, context);
  }

  function removeControlledBot(actorId) {
    const found = baseBotSystem.findBot(actorId);
    if (!found || !canComplexControlBase(found.baseId)) return false;
    return found.manager.removeBot(actorId);
  }

  window.KnowcraftBaseRegistry = Object.freeze({
    get: baseId => canComplexControlBase(baseId) ? baseRegistry.get(baseId) : null,
    list: () => baseRegistry.list().filter(base => canComplexControlBase(base.id)),
    canControl: baseId => canComplexControlBase(baseId)
  });

  window.KnowcraftHeadquartersMap = Object.freeze({
    getStatus(baseId) {
      const id = String(baseId || "").trim();
      const dispatcher = headquartersDispatchers.get(id);
      if (!dispatcher) return null;
      const headquarters = buildingSystem?.list?.().find(item =>
        item.groupId === id && item.id === "headquarters");
      return {
        ...dispatcher.getStatus(),
        headquarters: headquarters ? {
          x: headquarters.centerPoint?.x ?? null,
          y: headquarters.centerPoint?.y ?? null,
          centerPoint: headquarters.centerPoint ? { ...headquarters.centerPoint } : null
        } : null
      };
    },
    getMapStatus(baseId) {
      const id = String(baseId || "").trim();
      const dispatcher = headquartersDispatchers.get(id);
      if (!dispatcher) return null;
      const headquarters = buildingSystem?.list?.().find(item =>
        item.groupId === id && item.id === "headquarters");
      return {
        scannedAreas: dispatcher.getMapStatus(),
        headquarters: headquarters?.centerPoint
          ? { centerPoint: { ...headquarters.centerPoint } }
          : null
      };
    }
  });
  window.KnowcraftBaseBotSystem = Object.freeze({
    getSystem: getControlledSystem,
    listSystems: listControlledSystems,
    getBots: listControlledBots,
    moveTo: moveControlledBot
  });
  window.KnowcraftBots = Object.freeze({
    get: getControlledSystem,
    list: listControlledSystems,
    createBot: config => createBotForBase("starting_base", config),
    createBotForBase,
    moveTo: moveControlledBot,
    removeBot: removeControlledBot,
    getBot: getControlledBot,
    listBots: listControlledBots
  });
  window.KnowcraftTileWorld.Bots = window.KnowcraftBots;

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
  function handlePlayerSpriteChange(event) {
    const spritePath = event.detail?.sprite;
    const allowedSprites = new Set([
      DEFAULT_PLAYER_SPRITE,
      "/static/worlds/2d/characters/explorer.svg",
      "/static/worlds/2d/characters/square-robot.svg"
    ]);
    if (allowedSprites.has(spritePath)) setPlayerSprite(spritePath, TILE_SIZE);
  }
  window.addEventListener("knowcraft:player-sprite-change", handlePlayerSpriteChange);

  const pressedKeys = new Set();
  let modalPaused = false;
  const worldHudApi = window.KnowcraftTileWorld?.WorldHud;
  if (!worldHudApi) throw new Error("World HUD module must load before the game renderer");
  const worldHudRenderer = worldHudApi.create();
  const profilerUiApi = window.KnowcraftTileWorld?.WorldProfilerUI;
  if (!profilerUiApi) throw new Error("World profiler UI module must load before the game renderer");
  const profilerUi = profilerUiApi.create({
    hud: worldHudRenderer,
    getPlayer: () => player,
    tileSize: TILE_SIZE,
    renderUI: () => renderActiveUI(),
    resizeUI: () => resizeUI()
  });
  profilerUi.bindCanvas(uiCanvas);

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
  const MINING_INTERVAL = window.KnowcraftTileWorld?.WorldSkills?.getOperationDurationSeconds("mining_interval");
  const MINING_TRANSITION_DURATION = window.KnowcraftTileWorld?.WorldSkills?.getOperationDurationSeconds("mining_preparation");
  if (!Number.isFinite(MINING_INTERVAL) || MINING_INTERVAL <= 0 ||
      !Number.isFinite(MINING_TRANSITION_DURATION) || MINING_TRANSITION_DURATION <= 0) {
    throw new Error("Shared mining skill timings must load before the game renderer");
  }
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
  const SCAN_DURATION = window.KnowcraftTileWorld?.WorldSkills?.getOperationDurationSeconds("scan_cell");
  if (!Number.isFinite(SCAN_DURATION) || SCAN_DURATION <= 0) throw new Error("World scan skill timing must load before the game renderer");
  const scanState = { held: false, clock: 0, progress: 0, target: null, inspectedEntity: null };
  const territoryScanState = { active: false, progress: 0, lastResult: null, error: null, controller: null };

  function isActive() {
    if (IS_STANDALONE_GAME) return true;
    try { return localStorage.getItem(STORAGE_KEY) !== "island-3d"; }
    catch (_) { return true; }
  }

  let buildingSystem = null;
  let groundVariationProvider = null;
  const tileResolverApi = window.KnowcraftTileWorld?.WorldTileResolver;
  if (!tileResolverApi) throw new Error("World tile resolver module must load before the game renderer");
  const tileResolver = tileResolverApi.create({
    distribution: window.KnowcraftTileWorld?.TileDistribution,
    getBuildingSystem: () => buildingSystem,
    getGroundVariationProvider: () => groundVariationProvider,
    buildingClearanceRadius: 3
  });
  const {
    isBuildingClearance,
    groundVariantAt,
    crystalIdFor,
    isCrystalBaseCell,
    tileIdFor
  } = tileResolver;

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
    state: scanState, player, worldSessionId: WORLD_SESSION_ID, getTileWorld: () => tileWorld,
    canScan: () => miningState.mode === "off" && pressedKeys.size === 0 && !settling && !collisionReturn,
    tileSize: TILE_SIZE, tileIdFor, durabilityState,
    scanLifetime: SCAN_LIFETIME,
    scanRipples, startMovementLoop: () => startMovementLoop(), resize: () => resize()
  });

  const worldEffectsRuntimeApi = window.KnowcraftTileWorld?.WorldEffectsRuntime;
  if (!worldEffectsRuntimeApi) {
    throw new Error("World effects runtime module must load before the game renderer");
  }
  const worldEffectsRuntime = worldEffectsRuntimeApi.create({
    trailParticles,
    scanRipples,
    miningEffects,
    trailLifetime: TRAIL_LIFETIME,
    spawnEffectLifetime: SPAWN_EFFECT_LIFETIME,
    scanLifetime: SCAN_LIFETIME,
    miningEffectLifetime: MINING_EFFECT_LIFETIME,
    getSpawnEffect: () => spawnEffect,
    setSpawnEffect: value => { spawnEffect = value; },
    updateScan: delta => scanController.update(delta)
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
  const miningServiceApi = window.KnowcraftTileWorld?.WorldMiningService;
  if (!miningServiceApi) throw new Error("World mining service module must load before the game renderer");
  const miningService = miningServiceApi.create({
    miningAction,
    getPlayer: () => player,
    getTileWorld: () => tileWorld,
    tileIdFor,
    durabilityState,
    effects: miningEffects,
    worldSessionId: WORLD_SESSION_ID,
    onObstacleChanged: () => { obstacleSceneRevision += 1; },
    invalidateGroundChunk,
    getDamagePerHit: actor => actor === player
      ? (robotAttributes.get("power") ?? 1)
      : (Number(actor?.attributes?.power) || 1),
    getTraceContext: () => miningTraceContext,
    getAgentMiner: () => agentMiner,
    recordActionTrace: event => window.KnowcraftGameActionTrace?.record(event),
    setPower: value => robotAttributes.set("power", value)
  });
  const startMining = miningService.startMining;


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

  const spawnServiceApi = window.KnowcraftTileWorld?.WorldSpawnService;
  if (!spawnServiceApi) throw new Error("World spawn service module must load before the game renderer");
  const spawnService = spawnServiceApi.create({
    getBuildingSystem: () => buildingSystem,
    getTileWorld: () => tileWorld,
    characterRegistry,
    tileSize: TILE_SIZE
  });

  // Shared lookup for players, bots and future character types. Register a
  // character immediately after allocation so the next lookup sees occupancy.
  window.KnowcraftSpawnService = Object.freeze({
    findAvailableSpawnPoint: spawnService.findAvailableSpawnPoint,
    reserveAvailableSpawnPoint: spawnService.reserveAvailableSpawnPoint,
    reserveSpecificSpawnPoint: spawnService.reserveSpecificSpawnPoint,
    releaseSpawnPoint: spawnService.releaseSpawnPoint
  });

  const worldBootstrapApi = window.KnowcraftTileWorld?.WorldBootstrap;
  if (!worldBootstrapApi) throw new Error("World bootstrap module must load before the game renderer");
  const worldBootstrap = worldBootstrapApi.create({
    tileSize: TILE_SIZE,
    groundColor: GROUND_COLOR,
    groundTextureSources: GROUND_TEXTURE_SOURCES,
    defaultPlayerSprite: DEFAULT_PLAYER_SPRITE,
    getLoadingTiming: () => window.KnowcraftWorldLoadingTiming,
    getWorldSnapshot: ({ signal } = {}) => {
      const client = window.KnowcraftGatewayClient;
      if (!client?.waitForWorldSnapshot) {
        throw new Error("Аутентифицированное соединение с Gateway не готово; снимок мира недоступен.");
      }
      return client.waitForWorldSnapshot({ signal });
    },
    reportProgress: reportWorldLoading,
    setBuildingSystem: value => {
      buildingSystem = value;
      if (!value) {
        window.KnowcraftBuildings = null;
        return;
      }
      window.KnowcraftBuildings = Object.freeze({
        placeGroup: async (placement, definition = null) => {
          if (!buildingSystem?.placeGroup) throw new Error("Building placement is not ready");
          const group = await buildingSystem.placeGroup(placement, definition);
          const hasHeadquarters = group.members.some(member => member.buildingId === "headquarters");
          window.dispatchEvent(new CustomEvent("knowcraft:building-placed", {
            detail: { buildingId: hasHeadquarters ? "headquarters" : group.anchor, group }
          }));
          return group;
        },
        removeGroup: groupId => {
          if (!buildingSystem?.removeGroup) throw new Error("Building removal is not ready");
          const group = buildingSystem.removeGroup(groupId);
          if (group) {
            window.dispatchEvent(new CustomEvent("knowcraft:building-removed", {
              detail: { groupId: group.id, group }
            }));
          }
          return group;
        },
        getGroup: groupId => buildingSystem?.getGroup(groupId) || null,
        listGroups: () => buildingSystem?.listGroups() || []
      });
    },
    setGroundVariationProvider: value => { groundVariationProvider = value; },
    setTileWorld: value => { tileWorld = value; },
    getTileWorld: () => tileWorld,
    getPlayer: () => player,
    setPlayerSprite,
    getPlayerSpriteImage: () => explorerImage,
    getTileIdAt: tileIdFor,
    findAvailableSpawnPoint: spawnService.findAvailableSpawnPoint,
    reserveAvailableSpawnPoint: spawnService.reserveAvailableSpawnPoint,
    reserveSpecificSpawnPoint: spawnService.reserveSpecificSpawnPoint,
    releaseSpawnPoint: spawnService.releaseSpawnPoint,
    onHeadquartersDiscovered: registerHeadquarters,
    resetPlayerFacing: () => {
      player.facingAngle = 0;
      savedFacingAngle = 0;
      lastMoveDx = 0;
      lastMoveDy = 1;
      try {
        localStorage.setItem(DIRECTION_STORAGE_KEY, "0");
      } catch (_) { /* Storage may be unavailable. */ }
    },
    triggerSpawnEffect,
    onBuildingsReady: () => resize()
  });

  async function initializeTileWorldPresentation() {
    await worldBootstrap.initialize();
    syncServerActorCharacters();
    // Re-apply the committed actor after bootstrap; local presentation setup
    // must never replace the server's selected spawn coordinate.
    applyServerActor(window.KnowcraftGatewayClient?.getPlayerActor?.());
  }

  async function initializeTileWorld() {
    await clientWorldRuntime.initialize();
  }

  function drawUI(width, height) {
    const playerTileX = Math.floor(player.x / TILE_SIZE);
    const playerTileY = Math.floor(player.y / TILE_SIZE);
    const interactionPrompt = buildingSystem?.getInteractionAt(playerTileX, playerTileY) || null;
    const profilerInteraction = profilerUi.getInteractionState();
    worldHudRenderer.render(uiContext, width, height, {
      ...performanceMonitor.getSnapshot(),
      interactionPrompt,
      lastObstacleRenderStats,
      player,
      tileSize: TILE_SIZE,
      territoryScanActive: territoryScanState.active,
      territoryScanProgress: territoryScanState.progress,
      miningMode: miningState.mode,
      miningTransitionEndsAt: miningState.transitionEndsAt,
      miningTransitionDuration: miningState.transitionDuration,
      miningInterval: MINING_INTERVAL,
      nextMiningAt: miningState.nextMiningAt,
      profilerEnabled: Boolean(window.KnowcraftWorldProfiler?.enabled),
      profilerCopyHovered: profilerInteraction.hovered,
      profilerCopyPressed: profilerInteraction.pressed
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
    // A blocking modal pauses player/world interaction, but must not freeze
    // bots already moving under a headquarters assignment. Their movement
    // controllers and frame waiters share this simulation clock.
    isPaused: () => modalPaused && !baseBotSystem.hasMovingMovement(),
    isActive,
    hasWork: () => serverMovementTargets.length > 0 || pressedKeys.size > 0 || settling || collisionReturn || scanState.held ||
      territoryScanState.active || miningState.mode !== "off" || trailParticles.length > 0 || scanRipples.length > 0 ||
      miningEffects.length > 0 || Boolean(spawnEffect) || baseBotSystem.hasMovingMovement() ||
      Boolean(buildingSystem.hasAnimation?.()),
    // Static world animation is refreshed at its own cadence instead of
    // forcing the expensive full scene renderer to run at display refresh rate.
    getFrameIntervalMs: () => {
      const hasDynamicWork = serverMovementTargets.length > 0 || pressedKeys.size > 0 || settling || collisionReturn || scanState.held ||
        territoryScanState.active || miningState.mode !== "off" || trailParticles.length > 0 || scanRipples.length > 0 ||
        miningEffects.length > 0 || Boolean(spawnEffect) || baseBotSystem.hasMovingMovement();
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

  const clientRuntimeApi = window.KnowcraftGameRuntime?.ClientWorldRuntime;
  if (!clientRuntimeApi) throw new Error("ClientWorldRuntime must load before the game renderer");
  const clientWorldRuntime = clientRuntimeApi.create({
    sessionId: WORLD_SESSION_ID,
    initialMode: window.KnowcraftGameRuntime.Shared.MODES.SUSPENDED,
    driver: worldLoop
  });
  clientWorldRuntime.registerLifecycle({
    id: "published-world-bootstrap",
    initialize: initializeTileWorldPresentation,
    cancel: () => worldBootstrap.destroy(),
    destroy: () => worldBootstrap.destroy()
  });
  window.KnowcraftClientWorldRuntime = clientWorldRuntime;
  clientWorldRuntime.registerDisposer("render-cache-resources", () => {
    groundChunkCache.destroy();
    tileWorld?.renderer?.destroy?.();
  });
  clientWorldRuntime.registerDisposer("render-surface-manager", () => renderSurfaceManager.destroy());
  clientWorldRuntime.registerDisposer("base-bot-system", () => baseBotSystem.destroy());


  function stopMovementLoop() {
    clientWorldRuntime.setMode(window.KnowcraftGameRuntime.Shared.MODES.SUSPENDED, "viewport-inactive");
  }

  function startMovementLoop(reason = "unspecified") {
    clientWorldRuntime.start(reason);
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
    isServerAuthoritative: () => Boolean(player.actorId),
    onMovementLoop: reason => startMovementLoop(reason),
    onResize: () => resize(),
    emitTrail: (dx, dy) => emitTrail(dx, dy)
  });
  if (!playerController) throw new Error("Player controller module must load before the game renderer");

  function advanceServerMovement(delta) {
    if (!player.actorId || !serverMovementTargets.length) return false;
    const target = serverMovementTargets[0];
    const dx = target.x - player.x;
    const dy = target.y - player.y;
    const distance = Math.hypot(dx, dy);
    const speedValue = Number(robotAttributes.get("movement_speed"));
    const speed = Number.isFinite(speedValue) && speedValue > 0 ? speedValue : 150;
    const step = Math.max(0, speed * Math.min(Number(delta) || 0, 0.05));
    if (distance <= step + 0.5) {
      player.x = target.x;
      player.y = target.y;
      serverMovementTargets.shift();
    } else if (distance > 0.001) {
      player.x += dx / distance * step;
      player.y += dy / distance * step;
    }
    if (distance > 0.001) {
      movementPhase += Math.min(Number(delta) || 0, 0.05) * 11;
      return true;
    }
    return false;
  }

  const movementIntentApi = window.KnowcraftTileWorld?.WorldMovementIntent;
  if (!movementIntentApi) throw new Error("World movement intent module must load before the game renderer");
  const movementIntent = movementIntentApi.create({
    state: playerControllerState,
    isScanHeld: () => scanState.held
  });

  let agentMovementTarget = null;
  const playerActionCoordinatorApi = window.KnowcraftTileWorld?.WorldPlayerActionCoordinator;
  if (!playerActionCoordinatorApi) {
    throw new Error("World player action coordinator module must load before the game renderer");
  }
  const playerActionCoordinator = playerActionCoordinatorApi.create({
    state: {
      pressedKeys,
      get collisionReturn() { return collisionReturn; },
      set collisionReturn(value) { collisionReturn = value; },
      get collisionBlockedDirection() { return collisionBlockedDirection; },
      set collisionBlockedDirection(value) { collisionBlockedDirection = value; },
      get settling() { return settling; },
      set settling(value) { settling = value; },
      get miningMode() { return miningState.mode; }
    },
    playerController,
    miningController,
    scanController,
    startMovementLoop: () => startMovementLoop(),
    resize: () => resize()
  });
  clientWorldRuntime.registerDisposer("player-action-coordinator", () => playerActionCoordinator.destroy());

  function updateWorldFrame(delta, effectDelta) {
    performanceMonitor.recordWorldFrame();
    const profiler = window.KnowcraftWorldProfiler;
    if (profiler?.enabled) profiler.measure("simulation.mining-controller", () => miningController.update(Date.now()));
    else miningController.update(Date.now());
    const frameMovement = movementIntent.resolve();

    const expiredEffects = profiler?.enabled
      ? profiler.measure("simulation.world-effects-update", () => worldEffectsRuntime.update(delta, effectDelta))
      : worldEffectsRuntime.update(delta, effectDelta);
    const movement = profiler?.enabled
      ? profiler.measure("simulation.player-movement", () => playerController.advance({
          ...frameMovement, delta
        }))
      : playerController.advance({ ...frameMovement, delta });
    const serverPresentationMoved = advanceServerMovement(delta);
    const botMovementStartedAt = performance.now();
    const botsMoved = baseBotSystem.updateMovement(delta);
    if (profiler?.enabled) {
      profiler.record("simulation.bot-movement-update", performance.now() - botMovementStartedAt, {
        botsMoved: Boolean(botsMoved)
      });
      const botStatus = baseBotSystem.getBots?.({ controlledOnly: true }) || [];
      profiler.gauge("simulation.controlled-bots", botStatus.length);
    }
    if (profiler?.enabled) {
      profiler.measure("simulation.pending-after-movement", () => playerActionCoordinator.runPendingAfterMovement());
    } else playerActionCoordinator.runPendingAfterMovement();
    if (document.hidden) {
      // Keep simulation and agent actions alive in background, but do not
      // repaint canvases or schedule UI animation frames for an unseen world.
      return;
    }
    const redrawWorld = reason => {
      if (profiler?.enabled) {
        profiler.measure("simulation.world-redraw", resize, {
          reason,
          botsMoved: Boolean(botsMoved),
          playerMoved: Boolean(movement.moved || movement.facingChanged || serverPresentationMoved)
        });
      } else resize();
    };
    if (movement.moved || movement.facingChanged || serverPresentationMoved || botsMoved) {
      redrawWorld("actor-movement");
    } else if (trailParticles.length || scanRipples.length || miningEffects.length || spawnEffect || expiredEffects) {
      // World effects still require a world redraw; the mining indicator does not.
      redrawWorld("world-effects");
    } else if (miningState.mode !== "off") {
      // Progress-only UI frames update the transparent overlay without repainting the world.
      resizeUI();
    } else if (buildingSystem.hasAnimation?.()) {
      // Idle animated buildings still need an explicit world redraw at the
      // throttled world-loop cadence; keeping the loop alive alone is not enough.
      redrawWorld("building-animation");
    }
  }

  const territoryWorldMapApi = window.KnowcraftTileWorld?.AgentWorldMap;
  const territoryScanApi = window.KnowcraftTileWorld?.WorldTerritoryScan;
  if (!territoryWorldMapApi || !territoryScanApi) {
    throw new Error("Territory scan dependencies must load before the game renderer");
  }
  const territoryWorldMap = territoryWorldMapApi.create({
    getTileWorld: () => tileWorld,
    getTileId: tileIdFor,
    radius: 16
  });
  const territoryScanner = territoryScanApi.create({
    subscribeFrame: listener => worldLoop.subscribeFrame(listener, "territory-scan"),
    startMovementLoop: () => startMovementLoop("territory-scan")
  });

  async function scanPlayerTerritory(interruption) {
    if (territoryScanState.active || miningState.mode !== "off" || pressedKeys.size > 0 ||
        scanState.held || settling || collisionReturn || !tileWorld?.map) return false;
    const controller = new AbortController();
    territoryScanState.controller = controller;
    territoryScanState.active = true;
    territoryScanState.progress = 0;
    territoryScanState.error = null;
    pressedKeys.clear();
    settling = false;
    collisionReturn = null;
    collisionBlockedDirection = null;
    try {
      if (interruption && typeof interruption.then === "function") await interruption;
      if (controller.signal.aborted) return false;
      if (miningState.mode !== "off" || scanState.held || pressedKeys.size > 0 || settling || collisionReturn) {
        throw new Error("Player is not stationary and available for territory scanning");
      }
      const scanCell = {
        x: Math.floor(player.x / TILE_SIZE),
        y: Math.floor(player.y / TILE_SIZE)
      };
      const result = await territoryScanner.scan({
        actor: player,
        signal: controller.signal,
        scanCell,
        radius: 16,
        behaviorId: "player_territory_reconnaissance",
        sectorId: "player:" + scanCell.x + "," + scanCell.y,
        getObservation: () => ({
          ready: Boolean(tileWorld?.map),
          actor: {
            tileX: Math.floor(player.x / TILE_SIZE),
            tileY: Math.floor(player.y / TILE_SIZE)
          },
          worldMap: territoryWorldMap.getSnapshot(
            Math.floor(player.x / TILE_SIZE),
            Math.floor(player.y / TILE_SIZE)
          )
        }),
        onProgress: progress => {
          territoryScanState.progress = progress;
          resizeUI();
        }
      });
      territoryScanState.lastResult = result.scanResult;
      return true;
    } catch (error) {
      if (error?.name !== "AbortError") {
        territoryScanState.error = String(error?.message || error);
        console.warn("[2D world] Player territory scan failed:", error);
      }
      return false;
    } finally {
      territoryScanState.active = false;
      territoryScanState.progress = 0;
      territoryScanState.controller = null;
      resize();
    }
  }

  const worldInput = window.KnowcraftTileWorld?.WorldInput?.create({
    playerController,
    worldSessionId: WORLD_SESSION_ID,
    isEnabled: () => zoomed && isActive(),
    isZoomed: () => zoomed,
    isTypingTarget,
    onTypingStart: () => {
      pressedKeys.clear();
      settling = false;
      collisionReturn = null;
      collisionBlockedDirection = null;
      if (miningState.mode === "off" && !baseBotSystem.hasMovingMovement()) stopMovementLoop();
      else startMovementLoop("modal-pause-bot-movement");
    },
    getMiningMode: () => miningState.mode,
    toggleMiningMode: () => playerActionCoordinator.requestMiningToggle(),
    onScanStart: () => playerActionCoordinator.requestScanStart(),
    onScanEnd: () => playerActionCoordinator.requestScanEnd(),
    onTerritoryScanStart: interruption => { void scanPlayerTerritory(interruption); },
    onTerritoryScanEnd: () => territoryScanState.controller?.abort(),
    isTerritoryScanning: () => territoryScanState.active,
    getInteraction: () => {
      const tileX = Math.floor(player.x / TILE_SIZE);
      const tileY = Math.floor(player.y / TILE_SIZE);
      return buildingSystem?.getInteractionAt(tileX, tileY) || null;
    },
    onInteract: interaction => {
      window.dispatchEvent(new CustomEvent("knowcraft:building-interact", { detail: interaction }));
    },
    onPlayerInput: detail => worldAgent.interruptForPlayerInput(detail),
    onMovementIntent: key => {
      if (!player.actorId) return;
      const direction = ({ w: "north", s: "south", a: "west", d: "east" })[key];
      if (!direction) return;
      const now = performance.now();
      if (now - lastMovementCommandAt < 220) return;
      const commandId = globalThis.crypto?.randomUUID?.();
      if (!commandId) {
        console.error("[Knowcraft Gateway] Secure command UUID generation is unavailable.");
        return;
      }
      lastMovementCommandAt = now;
      window.KnowcraftGatewayClient?.sendCommand?.({
        commandId,
        payload: { type: "player.move", direction }
      }).catch(error => {
        console.warn("[Knowcraft Gateway] Player movement command was not sent:", error?.message || error);
      });
    },
    onReset: detail => {
      pressedKeys.clear();
      playerActionCoordinator.cancelPendingActions();
      settling = false;
      collisionReturn = null;
      if (!detail?.preserveMining) miningController.stopImmediately();
      scanController.reset({ reason: detail?.reason || "input-reset" });
      if (miningState.mode !== "off") startMovementLoop();
      else stopMovementLoop();
    }
  });
  if (!worldInput) throw new Error("World input module must load before the game renderer");
  clientWorldRuntime.registerDisposer("world-input", () => worldInput.destroy());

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
    executeMoveTo: (args, context) => player.actorId
      ? Promise.reject(new Error("Autonomous player movement awaits authoritative task commands."))
      : agentMovement.moveTo(args, context),
    executeMine: (args, context) => agentMiner.mineNearest(args, context),
    resolveBotBaseId: actorId => baseBotSystem.getBotBaseId(actorId),
    executeBotMove: (actorId, destination, context) =>
      baseBotSystem.moveTo(actorId, destination.x, destination.y, context),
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

  clientWorldRuntime.registerDisposer("world-agent-bridge", () => worldAgent.destroy());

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

  const resourceQueryApi = window.KnowcraftTileWorld?.WorldResourceQuery;
  if (!resourceQueryApi) throw new Error("World resource query module must load before the game renderer");
  const resourceQuery = resourceQueryApi.create({
    getTileWorld: () => tileWorld,
    getPlayer: () => player,
    getVisibleCanvas: () => zoomed && zoomCanvas ? zoomCanvas : canvas,
    tileSize: TILE_SIZE,
    tileIdFor
  });

  const agentMovementApi = window.KnowcraftTileWorld?.AgentMovement;
  if (!agentMovementApi) throw new Error("Agent movement must load before the game renderer");
  const agentMovement = agentMovementApi.create({
    getState: () => worldAgent.getState(),
    getVisibleResources: () => resourceQuery.getVisibleResourcesSnapshot(),
    getControlRevision: () => worldAgent.getControlRevision(),
    getActor: () => player,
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
    startMovementLoop: () => startMovementLoop("agent-movement"),
    subscribeFrame: listener => worldLoop.subscribeFrame(listener, "agent-movement"),
    setMovementTarget: (x, y) => {
      agentMovementTarget = x == null || y == null ? null : { x: Number(x), y: Number(y) };
    },
    isWalkable: (x, y) => Boolean(tileWorld.navigation?.isTileWalkable(x, y))
  });

  const botMovementControllerApi = window.KnowcraftTileWorld?.BotMovementController;
  if (!botMovementControllerApi) throw new Error("Bot movement controller must load before the game renderer");
  baseBotSystem.setMovementFactory(({ actor }) => botMovementControllerApi.create({
    actor,
    getTileWorld: () => tileWorld,
    tileSize: TILE_SIZE,
    getMoveSpeed: () => Number(actor?.attributes?.movement_speed) || robotAttributes.get("movement_speed"),
    findPath: (map, start, goal) => agentPathfinder.findPath(map, start, goal),
    subscribeFrame: listener => worldLoop.subscribeFrame(listener, "bot-movement"),
    startMovementLoop: () => startMovementLoop("bot-movement"),
    getTileId: tileIdFor,
    mapRadius: 16
  }));

  const agentMiningApi = window.KnowcraftTileWorld?.AgentMining;
  if (!agentMiningApi) throw new Error("Agent mining must load before the game renderer");
  agentMiner = agentMiningApi.create({
    getState: () => worldAgent.getState(),
    getControlRevision: () => worldAgent.getControlRevision(),
    findNearestResource: (map, start, types) =>
      agentTargetFinder.findNearestResource(map, start, { types }),
    moveTo: (args, context) => player.actorId
      ? Promise.reject(new Error("Autonomous player movement awaits authoritative task commands."))
      : agentMovement.moveTo(args, context),
    getPlayer: () => player,
    getTileIdAt: (x, y) => resourceQuery.getTileIdAt(x, y),
    getResourceAtAnchor: target => resourceQuery.getResourceAtAnchor(target),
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

  // Public, deliberately narrow API for the assistant and future task planner.
  window.KnowcraftGameAgent = Object.freeze({
    getState: () => worldAgent.getState(),
    getControlRevision: () => worldAgent.getControlRevision(),
    getBots: () => baseBotSystem.getBots({ controlledOnly: true }),
    getBaseSystems: listControlledSystems,
    assignBotMove: (actorId, x, y, route) => worldAgent.submitTask("assign_bot_move", {
      actorId, x, y, ...(route != null ? { route } : {})
    }),
    submitTask: (action, args = {}) => worldAgent.submitTask(action, args),
    saveLocation: (name, route) => worldAgent.saveLocation(name, route),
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
      clientWorldRuntime.resetClock();
      clientWorldRuntime.start("modal-resume");
      performanceMonitor.start();
    }
  }

  if (window.AppModalManager) {
    const unsubscribeModalState = window.AppModalManager.subscribe(syncModalPause);
    clientWorldRuntime.registerDisposer("modal-state-subscription", unsubscribeModalState);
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
      scanController.reset({ clearInspected: true, reason: "viewport-close" });
      stopMovementLoop();
    }
  });
  if (!viewportLifecycle) throw new Error("World viewport lifecycle module must load before the game renderer");
  clientWorldRuntime.registerDisposer("world-viewport-lifecycle", () => viewportLifecycle.destroy());
  clientWorldRuntime.registerDisposer("world-performance-monitor", () => performanceMonitor.stop());
  clientWorldRuntime.registerDisposer("world-actions", () => {
    territoryScanState.controller?.abort();
    miningController.stopImmediately();
    scanController.reset({ clearInspected: true, reason: "runtime-destroy" });
  });

  window.DevRoadmapTopDownWorld = window.DevRoadmapTopDownWorld || {};
  window.DevRoadmapTopDownWorld.setProgrammerHost = viewportLifecycle.setProgrammerHost;
  window.DevRoadmapTopDownWorld.createViewport = createViewport;
  window.DevRoadmapTopDownWorld.renderTo = renderTo;

  function handleCurrentWorldChange(event) {
    const { active, zoomed: expanded } = viewportLifecycle.handleWorldChange(event);
    if (active) {
      if (!expanded) requestAnimationFrame(resize);
      performanceMonitor.start();
      viewportLifecycle.restoreExpandedView();
    } else performanceMonitor.stop();
  }
  window.addEventListener("knowcraft:current-world-change", handleCurrentWorldChange);
  clientWorldRuntime.registerDisposer("current-world-change-listener", () =>
    window.removeEventListener("knowcraft:current-world-change", handleCurrentWorldChange));
  function handlePageHide(event) {
    if (event.persisted) return;
    void clientWorldRuntime.destroy();
  }
  window.addEventListener("pagehide", handlePageHide);
  clientWorldRuntime.registerDisposer("pagehide-runtime-destroy", () =>
    window.removeEventListener("pagehide", handlePageHide));
  clientWorldRuntime.registerDisposer("server-actor-ready-listener", () =>
    window.removeEventListener("knowcraft:server-actor-ready", handleServerActorReady));
  clientWorldRuntime.registerDisposer("committed-world-event-listener", () =>
    window.removeEventListener("knowcraft:world-event", handleCommittedWorldEvent));
  clientWorldRuntime.registerDisposer("server-actor-projection-event-listener", () =>
    window.removeEventListener("knowcraft:world-event", syncServerActorCharacters));
  clientWorldRuntime.registerDisposer("server-actor-snapshot-listener", () =>
    window.removeEventListener("knowcraft:world-runtime-snapshot-ready", syncServerActorCharacters));
  clientWorldRuntime.registerDisposer("building-placed-listener", () =>
    window.removeEventListener("knowcraft:building-placed", handleBuildingPlaced));
  clientWorldRuntime.registerDisposer("building-removed-listener", () =>
    window.removeEventListener("knowcraft:building-removed", handleBuildingRemoved));
  clientWorldRuntime.registerDisposer("bots-changed-listener", () =>
    window.removeEventListener("knowcraft:bots-changed", handleBotsChanged));
  clientWorldRuntime.registerDisposer("player-sprite-change-listener", () =>
    window.removeEventListener("knowcraft:player-sprite-change", handlePlayerSpriteChange));
  clientWorldRuntime.registerDisposer("robot-spawned-listener", () =>
    window.removeEventListener("knowcraft:robot-spawned", triggerSpawnEffect));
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