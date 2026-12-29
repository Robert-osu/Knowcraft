(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const durationSeconds = namespace.WorldSkills?.getOperationDurationSeconds("scan_territory");
    const subscribeFrame = typeof options.subscribeFrame === "function" ? options.subscribeFrame : null;
    const startMovementLoop = typeof options.startMovementLoop === "function" ? options.startMovementLoop : () => {};
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || !subscribeFrame) {
      throw new Error("Territory scan requires the shared skill catalog and world frame loop");
    }

    async function scan(config = {}) {
      const actor = config.actor;
      const getObservation = typeof config.getObservation === "function" ? config.getObservation : null;
      const radius = Number(config.radius);
      if (!actor || !getObservation || !Number.isInteger(radius) || radius < 1 || radius > 64) {
        throw new TypeError("Territory scan requires an actor, observation source and valid radius");
      }

      const initial = getObservation();
      if (!initial?.ready || !initial.actor || !initial.worldMap) {
        throw new Error("Territory scan observation is unavailable");
      }
      const scanCell = config.scanCell || config.center || { x: initial.actor.tileX, y: initial.actor.tileY };
      if (!Number.isInteger(scanCell.x) || !Number.isInteger(scanCell.y) ||
          initial.actor.tileX !== scanCell.x || initial.actor.tileY !== scanCell.y) {
        throw new Error("Actor must stand on the assigned scan cell");
      }

      let elapsedSeconds = 0;
      let unsubscribe = null;
      let timeoutId = 0;
      let settled = false;
      let resolveScan;
      let rejectScan;
      const scanPromise = new Promise((resolve, reject) => {
        resolveScan = resolve;
        rejectScan = reject;
      });
      const finish = (error) => {
        if (settled) return;
        settled = true;
        if (error) rejectScan(error);
        else resolveScan();
      };

      const signal = config.signal;
      const abort = () => finish(new DOMException("Territory scan cancelled", "AbortError"));
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
      unsubscribe = subscribeFrame((_timestamp, deltaSeconds) => {
        elapsedSeconds += Math.max(0, Number(deltaSeconds) || 0);
        config.onProgress?.(Math.min(1, elapsedSeconds / durationSeconds));
        if (elapsedSeconds >= durationSeconds) finish();
      });
      const watchdogMs = Math.max(60000, Math.ceil(durationSeconds * 5000));
      timeoutId = window.setTimeout(() => finish(new Error("Territory scan timed out after " + watchdogMs + " ms")), watchdogMs);
      startMovementLoop();
      try {
        await scanPromise;
      } finally {
        window.clearTimeout(timeoutId);
        signal?.removeEventListener("abort", abort);
        unsubscribe?.();
      }

      const snapshot = getObservation();
      if (!snapshot?.ready || !snapshot.actor || !snapshot.worldMap ||
          snapshot.actor.tileX !== scanCell.x || snapshot.actor.tileY !== scanCell.y) {
        throw new Error("Actor left the assigned scan cell or its observation became unavailable");
      }
      const map = snapshot.worldMap;
      const expectedWidth = radius * 2 + 1;
      if (map.width !== expectedWidth || map.height !== expectedWidth ||
          map.origin?.x !== scanCell.x - radius || map.origin?.y !== scanCell.y - radius) {
        throw new Error("Territory scan did not produce the requested square map");
      }

      const scanResult = {
        behaviorId: String(config.behaviorId || "area_reconnaissance"),
        status: "success",
        sectorId: String(config.sectorId || (scanCell.x + "," + scanCell.y)),
        scanCell: { x: scanCell.x, y: scanCell.y },
        radius,
        observedAt: new Date().toISOString(),
        mapRevision: map.revision ?? null
      };
      actor.territorySnapshot = {
        ...snapshot,
        scanResult
      };
      config.onProgress?.(1);
      return { scanSnapshot: snapshot, scanResult };
    }

    return Object.freeze({ scan, durationSeconds });
  }

  namespace.WorldTerritoryScan = Object.freeze({ create });
})();
