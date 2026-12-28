(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const skills = namespace.WorldSkills;
    const manager = options.manager;
    const communicationCenter = options.communicationCenter;
    const getReturnPosition = typeof options.getReturnPosition === "function" ? options.getReturnPosition : () => null;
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

    async function returnToTerminal(botId, taskId, outcome, route = null) {
      const terminal = getReturnPosition();
      if (!terminal || !Number.isInteger(terminal.x) || !Number.isInteger(terminal.y)) {
        outcome.status = "error";
        outcome.message = [outcome.message, "Terminal interaction position is unavailable"].filter(Boolean).join("; ").slice(0, 512);
        return false;
      }
      try {
        const traversedRoute = manager.getReturnRoute?.(botId);
        const returnRoute = traversedRoute || route || null;
        const result = await manager.moveTo(botId, terminal.x, terminal.y, {
          baseId: communicationCenter.baseId,
          ...(returnRoute ? { route: returnRoute, keepTraversedPath: true } : {}),
          deferNavigationReport: true,
          traceContext: { source: "headquarters-bot-behavior", taskId, purpose: "return-to-terminal" }
        });
        if (result?.blocked || result?.reached === false) {
          const error = new Error("Bot could not complete the assigned return route");
          error.code = "ROUTE_BLOCKED";
          error.blockedTile = result.blockedTile || null;
          throw error;
        }
      } catch (error) {
        outcome.status = "error";
        outcome.message = [outcome.message, String(error?.message || error)].filter(Boolean).join("; ").slice(0, 512);
      }
      const observation = manager.getObservation(botId);
      const returned = Boolean(observation?.ready &&
        observation.actor.tileX === terminal.x && observation.actor.tileY === terminal.y);
      if (!returned) {
        outcome.status = "error";
        outcome.message = [outcome.message, "Bot did not reach the terminal interaction tile"].filter(Boolean).join("; ").slice(0, 512);
      }
      return returned && communicationCenter.canCommunicate({
        x: observation.actor.tileX, y: observation.actor.tileY
      });
    }

    async function execute(task) {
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
          } else if (step === "return_to_terminal" || step === "report_result") {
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

      const returnedToTerminal = await returnToTerminal(botId, task.id, outcome, task.payload?.returnRoute || null);
      if (!returnedToTerminal) {
        throw new Error(outcome.message || "Bot could not reach the terminal; result report was not delivered");
      }

      const taskResult = {
        taskId: task.id,
        behaviorId: behavior.id,
        behaviorVersion: behavior.version,
        status: outcome.status,
        message: outcome.message,
        mined: outcome.mined,
        targetDepleted: miningResult?.targetDepleted === true,
        returnedToTerminal: true,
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

    return Object.freeze({ execute });
  }

  namespace.BotResourceWorker = Object.freeze({ create });
})();