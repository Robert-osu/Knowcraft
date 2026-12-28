(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const runtimeApi = namespace.AgentRuntime;
    if (!runtimeApi) throw new Error("Agent runtime must load before the world agent bridge");

    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const getTileWorld = typeof options.getTileWorld === "function" ? options.getTileWorld : () => null;
    const getMiningMode = typeof options.getMiningMode === "function" ? options.getMiningMode : () => "off";
    const isScanning = typeof options.isScanning === "function" ? options.isScanning : () => false;
    const stopWorldActions = typeof options.stopWorldActions === "function" ? options.stopWorldActions : () => {};
    const resolveBotBaseId = typeof options.resolveBotBaseId === "function" ? options.resolveBotBaseId : () => null;

    let controlRevision = 0;
    const gameEvents = namespace.GameEvents;
    const worldId = String(options.worldId || "tile-world:20261216");

    const runtime = runtimeApi.create({
      maxQueueSize: 8,
      onStatusChange: status => {
        gameEvents?.publish?.("agent.status.changed", { worldId, status });
      },
      onTaskEvent: event => {
        gameEvents?.publish?.("agent.task." + event.type, {
          taskId: event.taskId,
          action: event.action,
          worldId,
          ...(event.actorId ? { actorId: event.actorId } : {}),
          ...(event.baseId ? { baseId: event.baseId } : {}),
          ...(event.reason ? { reason: event.reason } : {}),
          ...(event.message ? { message: event.message } : {})
        });
      }
    });

    runtime.registerAction("stop", async () => {
      await stopWorldActions();
      return { stopped: true };
    });

    const executeMoveTo = typeof options.executeMoveTo === "function" ? options.executeMoveTo : null;
    if (executeMoveTo) {
      runtime.registerAction("move_to", (args, context) => {
        if (args.__controlRevision !== controlRevision) {
          const error = new Error("Agent movement request is stale");
          error.name = "AbortError";
          throw error;
        }
        const cleanArgs = { ...args };
        delete cleanArgs.__controlRevision;
        const traceContext = cleanArgs.__traceContext;
        delete cleanArgs.__traceContext;
        return executeMoveTo(cleanArgs, {
          ...(cleanArgs.route != null ? { route: { path: namespace.PathCodec.decodePath(cleanArgs.route) } } : {}),
          ...context,
          controlRevision: args.__controlRevision,
          ...(traceContext && typeof traceContext === "object" ? { traceContext } : {})
        });
      });
    }

    const executeMine = typeof options.executeMine === "function" ? options.executeMine : null;
    if (executeMine) {
      runtime.registerAction("mine", (args, context) => {
        if (args.__controlRevision !== controlRevision) {
          const error = new Error("Agent mining request is stale");
          error.name = "AbortError";
          throw error;
        }
        const cleanArgs = { ...args };
        delete cleanArgs.__controlRevision;
        const traceContext = cleanArgs.__traceContext;
        delete cleanArgs.__traceContext;
        return executeMine(cleanArgs, {
          ...context,
          controlRevision: args.__controlRevision,
          ...(traceContext && typeof traceContext === "object" ? { traceContext } : {})
        });
      });
    }

    const executeBotMove = typeof options.executeBotMove === "function" ? options.executeBotMove : null;
    if (executeBotMove) {
      runtime.registerAction("assign_bot_move", (args, context) => {
        if (context.signal?.aborted || args.__controlRevision !== controlRevision) {
          const error = new Error("Bot movement request is stale");
          error.name = "AbortError";
          throw error;
        }
        const actorId = String(args.actorId || "").trim();
        if (!/^bot-[a-z0-9][a-z0-9_-]{1,63}-[1-9][0-9]*$/.test(actorId)) {
          throw new TypeError("assign_bot_move requires a valid bot actorId");
        }
        const resolvedBaseId = resolveBotBaseId(actorId);
        if (!resolvedBaseId || context.baseId !== resolvedBaseId || args.baseId !== resolvedBaseId) {
          throw new Error("Bot task baseId does not match the registered actor");
        }
        if (!Number.isInteger(args.x) || !Number.isInteger(args.y)) {
          throw new TypeError("assign_bot_move requires integer tile coordinates x and y");
        }
        return executeBotMove(actorId, { x: args.x, y: args.y }, {
          ...(args.route != null ? { route: { path: namespace.PathCodec.decodePath(args.route) } } : {}),
          ...context,
          actorId,
          baseId: resolvedBaseId,
          controlRevision: args.__controlRevision,
          ...(args.route ? { route: args.route } : {})
        });
      });
    }

    const playerContextApi = namespace.AgentPlayerContext;
    if (!playerContextApi) throw new Error("Agent player context must load before the world agent bridge");
    const playerContext = playerContextApi.create({
      getPlayer,
      getTileWorld,
      getMiningMode,
      isScanning,
      getAttributes: options.getAttributes,
      getTileId: options.getTileId,
      mapRadius: options.mapRadius
    });


    function normalizeRoute(route) {
      const codec = namespace.PathCodec;
      if (!codec) throw new Error("Path codec is not loaded");
      const path = Array.isArray(route) ? route : codec.decodePath(route);
      return codec.encodePath(path);
    }

    const locationsStorageKey = "knowcraft-agent-locations:" + encodeURIComponent(worldId);

    if (executeMoveTo) {
      runtime.registerAction("go_to_location", async (args, context) => {
        if (context.signal.aborted || args.__controlRevision !== controlRevision) {
          const error = new Error("Agent movement request is stale");
          error.name = "AbortError";
          throw error;
        }
        const traceContext = args.__traceContext;
        const name = String(args.name || "дом").trim().replace(/\s+/g, " ").slice(0, 40);
        if (!name) throw new Error("Не указано имя точки назначения.");
        let locations = {};
        try {
          const stored = localStorage.getItem(locationsStorageKey);
          const parsed = stored ? JSON.parse(stored) : {};
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) locations = parsed;
        } catch (_) {
          throw new Error("Не удалось прочитать сохранённые точки.");
        }
        const location = locations[name.toLocaleLowerCase("ru")];
        if (!location || !Number.isInteger(location.tileX) || !Number.isInteger(location.tileY)) {
          throw new Error("Точка «" + name + "» не найдена. Сначала попроси меня запомнить её координаты.");
        }
        const result = await executeMoveTo(
          { x: location.tileX, y: location.tileY },
          {
            ...(location.route ? { route: { path: namespace.PathCodec.decodePath(location.route) } } : {}),
            ...context,
            ...(location.route ? { route: location.route } : {}),
            controlRevision: args.__controlRevision,
            ...(traceContext && typeof traceContext === "object" ? { traceContext } : {})
          }
        );
        return { reached: true, location, movement: result };
      });
    }

    runtime.registerAction("save_location", async (args, context) => {
      if (context.signal.aborted) {
        const error = new Error("Location save was cancelled");
        error.name = "AbortError";
        throw error;
      }
      const position = args.position;
      if (!position || ![position.x, position.y, position.tileX, position.tileY].every(Number.isFinite)) {
        throw new Error("Не удалось получить координаты игрока.");
      }
      const name = String(args.name || "").trim().replace(/\s+/g, " ").slice(0, 40);
      if (!name) throw new Error("Не указано имя точки.");
      let locations = {};
      try {
        const stored = localStorage.getItem(locationsStorageKey);
        const parsed = stored ? JSON.parse(stored) : {};
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) locations = parsed;
      } catch (_) {
        throw new Error("Не удалось прочитать память координат.");
      }
      const key = name.toLocaleLowerCase("ru");
      const location = {
        name,
        x: position.x,
        y: position.y,
        tileX: position.tileX,
        tileY: position.tileY,
        worldId,
        savedAt: new Date().toISOString()
      };
      if (args.route !== undefined && args.route !== null) {
        const codec = namespace.PathCodec;
        if (!codec) throw new Error("Кодек маршрутов не загружен.");
        const path = Array.isArray(args.route) ? args.route : codec.decodePath(args.route);
        const encoded = codec.encodePath(path);
        const end = path[path.length - 1];
        if (end.x !== position.tileX || end.y !== position.tileY) {
          throw new Error("Маршрут должен заканчиваться в сохраняемой точке.");
        }
        location.route = encoded;
      }
      if (args.route != null) {
        const route = normalizeRoute(args.route);
        const path = namespace.PathCodec.decodePath(route);
        const end = path[path.length - 1];
        if (end.x !== location.tileX || end.y !== location.tileY) {
          throw new Error("Маршрут должен заканчиваться в сохраняемой точке.");
        }
        location.route = route;
      }
      locations[key] = location;
      try {
        localStorage.setItem(locationsStorageKey, JSON.stringify(locations));
      } catch (_) {
        throw new Error("Не удалось сохранить координаты в памяти браузера.");
      }
      return { saved: true, location };
    });

    function getState() {
      return {
        ...playerContext.getSnapshot(),
        controlRevision
      };
    }

    function submitTask(action, args = {}) {
      const taskArgs = { ...args };
      if (taskArgs.route != null) {
        const route = taskArgs.route;
        taskArgs.route = normalizeRoute(Array.isArray(route?.path) ? route.path : route);
      }
      if (action === "assign_bot_move") {
        const actorId = String(taskArgs.actorId || "").trim();
        const baseId = resolveBotBaseId(actorId);
        if (!baseId) throw new Error("Cannot assign a task to an unknown or uncontrolled bot");
        if (taskArgs.baseId !== undefined && taskArgs.baseId !== baseId) {
          throw new Error("Requested baseId does not match the registered bot");
        }
        taskArgs.baseId = baseId;
      } else if (taskArgs.baseId !== undefined) {
        throw new Error("baseId can only be assigned from a registered bot actor");
      }
      return runtime.submit(action, { ...taskArgs, __controlRevision: controlRevision });
    }

    function saveLocation(name, route) {
      const snapshot = playerContext.getSnapshot();
      if (!snapshot.ready) throw new Error("Игровой мир ещё не готов, координаты пока недоступны.");
      return submitTask("save_location", {
        name,
        ...(route != null ? { route } : {}),
        position: {
          x: snapshot.player.x,
          y: snapshot.player.y,
          tileX: snapshot.player.tileX,
          tileY: snapshot.player.tileY
        }
      });
    }

    function cancel(reason = "cancelled") {
      controlRevision += 1;
      runtime.cancel(reason);
      const revision = controlRevision;
      let shutdown;
      try {
        shutdown = stopWorldActions();
      } catch (error) {
        return Promise.reject(error);
      }
      return Promise.all([
        runtime.waitForIdle(),
        Promise.resolve(shutdown)
      ]).then(() => revision);
    }

    function interruptForPlayerInput(detail = {}) {
      const status = runtime.getStatus();
      const hadTask = Boolean(status?.activeTask) || Number(status?.queuedTasks || 0) > 0;
      const taskId = status?.activeTask?.taskId || status?.activeTask?.id || null;
      // Manual world actions (notably the player's own mining cycle) are not
      // agent tasks. A physical key must cancel autonomous work, but must not
      // invoke stopWorldActions when there is nothing autonomous to interrupt.
      if (!hadTask) return Promise.resolve(controlRevision);
      const queuedTasks = Number(status?.queuedTasks) || 0;
      const action = status?.activeTask?.action || null;
      const shutdown = cancel("player_input");
      gameEvents?.publish?.("agent.task.interrupted", {
        worldId,
        reason: "player_input",
        source: "player-input",
        taskId: Number.isInteger(taskId) ? taskId : null,
        action,
        ...(status?.activeTask?.actorId ? { actorId: status.activeTask.actorId } : {}),
        ...(status?.activeTask?.baseId ? { baseId: status.activeTask.baseId } : {}),
        queuedTasks,
        input: detail && typeof detail === "object" && !Array.isArray(detail) ? detail : {}
      });
      return shutdown;
    }

    return Object.freeze({
      getState,
      submitTask,
      saveLocation,
      cancel,
      interruptForPlayerInput,
      getControlRevision: () => controlRevision,
      getStatus: runtime.getStatus,
      waitForIdle: runtime.waitForIdle,
      getActions: runtime.getActions,
      destroy: runtime.destroy
    });
  }

  namespace.WorldAgentBridge = Object.freeze({ create });
})();