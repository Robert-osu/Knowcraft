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
    const tileSize = Math.max(1, Number(options.tileSize) || 32);
    const pathfinder = namespace.AgentPathfinder;
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};
    const profiler = window.KnowcraftWorldProfiler;
    const measureStage = (name, callback) => profiler?.measure
      ? profiler.measure(name, callback, { baseId }) : callback();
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
    // Resource metadata changes do not affect walkability; area snapshots do.
    let knowledgeRevision = 0;
    let cachedKnowledgeRevision = -1;
    let cachedKnowledgeSnapshot = null;
    let cachedKnowledgeExpiresAt = 0;
    let cachedReachability = null;
    let cachedReachabilityMap = null;
    let cachedReachabilityOriginKey = "";
    const maxReportAssessments = Number.isInteger(options.maxReportAssessments)
      ? Math.max(32, Math.min(4096, options.maxReportAssessments)) : 512;
    let dispatchQueued = false;
    let destroyed = false;
    // Do not repeatedly issue the same bootstrap survey after it has failed.
    // A code/world reload clears this guard so a corrected implementation can retry.
    let initialScoutFailure = null;
    const acceptanceTimeoutMs = Math.max(5000, Number(options.acceptanceTimeoutMs) || 30000);
    const reportingTimeoutMs = Math.max(10000, Number(options.reportingTimeoutMs) || 45000);
    const lifecycleCheckIntervalMs = Math.max(250, Number(options.lifecycleCheckIntervalMs) || 1000);
    const movementSpeedPxPerSecond = Math.max(1, Number(options.movementSpeedPxPerSecond) || 153);
    const worldSkills = namespace.WorldSkills;
    const lifecycleTimer = window.setInterval(() => {
      if (checkAssignmentDeadlines()) scheduleDispatch();
    }, lifecycleCheckIntervalMs);

    function resourceKey(resource) {
      return String(resource?.type || "") + ":" +
        String(resource?.tile?.x ?? "") + "," + String(resource?.tile?.y ?? "");
    }

    function cloneAssignment(assignment) {
      return JSON.parse(JSON.stringify(assignment));
    }

    function getOperationDurationSeconds(operationId, fallback) {
      try {
        const duration = Number(worldSkills?.getOperationDurationSeconds?.(operationId));
        return Number.isFinite(duration) && duration > 0 ? duration : fallback;
      } catch (_) {
        return fallback;
      }
    }

    function estimateTravelDurationMs(route) {
      if (!Array.isArray(route) || route.length < 2) return 0;
      return (route.length - 1) * tileSize / movementSpeedPxPerSecond * 1000;
    }

    function estimateExecutionDurationMs(details) {
      const travelMs = estimateTravelDurationMs(details.route);
      let workMs = 10000;
      if (details.kind === "resource") {
        const preparation = getOperationDurationSeconds("mining_preparation", 3);
        const interval = getOperationDurationSeconds("mining_interval", 3);
        // Use the maximum configured durability, not an arbitrary strike count:
        // stone cliffs can reach 200 HP and crystal clusters 100 HP.
        const maximumHitPoints = details.target?.type === "crystal" ? 100 : 200;
        workMs = (preparation + interval * maximumHitPoints) * 1000;
      } else {
        workMs = getOperationDurationSeconds("scan_territory", 10) * 1000;
      }
      return Math.max(60000, Math.ceil((travelMs + workMs) * 1.25 + 15000));
    }

    function estimateReturnDurationMs(assignment) {
      const travelMs = estimateTravelDurationMs(assignment.returnRoute);
      return Math.max(30000, Math.ceil((travelMs || 60000) * 1.25 + 10000));
    }

    function startAssignmentPhase(assignment, phase, durationMs, startedAt = Date.now()) {
      if (!assignment || !assignment.lifecycle || assignment.status === "completed" || assignment.status === "error") {
        return false;
      }
      const previousPhase = assignment.lifecycle.currentPhase;
      const previous = previousPhase ? assignment.lifecycle.phases[previousPhase] : null;
      if (previous && previous.completedAt == null) previous.completedAt = startedAt;
      const duration = Math.max(1000, Number(durationMs) || 1000);
      assignment.lifecycle.currentPhase = phase;
      assignment.lifecycle.phases[phase] = {
        startedAt,
        durationMs: duration,
        deadlineAt: startedAt + duration,
        completedAt: null,
        overdueAt: null
      };
      const statusByPhase = {
        awaiting_acceptance: "assigned",
        execution: "executing",
        returning: "executing",
        reporting: "awaiting_report"
      };
      assignment.status = statusByPhase[phase] || assignment.status;
      onChange({ type: "assignment-phase-changed", baseId, taskId: assignment.taskId,
        botId: assignment.botId, phase, startedAt, deadlineAt: startedAt + duration });
      return true;
    }

    function startReportingPhase(assignment, startedAt = Date.now()) {
      const overview = getCenter()?.getOverview?.();
      const source = overview?.sources?.find(item => item.id === assignment?.botId);
      const transferMs = Number(source?.communication?.estimatedDurationMs) || 0;
      return startAssignmentPhase(assignment, "reporting",
        Math.max(reportingTimeoutMs, transferMs + 10000), startedAt);
    }

    function failAssignment(assignment, reason, failedAt = Date.now()) {
      if (!assignment || assignment.status === "completed" || assignment.status === "error") return false;
      const phase = assignment.lifecycle?.currentPhase;
      const phaseRecord = phase ? assignment.lifecycle.phases[phase] : null;
      if (phaseRecord && phaseRecord.overdueAt == null && failedAt >= phaseRecord.deadlineAt) {
        phaseRecord.overdueAt = failedAt;
      }
      if (assignment.kind === "resource") {
        releaseAssignmentReservation(assignment);
        const resource = knownResources.get(assignment.key);
        if (resource) resource.retryAfter = failedAt + 15000;
      } else if (assignment.kind === "area") {
        releaseAssignmentReservation(assignment);
        failedAreas.set(assignment.sectorId, failedAt + 15000);
      } else if (assignment.kind === "initial") {
        initialScoutFailure = {
          taskId: assignment.taskId,
          failedAt,
          phase: phase || null,
          reason: String(reason || "Initial reconnaissance failed").slice(0, 512)
        };
      }
      assignment.lifecycle.outcome = "timed_out";
      assignment.lifecycle.failedPhase = phase || null;
      assignment.lifecycle.currentPhase = null;
      updateAssignment(assignment.taskId, {
        status: "error",
        finishedAt: failedAt,
        error: String(reason || "Task lifecycle deadline expired").slice(0, 512)
      });
      if (phase === "awaiting_acceptance") {
        getCenter()?.cancelQueuedTask?.(assignment.taskId, reason);
      }
      return true;
    }

    function checkAssignmentDeadlines() {
      const now = Date.now();
      let changed = false;
      for (const assignment of taskAssignments.values()) {
        if (assignment.status === "completed" || assignment.status === "error") continue;
        const phase = assignment.lifecycle?.currentPhase;
        const record = phase ? assignment.lifecycle.phases[phase] : null;
        if (!record || now < record.deadlineAt) continue;
        changed = failAssignment(assignment,
          "Task timed out during phase: " + phase, now) || changed;
      }
      return changed;
    }

    function registerAssignment(task, details) {
      const assignment = {
        taskId: task.id,
        baseId,
        botId: task.targetId,
        kind: details.kind,
        key: details.key || null,
        sectorId: details.sectorId || null,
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
        reportedAt: null,
        lifecycle: {
          currentPhase: null,
          outcome: null,
          failedPhase: null,
          phases: {
            awaiting_acceptance: null,
            execution: null,
            returning: null,
            reporting: null
          }
        }
      };
      taskAssignments.set(task.id, assignment);
      startAssignmentPhase(assignment, "awaiting_acceptance", acceptanceTimeoutMs, assignment.assignedAt);
      while (taskAssignments.size > 512) {
        const removableId = [...taskAssignments.entries()]
          .find(([, item]) => item.status === "completed" || item.status === "error")?.[0];
        if (!removableId) break;
        taskAssignments.delete(removableId);
      }
      onChange({ type: "assignment-created", baseId, assignment: cloneAssignment(assignment) });
      return assignment;
    }

    function releaseReservation(reservations, key, taskId) {
      if (!key || !taskId || reservations.get(key) !== taskId) return false;
      return reservations.delete(key);
    }

    function releaseAssignmentReservation(assignment) {
      if (!assignment) return false;
      if (assignment.kind === "resource") {
        return releaseReservation(reservedResources, assignment.key, assignment.taskId);
      }
      if (assignment.kind === "area") {
        return releaseReservation(reservedAreas, assignment.sectorId, assignment.taskId);
      }
      return false;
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


    function invalidateKnowledgeSnapshot() {
      knowledgeRevision += 1;
      cachedKnowledgeSnapshot = null;
      cachedKnowledgeExpiresAt = 0;
      cachedReachability = null;
      cachedReachabilityMap = null;
      cachedReachabilityOriginKey = "";
    }

    function buildKnowledgeSnapshot(now = Date.now()) {
      if (cachedKnowledgeRevision === knowledgeRevision &&
          cachedKnowledgeSnapshot && now < cachedKnowledgeExpiresAt) {
        return cachedKnowledgeSnapshot;
      }
      const areas = [...knownAreas.values()]
        .filter(area => area.mapSnapshot && now - area.observedAt <= maxKnowledgeAgeMs)
        .sort((a, b) => a.observedAt - b.observedAt);
      cachedKnowledgeRevision = knowledgeRevision;
      cachedKnowledgeSnapshot = null;
      cachedKnowledgeExpiresAt = areas.length
        ? Math.min(...areas.map(area => area.observedAt + maxKnowledgeAgeMs))
        : 0;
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
      cachedKnowledgeSnapshot = { origin: { x: left, y: top }, width, height, cells, encoding: "display" };
      return cachedKnowledgeSnapshot;
    }

    function getTerminalReachability(map, terminalPosition) {
      if (!map || !terminalPosition || !Number.isInteger(terminalPosition.x) ||
          !Number.isInteger(terminalPosition.y)) return null;
      const originKey = terminalPosition.x + "," + terminalPosition.y;
      if (cachedReachability && cachedReachabilityMap === map &&
          cachedReachabilityOriginKey === originKey) return cachedReachability;
      cachedReachability = pathfinder?.buildReachability?.(map, terminalPosition) || null;
      cachedReachabilityMap = cachedReachability ? map : null;
      cachedReachabilityOriginKey = cachedReachability ? originKey : "";
      return cachedReachability;
    }

    function findKnownRoute(map, start, goal) {
      if (!map || !pathfinder?.findPath) return null;
      const result = pathfinder.findPath(map, start, goal);
      return result?.found && Array.isArray(result.path) && result.path.length ? result : null;
    }

    function findResourceRoutes(resource, reachability) {
      const target = resource?.collisionTile;
      if (!reachability || !Number.isInteger(target?.x) || !Number.isInteger(target?.y)) return null;
      const adjacent = [
        { x: target.x, y: target.y - 1 },
        { x: target.x + 1, y: target.y },
        { x: target.x, y: target.y + 1 },
        { x: target.x - 1, y: target.y }
      ];
      let best = null;
      for (const point of adjacent) {
        const candidate = reachability.routeTo(point);
        if (!candidate || (best && candidate.cost >= best.cost)) continue;
        best = candidate;
      }
      if (!best) return null;
      return {
        route: best.path,
        returnRoute: best.path.slice().reverse().map(cell => ({ x: cell.x, y: cell.y })),
        cost: best.cost * 2
      };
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
      const reportTaskId = String(data.taskResult?.taskId || "");
      const areaAssignment = taskAssignments.get(reportTaskId);
      if (areaAssignment?.kind === "area" && areaAssignment.sectorId === expectedSectorId &&
          areaAssignment.botId === report.sourceId && data.botId === areaAssignment.botId) {
        releaseReservation(reservedAreas, expectedSectorId, reportTaskId);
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
      invalidateKnowledgeSnapshot();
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
      const taskId = String(result?.taskId || "");
      if (!taskId || !["success", "error"].includes(result.status)) return;
      const assignment = taskAssignments.get(taskId);
      if (!assignment || report.sourceId !== assignment.botId || data.botId !== assignment.botId) return;
      if (assignment.reportId) return;

      const completedAt = Date.parse(result.completedAt) || Number(report.receivedAt) || Date.now();
      const alreadyTerminal = assignment.status === "completed" || assignment.status === "error";
      if (!alreadyTerminal) {
        releaseAssignmentReservation(assignment);
        const succeeded = result.status === "success" && result.returnedToTerminal === true;
        const reportingPhase = assignment.lifecycle?.phases?.reporting;
        if (reportingPhase && reportingPhase.completedAt == null) {
          // Reporting ends when HQ receives the report, not when the bot
          // finished its work and created the report payload.
          reportingPhase.completedAt = Number(report.receivedAt) || Date.now();
        }
        if (assignment.lifecycle) {
          assignment.lifecycle.currentPhase = null;
          assignment.lifecycle.outcome = succeeded ? "completed" : "reported_error";
        }
        if (!succeeded && assignment.kind === "initial") {
          initialScoutFailure = {
            taskId,
            failedAt: completedAt,
            phase: assignment.lifecycle?.failedPhase || "reported_error",
            reason: String(result.message || "Initial reconnaissance report failed").slice(0, 512)
          };
        }
        updateAssignment(taskId, {
          status: succeeded ? "completed" : "error",
          finishedAt: completedAt,
          result: JSON.parse(JSON.stringify(result)),
          reportId: report.reportId || null,
          reportedAt: Number(report.receivedAt) || Date.now(),
          error: succeeded ? null : String(result.message || "Bot reported an unsuccessful task").slice(0, 512)
        });
      } else if (assignment.lifecycle?.outcome !== "timed_out") {
        return;
      }

      if (!result.resource) return;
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
      // Raw reports have already been archived by BaseCoordinationCenter.
      // This gate only controls normalized knowledge and task planning.
      if (!data || data.baseId !== baseId || data.kind !== "bot.observation") return;
      if (data.scanResult && assessment.status === "usable") ingestScanReport(report, data);
      ingestTaskResult(report, data);
    }


    function buildScoutCandidatePool(map) {
      const origin = getSurveyOrigin();
      if (!map || !origin || !Number.isInteger(origin.x) || !Number.isInteger(origin.y)) return null;
      const knownCenters = new Set([...knownAreas.values()].map(area => area.scanCell.x + "," + area.scanCell.y));
      const directions = [[0,-1],[1,0],[0,1],[-1,0]];
      const candidates = [];
      const counts = { walkableCells: 0, knownCenters: 0, reserved: 0, coolingDown: 0,
        frontierCandidates: 0, unreachableCandidates: 0 };
      for (let y = 0; y < map.height; y += 1) {
        for (let x = 0; x < map.width; x += 1) {
          if (map.cells[y][x] !== 0 && map.cells[y][x] !== 1) continue;
          counts.walkableCells += 1;
          const point = { x: map.origin.x + x, y: map.origin.y + y };
          const key = point.x + "," + point.y;
          if (knownCenters.has(key)) { counts.knownCenters += 1; continue; }
          const frontierCell = directions.some(([dx,dy]) => {
            const nx = x + dx, ny = y + dy;
            return ny < 0 || nx < 0 || ny >= map.height || nx >= map.width || map.cells[ny][nx] === 5;
          });
          if (!frontierCell) continue;
          counts.frontierCandidates += 1;
          candidates.push({
            sectorId: "frontier:" + key,
            scanCell: point,
            expansion: Math.hypot(point.x - origin.x, point.y - origin.y)
          });
        }
      }
      candidates.sort((a, b) => b.expansion - a.expansion ||
        a.scanCell.y - b.scanCell.y || a.scanCell.x - b.scanCell.x);
      return { candidates, counts, cursor: 0 };
    }

    function nextUnscannedArea(candidatePool, reachability) {
      const headquarters = getHeadquartersReturnPosition();
      if (!candidatePool || !headquarters ||
          !Number.isInteger(headquarters.x) || !Number.isInteger(headquarters.y)) return null;
      const { candidates, counts } = candidatePool;
      while (candidatePool.cursor < candidates.length) {
        const candidate = candidates[candidatePool.cursor++];
        if (reservedAreas.has(candidate.sectorId)) { counts.reserved += 1; continue; }
        if ((failedAreas.get(candidate.sectorId) || 0) > Date.now()) { counts.coolingDown += 1; continue; }
        const route = reachability?.routeTo(candidate.scanCell);
        if (!route || route.path.length < 2) { counts.unreachableCandidates += 1; continue; }
        emitDispatchDiagnostic("scout-search", "reachable-frontier-found", {
          ...counts, selectedSectorId: candidate.sectorId, selectedCell: candidate.scanCell
        });
        return {
          ...candidate,
          route: route.path.map(cell => ({ x: cell.x, y: cell.y })),
          returnRoute: route.path.slice().reverse().map(cell => ({ x: cell.x, y: cell.y })),
          cost: route.cost * 2
        };
      }
      emitDispatchDiagnostic("scout-search",
        candidates.length ? "no-reachable-frontier" : "no-frontier-candidates", counts);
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

    function assignScout(bot, candidatePool, reachability) {
      const area = nextUnscannedArea(candidatePool, reachability);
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
            area: { sectorId: area.sectorId, scanCell: area.scanCell, radius: scanRadius },
            route: area.route,
            returnRoute: area.returnRoute
          }
        });
        reservedAreas.set(area.sectorId, task.id);
        registerAssignment(task, {
          kind: "area",
          sectorId: area.sectorId,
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

    function assignResource(bot, resource, reachability) {
      const behavior = behaviorLibrary.get("resource_gathering");
      const routes = findResourceRoutes(resource, reachability);
      if (!routes) {
        resource.retryAfter = Date.now() + 5000;
        emitDispatchDiagnostic("resource-search", "no-reachable-resource-approach", {
          resourceKey: resource.key, resourceType: resource.type,
          collisionTile: resource.collisionTile
        });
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
              sourceId: resource.sourceId,
              observedAt: new Date(resource.observedAt).toISOString()
            }
          }
        });
        reservedResources.set(resource.key, task.id);
        registerAssignment(task, {
          kind: "resource",
          key: resource.key,
          behaviorId: behavior.id,
          target: {
            type: resource.type,
            tile: { ...resource.tile },
            collisionTile: { ...resource.collisionTile },
            sourceId: resource.sourceId
          },
          route: routes.route,
          returnRoute: routes.returnRoute
        });
        onChange({ type: "resource-gathering-assigned", baseId, botId: bot.id, resource, task });
        return true;
      } catch (error) {
        onChange({ type: "resource-gathering-assignment-failed", baseId, botId: bot.id, resource, error });
        emitDispatchDiagnostic("resource-assignment", "task-assignment-rejected", {
          botId: bot.id, resourceKey: resource.key,
          error: String(error?.message || error || "unknown").slice(0, 240)
        });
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

    function emitDispatchDiagnostic(stage, reason, details = {}) {
      onChange({
        type: "dispatch-diagnostic",
        baseId,
        at: Date.now(),
        stage,
        reason,
        details: {
          assignments: taskAssignments.size,
          activeAssignments: [...taskAssignments.values()].filter(item =>
            ["assigned", "executing", "awaiting_report"].includes(item.status)).length,
          knownAreas: knownAreas.size,
          areasWithMapSnapshot: [...knownAreas.values()].filter(area => Boolean(area.mapSnapshot)).length,
          knownResources: knownResources.size,
          reservedAreas: reservedAreas.size,
          reservedResources: reservedResources.size,
          unavailableResources: unavailableResources.size,
          ...details
        }
      });
    }

    function dispatch() {
      const center = getCenter();
      if (!center) {
        emitDispatchDiagnostic("dispatch", "coordination-center-unavailable");
        return;
      }
      const overview = center.getDispatchOverview?.() || center.getOverview();
      const now = Date.now();
      for (const [key, resource] of knownResources) {
        if (now - resource.observedAt > maxKnowledgeAgeMs) knownResources.delete(key);
      }

      const bots = getBots();
      const activeTasks = (overview.tasks || []).filter(task =>
        task.state === "queued" || task.state === "running");
      const activeTargets = new Set(activeTasks.map(task => task.targetId));
      const sourceById = new Map((overview.sources || []).map(source => [source.id, source]));
      const botDiagnostics = bots.map(bot => {
        const source = sourceById.get(bot?.id);
        const reasons = [];
        if (!bot?.id) reasons.push("missing-bot-id");
        if (bot?.id && activeTargets.has(bot.id)) reasons.push("has-queued-or-running-task");
        if (!source) reasons.push("source-not-registered");
        else {
          if (!source.executorConnected) reasons.push("executor-disconnected");
          if (Number(source.communication?.queued || 0) !== 0) reasons.push("communication-queue-not-empty");
        }
        return { botId: bot?.id || null, available: reasons.length === 0, reasons,
          executorConnected: Boolean(source?.executorConnected),
          queuedTransfers: Number(source?.communication?.queued || 0),
          communicationKind: source?.communication?.kind || null };
      });
      const availableBots = botDiagnostics.filter(item => item.available);
      if (!availableBots.length) {
        emitDispatchDiagnostic("dispatch", "no-available-bots", {
          bots: botDiagnostics, activeTaskCount: activeTasks.length,
          sourceCount: (overview.sources || []).length
        });
        return;
      }

      const remainingBots = [...bots.filter(bot => availableBots.some(item => item.botId === bot.id))];
      if (!knowledgeMap.hasFreshSurvey(now, maxKnowledgeAgeMs)) {
        // Initial reconnaissance is required before this HQ can dispatch mining.
        // A failed bootstrap scan is not retried blindly: the cause must be fixed
        // and the world reloaded before the same task can be issued again.
        if (initialScoutFailure) {
          emitDispatchDiagnostic("dispatch", "initial-scout-blocked-after-failure", {
            bots: botDiagnostics, freshSurvey: false, previousFailure: initialScoutFailure
          });
          return;
        }
        const assigned = remainingBots.length ? assignInitialScout(remainingBots[0]) : false;
        emitDispatchDiagnostic("dispatch", assigned ? "initial-scout-assigned" : "initial-scout-assignment-failed", {
          bots: botDiagnostics, freshSurvey: false
        });
        return;
      }

      const routeKnowledge = buildKnowledgeSnapshot(now);
      if (!routeKnowledge) {
        emitDispatchDiagnostic("dispatch", "knowledge-snapshot-unavailable", {
          bots: botDiagnostics, freshSurvey: true
        });
        return;
      }
      const returnPosition = getHeadquartersReturnPosition();
      const reachability = getTerminalReachability(routeKnowledge, returnPosition);
      if (!reachability) {
        emitDispatchDiagnostic("dispatch", "terminal-reachability-unavailable", {
          bots: botDiagnostics, mapOrigin: routeKnowledge.origin,
          mapWidth: routeKnowledge.width, mapHeight: routeKnowledge.height,
          terminalPosition: returnPosition
        });
        return;
      }

      const resourcePool = [...knownResources.values()];
      const resources = resourcePool
        .filter(resource => !reservedResources.has(resource.key) &&
          !unavailableResources.has(resource.key) && (resource.retryAfter || 0) <= now)
        .sort((a, b) => {
          const headquarters = overview.communication?.headquartersPosition || { x: 0, y: 0 };
          const distanceA = Math.hypot(a.tile.x - headquarters.x, a.tile.y - headquarters.y);
          const distanceB = Math.hypot(b.tile.x - headquarters.x, b.tile.y - headquarters.y);
          return distanceA - distanceB || a.key.localeCompare(b.key);
        });
      const resourceCounts = {
        total: resourcePool.length,
        eligible: resources.length,
        reserved: resourcePool.filter(item => reservedResources.has(item.key)).length,
        unavailable: resourcePool.filter(item => unavailableResources.has(item.key)).length,
        coolingDown: resourcePool.filter(item => (item.retryAfter || 0) > now).length
      };
      let resourceAssignments = 0;
      let resourceRouteFailures = 0;
      for (const resource of resources) {
        if (!remainingBots.length) break;
        const bot = remainingBots.shift();
        if (assignResource(bot, resource, reachability)) resourceAssignments += 1;
        else { resourceRouteFailures += 1; remainingBots.unshift(bot); }
      }

      const surveyOrigin = getSurveyOrigin();
      const scoutCandidatePool = remainingBots.length ? buildScoutCandidatePool(routeKnowledge) : null;
      let scoutAssignments = 0;
      let scoutStoppedForMissingOrigin = false;
      let scoutAssignmentFailures = 0;
      for (const bot of remainingBots) {
        if (!surveyOrigin) { scoutStoppedForMissingOrigin = true; break; }
        if (assignScout(bot, scoutCandidatePool, reachability)) scoutAssignments += 1;
        else { scoutAssignmentFailures += 1; break; }
      }
      const assignedCount = resourceAssignments + scoutAssignments;
      let reason = "no-task-candidate";
      if (assignedCount) reason = "task-assigned";
      else if (resourceRouteFailures) reason = "resource-routes-unreachable";
      else if (resourceCounts.total && !resourceCounts.eligible) reason = "all-resources-filtered";
      else if (scoutStoppedForMissingOrigin) reason = "survey-origin-unavailable";
      else if (scoutAssignmentFailures) reason = "scout-candidate-or-route-unavailable";
      emitDispatchDiagnostic("dispatch", reason, {
        bots: botDiagnostics, freshSurvey: true,
        mapOrigin: routeKnowledge.origin, mapWidth: routeKnowledge.width, mapHeight: routeKnowledge.height,
        terminalPosition: returnPosition, surveyOrigin,
        resourceCounts, resourceAssignments, resourceRouteFailures, scoutAssignments,
        scoutAssignmentFailures, scoutStoppedForMissingOrigin,
        remainingAvailableBots: remainingBots.length
      });
    }

    function handle(detail = {}) {
      if (destroyed || detail.baseId !== baseId) return false;
      if (detail.type === "report-received") ingestReport(detail.report);
      else if (detail.type === "task-started") {
        const task = detail.task;
        const assignment = taskAssignments.get(String(task?.id || ""));
        if (assignment && task.targetId === assignment.botId &&
            assignment.status !== "completed" && assignment.status !== "error") {
          assignment.startedAt = Number(task.startedAt) || Date.now();
          startAssignmentPhase(assignment, "execution",
            estimateExecutionDurationMs(assignment), assignment.startedAt);
        }
      } else if (detail.type === "bot-task-phase") {
        const assignment = taskAssignments.get(String(detail.taskId || ""));
        if (assignment && assignment.botId === detail.botId &&
            assignment.status !== "completed" && assignment.status !== "error") {
          const phase = String(detail.phase || "");
          if ((phase === "returning_to_headquarters" || phase === "returning_to_terminal") &&
              assignment.lifecycle?.currentPhase !== "returning") {
            startAssignmentPhase(assignment, "returning", estimateReturnDurationMs(assignment));
          } else if (phase === "reporting") {
            startReportingPhase(assignment);
          }
        }
      } else if (detail.type === "task-completed") {
        const task = detail.task;
        const assignment = taskAssignments.get(String(task?.id || ""));
        if (assignment && task.targetId === assignment.botId &&
            assignment.status !== "completed" && assignment.status !== "error" &&
            assignment.lifecycle?.currentPhase !== "reporting") {
          startReportingPhase(assignment, Number(task.finishedAt) || Date.now());
        }
      } else if (detail.type === "task-failed") {
        const task = detail.task;
        const assignment = taskAssignments.get(String(task?.id || ""));
        if (assignment && task.targetId === assignment.botId &&
            assignment.status !== "completed" && assignment.status !== "error") {
          const center = getCenter();
          const source = center?.getSourceStatus?.(assignment.botId) ||
            center?.getOverview?.().sources?.find(item => item.id === assignment.botId);
          const reportQueued = source?.communication?.kind === "report" &&
            Number(source.communication.queued || 0) > 0;
          if (assignment.lifecycle?.currentPhase === "reporting" || reportQueued) {
            assignment.executionError = String(task.error || "Task executor reported an error").slice(0, 512);
            if (assignment.lifecycle?.currentPhase !== "reporting") startReportingPhase(assignment);
          } else {
            assignment.finishedAt = Number(task.finishedAt) || Date.now();
            failAssignment(assignment, String(task.error || "Task execution failed").slice(0, 512),
              assignment.finishedAt);
            if (assignment.lifecycle) assignment.lifecycle.outcome = "reported_error";
          }
        }
      }
      const shouldReevaluate = new Set([
        "report-received",
        "source-connected",
        "source-disconnected",
        "executor-connected",
        "executor-disconnected",
        "task-failed"
      ]);
      if (shouldReevaluate.has(detail.type)) scheduleDispatch();
      return true;
    }

    function getAssignments() {
      return [...taskAssignments.values()].map(cloneAssignment);
    }

    function getMapStatus() {
      return [...knownAreas.values()].flatMap(area => {
        const map = area.mapSnapshot;
        if (!map || !Array.isArray(map.cells)) return [];
        return [{
          mapSnapshot: {
            origin: { x: map.origin.x, y: map.origin.y },
            width: map.width,
            height: map.height,
            cells: map.cells.map(row => row.slice())
          }
        }];
      });
    }

    function getStatus() {
      const headquartersPosition = getCenter()?.getHeadquartersPosition?.() || null;
      return {
        baseId,
        headquartersPosition: headquartersPosition &&
          Number.isInteger(headquartersPosition.x) && Number.isInteger(headquartersPosition.y)
          ? { x: headquartersPosition.x, y: headquartersPosition.y } : null,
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
      getMapStatus,
      getAssignments,
      destroy() {
        destroyed = true;
        window.clearInterval(lifecycleTimer);
        knowledgeMap.clear();
        invalidateKnowledgeSnapshot();
        cachedKnowledgeRevision = -1;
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