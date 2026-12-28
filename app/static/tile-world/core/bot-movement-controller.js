(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const actor = options.actor;
    const getTileWorld = typeof options.getTileWorld === "function" ? options.getTileWorld : () => null;
    const tileSize = Math.max(1, Number(options.tileSize) || 32);
    const getMoveSpeed = typeof options.getMoveSpeed === "function" ? options.getMoveSpeed : () => 150;
    const findPath = typeof options.findPath === "function" ? options.findPath : () => ({ found: false });
    const subscribeFrame = typeof options.subscribeFrame === "function" ? options.subscribeFrame : null;
    const startMovementLoop = typeof options.startMovementLoop === "function" ? options.startMovementLoop : () => {};
    const getTileId = typeof options.getTileId === "function" ? options.getTileId : () => "earth";
    const mapRadius = Number.isInteger(Number(options.mapRadius)) ? Math.max(0, Math.min(64, Number(options.mapRadius))) : 16;
    const playerControllerApi = namespace.PlayerController;
    const agentMovementApi = namespace.AgentMovement;
    const worldMapApi = namespace.AgentWorldMap;
    if (!actor || !Number.isFinite(Number(actor.x)) || !Number.isFinite(Number(actor.y))) {
      throw new TypeError("Bot movement requires a mutable actor with finite coordinates");
    }
    if (!playerControllerApi || !agentMovementApi || !worldMapApi || !subscribeFrame) {
      throw new Error("Bot movement requires PlayerController, AgentMovement, AgentWorldMap and WorldLoop");
    }

    const state = {
      actor,
      tileWorld: null,
      pressedKeys: new Set(),
      settling: false,
      settleTargetX: null,
      settleTargetY: null,
      lastMoveDx: 0,
      lastMoveDy: 0,
      collisionBlockedDirection: null,
      agentMovementTarget: null,
      movementPhase: 0,
      trailClock: 0
    };
    let traversedPath = [];
    let directionX = 0;
    let directionY = 0;
    let controlRevision = 0;
    let activeMove = null;
    let activeAbortController = null;
    let destroyed = false;

    const worldMap = worldMapApi.create({
      getTileWorld,
      getTileId,
      radius: mapRadius,
      encoding: "display"
    });

    function getState() {
      const tileWorld = getTileWorld();
      const x = Number(actor.x);
      const y = Number(actor.y);
      if (!tileWorld || !Number.isFinite(x) || !Number.isFinite(y)) return { ready: false };
      const tileX = Math.floor(x / tileSize);
      const tileY = Math.floor(y / tileSize);
      return {
        ready: true,
        actor: {
          x, y, tileX, tileY,
          headquartersPosition: actor.headquartersPosition
            ? { ...actor.headquartersPosition } : null
        },
        worldMap: actor.territorySnapshot?.worldMap || null
      };
    }

    // This is the only bot API allowed to inspect the live map, and the worker
    // calls it only while executing an explicit territory/cell scan.
    function getScanObservation() {
      if (actor.territoryScanActive !== true) return { ready: false };
      const tileWorld = getTileWorld();
      const x = Number(actor.x);
      const y = Number(actor.y);
      if (!tileWorld?.map || !Number.isFinite(x) || !Number.isFinite(y)) return { ready: false };
      const tileX = Math.floor(x / tileSize);
      const tileY = Math.floor(y / tileSize);
      return {
        ready: true,
        actor: { x, y, tileX, tileY },
        worldMap: worldMap.getSnapshot(tileX, tileY)
      };
    }

    const playerController = playerControllerApi.create({
      state,
      tileSize,
      getMoveSpeed
    });

    const agentMovement = agentMovementApi.create({
      getState,
      getControlRevision: () => controlRevision,
      getActor: () => actor,
      getTileSize: () => tileSize,
      findPath,
      blindNavigation: true,
      setDirection: (dx, dy) => {
        directionX = dx;
        directionY = dy;
        actor.facingAngle = Math.atan2(-dx, dy);
      },
      stopMovement: () => {
        directionX = 0;
        directionY = 0;
        state.agentMovementTarget = null;
      },
      startMovementLoop,
      subscribeFrame,
      setMovementTarget: (x, y) => {
        state.agentMovementTarget = x == null || y == null ? null : { x: Number(x), y: Number(y) };
      },
    });

    function moveTo(args, context = {}) {
      if (destroyed) return Promise.reject(new Error("Bot movement controller has been destroyed"));
      if (activeMove) return Promise.reject(new Error("Bot already has an active movement task"));
      const revision = controlRevision;
      const abortController = new AbortController();
      const externalSignal = context.signal;
      const abortFromExternal = () => {
        abortController.abort();
        directionX = 0;
        directionY = 0;
        state.agentMovementTarget = null;
      };
      if (externalSignal?.aborted) abortController.abort();
      else externalSignal?.addEventListener("abort", abortFromExternal, { once: true });
      activeAbortController = abortController;
      if (context.keepTraversedPath !== true) traversedPath = [];
      const recordRouteHistory = context.route?.reverse !== true;
      const task = agentMovement.moveTo(args, {
        ...context,
        onRouteStart: point => {
          if (recordRouteHistory) {
            const last = traversedPath[traversedPath.length - 1];
            if (!last || last.x !== point.x || last.y !== point.y) traversedPath.push({ x: point.x, y: point.y });
          }
          context.onRouteStart?.(point);
        },
        onRouteStep: point => {
          if (recordRouteHistory) {
            const last = traversedPath[traversedPath.length - 1];
            if (!last || last.x !== point.x || last.y !== point.y) traversedPath.push({ x: point.x, y: point.y });
          }
          context.onRouteStep?.(point);
        },
        signal: abortController.signal,
        controlRevision: revision
      });
      activeMove = task;
      return task.finally(() => {
        externalSignal?.removeEventListener("abort", abortFromExternal);
        if (activeMove === task) activeMove = null;
        if (activeAbortController === abortController) activeAbortController = null;
      });
    }

    function update(delta) {
      if (destroyed || (!directionX && !directionY)) return false;
      state.tileWorld = getTileWorld();
      const result = playerController.advance({
        dx: directionX,
        dy: directionY,
        delta: Math.max(0, Number(delta) || 0),
        hasMovementInput: true,
        settleDistance: 0
      });
      return Boolean(result.moved || result.facingChanged);
    }

    function cancel(reason = "cancelled") {
      controlRevision += 1;
      activeAbortController?.abort();
      directionX = 0;
      directionY = 0;
      state.agentMovementTarget = null;
      state.pressedKeys.clear();
      return reason;
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      cancel("destroyed");
    }

    return Object.freeze({
      moveTo,
      update,
      cancel,
      destroy,
      isMoving: () => Boolean(directionX || directionY),
      getStatus: () => ({
        moving: Boolean(directionX || directionY),
        taskActive: Boolean(activeMove),
        position: { x: actor.x, y: actor.y },
        target: state.agentMovementTarget ? { ...state.agentMovementTarget } : null
      }),
      getObservation: () => {
        const snapshot = getState();
        if (!snapshot.ready) return { ready: false };
        return {
          ...snapshot,
          actor: {
            ...snapshot.actor,
            facingAngle: Number.isFinite(Number(actor.facingAngle)) ? Number(actor.facingAngle) : 0
          },
          movement: {
            moving: Boolean(directionX || directionY),
            taskActive: Boolean(activeMove),
            target: state.agentMovementTarget ? { ...state.agentMovementTarget } : null
          }
        };
      },
      getScanObservation,
      getReturnRoute: () => traversedPath.length
        ? { path: traversedPath, reverse: true }
        : null
    });
  }

  namespace.BotMovementController = Object.freeze({ create });
})();