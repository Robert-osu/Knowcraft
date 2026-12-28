(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const baseId = String(options.baseId || "").trim();
    const getCenter = typeof options.getCenter === "function" ? options.getCenter : () => null;
    const getBots = typeof options.getBots === "function" ? options.getBots : () => [];
    const assignTask = typeof options.assignTask === "function" ? options.assignTask : () => null;
    const getSurveyOrigin = typeof options.getSurveyOrigin === "function" ? options.getSurveyOrigin : () => null;
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};
    const behaviorLibrary = namespace.BotBehaviorLibrary;
    const scanRadius = Number.isInteger(options.scanRadius) ? Math.max(1, Math.min(64, options.scanRadius)) : 16;
    const sectorWidth = scanRadius * 2 + 1;
    const maxKnowledgeAgeMs = Math.max(60000, Number(options.maxKnowledgeAgeMs) || 10 * 60 * 1000);
    if (!baseId || !getCenter || !getBots || !assignTask || !getSurveyOrigin || !behaviorLibrary) {
      throw new TypeError("Headquarters dispatcher requires base, behavior library and coordination callbacks");
    }

    const knowledgeMapApi = namespace.HeadquartersKnowledgeMap;
    if (!knowledgeMapApi) throw new Error("Headquarters knowledge map must load before the dispatcher");
    const knowledgeMap = knowledgeMapApi.create({ sessionId: options.worldSessionId });
    const knownAreas = knowledgeMap.areas;
    const knownResources = knowledgeMap.resources;

    const reservedAreas = new Map();
    const reservedResources = new Map();
    const failedAreas = new Map();
    const unavailableResources = new Set();
    const taskAssignments = new Map();
    const reportAssessments = new Map();
    const maxReportAssessments = Number.isInteger(options.maxReportAssessments)
      ? Math.max(32, Math.min(4096, options.maxReportAssessments)) : 512;
    let dispatchQueued = false;
    let destroyed = false;

    function resourceKey(resource) {
      return String(resource?.type || "") + ":" +
        String(resource?.tile?.x ?? "") + "," + String(resource?.tile?.y ?? "");
    }

    function areaBounds(map) {
      if (!map?.origin || !Number.isInteger(map.width) || !Number.isInteger(map.height) ||
          map.width < 1 || map.height < 1) return null;
      return {
        left: map.origin.x,
        top: map.origin.y,
        right: map.origin.x + map.width - 1,
        bottom: map.origin.y + map.height - 1
      };
    }

    function ingestScanReport(report, data) {
      const scan = data.scanResult;
      const scanCell = scan?.scanCell || scan?.center;
      if (!scan || !["reconnaissance", "area_reconnaissance"].includes(scan.behaviorId) || scan.status !== "success" ||
          !scanCell || !Number.isInteger(scanCell.x) || !Number.isInteger(scanCell.y) ||
          !Number.isInteger(scan.radius) || scan.radius !== scanRadius) return;

      const expectedSectorId = String(scan.sectorId || (scanCell.x + "," + scanCell.y));
      const bounds = areaBounds(data.map);
      if (!bounds || bounds.left !== scanCell.x - scanRadius ||
          bounds.top !== scanCell.y - scanRadius ||
          bounds.right !== scanCell.x + scanRadius ||
          bounds.bottom !== scanCell.y + scanRadius) return;

      const observedAt = Date.parse(scan.observedAt || data.observedAt) ||
        Number(report.receivedAt) || Date.now();
      const previousArea = knownAreas.get(expectedSectorId);
      const reportTaskId = data.taskResult?.taskId;
      const completedAreaTaskId = reservedAreas.get(expectedSectorId);
      if (completedAreaTaskId && (!reportTaskId || completedAreaTaskId === reportTaskId)) {
        reservedAreas.delete(expectedSectorId);
      }
      if (reportTaskId) taskAssignments.delete(reportTaskId);
      if (previousArea && observedAt < previousArea.observedAt) return;
      if (Date.now() - observedAt > maxKnowledgeAgeMs) return;

      knownAreas.set(expectedSectorId, {
        sectorId: expectedSectorId,
        scanCell: { ...scanCell },
        radius: scanRadius,
        bounds,
        resourceCount: Array.isArray(data.resources) ? data.resources.length : 0,
        sourceId: report.sourceId,
        observedAt,
        receivedAt: Number(report.receivedAt) || Date.now(),
        mapRevision: data.map.revision ?? null,
        mapSnapshot: Array.isArray(data.map.displayCells)
          ? {
              origin: { ...data.map.origin },
              width: data.map.width,
              height: data.map.height,
              cells: data.map.displayCells.map(row => row.slice())
            }
          : null,
        reportData: JSON.parse(JSON.stringify(data))
      });
      failedAreas.delete(expectedSectorId);

      const observedKeys = new Set();
      for (const resource of Array.isArray(data.resources) ? data.resources : []) {
        if (!["rock", "crystal"].includes(resource?.type) ||
            !Number.isInteger(resource?.tile?.x) || !Number.isInteger(resource?.tile?.y) ||
            !Number.isInteger(resource?.collisionTile?.x) || !Number.isInteger(resource?.collisionTile?.y)) continue;
        const point = resource.collisionTile;
        if (point.x < bounds.left || point.x > bounds.right ||
            point.y < bounds.top || point.y > bounds.bottom) continue;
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
            receivedAt: Number(report.receivedAt) || Date.now(),
            retryAfter: 0
          });
        }
      }

      for (const [key, resource] of knownResources) {
        const point = resource.collisionTile;
        const insideArea = point.x >= bounds.left && point.x <= bounds.right &&
          point.y >= bounds.top && point.y <= bounds.bottom;
        if (insideArea && !observedKeys.has(key) && !reservedResources.has(key) &&
            observedAt >= resource.observedAt) knownResources.delete(key);
      }
    }

    function ingestTaskResult(report, data) {
      const result = data.taskResult;
      if (!result || !result.taskId) return;
      const assignment = taskAssignments.get(result.taskId);
      if (assignment?.kind === "initial") {
        taskAssignments.delete(result.taskId);
      } else if (assignment?.kind === "resource") {
        reservedResources.delete(assignment.key);
        taskAssignments.delete(result.taskId);
      } else if (assignment?.kind === "area") {
        reservedAreas.delete(assignment.sectorId);
        taskAssignments.delete(result.taskId);
      }

      if (!result.resource || !["success", "error"].includes(result.status)) return;
      const key = resourceKey(result.resource);
      if (result.status === "success" && result.mined === true) {
        unavailableResources.add(key);
        knownResources.delete(key);
      } else {
        const known = knownResources.get(key);
        if (known) known.retryAfter = Date.now() + 15000;
      }
    }

    function assessReport(report) {
      const data = report?.rawData ?? report?.data;
      const assessment = {
        reportId: report?.reportId || (baseId + "-report-" + String(report?.sequence || "unknown")),
        sequence: report?.sequence ?? null,
        sourceId: report?.sourceId ?? null,
        receivedAt: Number(report?.receivedAt) || Date.now(),
        status: "not_applicable",
        issues: []
      };
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        assessment.status = "unusable";
        assessment.issues.push("report_payload_is_not_an_object");
        return assessment;
      }
      if (data.baseId !== baseId) {
        assessment.status = "unusable";
        assessment.issues.push("base_id_mismatch");
        return assessment;
      }
      if (data.kind !== "bot.observation") return assessment;
      if (!data.scanResult) {
        assessment.status = data.taskResult ? "usable" : "not_applicable";
        if (!data.taskResult) assessment.issues.push("observation_has_no_scan_or_task_result");
        return assessment;
      }
      const scan = data.scanResult;
      const cell = scan.scanCell || scan.center;
      if (!["reconnaissance", "area_reconnaissance"].includes(scan.behaviorId)) assessment.issues.push("unknown_scan_behavior");
      if (scan.status !== "success") assessment.issues.push("scan_not_successful");
      if (!cell || !Number.isInteger(cell.x) || !Number.isInteger(cell.y)) assessment.issues.push("scan_cell_missing_or_invalid");
      if (!Number.isInteger(scan.radius) || scan.radius !== scanRadius) assessment.issues.push("scan_radius_mismatch");
      const bounds = areaBounds(data.map);
      if (!bounds) assessment.issues.push("map_dimensions_or_origin_missing");
      else if (cell && Number.isInteger(cell.x) && Number.isInteger(cell.y) &&
          (bounds.left !== cell.x - scanRadius || bounds.top !== cell.y - scanRadius ||
           bounds.right !== cell.x + scanRadius || bounds.bottom !== cell.y + scanRadius)) {
        assessment.issues.push("map_bounds_do_not_match_scan_cell");
      }
      assessment.status = assessment.issues.length ? "partial" : "usable";
      return assessment;
    }

    function ingestReport(report) {
      if (!report || typeof report !== "object") return;
      const assessment = assessReport(report);
      reportAssessments.set(assessment.reportId, assessment);
      while (reportAssessments.size > maxReportAssessments) reportAssessments.delete(reportAssessments.keys().next().value);
      onChange({ type: "report-quality-assessed", baseId, assessment });
      const data = report.rawData ?? report.data;
      // Raw reports have already been archived by BaseCoordinationCenter.
      // This gate only controls normalized knowledge and task planning.
      if (!data || data.baseId !== baseId || data.kind !== "bot.observation") return;
      if (data.scanResult && assessment.status === "usable") ingestScanReport(report, data);
      ingestTaskResult(report, data);
    }

    function nextUnscannedArea() {
      const origin = getSurveyOrigin();
      if (!origin || !Number.isInteger(origin.x) || !Number.isInteger(origin.y)) return null;
      const maxRing = 64;
      for (let ring = 0; ring <= maxRing; ring += 1) {
        const candidates = [];
        for (let gy = -ring; gy <= ring; gy += 1) {
          for (let gx = -ring; gx <= ring; gx += 1) {
            if (Math.max(Math.abs(gx), Math.abs(gy)) !== ring) continue;
            // The HQ does not possess a map of its own sector by default.
            // Initial reconnaissance starts in an adjacent sector; only a bot report
            // may add an area to the HQ knowledge map.
            if (gx === 0 && gy === 0) continue;
            const sectorId = gx + "," + gy;
            const knownArea = knownAreas.get(sectorId);
            if ((knownArea && Date.now() - knownArea.observedAt <= maxKnowledgeAgeMs) ||
                reservedAreas.has(sectorId)) continue;
            const scanCell = {
              x: origin.x + gx * sectorWidth,
              y: origin.y + gy * sectorWidth
            };
            candidates.push({
              sectorId, scanCell,
              distance: Math.hypot(scanCell.x - origin.x, scanCell.y - origin.y)
            });
          }
        }
        if (candidates.length) {
          candidates.sort((a, b) => a.distance - b.distance ||
            a.scanCell.y - b.scanCell.y || a.scanCell.x - b.scanCell.x);
          const candidate = candidates.find(item => (failedAreas.get(item.sectorId) || 0) <= Date.now());
          if (candidate) return candidate;
        }
      }
      return null;
    }

    function assignInitialScout(bot) {
      const behavior = behaviorLibrary.get("reconnaissance");
      try {
        const task = assignTask({
          targetId: bot.id,
          action: behavior.action,
          priority: 60,
          payload: {
            behaviorId: behavior.id,
            behaviorVersion: behavior.version
          }
        });
        taskAssignments.set(task.id, { kind: "initial" });
        onChange({ type: "spawn-scan-assigned", baseId, botId: bot.id, task });
        return true;
      } catch (error) {
        onChange({ type: "spawn-scan-assignment-failed", baseId, botId: bot.id, error });
        return false;
      }
    }

    function assignScout(bot, originPosition) {
      const area = nextUnscannedArea();
      if (!area) return false;
      const behavior = behaviorLibrary.get("area_reconnaissance");
      try {
        const task = assignTask({
          targetId: bot.id,
          action: behavior.action,
          priority: 60,
          payload: {
            behaviorId: behavior.id,
            behaviorVersion: behavior.version,
            area: { sectorId: area.sectorId, scanCell: area.scanCell, radius: scanRadius }
          }
        });
        reservedAreas.set(area.sectorId, task.id);
        taskAssignments.set(task.id, { kind: "area", sectorId: area.sectorId });
        onChange({ type: "area-scan-assigned", baseId, botId: bot.id, area, task });
        return true;
      } catch (error) {
        onChange({ type: "area-scan-assignment-failed", baseId, botId: bot.id, area, error });
        failedAreas.set(area.sectorId, Date.now() + 15000);
        return false;
      }
    }

    function assignResource(bot, resource) {
      const behavior = behaviorLibrary.get("resource_gathering");
      try {
        const task = assignTask({
          targetId: bot.id,
          action: behavior.action,
          priority: 50,
          payload: {
            behaviorId: behavior.id,
            behaviorVersion: behavior.version,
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
        taskAssignments.set(task.id, { kind: "resource", key: resource.key });
        onChange({ type: "resource-gathering-assigned", baseId, botId: bot.id, resource, task });
        return true;
      } catch (error) {
        onChange({ type: "resource-gathering-assignment-failed", baseId, botId: bot.id, resource, error });
        resource.retryAfter = Date.now() + 15000;
        return false;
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
      const now = Date.now();
      for (const [key, resource] of knownResources) {
        if (now - resource.observedAt > maxKnowledgeAgeMs) knownResources.delete(key);
      }

      const activeTargets = new Set((overview.tasks || [])
        .filter(task => task.state === "queued" || task.state === "running")
        .map(task => task.targetId));
      const availableBots = getBots().filter(bot => {
        if (bot?.alive === false || bot.status !== "idle" || activeTargets.has(bot.id)) return false;
        const source = overview.sources?.find(item => item.id === bot.id);
        return Boolean(source?.executorConnected && Number(source.communication?.queued || 0) === 0);
      });
      if (!availableBots.length) return;

      const remainingBots = [...availableBots];
      if (!knowledgeMap.hasFreshSurvey(now, maxKnowledgeAgeMs)) {
        // Initial reconnaissance is required before this HQ can dispatch mining.
        if (remainingBots.length) assignInitialScout(remainingBots[0]);
        return;
      }

      const resources = [...knownResources.values()]
        .filter(resource => !reservedResources.has(resource.key) &&
          !unavailableResources.has(resource.key) && (resource.retryAfter || 0) <= now)
        .sort((a, b) => {
          const headquarters = overview.communication?.headquartersPosition || { x: 0, y: 0 };
          const distanceA = Math.hypot(a.tile.x - headquarters.x, a.tile.y - headquarters.y);
          const distanceB = Math.hypot(b.tile.x - headquarters.x, b.tile.y - headquarters.y);
          return distanceA - distanceB || a.key.localeCompare(b.key);
        });

      for (const resource of resources) {
        if (!remainingBots.length) break;
        const bot = remainingBots.shift();
        if (!assignResource(bot, resource)) remainingBots.unshift(bot);
      }

      const surveyOrigin = getSurveyOrigin();
      for (const bot of remainingBots) {
        if (!surveyOrigin) break;
        if (!assignScout(bot, surveyOrigin)) break;
      }
    }

    function handle(detail = {}) {
      if (destroyed || detail.baseId !== baseId) return false;
      if (detail.type === "report-received") ingestReport(detail.report);
      else if (detail.type === "task-failed") {
        const task = detail.task;
        const assignment = taskAssignments.get(task?.id);
        if (assignment?.kind === "initial") {
          taskAssignments.delete(task.id);
        } else if (assignment?.kind === "resource") {
          reservedResources.delete(assignment.key);
          const resource = knownResources.get(assignment.key);
          if (resource) resource.retryAfter = Date.now() + 15000;
        } else if (assignment?.kind === "area") {
          reservedAreas.delete(assignment.sectorId);
          failedAreas.set(assignment.sectorId, Date.now() + 15000);
        }
        if (task?.id) taskAssignments.delete(task.id);
      }
      scheduleDispatch();
      return true;
    }

    function getStatus() {
      return {
        baseId,
        scannedAreas: [...knownAreas.values()].map(area => ({
          ...area,
          scanCell: { ...area.scanCell },
          bounds: { ...area.bounds },
          mapSnapshot: area.mapSnapshot ? {
            ...area.mapSnapshot,
            origin: { ...area.mapSnapshot.origin },
            cells: area.mapSnapshot.cells.map(row => row.slice())
          } : null,
          reportData: area.reportData ? JSON.parse(JSON.stringify(area.reportData)) : null
        })),
        knownResources: [...knownResources.values()].map(resource => ({ ...resource,
          tile: { ...resource.tile }, collisionTile: { ...resource.collisionTile } })),
        reservedAreas: [...reservedAreas.entries()].map(([sectorId, taskId]) => ({ sectorId, taskId })),
        reservedResources: [...reservedResources.entries()].map(([key, taskId]) => ({ key, taskId })),
        unavailableResources: unavailableResources.size,
        reportAssessments: [...reportAssessments.values()].map(item => ({
          ...item, issues: item.issues.slice()
        }))
      };
    }

    return Object.freeze({
      handle,
      dispatch: scheduleDispatch,
      getStatus,
      destroy() {
        destroyed = true;
        knowledgeMap.clear();
        reservedAreas.clear();
        reservedResources.clear();
        failedAreas.clear();
        unavailableResources.clear();
        taskAssignments.clear();
        reportAssessments.clear();
      }
    });
  }

  namespace.HeadquartersResourceDispatcher = Object.freeze({ create });
})();