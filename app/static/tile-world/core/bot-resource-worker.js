(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const manager = options.manager;
    const communicationCenter = options.communicationCenter;
    const getReturnPosition = typeof options.getReturnPosition === "function"
      ? options.getReturnPosition
      : () => null;
    const findPath = typeof options.findPath === "function" ? options.findPath : () => ({ found: false });
    const getResourceAtAnchor = typeof options.getResourceAtAnchor === "function" ? options.getResourceAtAnchor : () => null;
    const startMining = typeof options.startMining === "function" ? options.startMining : () => false;
    const subscribeFrame = typeof options.subscribeFrame === "function" ? options.subscribeFrame : null;
    const startMovementLoop = typeof options.startMovementLoop === "function" ? options.startMovementLoop : () => {};
    const tileSize = Math.max(1, Number(options.tileSize) || 32);
    const miningControllerApi = namespace.WorldMiningController;
    if (!manager || !communicationCenter || !subscribeFrame || !miningControllerApi ||
        typeof manager.getActor !== "function" || typeof manager.getObservation !== "function") {
      throw new Error("Bot resource worker requires bot, movement, mining and headquarters services");
    }

    function resourceKey(resource) {
      return resource.type + ":" + resource.tile.x + "," + resource.tile.y;
    }

    function findApproach(observation, collisionTile) {
      const start = { x: observation.actor.tileX, y: observation.actor.tileY };
      const directions = [
        { x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }
      ];
      const candidates = [];
      for (const direction of directions) {
        const goal = { x: collisionTile.x + direction.x, y: collisionTile.y + direction.y };
        const localX = goal.x - observation.worldMap.origin.x;
        const localY = goal.y - observation.worldMap.origin.y;
        if (localX < 0 || localY < 0 || localX >= observation.worldMap.width ||
            localY >= observation.worldMap.height || observation.worldMap.cells[localY]?.[localX] !== 0) continue;
        const route = findPath(observation.worldMap, start, goal);
        if (route.found) candidates.push({ goal, route });
      }
      candidates.sort((a, b) => a.route.cost - b.route.cost);
      return candidates[0] || null;
    }

    async function mineResource(botId, resource, taskId) {
      const actor = manager.getActor(botId);
      const before = getResourceAtAnchor(resource.tile);
      const expectedTileId = resource.type === "crystal" ? "crystal-cluster" : "stone-cliff";
      if (!actor || before?.tileId !== expectedTileId) {
        throw new Error("The reported resource is no longer present");
      }

      let observation = manager.getObservation(botId);
      if (!observation?.ready || !observation.worldMap) throw new Error("Bot world observation is unavailable");
      const approach = findApproach(observation, resource.collisionTile);
      if (!approach) throw new Error("Bot cannot find a reachable mining position near the reported resource");

      const movement = await manager.moveTo(botId, approach.goal.x, approach.goal.y, {
        baseId: communicationCenter.baseId,
        traceContext: { source: "headquarters-bot-task", taskId, purpose: "gather-resource" }
      });
      if (movement?.blocked) throw new Error("The route to the resource was blocked");

      observation = manager.getObservation(botId);
      if (!observation?.ready) throw new Error("Bot observation was lost after movement");
      const dx = resource.collisionTile.x - observation.actor.tileX;
      const dy = resource.collisionTile.y - observation.actor.tileY;
      if (Math.abs(dx) + Math.abs(dy) !== 1) {
        throw new Error("Bot did not reach a valid adjacent mining position");
      }
      const current = getResourceAtAnchor(resource.tile);
      if (current?.tileId !== expectedTileId) throw new Error("The reported resource changed before mining");

      actor.facingAngle = Math.atan2(-dx, dy);
      const state = {
        mode: "off",
        transitionEndsAt: 0,
        transitionDuration: 3,
        nextMiningAt: 0
      };
      let settled = false;
      let unsubscribe = null;
      let timeoutId = 0;
      let resolveMining;
      let rejectMining;
      const miningPromise = new Promise((resolve, reject) => {
        resolveMining = resolve;
        rejectMining = reject;
      });
      const controller = miningControllerApi.create({
        state,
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
        }),
        startMovementLoop
      });

      const fail = error => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        Promise.resolve(controller.stopAndWait()).finally(() => rejectMining(error));
      };
      unsubscribe = subscribeFrame(() => controller.update(Date.now()));
      timeoutId = window.setTimeout(() => fail(new Error("Resource mining timed out")), 660000);
      controller.setMode("preparing");
      startMovementLoop();

      try {
        const result = await miningPromise;
        return result;
      } catch (error) {
        throw error;
      } finally {
        window.clearTimeout(timeoutId);
        unsubscribe?.();
        if (state.mode !== "off") {
          try { await controller.stopAndWait(); } catch (_) { /* Preserve the mining result. */ }
        }
      }
    }

    async function execute(task) {
      if (!task || task.action !== "gather_resource" || task.baseId !== communicationCenter.baseId) {
        throw new Error("Unsupported headquarters resource task");
      }
      const botId = String(task.targetId || "");
      const resource = task.payload?.resource;
      if (!resource || !["rock", "crystal"].includes(resource.type) ||
          !Number.isInteger(resource.tile?.x) || !Number.isInteger(resource.tile?.y) ||
          !Number.isInteger(resource.collisionTile?.x) || !Number.isInteger(resource.collisionTile?.y)) {
        throw new TypeError("Resource task contains invalid target coordinates");
      }

      let outcome = { status: "success", message: null, mined: false };
      let miningResult = null;
      try {
        miningResult = await mineResource(botId, resource, task.id);
        outcome.mined = true;
      } catch (error) {
        outcome.status = "error";
        outcome.message = String(error?.message || error || "Resource gathering failed").slice(0, 512);
      }

      const headquarters = getReturnPosition();
      let returnedToHeadquarters = false;
      if (!headquarters || !Number.isFinite(headquarters.x) || !Number.isFinite(headquarters.y)) {
        outcome.status = "error";
        outcome.message = outcome.message || "Headquarters return position is unavailable";
      } else {
        try {
          const returnMovement = await manager.moveTo(botId, Math.floor(headquarters.x), Math.floor(headquarters.y), {
            baseId: communicationCenter.baseId,
            traceContext: { source: "headquarters-bot-task", taskId: task.id, purpose: "return-to-headquarters" }
          });
          if (returnMovement?.blocked) {
            outcome.status = "error";
            outcome.message = [outcome.message, "The assigned return route was blocked"].filter(Boolean).join("; ").slice(0, 512);
          }
        } catch (error) {
          outcome.status = "error";
          outcome.message = [outcome.message, String(error?.message || error)].filter(Boolean).join("; ").slice(0, 512);
        }
      }

      const observation = manager.getObservation(botId);
      returnedToHeadquarters = Boolean(observation?.ready && headquarters &&
        observation.actor.tileX === Math.floor(headquarters.x) &&
        observation.actor.tileY === Math.floor(headquarters.y));
      if (!returnedToHeadquarters || !communicationCenter.canCommunicate({
        x: observation.actor.tileX, y: observation.actor.tileY
      })) {
        throw new Error("Bot could not return to headquarters; result report was not delivered");
      }

      const taskResult = {
        taskId: task.id,
        status: outcome.status,
        message: outcome.message,
        mined: outcome.mined,
        returnedToHeadquarters,
        resource: {
          type: resource.type,
          tile: { ...resource.tile },
          collisionTile: { ...resource.collisionTile }
        },
        miningResult,
        completedAt: new Date().toISOString()
      };
      const report = manager.sendReport(botId, { taskResult });
      if (!report?.accepted) throw new Error("Headquarters did not accept the bot's result report");
      if (outcome.status === "error") throw new Error(outcome.message || "Resource gathering failed");
      return { ...taskResult, reportQueued: true };
    }

    return Object.freeze({ execute });
  }

  namespace.BotResourceWorker = Object.freeze({ create });
})();