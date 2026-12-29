(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const id = String(options.id || "").trim();
    const baseId = String(options.baseId || "").trim();
    const getObservation = typeof options.getObservation === "function" ? options.getObservation : () => null;
    const communicationCenter = options.communicationCenter;
    const autoReportIntervalMs = Math.max(5000, Number(options.autoReportIntervalMs) || 30000);
    const onStateChange = typeof options.onStateChange === "function" ? options.onStateChange : () => {};
    if (!id || !baseId) throw new TypeError("BotBrain requires bot and base identifiers");
    if (!communicationCenter?.terminal ||
        typeof communicationCenter.terminal.submitReport !== "function" ||
        typeof communicationCenter.terminal.getStatus !== "function" ||
        typeof communicationCenter.advanceCommunication !== "function") {
      throw new Error("BotBrain requires the terminal communication interface");
    }

    let destroyed = false;
    let lastCommunicationUpdateAt = performance.now();
    let nextAutomaticReportAt = 0;
    let state = "idle";
    let activeTask = null;
    let lastTaskResult = null;
    let communicationStatus = { active: false, connected: false, progress: 0 };

    function setState(nextState, details = {}) {
      state = nextState;
      onStateChange({
        id,
        baseId,
        state,
        activeTask: activeTask ? { id: activeTask.id, action: activeTask.action } : null,
        ...details
      });
    }

    function createReport(snapshot, details = {}) {
      const actor = snapshot.actor || {};
      const map = details.scanSnapshot?.worldMap || null;
      const resources = [];
      const resourceKeys = new Set();
      const obstacles = [];
      if (map && Array.isArray(map.cells) && map.origin) {
        const displayEncoding = map.encoding === "display";
        for (let row = 0; row < map.cells.length; row += 1) {
          const cells = map.cells[row] || [];
          for (let column = 0; column < cells.length; column += 1) {
            const code = cells[column];
            const isRock = displayEncoding ? code === 3 : code === 1;
            const isCrystal = displayEncoding ? code === 4 : code === 2;
            const isObstacle = displayEncoding ? code === 2 : code === 3;
            const point = { x: map.origin.x + column, y: map.origin.y + row };
            if (isRock || isCrystal) {
              const anchor = map.resourceAnchors?.[point.x + "," + point.y];
              const tile = anchor ? { x: anchor.x, y: anchor.y } : point;
              const type = isRock ? "rock" : "crystal";
              const key = type + ":" + tile.x + "," + tile.y;
              if (!resourceKeys.has(key)) {
                resourceKeys.add(key);
                resources.push({ type, tile, collisionTile: point });
              }
            } else if (isObstacle) {
              obstacles.push(point);
            }
          }
        }
      }
      const navigationFailure = details.navigationFailure || (details.kind ? details : null);
      const report = {
        kind: "bot.observation", botId: id, baseId, observedAt: new Date().toISOString(),
        position: { x: Math.round(actor.x * 100) / 100, y: Math.round(actor.y * 100) / 100,
          tileX: actor.tileX, tileY: actor.tileY, facingAngle: Number.isFinite(actor.facingAngle) ? actor.facingAngle : 0 },
        movement: snapshot.movement || { moving: false, taskActive: false, target: null },
        botState: state,
        resources, obstacles,
        ...(navigationFailure ? { navigationFailure } : {}),
        ...(details.scanResult ? { scanResult: details.scanResult } : {}),
        ...(details.taskResult ? { taskResult: details.taskResult } : {})
      };
      if (map && Array.isArray(map.cells)) {
        report.map = {
          origin: map.origin ? { ...map.origin } : null,
          width: map.width || 0,
          height: map.height || 0,
          revision: map.revision ?? null,
          displayCells: map.encoding === "display"
            ? map.cells
            : Array.isArray(map.displayCells) ? map.displayCells : null
        };
      }
      return report;
    }

    function requestReport(details = {}) {
      if (destroyed) throw new Error("BotBrain has been destroyed");
      const snapshot = getObservation();
      if (!snapshot?.ready || !snapshot.actor) throw new Error("Bot position observation is not available");
      if (communicationCenter.terminal.getStatus(id)?.sourceAtTerminal !== true ||
          snapshot.actor.tileX !== communicationCenter.terminal.getPosition()?.x ||
          snapshot.actor.tileY !== communicationCenter.terminal.getPosition()?.y) {
        throw new Error("Bot must be at the terminal interaction tile to submit a report");
      }
      const transfer = communicationCenter.terminal.submitReport(id, createReport(snapshot, details));
      if (transfer?.accepted) {
        nextAutomaticReportAt = Date.now() + autoReportIntervalMs;
        setState("reporting", { reportQueued: true });
      }
      return transfer;
    }

    function setTaskPhase(phase, details = {}) {
      if (!activeTask) return false;
      const allowed = new Set([
        "returning_to_headquarters",
        "returned_to_headquarters",
        "returning_to_terminal",
        "returned_to_terminal",
        "return_failed"
      ]);
      if (!allowed.has(String(phase))) throw new RangeError("Unknown bot task phase: " + phase);
      setState(String(phase), { taskId: activeTask.id, ...details });
      return true;
    }

    async function executeTask(task, handler) {
      if (destroyed) throw new Error("BotBrain has been destroyed");
      if (typeof handler !== "function") throw new TypeError("Bot task handler is required");
      if (!task || typeof task !== "object" || task.baseId !== baseId || task.targetId !== id) {
        throw new Error("Bot task identity does not match this bot and base");
      }
      if (activeTask) throw new Error("Bot is already executing a task: " + activeTask.id);
      const taskRecord = {
        id: String(task.id || ""),
        action: String(task.action || ""),
        priority: Number.isFinite(Number(task.priority)) ? Number(task.priority) : 50,
        acceptedAt: Date.now()
      };
      if (!taskRecord.id || !taskRecord.action) throw new TypeError("Bot task requires an id and action");
      activeTask = taskRecord;
      lastTaskResult = null;
      setState("working", { taskId: taskRecord.id, action: taskRecord.action });
      try {
        const result = await handler(task);
        const resultSummary = result && typeof result === "object" ? {
          behaviorId: result.behaviorId || null,
          status: result.status || "completed",
          returnedToHeadquarters: result.returnedToHeadquarters === true,
          returnedToTerminal: result.returnedToTerminal === true,
          returnPosition: result.returnPosition && Number.isInteger(result.returnPosition.x) &&
            Number.isInteger(result.returnPosition.y) ? { ...result.returnPosition } : null,
          finalPosition: result.finalPosition && Number.isInteger(result.finalPosition.x) &&
            Number.isInteger(result.finalPosition.y) ? { ...result.finalPosition } : null,
          message: result.message || null
        } : null;
        lastTaskResult = {
          taskId: taskRecord.id,
          status: "completed",
          finishedAt: Date.now(),
          ...(resultSummary ? { result: resultSummary } : {})
        };
        setState("idle", { taskId: taskRecord.id, outcome: "completed" });
        return result;
      } catch (error) {
        lastTaskResult = {
          taskId: taskRecord.id,
          status: "failed",
          finishedAt: Date.now(),
          error: String(error?.message || error || "Bot task failed").slice(0, 512)
        };
        setState("idle", { taskId: taskRecord.id, outcome: "failed", error: lastTaskResult.error });
        throw error;
      } finally {
        activeTask = null;
      }
    }

    function update() {
      if (destroyed) return;
      const snapshot = getObservation();
      if (!snapshot?.ready || !snapshot.actor) return;
      const now = performance.now();
      const elapsedMs = Math.max(0, now - lastCommunicationUpdateAt);
      lastCommunicationUpdateAt = now;
      communicationStatus = communicationCenter.advanceCommunication(
        id, { x: snapshot.actor.tileX, y: snapshot.actor.tileY }, elapsedMs
      );

      const queueStatus = communicationCenter.getCommunicationStatus?.(id);
      if (state === "reporting" && Number(queueStatus?.queued || 0) === 0) {
        setState(activeTask ? "working" : "idle", { reportDelivered: true });
      }
      // Bots periodically report what they have actually observed. They do not
      // inspect the world outside their local observation snapshot.
      if (activeTask || state === "reporting" || Date.now() < nextAutomaticReportAt) return;
      if (communicationCenter.terminal.getStatus(id)?.sourceAtTerminal !== true) return;
      if (!communicationStatus.connected || Number(queueStatus?.queued || 0) > 0) return;
      try {
        requestReport();
      } catch (_) {
        // A temporarily unavailable radio link or observation must not stop
        // the bot's processor; the next update will retry when conditions allow.
      }
    }

    return Object.freeze({
      update,
      requestReport,
      executeTask,
      setTaskPhase,
      destroy() {
        destroyed = true;
        activeTask = null;
        setState("destroyed");
      },
      getStatus: () => ({
        id,
        baseId,
        state,
        activeTask: activeTask ? { ...activeTask } : null,
        lastTaskResult: lastTaskResult ? { ...lastTaskResult } : null,
        communication: { ...communicationStatus },
        destroyed
      })
    });
  }

  namespace.BotBrain = Object.freeze({ create });
})();