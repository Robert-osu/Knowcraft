(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const baseId = String(options.baseId || "").trim();
    const getCenter = typeof options.getCenter === "function" ? options.getCenter : () => null;
    const getBots = typeof options.getBots === "function" ? options.getBots : () => [];
    const assignTask = typeof options.assignTask === "function" ? options.assignTask : () => null;
    const onError = typeof options.onError === "function" ? options.onError : () => {};
    if (!baseId || !getCenter || !getBots || !assignTask) {
      throw new TypeError("Headquarters resource dispatcher requires a base and coordination callbacks");
    }

    const knownResources = new Map();
    const reservedResources = new Map();
    const unavailableResources = new Set();
    let dispatchQueued = false;
    let destroyed = false;
    const maxKnowledgeAgeMs = Math.max(60000, Number(options.maxKnowledgeAgeMs) || 10 * 60 * 1000);

    function resourceKey(resource) {
      return String(resource?.type || "") + ":" +
        String(resource?.tile?.x ?? "") + "," + String(resource?.tile?.y ?? "");
    }

    function ingestReport(report) {
      const data = report?.data;
      if (!data || data.baseId !== baseId || data.kind !== "bot.observation") return;
      const observedAt = Date.parse(data.observedAt) || Number(report.receivedAt) || Date.now();
      const observedKeys = new Set();
      for (const resource of Array.isArray(data.resources) ? data.resources : []) {
        if (!["rock", "crystal"].includes(resource?.type) ||
            !Number.isInteger(resource?.tile?.x) || !Number.isInteger(resource?.tile?.y) ||
            !Number.isInteger(resource?.collisionTile?.x) || !Number.isInteger(resource?.collisionTile?.y)) continue;
        const key = resourceKey(resource);
        observedKeys.add(key);
        if (unavailableResources.has(key) || reservedResources.has(key)) continue;
        const previous = knownResources.get(key);
        if (!previous || observedAt >= previous.observedAt) {
          knownResources.set(key, {
            key,
            type: resource.type,
            tile: { ...resource.tile },
            collisionTile: { ...resource.collisionTile },
            sourceId: report.sourceId,
            observedAt,
            receivedAt: Number(report.receivedAt) || Date.now()
          });
        }
      }

      const map = data.map;
      if (map?.origin && Number.isInteger(map.width) && Number.isInteger(map.height)) {
        const left = map.origin.x;
        const top = map.origin.y;
        const right = left + map.width - 1;
        const bottom = top + map.height - 1;
        for (const [key, resource] of knownResources) {
          const point = resource.collisionTile;
          const insideObservedArea = point.x >= left && point.x <= right &&
            point.y >= top && point.y <= bottom;
          if (insideObservedArea && !observedKeys.has(key) && !reservedResources.has(key)) {
            knownResources.delete(key);
          }
        }
      }

      const outcome = data.taskResult;
      if (outcome && outcome.resource && ["success", "error"].includes(outcome.status)) {
        const key = resourceKey(outcome.resource);
        reservedResources.delete(key);
        unavailableResources.add(key);
        knownResources.delete(key);
      }
    }

    function scheduleDispatch() {
      if (dispatchQueued || destroyed) return;
      dispatchQueued = true;
      Promise.resolve().then(() => {
        dispatchQueued = false;
        if (!destroyed) dispatch();
      });
    }

    function dispatch() {
      const center = getCenter();
      if (!center) return;
      const overview = center.getOverview();
      const headquarters = overview?.communication?.headquartersPosition;
      if (!headquarters) return;
      const now = Date.now();
      for (const [key, resource] of knownResources) {
        if (now - resource.receivedAt > maxKnowledgeAgeMs) knownResources.delete(key);
      }

      const activeTargets = new Set((overview.tasks || [])
        .filter(task => task.state === "queued" || task.state === "running")
        .map(task => task.targetId));
      const availableBots = getBots().filter(bot => {
        if (bot?.alive === false || bot.status !== "idle" || activeTargets.has(bot.id)) return false;
        const source = overview.sources?.find(item => item.id === bot.id);
        return Boolean(source?.executorConnected && Number(source.communication?.queued || 0) === 0);
      });
      if (!availableBots.length || !knownResources.size) return;

      const candidates = [...knownResources.values()]
        .filter(resource => !reservedResources.has(resource.key) && !unavailableResources.has(resource.key))
        .sort((a, b) => {
          const distanceA = Math.hypot(a.tile.x - headquarters.x, a.tile.y - headquarters.y);
          const distanceB = Math.hypot(b.tile.x - headquarters.x, b.tile.y - headquarters.y);
          return distanceA - distanceB || a.key.localeCompare(b.key);
        });

      for (const bot of availableBots) {
        const resource = candidates.find(item => !reservedResources.has(item.key));
        if (!resource) break;
        try {
          const task = assignTask({
            targetId: bot.id,
            action: "gather_resource",
            priority: 50,
            payload: {
              resource: {
                type: resource.type,
                tile: { ...resource.tile },
                collisionTile: { ...resource.collisionTile },
                sourceId: resource.sourceId,
                observedAt: new Date(resource.observedAt).toISOString()
              }
            }
          });
          reservedResources.set(resource.key, task.id);
          onError(null, { type: "task-assigned", baseId, botId: bot.id, resource, task });
        } catch (error) {
          onError(error, { type: "task-assignment-failed", baseId, botId: bot.id, resource });
        }
      }
    }

    function handle(detail = {}) {
      if (destroyed || detail.baseId !== baseId || detail.type !== "report-received") return false;
      ingestReport(detail.report);
      scheduleDispatch();
      return true;
    }

    function getStatus() {
      return {
        baseId,
        knownResources: knownResources.size,
        reservedResources: [...reservedResources.entries()].map(([key, taskId]) => ({ key, taskId })),
        unavailableResources: unavailableResources.size
      };
    }

    return Object.freeze({
      handle,
      dispatch: scheduleDispatch,
      getStatus,
      destroy() {
        destroyed = true;
        knownResources.clear();
        reservedResources.clear();
        unavailableResources.clear();
      }
    });
  }

  namespace.HeadquartersResourceDispatcher = Object.freeze({ create });
})();