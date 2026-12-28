(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const id = String(options.id || "").trim();
    const baseId = String(options.baseId || "").trim();
    const getObservation = typeof options.getObservation === "function" ? options.getObservation : () => null;
    const onReport = typeof options.onReport === "function" ? options.onReport : () => {};
    const heartbeatMs = Math.max(2000, Number(options.heartbeatMs) || 5000);
    if (!id || !baseId) throw new TypeError("BotBrain requires bot and base identifiers");

    let lastReportAt = 0;
    let lastMapRevision = null;
    let destroyed = false;

    function createReport(snapshot) {
      const actor = snapshot.actor || {};
      const map = snapshot.worldMap || {};
      const resources = [];
      const obstacles = [];
      for (let row = 0; row < (map.cells || []).length; row += 1) {
        const cells = map.cells[row] || [];
        for (let column = 0; column < cells.length; column += 1) {
          const code = cells[column];
          if (code !== 1 && code !== 2 && code !== 3) continue;
          const point = {
            x: map.origin.x + column,
            y: map.origin.y + row
          };
          if (code === 1 || code === 2) {
            const anchor = map.resourceAnchors?.[point.x + "," + point.y];
            resources.push({
              type: code === 1 ? "rock" : "crystal",
              tile: anchor ? { x: anchor.x, y: anchor.y } : point,
              collisionTile: point
            });
          } else {
            obstacles.push(point);
          }
        }
      }
      return {
        kind: "bot.observation",
        botId: id,
        baseId,
        observedAt: new Date().toISOString(),
        position: {
          x: Math.round(actor.x * 100) / 100,
          y: Math.round(actor.y * 100) / 100,
          tileX: actor.tileX,
          tileY: actor.tileY,
          facingAngle: Number.isFinite(actor.facingAngle) ? actor.facingAngle : 0
        },
        movement: snapshot.movement || { moving: false, taskActive: false, target: null },
        map: {
          origin: map.origin || null,
          width: map.width || 0,
          height: map.height || 0,
          revision: map.revision ?? null
        },
        resources,
        obstacles
      };
    }

    function update(timing = {}) {
      if (destroyed) return;
      const now = performance.now();
      const snapshot = getObservation();
      if (!snapshot?.ready || !snapshot.worldMap) return;
      const revision = snapshot.worldMap.revision ?? null;
      const revisionChanged = revision !== null && revision !== lastMapRevision;
      const heartbeatDue = !lastReportAt || now - lastReportAt >= heartbeatMs;
      if ((!revisionChanged && !heartbeatDue) || (lastReportAt && now - lastReportAt < 2000)) return;
      const report = createReport(snapshot);
      lastMapRevision = revision;
      lastReportAt = now;
      onReport(report);
    }

    return Object.freeze({
      update,
      destroy() { destroyed = true; },
      getStatus: () => ({ id, baseId, lastMapRevision, lastReportAt, destroyed })
    });
  }

  namespace.BotBrain = Object.freeze({ create });
})();