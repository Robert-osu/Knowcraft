(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const id = String(options.id || "").trim();
    const baseId = String(options.baseId || "").trim();
    const getObservation = typeof options.getObservation === "function" ? options.getObservation : () => null;
    const communicationCenter = options.communicationCenter;
    if (!id || !baseId) throw new TypeError("BotBrain requires bot and base identifiers");
    if (!communicationCenter || typeof communicationCenter.beginReportTransfer !== "function" ||
        typeof communicationCenter.advanceCommunication !== "function") throw new Error("BotBrain requires a headquarters communication channel");

    let destroyed = false;
    let lastCommunicationUpdateAt = performance.now();
    let communicationStatus = { active: false, connected: false, progress: 0 };

    function createReport(snapshot, navigationFailure = null) {
      const actor = snapshot.actor || {};
      const map = snapshot.worldMap || {};
      const resources = [];
      const obstacles = [];
      for (let row = 0; row < (map.cells || []).length; row += 1) {
        const cells = map.cells[row] || [];
        for (let column = 0; column < cells.length; column += 1) {
          const code = cells[column];
          if (code !== 1 && code !== 2 && code !== 3) continue;
          const point = { x: map.origin.x + column, y: map.origin.y + row };
          if (code === 1 || code === 2) {
            const anchor = map.resourceAnchors?.[point.x + "," + point.y];
            resources.push({ type: code === 1 ? "rock" : "crystal",
              tile: anchor ? { x: anchor.x, y: anchor.y } : point, collisionTile: point });
          } else obstacles.push(point);
        }
      }
      return { kind: "bot.observation", botId: id, baseId, observedAt: new Date().toISOString(),
        position: { x: Math.round(actor.x * 100) / 100, y: Math.round(actor.y * 100) / 100,
          tileX: actor.tileX, tileY: actor.tileY, facingAngle: Number.isFinite(actor.facingAngle) ? actor.facingAngle : 0 },
        movement: snapshot.movement || { moving: false, taskActive: false, target: null },
        map: { origin: map.origin || null, width: map.width || 0, height: map.height || 0, revision: map.revision ?? null },
        resources, obstacles, ...(navigationFailure ? { navigationFailure } : {}) };
    }

    function requestReport(navigationFailure = null) {
      if (destroyed) throw new Error("BotBrain has been destroyed");
      const snapshot = getObservation();
      if (!snapshot?.ready || !snapshot.worldMap) throw new Error("Bot observation is not available");
      if (!communicationCenter.canCommunicate?.({ x: snapshot.actor.tileX, y: snapshot.actor.tileY })) {
        throw new Error("Headquarters is outside the bot communication radius");
      }
      return communicationCenter.beginReportTransfer(id, createReport(snapshot, navigationFailure));
    }

    function update(timing = {}) {
      if (destroyed) return;
      const snapshot = getObservation();
      if (!snapshot?.ready || !snapshot.actor) return;
      const now = performance.now();
      const elapsedMs = Math.max(0, now - lastCommunicationUpdateAt);
      lastCommunicationUpdateAt = now;
      communicationStatus = communicationCenter.advanceCommunication(
        id, { x: snapshot.actor.tileX, y: snapshot.actor.tileY }, elapsedMs
      );
    }

    return Object.freeze({
      update,
      requestReport,
      destroy() { destroyed = true; },
      getStatus: () => ({ id, baseId, communication: { ...communicationStatus }, destroyed })
    });
  }

  namespace.BotBrain = Object.freeze({ create });
})();