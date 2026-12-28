(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const manager = options.manager;
    const communicationCenter = options.communicationCenter;
    const getReturnPosition = typeof options.getReturnPosition === "function" ? options.getReturnPosition : () => null;
    const getResourceAtAnchor = typeof options.getResourceAtAnchor === "function" ? options.getResourceAtAnchor : () => null;
    const startMining = typeof options.startMining === "function" ? options.startMining : () => false;
    const subscribeFrame = typeof options.subscribeFrame === "function" ? options.subscribeFrame : null;
    const startMovementLoop = typeof options.startMovementLoop === "function" ? options.startMovementLoop : () => {};
    const behaviorLibrary = namespace.BotBehaviorLibrary;
    const miningControllerApi = namespace.WorldMiningController;
    const skills = namespace.WorldSkills;
    const scanDurationSeconds = skills?.getOperationDurationSeconds("scan_territory");
    if (!Number.isFinite(scanDurationSeconds) || scanDurationSeconds <= 0) throw new Error("World scan skill timing must load before the bot resource worker");
    const scanRadius = Number.isInteger(options.scanRadius) ? Math.max(1, Math.min(64, options.scanRadius)) : 16;
    if (!manager || !communicationCenter || !subscribeFrame || !behaviorLibrary || !miningControllerApi ||
        typeof manager.getActor !== "function" || typeof manager.getObservation !== "function") {
      throw new Error("Bot resource worker requires bot, movement, behavior, mining and headquarters services");
    }

    function requireObservation(botId) {
      const observation = manager.getObservation(botId);
      if (!observation?.ready || !observation.actor || !observation.worldMap) {
        throw new Error("Bot world observation is unavailable");
      }
      return observation;
    }

    async function move(botId, destination, taskId, purpose) {
      const result = await manager.moveTo(botId, destination.x, destination.y, {
        baseId: communicationCenter.baseId,
        deferNavigationReport: true,
        traceContext: { source: "headquarters-bot-behavior", taskId, purpose }
      });
      if (result?.blocked || result?.reached === false) {
        throw new Error("Bot could not complete movement step: " + purpose);
      }
      const observation = requireObservation(botId);
      if (observation.actor.tileX !== destination.x || observation.actor.tileY !== destination.y) {
        throw new Error("Bot movement ended outside the assigned destination: " + purpose);
      }
      return observation;
    }

    async function scanAtCenter(botId, area, taskId) {
      const center = area.center;
      const observationAtCenter = requireObservation(botId);
      if (observationAtCenter.actor.tileX !== center.x || observationAtCenter.actor.tileY !== center.y) {
        throw new Error("Bot must stand at the center of the assigned scan square");
      }

      let elapsedSeconds = 0;
      let unsubscribe = null;
      let timeoutId = 0;
      let resolveScan;
      let rejectScan;
      const scanPromise = new Promise((resolve, reject) => {
        resolveScan = resolve;
        rejectScan = reject;
      });
      unsubscribe = subscribeFrame((_timestamp, deltaSeconds) => {
        elapsedSeconds += Math.max(0, Number(deltaSeconds) || 0);
        if (elapsedSeconds >= scanDurationSeconds) resolveScan();
      });
      timeoutId = window.setTimeout(() => rejectScan(new Error("Area scan timed out")), 30000);
      startMovementLoop();
      try {
        await scanPromise;
      } finally {
        window.clearTimeout(timeoutId);
        unsubscribe?.();
      }

      const scanSnapshot = requireObservation(botId);
      if (scanSnapshot.actor.tileX !== center.x || scanSnapshot.actor.tileY !== center.y) {
        throw new Error("Bot left the scan center before the scan completed");
      }
      const map = scanSnapshot.worldMap;
      const expectedWidth = area.radius * 2 + 1;
      if (map.width !== expectedWidth || map.height !== expectedWidth ||
          map.origin?.x !== center.x - area.radius || map.origin?.y !== center.y - area.radius) {
        throw new Error("Bot scan did not produce the requested square map");
      }
      return {
        scanSnapshot,
        scanResult: {
          behaviorId: area.behaviorId || "area_reconnaissance",
          status: "success",
          sectorId: area.sectorId,
          center: { ...center },
          radius: area.radius,
          observedAt: new Date().toISOString(),
          mapRevision: map.revision ?? null
        }
      };
    }

    async function travelToResource(botId, resource, taskId) {
      const expectedTileId = resource.type === "crystal" ? "crystal-cluster" : "stone-cliff";
      if (!manager.getActor(botId) || getResourceAtAnchor(resource.tile)?.tileId !== expectedTileId) {
        throw new Error("The reported resource is no longer present");
      }
      const movement = await manager.moveTo(botId, resource.collisionTile.x, resource.collisionTile.y, {
        baseId: communicationCenter.baseId,
        deferNavigationReport: true,
        traceContext: { source: "headquarters-bot-behavior", taskId, purpose: "travel-to-resource" }
      });
      if (movement?.blocked || movement?.reached === false) {
        throw new Error("Bot could not reach a mining position near the reported resource");
      }
      const arrived = requireObservation(botId);
      const dx = resource.collisionTile.x - arrived.actor.tileX;
      const dy = resource.collisionTile.y - arrived.actor.tileY;
      if (Math.abs(dx) + Math.abs(dy) !== 1) {
        throw new Error("Bot did not reach a valid adjacent mining position");
      }
      if (getResourceAtAnchor(resource.tile)?.tileId !== expectedTileId) {
        throw new Error("The reported resource changed before mining");
      }
      const actor = manager.getActor(botId);
      actor.facingAngle = Math.atan2(-dx, dy);
      return actor;
    }

    async function mineResource(actor, resource) {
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

    async function returnToTerminal(botId, taskId, outcome) {
      const terminal = getReturnPosition();
      if (!terminal || !Number.isInteger(terminal.x) || !Number.isInteger(terminal.y)) {
        outcome.status = "error";
        outcome.message = [outcome.message, "Terminal interaction position is unavailable"].filter(Boolean).join("; ").slice(0, 512);
        return false;
      }
      try {
        const result = await manager.moveTo(botId, terminal.x, terminal.y, {
          baseId: communicationCenter.baseId,
          deferNavigationReport: true,
          traceContext: { source: "headquarters-bot-behavior", taskId, purpose: "return-to-terminal" }
        });
        if (result?.blocked || result?.reached === false) {
          throw new Error("Bot could not reach the terminal");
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
            const result = await scanAtCenter(botId, area, task.id);
            scanSnapshot = result.scanSnapshot;
            scanResult = result.scanResult;
          } else if (step === "travel_to_area_center") {
            area = task.payload?.area;
            if (!area || !/^-?\d+,-?\d+$/.test(String(area.sectorId || "")) ||
                !Number.isInteger(area.center?.x) || !Number.isInteger(area.center?.y) ||
                area.radius !== scanRadius) throw new TypeError("Reconnaissance task contains an invalid scan square");
            area.behaviorId = "area_reconnaissance";
            await move(botId, area.center, task.id, "travel-to-area-center");
          } else if (step === "scan_area") {
            const result = await scanAtCenter(botId, area, task.id);
            scanSnapshot = result.scanSnapshot;
            scanResult = result.scanResult;
          } else if (step === "travel_to_resource") {
            resource = task.payload?.resource;
            if (!resource || !["rock", "crystal"].includes(resource.type) ||
                !Number.isInteger(resource.tile?.x) || !Number.isInteger(resource.tile?.y) ||
                !Number.isInteger(resource.collisionTile?.x) || !Number.isInteger(resource.collisionTile?.y)) {
              throw new TypeError("Resource task contains invalid target coordinates");
            }
            resourceActor = await travelToResource(botId, resource, task.id);
          } else if (step === "mine_resource") {
            miningResult = await mineResource(resourceActor, resource);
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
      }

      const returnedToTerminal = await returnToTerminal(botId, task.id, outcome);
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
        ...(area ? { area: { sectorId: area.sectorId, center: { ...area.center }, radius: area.radius } } : {}),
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