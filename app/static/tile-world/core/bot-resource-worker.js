(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const skills = namespace.WorldSkills;
    const manager = options.manager;
    const communicationCenter = options.communicationCenter;
    const getHeadquartersReturnPosition = typeof options.getHeadquartersReturnPosition === "function" ? options.getHeadquartersReturnPosition : () => null;
    const getTerminalReportPosition = typeof options.getTerminalReportPosition === "function" ? options.getTerminalReportPosition : () => null;
    const findWorldRoute = typeof options.findWorldRoute === "function" ? options.findWorldRoute : () => ({ found: false, reason: "world-route-service-unavailable" });
    // Read the target only as part of the explicit mining action, never as movement preflight.
    const getResourceAtAnchor = typeof options.getResourceAtAnchor === "function" ? options.getResourceAtAnchor : () => null;
    const startMining = typeof options.startMining === "function" ? options.startMining : () => false;
    const subscribeFrame = typeof options.subscribeFrame === "function" ? options.subscribeFrame : null;
    const startMovementLoop = typeof options.startMovementLoop === "function" ? options.startMovementLoop : () => {};
    const behaviorLibrary = namespace.BotBehaviorLibrary;
    const miningControllerApi = namespace.WorldMiningController;
    const territoryScanApi = namespace.WorldTerritoryScan;
    if (!territoryScanApi) throw new Error("Shared territory scan executor must load before the bot resource worker");
    const scanRadius = Number.isInteger(options.scanRadius) ? Math.max(1, Math.min(64, options.scanRadius)) : 16;
    if (!skills || !manager || !communicationCenter || !subscribeFrame || !behaviorLibrary || !miningControllerApi ||
        typeof manager.getActor !== "function" || typeof manager.getObservation !== "function" ||
        typeof manager.getScanObservation !== "function") {
      throw new Error("Bot resource worker requires bot, movement, behavior, mining and headquarters services");
    }
    const territoryScanner = territoryScanApi.create({ subscribeFrame, startMovementLoop });
    const terminalRoutes = new Map();
    const idleReturnPromises = new Map();

    function requireObservation(botId) {
      const observation = manager.getObservation(botId);
      if (!observation?.ready || !observation.actor) {
        throw new Error("Bot position observation is unavailable");
      }
      return observation;
    }

    function requireScanObservation(botId) {
      const observation = manager.getScanObservation(botId);
      if (!observation?.ready || !observation.actor || !observation.worldMap) {
        throw new Error("Explicit territory scan could not obtain a world snapshot");
      }
      return observation;
    }

    async function move(botId, destination, taskId, purpose, route = null) {
      let result;
      try {
        result = await manager.moveTo(botId, destination.x, destination.y, {
          baseId: communicationCenter.baseId,
          ...(route ? { route } : {}),
          deferNavigationReport: true,
          traceContext: { source: "headquarters-bot-behavior", taskId, purpose }
        });
      } catch (error) {
        error.code = error.code || "ROUTE_EXECUTION_FAILED";
        throw error;
      }
      if (result?.blocked || result?.reached === false) {
        const error = new Error("Bot could not complete assigned route: " + purpose);
        error.code = "ROUTE_BLOCKED";
        error.blockedTile = result.blockedTile || null;
        throw error;
      }
      const observation = requireObservation(botId);
      if (observation.actor.tileX !== destination.x || observation.actor.tileY !== destination.y) {
        throw new Error("Bot movement ended outside the assigned destination: " + purpose);
      }
      return observation;
    }

    async function scanAtCell(botId, area, taskId) {
      const actor = manager.getActor(botId);
      if (!actor) throw new Error("Bot actor is unavailable for territory scan");
      actor.territoryScanActive = true;
      try {
        const result = await territoryScanner.scan({
          actor,
          getObservation: () => requireScanObservation(botId),
          scanCell: area.scanCell || area.center,
          radius: area.radius,
          behaviorId: area.behaviorId || "area_reconnaissance",
          sectorId: area.sectorId,
          onProgress: progress => {
            actor.territoryScanProgress = progress;
          }
        });
        actor.territoryScanProgress = 1;
        return result;
      } finally {
        actor.territoryScanActive = false;
      }
    }

    async function travelToResource(botId, resource, taskId, route = null) {
      if (!manager.getActor(botId)) throw new Error("Bot actor is unavailable");
      let movement;
      try {
        movement = await manager.moveTo(botId, resource.collisionTile.x, resource.collisionTile.y, {
          baseId: communicationCenter.baseId,
          ...(route ? { route } : {}),
          deferNavigationReport: true,
          traceContext: { source: "headquarters-bot-behavior", taskId, purpose: "travel-to-resource" }
        });
      } catch (error) {
        error.code = error.code || "ROUTE_EXECUTION_FAILED";
        throw error;
      }
      if (movement?.blocked || movement?.reached === false) {
        const error = new Error("Bot could not complete the assigned route to the resource");
        error.code = "ROUTE_BLOCKED";
        error.blockedTile = movement.blockedTile || null;
        throw error;
      }
      const arrived = requireObservation(botId);
      const dx = resource.collisionTile.x - arrived.actor.tileX;
      const dy = resource.collisionTile.y - arrived.actor.tileY;
      if (Math.abs(dx) + Math.abs(dy) !== 1) {
        throw new Error("Bot did not reach a valid adjacent mining position");
      }
      const actor = manager.getActor(botId);
      actor.facingAngle = Math.atan2(-dx, dy);
      return actor;
    }

    async function mineResource(botId, actor, resource) {
      const expectedTileId = resource.type === "crystal" ? "crystal-cluster" : "stone-cliff";
      const state = {
        mode: "off", transitionEndsAt: 0,
        transitionDuration: skills.getOperationDurationSeconds("mining_preparation"),
        nextMiningAt: 0
      };
      let settled = false;
      let timeoutId = 0;
      let unsubscribe = null;
      let resolveMining;
      let rejectMining;
      const miningPromise = new Promise((resolve, reject) => {
        resolveMining = resolve;
        rejectMining = reject;
      });
      const controller = miningControllerApi.create({
        state,
        transitionDuration: skills.getOperationDurationSeconds("mining_preparation"),
        interval: skills.getOperationDurationSeconds("mining_interval"),
        canStrike: () => getResourceAtAnchor(resource.tile)?.tileId === expectedTileId,
        onTargetUnavailable: () => {
          if (settled) return;
          settled = true;
          resolveMining({
            mined: false,
            targetDepleted: true,
            resource: { type: resource.type, tile: { ...resource.tile } }
          });
        },
        startMining: onComplete => startMining(onComplete, actor, diagnostic => {
          if (settled || diagnostic?.stage !== "strike-resolved") return;
          if (diagnostic.resolvedAnchor?.x !== resource.tile.x ||
              diagnostic.resolvedAnchor?.y !== resource.tile.y ||
              diagnostic.hitEntityId !== expectedTileId || diagnostic.breaks !== true) return;
          settled = true;
          controller.stopAndWait().then(() => resolveMining({
            mined: true,
            resource: { type: resource.type, tile: { ...resource.tile } },
            hitPointsRemaining: diagnostic.remainingHitPoints
          })).catch(rejectMining);
        }, { baseId: communicationCenter.baseId, actorId: botId }),
        startMovementLoop
      });
      const fail = error => {
        if (settled) return;
        settled = true;
        Promise.resolve(controller.stopAndWait()).finally(() => rejectMining(error));
      };
      unsubscribe = subscribeFrame(() => controller.update(Date.now()));
      timeoutId = window.setTimeout(() => fail(new Error("Resource mining timed out")), 660000);
      controller.setMode("preparing");
      startMovementLoop();
      try {
        return await miningPromise;
      } finally {
        window.clearTimeout(timeoutId);
        unsubscribe?.();
        if (state.mode !== "off") {
          try { await controller.stopAndWait(); } catch (_) { /* Preserve the mining result. */ }
        }
      }
    }

    async function returnToHeadquarters(botId, taskId, outcome, route = null) {
      const terminal = getTerminalReportPosition();
      // Prefer the confirmed traversed route. Its reverse flag means the
      // return endpoint is path[0], not the last outbound waypoint.
      const traversedRoute = manager.getReturnRoute?.(botId);
      const returnRoute = traversedRoute || route || null;
      let routeForInspection = returnRoute;
      if (routeForInspection?.codec) {
        routeForInspection = namespace.PathCodec
          ? { ...routeForInspection, path: namespace.PathCodec.decodePath(routeForInspection) }
          : null;
      }
      const routePoints = Array.isArray(routeForInspection)
        ? routeForInspection
        : Array.isArray(routeForInspection?.path) ? routeForInspection.path : [];
      const routeEndpoint = routePoints.length
        ? routePoints[routeForInspection?.reverse === true ? 0 : routePoints.length - 1]
        : null;
      const directToTerminal = Boolean(routeEndpoint && terminal &&
        routeEndpoint.x === terminal.x && routeEndpoint.y === terminal.y);
      const headquarters = directToTerminal ? terminal : getHeadquartersReturnPosition();
      if (!headquarters || !Number.isInteger(headquarters.x) || !Number.isInteger(headquarters.y)) {
        manager.setTaskPhase?.(botId, "return_failed", { reason: "headquarters-position-unavailable" });
        outcome.status = "error";
        outcome.message = [outcome.message, "Headquarters return position is unavailable"].filter(Boolean).join("; ").slice(0, 512);
        return false;
      }
      if (!terminal || !Number.isInteger(terminal.x) || !Number.isInteger(terminal.y)) {
        manager.setTaskPhase?.(botId, "return_failed", { reason: "terminal-report-position-unavailable" });
        outcome.status = "error";
        outcome.message = [outcome.message, "Terminal report position is unavailable"].filter(Boolean).join("; ").slice(0, 512);
        return false;
      }

      manager.setTaskPhase?.(botId, "returning_to_headquarters", {
        target: { x: headquarters.x, y: headquarters.y }
      });
      let movementResult = null;
      let movementError = null;
      const positionBeforeReturn = manager.getObservation(botId);
      const alreadyAtReturnPoint = Boolean(positionBeforeReturn?.ready &&
        positionBeforeReturn.actor.tileX === headquarters.x &&
        positionBeforeReturn.actor.tileY === headquarters.y);
      try {
        movementResult = alreadyAtReturnPoint
          ? { reached: true, blocked: false, steps: 0, destination: { x: headquarters.x, y: headquarters.y } }
          : await manager.moveTo(botId, headquarters.x, headquarters.y, {
              baseId: communicationCenter.baseId,
              ...(returnRoute ? { route: returnRoute, keepTraversedPath: true } : {}),
              deferNavigationReport: true,
              traceContext: { source: "headquarters-bot-behavior", taskId, purpose: "return-to-headquarters" }
            });
        if (movementResult?.blocked || movementResult?.reached === false) {
          const error = new Error("Bot could not complete the assigned return route");
          error.code = "ROUTE_BLOCKED";
          error.blockedTile = movementResult.blockedTile || null;
          throw error;
        }
      } catch (error) {
        movementError = {
          name: String(error?.name || "Error"),
          message: String(error?.message || error).slice(0, 512),
          code: error?.code || null,
          blockedTile: error?.blockedTile ? {
            x: error.blockedTile.x, y: error.blockedTile.y
          } : null
        };
        outcome.status = "error";
        outcome.message = [outcome.message, movementError.message].filter(Boolean).join("; ").slice(0, 512);
      }

      let observation = manager.getObservation(botId);
      const observedActor = observation?.ready ? observation.actor : null;
      const returned = Boolean(observedActor &&
        observedActor.tileX === headquarters.x && observedActor.tileY === headquarters.y);
      if (!returned) {
        manager.setTaskPhase?.(botId, "return_failed", {
          reason: "headquarters-return-position-mismatch",
          target: { x: headquarters.x, y: headquarters.y },
          position: observedActor ? {
            x: observedActor.tileX, y: observedActor.tileY,
            worldX: observedActor.x, worldY: observedActor.y
          } : null,
          observation: {
            ready: observation?.ready === true,
            actorAvailable: Boolean(observedActor),
            tileSize: observation?.tileSize ?? null
          },
          movement: movementResult ? {
            reached: movementResult.reached ?? null,
            blocked: movementResult.blocked ?? null,
            routeCompleted: movementResult.routeCompleted ?? null,
            stoppingAt: movementResult.stoppingAt || null,
            destination: movementResult.destination || null,
            steps: movementResult.steps ?? null,
            segments: movementResult.segments ?? null
          } : null,
          movementError
        });
        outcome.status = "error";
        outcome.message = [outcome.message, "Bot did not reach the headquarters return tile"].filter(Boolean).join("; ").slice(0, 512);
        return false;
      }

      if (!directToTerminal) manager.setTaskPhase?.(botId, "returned_to_headquarters", {
        position: { x: observation.actor.tileX, y: observation.actor.tileY }
      });
      manager.setTaskPhase?.(botId, "returning_to_terminal", {
        target: { x: terminal.x, y: terminal.y }
      });
      try {
        const terminalRoute = terminalRoutes.get(botId) || null;
        const positionBeforeTerminalMove = manager.getObservation(botId);
        const alreadyAtTerminal = Boolean(positionBeforeTerminalMove?.ready &&
          positionBeforeTerminalMove.actor.tileX === terminal.x &&
          positionBeforeTerminalMove.actor.tileY === terminal.y);
        const result = directToTerminal || alreadyAtTerminal ? null : await manager.moveTo(botId, terminal.x, terminal.y, {
          baseId: communicationCenter.baseId,
          ...(terminalRoute ? { route: terminalRoute } : {}),
          deferNavigationReport: true,
          traceContext: { source: "headquarters-bot-behavior", taskId, purpose: "return-to-terminal" }
        });
        if (result?.blocked || result?.reached === false) {
          const error = new Error("Bot could not reach the terminal interaction tile");
          error.code = "ROUTE_BLOCKED";
          error.blockedTile = result.blockedTile || null;
          throw error;
        }
      } catch (error) {
        outcome.status = "error";
        outcome.message = [outcome.message, String(error?.message || error)].filter(Boolean).join("; ").slice(0, 512);
      }

      observation = manager.getObservation(botId);
      const returnedToTerminal = Boolean(observation?.ready &&
        observation.actor.tileX === terminal.x && observation.actor.tileY === terminal.y);
      if (!returnedToTerminal) {
        manager.setTaskPhase?.(botId, "return_failed", {
          target: { x: terminal.x, y: terminal.y },
          position: observation?.ready ? { x: observation.actor.tileX, y: observation.actor.tileY } : null,
          reason: "terminal-interaction-tile-not-reached"
        });
        outcome.status = "error";
        outcome.message = [outcome.message, "Bot did not reach the terminal interaction tile; report was not delivered"]
          .filter(Boolean).join("; ").slice(0, 512);
        return false;
      }

      manager.setTaskPhase?.(botId, "returned_to_terminal", {
        position: { x: terminal.x, y: terminal.y }
      });
      const traversedTerminalRoute = manager.getReturnRoute?.(botId);
      if (Array.isArray(traversedTerminalRoute?.path) && traversedTerminalRoute.path.length > 0) {
        terminalRoutes.set(botId, {
          path: traversedTerminalRoute.path.map(point => ({ x: point.x, y: point.y })),
          reverse: false
        });
      }
      const terminalPosition = communicationCenter.terminal?.getPosition?.();
      const canReport = communicationCenter.terminal?.getStatus?.(botId)?.sourceAtTerminal === true &&
        observation.actor.tileX === terminalPosition?.x &&
        observation.actor.tileY === terminalPosition?.y;
      if (!canReport) {
        manager.setTaskPhase?.(botId, "return_failed", {
          reason: "terminal-report-position-not-accepted",
          position: { x: observation.actor.tileX, y: observation.actor.tileY }
        });
        outcome.status = "error";
        outcome.message = [outcome.message, "Terminal did not accept the bot report position"]
          .filter(Boolean).join("; ").slice(0, 512);
      }
      outcome.returnPosition = { x: terminal.x, y: terminal.y };
      outcome.finalPosition = observation?.ready
        ? { x: observation.actor.tileX, y: observation.actor.tileY }
        : null;
      return canReport;
    }

    async function returnIdleBotToTerminal(botId) {
      const id = String(botId || "");
      if (!id) throw new TypeError("Idle return requires a bot id");
      if (idleReturnPromises.has(id)) return idleReturnPromises.get(id);

      const operation = (async () => {
        const terminal = getTerminalReportPosition();
        if (!terminal || !Number.isInteger(terminal.x) || !Number.isInteger(terminal.y)) {
          throw new Error("Terminal position is unavailable for an idle bot");
        }

        let attempt = 0;
        while (manager.getBot(id)) {
          const bot = manager.getBot(id);
          if (!bot || bot.activeTask || bot.status === "working") {
            return { reached: false, reason: "bot-no-longer-idle" };
          }
          const observation = requireObservation(id);
          const current = { x: observation.actor.tileX, y: observation.actor.tileY };
          if (current.x === terminal.x && current.y === terminal.y) {
            return { reached: true, alreadyPresent: attempt === 0, destination: { ...terminal } };
          }

          attempt += 1;
          const route = findWorldRoute(current, terminal);
          if (!route?.found || !Array.isArray(route.path) || !route.path.length) {
            console.warn("[Headquarters] Idle bot route unavailable; will retry:", {
              baseId: communicationCenter.baseId, botId: id, attempt,
              current, terminal, reason: route?.reason || "invalid-route"
            });
          } else {
            try {
              startMovementLoop();
              const movement = await manager.moveTo(id, terminal.x, terminal.y, {
                baseId: communicationCenter.baseId,
                route: { path: route.path },
                deferNavigationReport: true,
                traceContext: {
                  source: "headquarters-bot-behavior",
                  purpose: "idle-return-to-terminal",
                  attempt
                }
              });
              if (movement?.blocked || movement?.reached === false) {
                throw new Error("World route was blocked before reaching the Terminal");
              }
              const arrived = requireObservation(id);
              if (arrived.actor.tileX === terminal.x && arrived.actor.tileY === terminal.y) {
                return { reached: true, alreadyPresent: false, destination: { ...terminal }, attempts: attempt };
              }
              throw new Error("Movement ended outside the Terminal interaction tile");
            } catch (error) {
              if (error?.name === "AbortError" || !manager.getBot(id)) throw error;
              console.warn("[Headquarters] Idle bot could not complete its Terminal route; will retry:", {
                baseId: communicationCenter.baseId, botId: id, attempt,
                current, terminal, error
              });
            }
          }

          // Keep the idle behavior alive after transient route or movement failures.
          await new Promise(resolve => window.setTimeout(resolve, 2000));
        }
        return { reached: false, reason: "bot-removed" };
      })();

      idleReturnPromises.set(id, operation);
      try {
        return await operation;
      } finally {
        if (idleReturnPromises.get(id) === operation) idleReturnPromises.delete(id);
      }
    }

    async function executeTask(task) {
      const behavior = behaviorLibrary.get(task?.payload?.behaviorId);
      if (!task || task.baseId !== communicationCenter.baseId || !behavior ||
          behavior.action !== task.action || Number(task.payload?.behaviorVersion) !== behavior.version) {
        throw new Error("Unsupported bot behavior or behavior version");
      }
      const botId = String(task.targetId || "");
      const outcome = { status: "success", message: null, mined: false };
      let resource = null;
      let resourceActor = null;
      let miningResult = null;
      let scanSnapshot = null;
      let scanResult = null;
      let area = null;

      try {
        // HQ routes start at the headquarters return tile, not at the
        // terminal where the previous report was submitted. Reuse the
        // confirmed HQ-to-terminal path in reverse before following them.
        const assignedRoute = task.payload?.route;
        if (assignedRoute) {
          // Task routes are normally encoded by the communication channel.
          const assignedPath = Array.isArray(assignedRoute) ? assignedRoute :
            Array.isArray(assignedRoute.path) ? assignedRoute.path :
            namespace.PathCodec?.decodePath(assignedRoute);
          const start = Array.isArray(assignedPath) ? assignedPath[0] : null;
          const observation = requireObservation(botId);
          if (!start || !Number.isInteger(start.x) || !Number.isInteger(start.y)) {
            throw new TypeError("Assigned route has no valid start tile");
          }
          if (observation.actor.tileX !== start.x || observation.actor.tileY !== start.y) {
            const knownRoute = terminalRoutes.get(botId);
            const path = knownRoute?.path;
            const first = Array.isArray(path) ? path[0] : null;
            const last = Array.isArray(path) ? path[path.length - 1] : null;
            if (!first || !last || first.x !== start.x || first.y !== start.y ||
                last.x !== observation.actor.tileX || last.y !== observation.actor.tileY) {
              throw new Error("No confirmed terminal-to-headquarters route for this bot");
            }
            await move(botId, start, task.id, "travel-to-assigned-route-start", {
              path: path.map(point => ({ x: point.x, y: point.y })),
              reverse: true
            });
          }
        }
        for (const step of behavior.steps) {
          if (step === "scan_at_current_position") {
            const observation = requireObservation(botId);
            area = {
              behaviorId: "reconnaissance",
              sectorId: "0,0",
              center: { x: observation.actor.tileX, y: observation.actor.tileY },
              radius: scanRadius
            };
            const result = await scanAtCell(botId, area, task.id);
            scanSnapshot = result.scanSnapshot;
            scanResult = result.scanResult;
          } else if (step === "travel_to_scan_cell") {
            area = task.payload?.area;
            const scanCell = area?.scanCell || area?.center;
            if (!area || !Number.isInteger(scanCell?.x) || !Number.isInteger(scanCell?.y) ||
                area.radius !== scanRadius) throw new TypeError("Reconnaissance task contains an invalid scan cell");
            area.scanCell = { x: scanCell.x, y: scanCell.y };
            area.behaviorId = "area_reconnaissance";
            await move(botId, area.scanCell, task.id, "travel-to-scan-cell",
              area.route || task.payload?.route || null);
          } else if (step === "scan_area") {
            const result = await scanAtCell(botId, area, task.id);
            scanSnapshot = result.scanSnapshot;
            scanResult = result.scanResult;
          } else if (step === "travel_to_resource") {
            resource = task.payload?.resource;
            if (!resource || !["rock", "crystal"].includes(resource.type) ||
                !Number.isInteger(resource.tile?.x) || !Number.isInteger(resource.tile?.y) ||
                !Number.isInteger(resource.collisionTile?.x) || !Number.isInteger(resource.collisionTile?.y)) {
              throw new TypeError("Resource task contains invalid target coordinates");
            }
            resourceActor = await travelToResource(botId, resource, task.id,
              resource.route || task.payload?.route || null);
          } else if (step === "mine_resource") {
            miningResult = await mineResource(botId, resourceActor, resource);
            outcome.mined = miningResult.mined === true;
          } else if (step === "return_to_headquarters" || step === "report_result") {
            // Finalization runs below even when an earlier behavior step fails.
            continue;
          } else {
            throw new Error("Unknown step in bot behavior: " + step);
          }
        }
      } catch (error) {
        outcome.status = "error";
        outcome.message = String(error?.message || error || "Bot behavior failed").slice(0, 512);
        // On a route failure the bot may return only along its confirmed
        // traversed path. It must not inspect the world or replan locally.
      }

      const returnedToHeadquarters = await returnToHeadquarters(botId, task.id, outcome, task.payload?.returnRoute || null);
      if (!returnedToHeadquarters) {
        throw new Error(outcome.message || "Bot could not reach the headquarters; result report was not delivered");
      }

      const taskResult = {
        taskId: task.id,
        behaviorId: behavior.id,
        behaviorVersion: behavior.version,
        status: outcome.status,
        message: outcome.message,
        mined: outcome.mined,
        targetDepleted: miningResult?.targetDepleted === true,
        returnedToHeadquarters: !task.payload?.returnRoute || (() => {
          const route = task.payload.returnRoute;
          const terminal = getTerminalReportPosition();
          const last = route[route.length - 1];
          return !(terminal && last && last.x === terminal.x && last.y === terminal.y);
        })(),
        returnedToTerminal: true,
        returnPosition: outcome.returnPosition,
        finalPosition: outcome.finalPosition,
        ...(resource ? { resource: {
          type: resource.type,
          tile: { ...resource.tile },
          collisionTile: { ...resource.collisionTile }
        } } : {}),
        ...(area ? { area: { sectorId: area.sectorId || null, scanCell: { ...(area.scanCell || area.center) }, radius: area.radius } } : {}),
        miningResult,
        completedAt: new Date().toISOString()
      };
      const report = manager.sendReport(botId, {
        taskResult,
        ...(scanResult ? { scanResult, scanSnapshot } : {})
      });
      if (!report?.accepted) throw new Error("Headquarters did not accept the bot behavior result report");
      if (outcome.status === "error") throw new Error(outcome.message || "Bot behavior failed");
      return { ...taskResult, reportQueued: true };
    }

    async function execute(task) {
      const profiler = window.KnowcraftWorldProfiler;
      const details = {
        botId: String(task?.targetId || ""),
        taskId: String(task?.id || ""),
        action: String(task?.action || "")
      };
      return profiler?.trackAsync
        ? profiler.trackAsync("bot.task-execution", () => executeTask(task), details)
        : executeTask(task);
    }

    return Object.freeze({ execute, returnIdleBotToTerminal });
  }

  namespace.BotResourceWorker = Object.freeze({ create });
})();