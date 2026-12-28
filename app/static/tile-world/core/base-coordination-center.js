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

  function create(options = {}) {
    const baseId = String(options.baseId || "").trim();
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(baseId)) {
      throw new TypeError("Base coordination center requires a valid baseId");
    }

    const maxReports = Number.isInteger(options.maxReports)
      ? Math.max(1, Math.min(2048, options.maxReports))
      : 256;
    const sources = new Map();
    const executors = new Map();
    const reports = [];
    const latestReports = new Map();
    const tasks = new Map();
    let reportSequence = 0;
    let taskSequence = 0;
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};

    function snapshotReport(report) {
      return {
        sequence: report.sequence,
        baseId,
        sourceId: report.sourceId,
        sourceType: report.sourceType,
        sourceName: report.sourceName,
        receivedAt: report.receivedAt,
        data: cloneRecord(report.data, "Report data")
      };
    }

    function recordReport(source, data) {
      if (!sources.has(source.id) || sources.get(source.id) !== source) {
        throw new Error("Information source is not connected to this headquarters");
      }
      const report = {
        sequence: ++reportSequence,
        sourceId: source.id,
        sourceType: source.type,
        sourceName: source.name,
        receivedAt: Date.now(),
        data: cloneRecord(data, "Report data")
      };
      reports.push(report);
      if (reports.length > maxReports) reports.splice(0, reports.length - maxReports);
      latestReports.set(source.id, report);
      onChange({ type: "report-received", report: snapshotReport(report) });
      return snapshotReport(report);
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
      onChange({ type: "source-connected", source: { ...source } });
      return Object.freeze({
        id,
        baseId,
        report: data => recordReport(source, data),
        disconnect: () => unregisterSource(id)
      });
    }

    function unregisterSource(id) {
      const key = String(id || "");
      const source = sources.get(key);
      if (!source) return false;
      sources.delete(key);
      executors.delete(key);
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

    function assignTask(config = {}) {
      const targetId = String(config.targetId || "").trim();
      const action = String(config.action || "").trim();
      const execute = executors.get(targetId);
      if (!execute) throw new Error("No connected executor for target: " + targetId);
      if (!action || action.length > 96) throw new TypeError("Task action must be a non-empty string");
      const payload = config.payload === undefined ? {} : cloneRecord(config.payload, "Task payload");
      const priority = Number.isFinite(Number(config.priority))
        ? Math.max(0, Math.min(100, Number(config.priority)))
        : 50;
      const id = String(config.id || (baseId + "-task-" + (++taskSequence))).trim();
      if (!id || tasks.has(id)) throw new Error("Task id is empty or already exists: " + id);
      const task = {
        id, targetId, action, payload, priority,
        state: "running",
        createdAt: Date.now(),
        startedAt: Date.now(),
        finishedAt: null,
        result: null,
        error: null
      };
      tasks.set(id, task);
      onChange({ type: "task-assigned", task: snapshotTask(task) });

      Promise.resolve().then(() => execute(Object.freeze({
        id: task.id,
        baseId,
        targetId,
        action,
        priority,
        payload: cloneRecord(payload, "Task payload")
      }))).then(result => {
        if (tasks.get(id) !== task) return;
        task.state = "completed";
        task.finishedAt = Date.now();
        task.result = result === undefined || result === null
          ? null
          : cloneRecord(result, "Executor result");
        const source = sources.get(targetId);
        if (source) {
          recordReport(source, {
            kind: "task-result",
            taskId: id,
            action,
            state: "completed",
            result: task.result
          });
        }
        onChange({ type: "task-completed", task: snapshotTask(task) });
      }).catch(error => {
        if (tasks.get(id) !== task) return;
        task.state = "failed";
        task.finishedAt = Date.now();
        task.error = String(error?.message || error || "Executor failed").slice(0, 512);
        const source = sources.get(targetId);
        if (source) {
          recordReport(source, {
            kind: "task-result",
            taskId: id,
            action,
            state: "failed",
            error: task.error
          });
        }
        onChange({ type: "task-failed", task: snapshotTask(task) });
      });
      return snapshotTask(task);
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
        sources: [...sources.values()].map(source => ({
          ...source,
          executorConnected: executors.has(source.id),
          lastReportAt: latestReports.get(source.id)?.receivedAt ?? null
        })),
        latestReports: [...latestReports.values()].map(snapshotReport),
        tasks: [...tasks.values()].map(snapshotTask)
      });
    }

    function getTask(id) {
      const task = tasks.get(String(id || ""));
      return task ? snapshotTask(task) : null;
    }

    return Object.freeze({
      baseId,
      registerSource,
      unregisterSource,
      registerExecutor,
      assignTask,
      getReports,
      getOverview,
      getTask,
      getTaskStates: () => [...TASK_STATES]
    });
  }

  namespace.BaseCoordinationCenter = Object.freeze({ create });
})();