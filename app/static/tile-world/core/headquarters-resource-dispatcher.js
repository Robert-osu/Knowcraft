(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const baseId = String(options.baseId || "").trim();
    const getCenter = typeof options.getCenter === "function" ? options.getCenter : () => null;
    const getBots = typeof options.getBots === "function" ? options.getBots : () => [];
    const assignTask = typeof options.assignTask === "function" ? options.assignTask : () => null;
    const getSurveyOrigin = typeof options.getSurveyOrigin === "function" ? options.getSurveyOrigin : () => null;
    const getHeadquartersReturnPosition = typeof options.getHeadquartersReturnPosition === "function" ? options.getHeadquartersReturnPosition : () => null;
    const getDispatchOrigin = typeof options.getDispatchOrigin === "function" ? options.getDispatchOrigin : getHeadquartersReturnPosition;
    const tileSize = Math.max(1, Number(options.tileSize) || 32);
    const pathfinder = namespace.AgentPathfinder;
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};
    const profiler = window.KnowcraftWorldProfiler;
    const measureStage = (name, callback) => profiler?.measure
      ? profiler.measure(name, callback, { baseId }) : callback();
    function emitDiagnostic(stage, details = {}) {
      onChange({ type: "dispatch-diagnostic", baseId,
        diagnostic: { stage, at: new Date().toISOString(), ...details } });
    }
    const behaviorLibrary = namespace.BotBehaviorLibrary;
    const scanRadius = Number.isInteger(options.scanRadius) ? Math.max(1, Math.min(64, options.scanRadius)) : 16;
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

    function cloneAssignment(assignment) {
      return JSON.parse(JSON.stringify(assignment));
    }

    function registerAssignment(task, details) {
      const assignment = {
        taskId: task.id,
        baseId,
        botId: task.targetId,
        kind: details.kind,
        action: task.action,
        behaviorId: details.behaviorId || null,
        target: details.target ? JSON.parse(JSON.stringify(details.target)) : null,
        route: Array.isArray(details.route) ? details.route.map(point => ({ x: point.x, y: point.y })) : null,
        returnRoute: Array.isArray(details.returnRoute)
          ? details.returnRoute.map(point => ({ x: point.x, y: point.y })) : null,
        status: "assigned",
        assignedAt: Date.now(),
        startedAt: null,
        finishedAt: null,
        result: null,
        error: null,
        reportId: null,
        reportedAt: null
      };
      taskAssignments.set(task.id, assignment);
      while (taskAssignments.size > 512) {
        const removableId = [...taskAssignments.entries()]
          .find(([, item]) => item.status === "completed" || item.status === "error")?.[0];
        if (!removableId) break;
        taskAssignments.delete(removableId);
      }
      onChange({ type: "assignment-created", baseId, assignment: cloneAssignment(assignment) });
      return assignment;
    }

    function updateAssignment(taskId, changes) {
      const assignment = taskAssignments.get(String(taskId || ""));
      if (!assignment) return null;
      Object.assign(assignment, changes);
      onChange({ type: "assignment-updated", baseId, assignment: cloneAssignment(assignment) });
      return assignment;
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


    function buildKnowledgeSnapshot() {
      const areas = [...knownAreas.values()]
        .filter(area => area.mapSnapshot && Date.now() - area.observedAt <= maxKnowledgeAgeMs)
        .sort((a, b) => a.observedAt - b.observedAt);
      if (!areas.length) return null;
      const left = Math.min(...areas.map(area => area.mapSnapshot.origin.x));
      const top = Math.min(...areas.map(area => area.mapSnapshot.origin.y));
      const right = Math.max(...areas.map(area => area.mapSnapshot.origin.x + area.mapSnapshot.width - 1));
      const bottom = Math.max(...areas.map(area => area.mapSnapshot.origin.y + area.mapSnapshot.height - 1));
      const width = right - left + 1;
      const height = bottom - top + 1;
      if (width < 1 || height < 1 || width * height > 262144) return null;
      const cells = Array.from({ length: height }, () => Array(width).fill(5));
      for (const area of areas) {
        const map = area.mapSnapshot;
        for (let y = 0; y < map.height; y += 1) {
          const row = map.cells[y] || [];
          for (let x = 0; x < map.width; x += 1) {
            const code = row[x];
            if (!Number.isInteger(code)) continue;
            cells[map.origin.y + y - top][map.origin.x + x - left] = code;
          }
        }
      }
      return { origin: { x: left, y: top }, width, height, cells, encoding: "display" };
    }

    function findKnownRoute(map, start, goal) {
      if (!map || !pathfinder?.findPath) return null;
      const result = pathfinder.findPath(map, start, goal);
      return result?.found && Array.isArray(result.path) && result.path.length ? result : null;
    }

    function findResourceRoutes(resource, map = buildKnowledgeSnapshot()) {
      const headquarters = getHeadquartersReturnPosition();
      const start = getDispatchOrigin();
      const target = resource?.collisionTile;
      if (!map || !start || !headquarters ||
          !Number.isInteger(start.x) || !Number.isInteger(start.y) ||
          !Number.isInteger(headquarters.x) || !Number.isInteger(headquarters.y) ||
          !target || !Number.isInteger(target.x) || !Number.isInteger(target.y)) return null;
      const adjacent = [
        { x: target.x, y: target.y - 1 },
        { x: target.x + 1, y: target.y },
        { x: target.x, y: target.y + 1 },
        { x: target.x - 1, y: target.y }
      ];
      const candidates = [];
      let outboundReachable = 0;
      let returnReachable = 0;
      for (const point of adjacent) {
        const outbound = findKnownRoute(map, start, point);
        if (!outbound) continue;
        outboundReachable += 1;
        const headquartersToResource = findKnownRoute(map, headquarters, point);
        if (!headquartersToResource) continue;
        returnReachable += 1;
        candidates.push({
          approachTile: { x: point.x, y: point.y },
          route: outbound.path.map(cell => ({ x: cell.x, y: cell.y })),
          returnRoute: headquartersToResource.path.slice().reverse().map(cell => ({ x: cell.x, y: cell.y })),
          cost: outbound.cost + headquartersToResource.cost
        });
      }
      candidates.sort((a, b) => a.cost - b.cost);
      if (!candidates.length) {
        emitDiagnostic("resource-route-unavailable", {
          resource: { key: resource.key, type: resource.type, tile: resource.tile, collisionTile: target },
          reason: "no-adjacent-tile-has-both-outbound-and-return-route",
          dispatchOrigin: start, headquarters,
          map: { origin: map.origin, width: map.width, height: map.height },
          adjacentCandidates: adjacent, outboundReachable, returnReachable
        });
        return null;
      }
      emitDiagnostic("resource-route-found", {
        resource: { key: resource.key, type: resource.type, tile: resource.tile, collisionTile: target },
        dispatchOrigin: start, approachTile: candidates[0].approachTile,
        outboundSteps: Math.max(0, candidates[0].route.length - 1),
        returnSteps: Math.max(0, candidates[0].returnRoute.length - 1)
      });
      return candidates[0];
    }

    function ingestScanReport(report, data) {
      return measureStage("report.scan-ingest", () => ingestScanReportImpl(report, data));
    }

    function ingestScanReportImpl(report, data) {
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
      return measureStage("report.task-result", () => ingestTaskResultImpl(report, data));
    }

    function ingestTaskResultImpl(report, data) {
      const result = data.taskResult;
      if (!result || !result.taskId) return;
      const assignment = taskAssignments.get(result.taskId);
      if (assignment?.kind === "resource") reservedResources.delete(assignment.key);
      else if (assignment?.kind === "area") reservedAreas.delete(assignment.sectorId);

      const completedAt = Date.parse(result.completedAt) || Date.now();
      if (assignment) {
        updateAssignment(result.taskId, {
          status: result.status === "success" && result.returnedToTerminal === true ? "completed" : "error",
          finishedAt: completedAt,
          result: JSON.parse(JSON.stringify(result)),
          reportId: report.reportId || null,
          reportedAt: Number(report.receivedAt) || Date.now(),
          error: result.status === "error" ? String(result.message || "Bot reported task error").slice(0, 512) : null
        });
      }

      if (!result.resource || !["success", "error"].includes(result.status)) return;
      const key = resourceKey(result.resource);
      if (result.targetDepleted === true || (result.status === "success" && result.mined === true)) {
        unavailableResources.add(key);
        knownResources.delete(key);
      } else {
        const known = knownResources.get(key);
        if (known) known.retryAfter = Date.now() + 15000;
      }
    }

    function assessReport(report) {
      return measureStage("report.assessment", () => assessReportImpl(report));
    }

    function assessReportImpl(report) {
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
      return measureStage("report.dispatcher-ingest", () => ingestReportImpl(report));
    }

    function ingestReportImpl(report) {
      if (!report || typeof report !== "object") return;
      const assessment = assessReport(report);
      reportAssessments.set(assessment.reportId, assessment);
      while (reportAssessments.size > maxReportAssessments) reportAssessments.delete(reportAssessments.keys().next().value);
      onChange({ type: "report-quality-assessed", baseId, assessment });
      const data = report.rawData ?? report.data;
      emitDiagnostic("report-ingested", {
        reportId: assessment.reportId, sourceId: assessment.sourceId,
        quality: assessment.status, issues: assessment.issues,
        kind: data?.kind || null, hasTaskResult: Boolean(data?.taskResult),
        taskResultStatus: data?.taskResult?.status || null,
        scan: data?.scanResult ? {
          behaviorId: data.scanResult.behaviorId, status: data.scanResult.status,
          scanCell: data.scanResult.scanCell || data.scanResult.center || null,
          radius: data.scanResult.radius
        } : null,
        map: data?.map ? {
          origin: data.map.origin || null, width: data.map.width || null,
          height: data.map.height || null, hasDisplayCells: Array.isArray(data.map.displayCells)
        } : null,
        resourceCount: Array.isArray(data?.resources) ? data.resources.length : null
      });
      // Raw reports have already been archived by BaseCoordinationCenter.
      // This gate only controls normalized knowledge and task planning.
      if (!data || data.baseId !== baseId || data.kind !== "bot.observation") {
        emitDiagnostic("report-ignored", { reportId: assessment.reportId, reason: "payload-base-or-kind-mismatch" });
        return;
      }
      if (data.scanResult && assessment.status === "usable") {
        ingestScanReport(report, data);
        emitDiagnostic("scan-ingest-result", {
          reportId: assessment.reportId, knownAreaCount: knownAreas.size,
          knownResourceCount: knownResources.size
        });
      }
      ingestTaskResult(report, data);
    }


    function nextUnscannedArea(map = buildKnowledgeSnapshot()) {
      const headquarters = getHeadquartersReturnPosition();
      const start = getDispatchOrigin();
      const origin = getSurveyOrigin();
      if (!map || !start || !headquarters || !origin ||
          !Number.isInteger(start.x) || !Number.isInteger(start.y) ||
          !Number.isInteger(origin.x) || !Number.isInteger(origin.y) ||
          !Number.isInteger(headquarters.x) || !Number.isInteger(headquarters.y)) return null;
      const knownCenters = new Set([...knownAreas.values()].map(area => area.scanCell.x + "," + area.scanCell.y));
      const directions = [[0,-1],[1,0],[0,1],[-1,0]];
      const candidates = [];
      for (let y = 0; y < map.height; y += 1) {
        for (let x = 0; x < map.width; x += 1) {
          if (map.cells[y][x] !== 0 && map.cells[y][x] !== 1) continue;
          const point = { x: map.origin.x + x, y: map.origin.y + y };
          const key = point.x + "," + point.y;
          const sectorId = "frontier:" + key;
          if (knownCenters.has(key) || reservedAreas.has(sectorId) ||
              (failedAreas.get(sectorId) || 0) > Date.now()) continue;
          const frontierCell = directions.some(([dx,dy]) => {
            const nx = x + dx, ny = y + dy;
            return ny < 0 || nx < 0 || ny >= map.height || nx >= map.width || map.cells[ny][nx] === 5;
          });
          if (!frontierCell) continue;
          candidates.push({
            sectorId,
            scanCell: point,
            expansion: Math.hypot(point.x - origin.x, point.y - origin.y)
          });
        }
      }
      candidates.sort((a, b) => b.expansion - a.expansion ||
        a.scanCell.y - b.scanCell.y || a.scanCell.x - b.scanCell.x);
      for (const candidate of candidates) {
        const route = findKnownRoute(map, start, candidate.scanCell);
        const returnRoute = findKnownRoute(map, headquarters, candidate.scanCell);
        if (!route || route.path.length < 2 || !returnRoute) continue;
        return {
          ...candidate,
          route: route.path.map(cell => ({ x: cell.x, y: cell.y })),
          returnRoute: returnRoute.path.slice().reverse().map(cell => ({ x: cell.x, y: cell.y })),
          cost: route.cost + returnRoute.cost
        };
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
        registerAssignment(task, {
          kind: "initial",
          behaviorId: behavior.id,
          target: { kind: "headquarters-surroundings", radius: scanRadius }
        });
        onChange({ type: "spawn-scan-assigned", baseId, botId: bot.id, task });
        return true;
      } catch (error) {
        onChange({ type: "spawn-scan-assignment-failed", baseId, botId: bot.id, error });
        return false;
      }
    }

    function assignScout(bot, map) {
      const area = nextUnscannedArea(map);
      if (!area) {
        emitDiagnostic("area-scout-unavailable", {
          reason: "no-reachable-unscanned-frontier",
          map: map ? { origin: map.origin, width: map.width, height: map.height } : null,
          knownAreaCount: knownAreas.size, reservedAreaCount: reservedAreas.size,
          dispatchOrigin: getDispatchOrigin(), headquarters: getHeadquartersReturnPosition()
        });
        return false;
      }
      const behavior = behaviorLibrary.get("area_reconnaissance");
      try {
        const task = assignTask({
          targetId: bot.id,
          action: behavior.action,
          priority: 60,
          payload: {
            behaviorId: behavior.id,
            behaviorVersion: behavior.version,
            area: { sectorId: area.sectorId, scanCell: area.scanCell, radius: scanRadius },
            route: area.route,
            returnRoute: area.returnRoute
          }
        });
        reservedAreas.set(area.sectorId, task.id);
        registerAssignment(task, {
          kind: "area",
          behaviorId: behavior.id,
          target: { sectorId: area.sectorId, scanCell: area.scanCell, radius: scanRadius },
          route: area.route,
          returnRoute: area.returnRoute
        });
        onChange({ type: "area-scan-assigned", baseId, botId: bot.id, area, task });
        return true;
      } catch (error) {
        onChange({ type: "area-scan-assignment-failed", baseId, botId: bot.id, area, error });
        failedAreas.set(area.sectorId, Date.now() + 15000);
        return false;
      }
    }

    function assignResource(bot, resource, map) {
      const behavior = behaviorLibrary.get("resource_gathering");
      const routes = findResourceRoutes(resource, map);
      if (!routes) {
        resource.retryAfter = Date.now() + 5000;
        return false;
      }
      try {
        const task = assignTask({
          targetId: bot.id,
          action: behavior.action,
          priority: 50,
          payload: {
            behaviorId: behavior.id,
            behaviorVersion: behavior.version,
            route: routes.route,
            returnRoute: routes.returnRoute,
            resource: {
              type: resource.type,
              tile: { ...resource.tile },
              collisionTile: { ...resource.collisionTile },
              approachTile: { ...routes.approachTile },
              sourceId: resource.sourceId,
              observedAt: new Date(resource.observedAt).toISOString()
            }
          }
        });
        reservedResources.set(resource.key, task.id);
        registerAssignment(task, {
          kind: "resource",
          behaviorId: behavior.id,
          target: {
            type: resource.type,
            tile: { ...resource.tile },
            collisionTile: { ...resource.collisionTile },
            approachTile: { ...routes.approachTile },
            sourceId: resource.sourceId
          },
          route: routes.route,
          returnRoute: routes.returnRoute
        });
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
      if (!center) {
        emitDiagnostic("dispatch-stopped", { reason: "coordination-center-unavailable" });
        return;
      }
      const overview = center.getOverview();
      const now = Date.now();
      for (const [key, resource] of knownResources) {
        if (now - resource.observedAt > maxKnowledgeAgeMs) knownResources.delete(key);
      }

      const activeTargets = new Set((overview.tasks || [])
        .filter(task => task.state === "queued" || task.state === "running")
        .map(task => task.targetId));
      const bots = getBots();
      const availability = bots.map(bot => {
        const source = overview.sources?.find(item => item.id === bot.id);
        return {
          botId: bot?.id || null, activeTask: activeTargets.has(bot?.id),
          executorConnected: Boolean(source?.executorConnected),
          queuedTransfers: Number(source?.communication?.queued || 0),
          communicationDirection: source?.communication?.direction || null
        };
      });
      const availableBots = bots.filter(bot => {
        if (!bot?.id || activeTargets.has(bot.id)) return false;
        const source = overview.sources?.find(item => item.id === bot.id);
        return Boolean(source?.executorConnected && Number(source.communication?.queued || 0) === 0);
      });
      emitDiagnostic("dispatch-availability", {
        bots: availability,
        taskStates: (overview.tasks || []).map(task => ({ id: task.id, targetId: task.targetId, state: task.state })),
        availableBotIds: availableBots.map(bot => bot.id)
      });
      if (!availableBots.length) {
        emitDiagnostic("dispatch-stopped", { reason: "no-available-bots" });
        return;
      }

      const remainingBots = [...availableBots];
      const hasFreshSurvey = knowledgeMap.hasFreshSurvey(now, maxKnowledgeAgeMs);
      emitDiagnostic("dispatch-knowledge", {
        hasFreshSurvey, knownAreaCount: knownAreas.size,
        knownResourceCount: knownResources.size, reservedResourceCount: reservedResources.size,
        unavailableResourceCount: unavailableResources.size,
        dispatchOrigin: getDispatchOrigin(), headquarters: getHeadquartersReturnPosition(),
        surveyOrigin: getSurveyOrigin()
      });
      if (!hasFreshSurvey) {
        const assigned = remainingBots.length ? assignInitialScout(remainingBots[0]) : false;
        emitDiagnostic("dispatch-stopped", { reason: "fresh-survey-required", initialScoutAssigned: assigned });
        return;
      }

      const routeKnowledge = buildKnowledgeSnapshot();
      if (!routeKnowledge) {
        emitDiagnostic("dispatch-stopped", { reason: "knowledge-snapshot-unavailable", knownAreaCount: knownAreas.size });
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
      emitDiagnostic("dispatch-candidates", {
        map: { origin: routeKnowledge.origin, width: routeKnowledge.width, height: routeKnowledge.height },
        knownResourceCount: knownResources.size,
        eligibleResources: resources.map(resource => ({
          key: resource.key, type: resource.type, tile: resource.tile, collisionTile: resource.collisionTile
        })),
        reservedResourceCount: reservedResources.size,
        unavailableResourceCount: unavailableResources.size
      });

      for (const resource of resources) {
        if (!remainingBots.length) break;
        const bot = remainingBots.shift();
        if (!assignResource(bot, resource, routeKnowledge)) remainingBots.unshift(bot);
      }

      const surveyOrigin = getSurveyOrigin();
      let scoutsAssigned = 0;
      for (const bot of remainingBots) {
        if (!surveyOrigin) break;
        if (!assignScout(bot, routeKnowledge)) break;
        scoutsAssigned += 1;
      }
      emitDiagnostic("dispatch-finished", {
        remainingBotIds: remainingBots.map(bot => bot.id), scoutsAssigned,
        reservedResourceCount: reservedResources.size, reservedAreaCount: reservedAreas.size,
        knownResourceCount: knownResources.size
      });
    }

    function handle(detail = {}) {
      if (destroyed || detail.baseId !== baseId) return false;
      if (detail.type === "report-received") ingestReport(detail.report);
      else if (detail.type === "task-started") {
        updateAssignment(detail.task?.id, {
          status: "executing",
          startedAt: Number(detail.task?.startedAt) || Date.now()
        });
      } else if (detail.type === "task-completed") {
        updateAssignment(detail.task?.id, { status: "awaiting_report" });
      } else if (detail.type === "task-failed") {
        const task = detail.task;
        const assignment = taskAssignments.get(task?.id);
        if (assignment?.kind === "resource") {
          reservedResources.delete(assignment.key);
          const resource = knownResources.get(assignment.key);
          if (resource) resource.retryAfter = Date.now() + 15000;
        } else if (assignment?.kind === "area") {
          reservedAreas.delete(assignment.sectorId);
          failedAreas.set(assignment.sectorId, Date.now() + 15000);
        }
        if (task?.id) updateAssignment(task.id, {
          status: "error",
          finishedAt: Number(task.finishedAt) || Date.now(),
          error: String(task.error || "Task execution failed").slice(0, 512)
        });
      }
      scheduleDispatch();
      return true;
    }

    function getAssignments() {
      return [...taskAssignments.values()].map(cloneAssignment);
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
        assignments: [...taskAssignments.values()].map(cloneAssignment),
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
      getAssignments,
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