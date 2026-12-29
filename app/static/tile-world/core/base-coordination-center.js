(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  const SOURCE_TYPES = new Set(["bot", "building"]);
  const TASK_STATES = new Set(["queued", "running", "completed", "failed"]);

  function cloneRecord(value, label) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError(label + " must be an object");
    }
    let serialized;
    try { serialized = JSON.stringify(value); }
    catch (_) { throw new TypeError(label + " must contain JSON-safe data"); }
    if (!serialized || serialized.length > 65536) {
      throw new RangeError(label + " must not exceed 64 KiB");
    }
    return JSON.parse(serialized);
  }

  function cloneReportValue(value, label, maxBytes) {
    let serialized;
    try { serialized = JSON.stringify(value); }
    catch (_) { throw new TypeError(label + " must contain JSON-safe data"); }
    if (serialized === undefined || serialized.length > maxBytes) {
      throw new RangeError(label + " must be JSON data no larger than " + maxBytes + " bytes");
    }
    return JSON.parse(serialized);
  }

  function create(options = {}) {
    const baseId = String(options.baseId || "").trim();
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(baseId)) {
      throw new TypeError("Base coordination center requires a valid baseId");
    }

    const maxReports = Number.isInteger(options.maxReports)
      ? Math.max(1, Math.min(8192, options.maxReports))
      : 1024;
    const maxTaskHistory = Number.isInteger(options.maxTaskHistory)
      ? Math.max(1, Math.min(4096, options.maxTaskHistory))
      : 200;
    const maxReportBytes = Number.isInteger(options.maxReportBytes)
      ? Math.max(65536, Math.min(4 * 1024 * 1024, options.maxReportBytes))
      : 1024 * 1024;
    const headquartersPosition = { x: Number(options.headquartersPosition?.x), y: Number(options.headquartersPosition?.y) };
    if (!Number.isFinite(headquartersPosition.x) || !Number.isFinite(headquartersPosition.y)) throw new TypeError("Headquarters tile position is required");
    const reportPosition = Number.isInteger(options.reportPosition?.x) && Number.isInteger(options.reportPosition?.y)
      ? { x: options.reportPosition.x, y: options.reportPosition.y } : null;
    const communicationRadiusTiles = Number.isFinite(Number(options.communicationRadiusTiles)) ? Math.max(1, Math.min(256, Number(options.communicationRadiusTiles))) : 16;
    const minimumTransferMs = Math.max(250, Number(options.minimumTransferMs) || 1500);
    const transferMsPerKiB = Math.max(1, Number(options.transferMsPerKiB) || 120);
    const transferQueues = new Map();
    const sources = new Map();
    const sourcePositions = new Map();
    const executors = new Map();
    const reports = [];
    const latestReports = new Map();
    const tasks = new Map();
    let reportSequence = 0;
    let taskSequence = 0;
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};
    const profiler = window.KnowcraftWorldProfiler;

    const terminalEndpointApi = namespace.TerminalEndpoint;
    if (!terminalEndpointApi) throw new Error("Terminal endpoint module must load before the coordination center");
    const terminalEndpoint = terminalEndpointApi.create({
      baseId,
      position: reportPosition,
      onChange: detail => onChange(detail)
    });

    function snapshotReport(report) {
      return {
        sequence: report.sequence,
        baseId,
        sourceId: report.sourceId,
        sourceType: report.sourceType,
        sourceName: report.sourceName,
        receivedAt: report.receivedAt,
        receivedAtPosition: report.receivedAtPosition ? { ...report.receivedAtPosition } : null,
        kind: report.kind,
        reportId: baseId + "-report-" + report.sequence,
        rawData: profiler?.measure
          ? profiler.measure("report.snapshot-raw-clone", () => cloneReportValue(report.rawData, "Raw report", maxReportBytes))
          : cloneReportValue(report.rawData, "Raw report", maxReportBytes),
        data: profiler?.measure
          ? profiler.measure("report.snapshot-data-clone", () => cloneReportValue(report.rawData, "Report data", maxReportBytes))
          : cloneReportValue(report.rawData, "Report data", maxReportBytes)
      };
    }

    function recordReport(source, data, receivedAtPosition = null) {
      if (!sources.has(source.id) || sources.get(source.id) !== source) {
        throw new Error("Information source is not connected to this headquarters");
      }
      const report = {
        sequence: ++reportSequence,
        sourceId: source.id,
        sourceType: source.type,
        sourceName: source.name,
        receivedAt: Date.now(),
        receivedAtPosition: Number.isInteger(receivedAtPosition?.x) && Number.isInteger(receivedAtPosition?.y)
          ? { x: receivedAtPosition.x, y: receivedAtPosition.y } : null,
        kind: typeof data?.kind === "string" && data.kind.trim() ? data.kind.trim() : "unknown",
        rawData: profiler?.measure
          ? profiler.measure("report.archive-clone", () => cloneReportValue(data, "Raw report", maxReportBytes))
          : cloneReportValue(data, "Raw report", maxReportBytes)
      };
      reports.push(report);
      // Retain a bounded raw archive; quality checks never remove or rewrite entries.
      if (reports.length > maxReports) reports.splice(0, reports.length - maxReports);
      latestReports.set(source.id, report);
      const notify = () => onChange({ type: "report-received", report: snapshotReport(report) });
      if (profiler?.measure) profiler.measure("report.change-notification", notify, { baseId, sourceId: source.id });
      else notify();
    }

    function enqueueTransfer(sourceId, transfer) {
      const queue = transferQueues.get(sourceId) || [];
      const serializedSize = JSON.stringify(transfer.payload);
      if (serializedSize === undefined || serializedSize.length > maxReportBytes + 4096) {
        throw new RangeError("Communication payload exceeds the configured transfer limit");
      }
      const sizeKiB = Math.max(1, Math.ceil(serializedSize.length / 1024));
      queue.push({ ...transfer, durationMs: minimumTransferMs + sizeKiB * transferMsPerKiB, elapsedMs: 0 });
      transferQueues.set(sourceId, queue);
      onChange({ type: "communication-queued", baseId, sourceId, direction: transfer.direction, kind: transfer.kind });
      return { accepted: true, queued: queue.length, durationMs: queue[queue.length - 1].durationMs };
    }

    function isInRange(position) {
      const x = Number(position?.x), y = Number(position?.y);
      return Number.isFinite(x) && Number.isFinite(y) &&
        Math.hypot(x - headquartersPosition.x, y - headquartersPosition.y) <= communicationRadiusTiles;
    }

    function isAtReportPosition(position) {
      return Boolean(reportPosition && Number.isInteger(Number(position?.x)) && Number.isInteger(Number(position?.y)) &&
        Number(position.x) === reportPosition.x && Number(position.y) === reportPosition.y);
    }

    function beginReportTransfer(sourceId, data) {
      const id = String(sourceId || "");
      if (!sources.has(id)) throw new Error("Information source is not connected to this headquarters");
      // Bot reports must carry the position captured at the terminal. Actual
      // position is checked again on every transfer tick before delivery.
      if (sources.get(id).type === "bot" &&
          (!terminalEndpoint.isPresent(id) || !isAtReportPosition({
            x: data?.position?.tileX, y: data?.position?.tileY
          }))) {
        throw new Error("Bot must be physically observed at the terminal interaction tile to submit a report");
      }
      return enqueueTransfer(id, { direction: "to-headquarters", kind: "report",
        payload: cloneReportValue(data, "Raw report", maxReportBytes) });
    }

    function advanceCommunication(sourceId, position, deltaMs) {
      const id = String(sourceId || ""), queue = transferQueues.get(id);
      const source = sources.get(id);
      const observedPosition = Number.isInteger(position?.x) && Number.isInteger(position?.y)
        ? { x: position.x, y: position.y } : null;
      const previousPosition = sourcePositions.get(id) || null;
      if (observedPosition) sourcePositions.set(id, observedPosition);
      if (source?.type === "bot" && observedPosition) terminalEndpoint.observeBot(id, observedPosition);
      const wasAtTerminal = isAtReportPosition(previousPosition);
      const isAtTerminal = isAtReportPosition(observedPosition);
      if (source?.type === "bot" && wasAtTerminal !== isAtTerminal) {
        onChange({ type: "source-terminal-presence-changed", baseId, sourceId: id,
          atTerminal: isAtTerminal, position: observedPosition });
      }
      const canConnect = source?.type === "bot" ? isAtTerminal : isInRange(position);
      if (!queue?.length) return { active: false, connected: canConnect, progress: 0 };
      const transfer = queue[0];
      const connected = canConnect;
      if (!connected) return { active: true, connected: false, direction: transfer.direction,
        kind: transfer.kind, progress: transfer.elapsedMs / transfer.durationMs };
      transfer.elapsedMs = Math.min(transfer.durationMs, transfer.elapsedMs + Math.max(0, Number(deltaMs) || 0));
      const progress = transfer.elapsedMs / transfer.durationMs;
      if (progress < 1) return { active: true, connected: true, direction: transfer.direction, kind: transfer.kind, progress };
      queue.shift(); if (!queue.length) transferQueues.delete(id);
      if (transfer.kind === "report") {
        const source = sources.get(id);
        if (source) {
          if (source.type === "bot") terminalEndpoint.receive(id, transfer.payload);
          recordReport(source, transfer.payload, position);
        }
      } else if (transfer.kind === "task") {
        const task = tasks.get(transfer.payload.taskId), execute = executors.get(id);
        if (task && execute) {
          task.state = "running"; task.startedAt = Date.now();
          onChange({ type: "task-started", task: snapshotTask(task) });
          Promise.resolve().then(() => execute({ id: task.id, baseId, targetId: id, action: task.action,
            priority: task.priority, payload: cloneRecord(task.payload, "Task payload") }))
            .then(result => {
              if (tasks.get(task.id) !== task) return;
              task.state = "completed"; task.finishedAt = Date.now();
              task.result = result == null ? null : cloneRecord(result, "Executor result");
              onChange({ type: "task-completed", task: snapshotTask(task) });
              pruneTaskHistory();
            }).catch(error => {
              if (tasks.get(task.id) !== task) return;
              task.state = "failed"; task.finishedAt = Date.now();
              task.error = String(error?.message || error || "Executor failed").slice(0, 512);
              onChange({ type: "task-failed", task: snapshotTask(task) });
              pruneTaskHistory();
            });
        }
      }
      onChange({ type: "communication-delivered", baseId, sourceId: id, direction: transfer.direction, kind: transfer.kind });
      return { active: queue.length > 0, connected: true, delivered: true, progress: 1 };
    }

    function getCommunicationStatus(sourceId) {
      const queue = transferQueues.get(String(sourceId || "")) || [], active = queue[0] || null;
      const source = sources.get(String(sourceId || ""));
      const observedPosition = sourcePositions.get(String(sourceId || "")) || null;
      return { baseId, radiusTiles: communicationRadiusTiles, headquartersPosition: { ...headquartersPosition },
        queued: queue.length, direction: active?.direction || null, kind: active?.kind || null,
        progress: active ? active.elapsedMs / active.durationMs : 0,
        estimatedDurationMs: active?.durationMs || 0,
        atTerminal: source?.type === "bot" ? isAtReportPosition(observedPosition) : null,
        observedPosition: observedPosition ? { ...observedPosition } : null };
    }

    function registerSource(config = {}) {
      const id = String(config.id || "").trim();
      const type = String(config.type || "").trim();
      if (!id || id.length > 128) throw new TypeError("Information source requires a stable id");
      if (!SOURCE_TYPES.has(type)) throw new TypeError("Information source type must be bot or building");
      if (sources.has(id)) throw new Error("Information source is already connected: " + id);
      const source = {
        id,
        type,
        name: String(config.name || id).trim().slice(0, 80) || id
      };
      sources.set(id, source);
      if (type === "bot") terminalEndpoint.connectBot(id);
      onChange({ type: "source-connected", source: { ...source } });
      return Object.freeze({
        id,
        baseId,
        report: data => beginReportTransfer(id, data),
        disconnect: () => unregisterSource(id)
      });
    }

    function unregisterSource(id) {
      const key = String(id || "");
      const source = sources.get(key);
      if (!source) return false;
      sources.delete(key);
      if (source.type === "bot") terminalEndpoint.disconnectBot(key);
      sourcePositions.delete(key);
      executors.delete(key);
      transferQueues.delete(key);
      onChange({ type: "source-disconnected", source: { ...source } });
      return true;
    }

    function registerExecutor(config = {}) {
      const id = String(config.id || "").trim();
      const execute = config.execute;
      if (!sources.has(id)) throw new Error("An executor must first connect as an information source");
      if (typeof execute !== "function") throw new TypeError("Executor requires an execute(task) function");
      if (executors.has(id)) throw new Error("Executor is already registered: " + id);
      executors.set(id, execute);
      onChange({ type: "executor-connected", executorId: id });
      return () => {
        if (executors.get(id) !== execute) return false;
        executors.delete(id);
        onChange({ type: "executor-disconnected", executorId: id });
        return true;
      };
    }

    function snapshotTask(task) {
      return {
        id: task.id,
        baseId,
        targetId: task.targetId,
        action: task.action,
        priority: task.priority,
        state: task.state,
        createdAt: task.createdAt,
        startedAt: task.startedAt,
        finishedAt: task.finishedAt,
        result: task.result ? cloneRecord(task.result, "Task result") : null,
        error: task.error
      };
    }

    function pruneTaskHistory() {
      let terminalCount = 0;
      for (const task of tasks.values()) {
        if (task.state === "completed" || task.state === "failed") terminalCount++;
      }
      if (terminalCount <= maxTaskHistory) return;
      for (const [id, task] of tasks) {
        if (terminalCount <= maxTaskHistory) break;
        if (task.state !== "completed" && task.state !== "failed") continue;
        tasks.delete(id);
        terminalCount--;
      }
    }

    function assignTask(config = {}) {
      const targetId = String(config.targetId || "").trim();
      const execute = executors.get(targetId);
      if (!execute) throw new Error("No connected executor for target: " + targetId);
      const source = sources.get(targetId);
      if (source?.type === "bot") {
        if (!isAtReportPosition(sourcePositions.get(targetId))) {
          throw new Error("Bot must be physically observed at the terminal interaction tile to receive a task");
        }
        if ((transferQueues.get(targetId) || []).length > 0) {
          throw new Error("Bot must finish its terminal communication before receiving another task");
        }
        for (const existingTask of tasks.values()) {
          if (existingTask.targetId === targetId &&
              (existingTask.state === "queued" || existingTask.state === "running")) {
            throw new Error("Bot already has an active headquarters assignment: " + existingTask.id);
          }
        }
      } else if (!isInRange(config.targetPosition)) {
        throw new Error("Building must be within headquarters communication range to receive a task");
      }
      const action = String(config.action || "").trim();
      if (!action || action.length > 96) throw new TypeError("Task action must be a non-empty string");
      let input = config.payload === undefined ? {} : config.payload;
      if (input && (input.route != null || input.returnRoute != null)) {
        const codec = namespace.PathCodec;
        if (!codec) throw new Error("Path codec is not loaded");
        const encodeRoute = route => {
          const path = Array.isArray(route) ? route :
            Array.isArray(route.path) ? route.path : codec.decodePath(route);
          return codec.encodePath(path);
        };
        input = {
          ...input,
          ...(input.route != null ? { route: encodeRoute(input.route) } : {}),
          ...(input.returnRoute != null ? { returnRoute: encodeRoute(input.returnRoute) } : {})
        };
      }
      const payload = cloneRecord(input, "Task payload");
      const priority = Number.isFinite(Number(config.priority))
        ? Math.max(0, Math.min(100, Number(config.priority))) : 50;
      const id = String(config.id || (baseId + "-task-" + (++taskSequence))).trim();
      if (!id || tasks.has(id)) throw new Error("Task id is empty or already exists: " + id);
      const task = { id, targetId, action, payload, priority, state: "queued", createdAt: Date.now(),
        startedAt: null, finishedAt: null, result: null, error: null };
      tasks.set(id, task);
      terminalEndpoint.issue(targetId, { taskId: id, action, priority, payload });
      enqueueTransfer(targetId, { direction: "from-headquarters", kind: "task",
        payload: { taskId: id, action, priority, payload } });
      onChange({ type: "task-assigned", task: snapshotTask(task) });
      return snapshotTask(task);
    }

    function cancelQueuedTask(taskId, reason = "Task acceptance deadline expired") {
      const id = String(taskId || "");
      const task = tasks.get(id);
      if (!task || task.state !== "queued") return false;
      const queue = transferQueues.get(task.targetId) || [];
      const remaining = queue.filter(transfer =>
        !(transfer.kind === "task" && transfer.payload?.taskId === id));
      if (remaining.length) transferQueues.set(task.targetId, remaining);
      else transferQueues.delete(task.targetId);
      task.state = "failed";
      task.finishedAt = Date.now();
      task.error = String(reason || "Queued task cancelled").slice(0, 512);
      onChange({ type: "task-failed", task: snapshotTask(task) });
      pruneTaskHistory();
      return true;
    }

    function getReports(options = {}) {
      const sourceId = options.sourceId ? String(options.sourceId) : null;
      const type = options.sourceType ? String(options.sourceType) : null;
      const limit = Number.isInteger(options.limit) ? Math.max(1, Math.min(maxReports, options.limit)) : maxReports;
      return reports.filter(report =>
        (!sourceId || report.sourceId === sourceId) &&
        (!type || report.sourceType === type)
      ).slice(-limit).map(snapshotReport);
    }

    function getOverview() {
      return Object.freeze({
        baseId,
        communication: { headquartersPosition: { ...headquartersPosition }, radiusTiles: communicationRadiusTiles },
        sources: [...sources.values()].map(source => ({
          ...source,
          executorConnected: executors.has(source.id),
          lastReportAt: latestReports.get(source.id)?.receivedAt ?? null,
          communication: getCommunicationStatus(source.id)
        })),
        latestReports: [...latestReports.values()].map(snapshotReport),
        tasks: [...tasks.values()].map(snapshotTask)
      });
    }

    function getDispatchOverview() {
      const activeTasks = [];
      for (const task of tasks.values()) {
        if (task.state === "queued" || task.state === "running") activeTasks.push({
          targetId: task.targetId, state: task.state
        });
      }
      return {
        baseId,
        communication: { headquartersPosition: { ...headquartersPosition }, radiusTiles: communicationRadiusTiles },
        sources: [...sources.values()].map(source => ({
          id: source.id,
          executorConnected: executors.has(source.id),
          communication: getCommunicationStatus(source.id)
        })),
        tasks: activeTasks
      };
    }

    function getSourceStatus(sourceId) {
      const id = String(sourceId || "");
      if (!sources.has(id)) return null;
      return { id, executorConnected: executors.has(id), communication: getCommunicationStatus(id) };
    }

    function getTerminalStatus(sourceId) {
      const id = String(sourceId || "");
      const source = sources.get(id);
      const position = sourcePositions.get(id) || null;
      const queue = transferQueues.get(id) || [];
      const hasActiveTask = [...tasks.values()].some(task =>
        task.targetId === id && (task.state === "queued" || task.state === "running"));
      return {
        position: terminalEndpoint.getPosition(),
        sourcePosition: position ? { ...position } : null,
        sourceAtTerminal: source?.type === "bot" && isAtReportPosition(position),
        canReceiveTask: source?.type === "bot" && isAtReportPosition(position) &&
          executors.has(id) && queue.length === 0 && !hasActiveTask
      };
    }

    function getTask(id) {
      const task = tasks.get(String(id || ""));
      return task ? snapshotTask(task) : null;
    }

    const terminal = Object.freeze({
      getPosition: terminalEndpoint.getPosition,
      getStatus: id => ({ ...getTerminalStatus(id), endpoint: terminalEndpoint.getStatus(id) }),
      advance: advanceCommunication,
      submitReport: beginReportTransfer,
      getInbox: terminalEndpoint.getInbox,
      getOutbox: terminalEndpoint.getOutbox,
      destroy: terminalEndpoint.destroy,
      assignTask
    });

    return Object.freeze({
      baseId,
      terminal,
      getHeadquartersPosition: () => ({ ...headquartersPosition }),
      registerSource,
      unregisterSource,
      registerExecutor,
      assignTask,
      cancelQueuedTask,
      beginReportTransfer,
      getReportPosition: () => terminal.getPosition(),
      getTerminalStatus,
      canCommunicate: isInRange,
      canSubmitReport: isAtReportPosition,
      advanceCommunication,
      getCommunicationStatus,
      getReports,
      getOverview,
      getDispatchOverview,
      getSourceStatus,
      getTask,
      getTaskStates: () => [...TASK_STATES]
    });
  }

  namespace.BaseCoordinationCenter = Object.freeze({ create });
})();