((root, factory) => {
  const api = factory(root);
  const profiler = api.create({
    enabled: false
  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.WorldProfiler = api;
    root.KnowcraftWorldProfiler = profiler;
  }
})(typeof window !== "undefined" ? window : globalThis, function (root) {
  "use strict";

  const WINDOW_MS = 10000;
  const SLOW_MS = 8;
  const MAX_ROWS = 10;

  function create(options = {}) {
    let enabled = false;
    const metrics = new Map();
    const counters = new Map();
    const gauges = new Map();
    let panel = null;
    let activeTab = "performance";
    const eventHistory = [];
    const stabilityEventTypes = new Set([
      "visibilitychange",
      "main-thread.stall",
      "browser.longtask",
      "world-loop.frame-gap",
      "world-loop.wake",
      "world-loop.listener-error",
      "world-loop.tick-breakdown",
      "world-loop.visibility-returned",
      "world-loop.return-first-tick",
      "world-loop.return-first-render",
      "assistant-speech.synthesis-requested",
      "assistant-speech.synthesis-completed",
      "assistant-speech.playback-start",
      "assistant-speech.playback-end",
      "bot.report-received",
      "bot.assignment-changed",
      "bot.processor-tick",
      "bot.processor-update",
      "world-loop.slow-listener"
    ]);
    const lifecycleListeners = [];
    let heartbeatTimer = 0;
    let heartbeatAt = 0;
    let visibilityReturnAt = 0;
    let visibilityReturnId = 0;
    let returnFirstTickRecorded = false;
    let returnFirstRenderRecorded = false;
    let assignmentSource = () => [];
    const botHistory = [];
    const assignmentStatusLabels = {
      assigned: "назначено",
      executing: "выполняется",
      awaiting_report: "отчёт ожидается",
      completed: "завершено",
      error: "ошибка"
    };
    function rememberBotEvent(type, d = {}) {
      const assignment = d.assignment || {};
      const task = d.task || {};
      const report = d.report || {};
      const reportData = report.rawData || report.data || {};
      const reportTask = reportData.taskResult || {};
      const botId = d.bot?.id || d.sourceId || d.id || report.sourceId || d.assessment?.sourceId || assignment.botId || task.targetId || null;
      const taskId = assignment.taskId || task.id || d.taskId || reportTask.taskId || null;
      let message = d.message || d.error || assignment.error || null;
      if (!message && type === "hq-task-assigned") message = "Штаб выдал задание боту: " + String(task.action || "действие не указано");
      if (!message && type === "task-started") message = "Бот начал выполнение задания";
      if (!message && type === "task-completed") message = "Исполнение задания завершено";
      if (!message && type === "task-failed") message = task.error || "Ошибка выполнения задания";
      if (!message && type === "report-received") message = report.sourceType === "bot" && report.receivedAtPosition
        ? "Бот доставил отчёт в Терминал" : "Штаб получил отчёт";
      if (!message && type === "report-quality-assessed") {
        message = "Проверка отчёта: " + String(d.assessment?.status || "не определено");
      }
      if (!message) message = assignment.status || task.state || d.bot?.status || type;
      botHistory.push({
        at: new Date().toISOString(),
        type,
        baseId: d.baseId || null,
        botId,
        taskId,
        action: assignment.action || task.action || reportTask.action || null,
        status: assignment.status || task.state || reportTask.status || null,
        target: assignment.target || null,
        routeLength: Array.isArray(assignment.route) ? assignment.route.length : null,
        returnRouteLength: Array.isArray(assignment.returnRoute) ? assignment.returnRoute.length : null,
        reportId: report.reportId || assignment.reportId || null,
        reportPosition: report.receivedAtPosition || reportTask.finalPosition || null,
        details: type === "dispatch-diagnostic" ? (d.details || null) : null,
        stage: type === "dispatch-diagnostic" ? (d.stage || null) : null,
        reason: type === "dispatch-diagnostic" ? (d.reason || null) : null,
        message: String(message).slice(0, 240)
      });
      if (botHistory.length > 200) botHistory.shift();
    }
    function botSnapshot() {
      const assignments = assignmentSource().slice().sort((a, b) =>
        Number(b.assignedAt || 0) - Number(a.assignedAt || 0));
      return { assignments, history: botHistory.slice() };
    }
    if (root.addEventListener) {
      root.addEventListener("knowcraft:headquarters-work-changed", event => {
        const d = event.detail || {};
        if (d.type === "dispatch-diagnostic") {
          rememberBotEvent(d.type, {
            ...d,
            id: null,
            message: d.reason || "dispatch decision"
          });
        } else if (String(d.type || "").startsWith("assignment-") || [
          "spawn-scan-assigned", "area-scan-assigned", "resource-gathering-assigned",
          "spawn-scan-assignment-failed", "area-scan-assignment-failed", "resource-gathering-assignment-failed"
        ].includes(d.type)) {
          const assignment = d.assignment || d;
          rememberBotEvent(d.type, {
            ...d,
            id: assignment.botId || d.botId,
            message: assignment.error || assignment.status || d.type
          });
        }
      });
      root.addEventListener("knowcraft:bot-error", event => rememberBotEvent("error", event.detail || {}));
      root.addEventListener("knowcraft:base-coordination-changed", event => {
        const detail = event.detail || {};
        if (detail.type === "task-assigned") {
          rememberBotEvent("hq-task-assigned", detail);
        } else if (["task-started", "task-completed", "task-failed", "report-received"].includes(detail.type)) {
          rememberBotEvent(detail.type, detail);
        }
      });
      root.addEventListener("knowcraft:headquarters-work-changed", event => {
        const detail = event.detail || {};
        if (detail.type === "report-quality-assessed") rememberBotEvent(detail.type, detail);
      });
    }
    let panelVisible = false;
    let refreshTimer = 0;
    let observer = null;
    let lastFrameAt = 0;
    let frameIntervals = [];
    let renderIntervals = [];
    let lastRenderAt = 0;
    let longTasks = [];
    const lifetime = {
      frames: { count: 0, total: 0, min: Infinity, max: 0, slow: 0 },
      renders: { count: 0, total: 0, min: Infinity, max: 0, slow: 0 },
      longTasks: { count: 0, total: 0, max: 0 }
    };

    function now() { return root.performance?.now?.() ?? Date.now(); }

    function event(type, details = {}) {
      if (!enabled || !stabilityEventTypes.has(type)) return;
      if (type === "visibilitychange" && details.hidden === false) {
        visibilityReturnAt = now();
        visibilityReturnId += 1;
        returnFirstTickRecorded = false;
        returnFirstRenderRecorded = false;
        return;
      }
      const current = now();
      const eventDetails = { ...details };
      if (visibilityReturnAt && current - visibilityReturnAt <= 15000) {
        eventDetails.returnId = visibilityReturnId;
        eventDetails.sinceReturnMs = Math.round(current - visibilityReturnAt);
      }
      eventHistory.push({ at: new Date().toISOString(), elapsedMs: Math.round(current), type, details: eventDetails });
      if (eventHistory.length > 240) eventHistory.shift();
    }

    function markReturnFrame(durationMs) {
      if (!enabled || !visibilityReturnAt || returnFirstTickRecorded) return;
      const elapsed = now() - visibilityReturnAt;
      if (elapsed > 15000) return;
      returnFirstTickRecorded = true;
      event("world-loop.return-first-tick", {
        returnDelayMs: Math.round(elapsed),
        tickDurationMs: Math.round(Number(durationMs) || 0)
      });
    }

    function markReturnRender(durationMs) {
      if (!enabled || !visibilityReturnAt || returnFirstRenderRecorded) return;
      const elapsed = now() - visibilityReturnAt;
      if (elapsed > 15000) return;
      returnFirstRenderRecorded = true;
      event("world-loop.return-first-render", {
        returnDelayMs: Math.round(elapsed),
        renderDurationMs: Math.round(Number(durationMs) || 0)
      });
    }

    function startLifecycleDiagnostics() {
      const listen = (target, name, handler) => {
        target?.addEventListener?.(name, handler);
        lifecycleListeners.push(() => target?.removeEventListener?.(name, handler));
      };
      const pageState = () => ({ hidden: Boolean(root.document?.hidden), visibility: root.document?.visibilityState || "unknown", focused: root.document?.hasFocus?.() ?? null });
      listen(root.document, "visibilitychange", () => {
        heartbeatAt = now();
        event("visibilitychange", pageState());
      });
      const speechEvents = [
        ["knowcraft:assistant-speech-synthesis-requested", "assistant-speech.synthesis-requested"],
        ["knowcraft:assistant-speech-synthesis-completed", "assistant-speech.synthesis-completed"],
        ["knowcraft:assistant-speech-start", "assistant-speech.playback-start"],
        ["knowcraft:assistant-speech-end", "assistant-speech.playback-end"]
      ];
      for (const [name, type] of speechEvents) {
        listen(root, name, e => {
          const d = e.detail || {};
          event(type, {
            purpose: d.purpose || null,
            requestId: d.requestId ?? null,
            dialogueEventId: d.dialogueEventId || null,
            textLength: Number.isFinite(d.textLength) ? d.textLength : null,
            audioBytes: Number.isFinite(d.audioBytes) ? d.audioBytes : null,
            cancelled: d.cancelled === true,
            error: d.error ? String(d.error).slice(0, 180) : null
          });
        });
      }
      listen(root, "knowcraft:base-coordination-changed", e => {
        const d = e.detail || {};
        const types = { "report-received": "bot.report-received" };
        const type = types[d.type];
        if (!type) return;
        const assignment = d.assignment || {};
        const task = d.task || {};
        event(type, {
          botId: d.bot?.id || d.botId || d.report?.sourceId || d.sourceId || assignment.botId || task.targetId || null,
          taskId: assignment.taskId || task.id || d.taskId || d.report?.rawData?.taskResult?.taskId || null,
          action: assignment.action || task.action || d.action || d.report?.rawData?.taskResult?.action || null,
          status: assignment.status || task.state || d.report?.rawData?.taskResult?.status || null
        });
      });
      listen(root, "knowcraft:headquarters-work-changed", e => {
        const d = e.detail || {};
        if (!String(d.type || "").startsWith("assignment-")) return;
        const a = d.assignment || d;
        event("bot.assignment-changed", {
          botId: a.botId || d.botId || null,
          taskId: a.taskId || d.taskId || null,
          action: a.action || null,
          status: a.status || null
        });
      });
      heartbeatAt = now();
      heartbeatTimer = root.setInterval(() => {
        const current = now();
        const driftMs = current - heartbeatAt - 250;
        heartbeatAt = current;
        if (root.document?.hidden) return;
        if (driftMs >= 100) event("main-thread.stall", { driftMs: Math.round(driftMs), ...pageState() });
      }, 250);
    }

    function stopLifecycleDiagnostics() {
      if (heartbeatTimer) root.clearInterval(heartbeatTimer);
      heartbeatTimer = 0;
      heartbeatAt = 0;
      while (lifecycleListeners.length) lifecycleListeners.pop()();
    }

    function createDetailAccumulator() {
      return { numericSum: 0, numericCount: 0, categories: new Map(), children: new Map(), kind: null, lastCategory: null };
    }

    function addDetailValue(accumulator, value) {
      if (value === undefined || value === null) return;
      if (typeof value === "number" && Number.isFinite(value)) {
        accumulator.kind = accumulator.kind || "number";
        if (accumulator.kind !== "number") return;
        accumulator.numericSum += value;
        accumulator.numericCount += 1;
        return;
      }
      if (value && typeof value === "object" && !Array.isArray(value)) {
        accumulator.kind = accumulator.kind || "object";
        if (accumulator.kind !== "object") return;
        for (const [key, nestedValue] of Object.entries(value)) {
          if (!accumulator.children.has(key)) accumulator.children.set(key, createDetailAccumulator());
          addDetailValue(accumulator.children.get(key), nestedValue);
        }
        return;
      }
      accumulator.kind = accumulator.kind || "category";
      if (accumulator.kind !== "category") return;
      const key = typeof value + ":" + String(value);
      const entry = accumulator.categories.get(key) || { value, count: 0, last: 0 };
      entry.count += 1;
      entry.last = ++detailCategorySequence;
      accumulator.categories.set(key, entry);
      accumulator.lastCategory = key;
    }

    let detailCategorySequence = 0;

    function readDetailAccumulator(accumulator) {
      if (accumulator.kind === "number") {
        return accumulator.numericCount ? accumulator.numericSum / accumulator.numericCount : null;
      }
      if (accumulator.kind === "object") {
        const result = {};
        for (const [key, child] of accumulator.children) result[key] = readDetailAccumulator(child);
        return result;
      }
      if (accumulator.kind === "category") {
        return Array.from(accumulator.categories.values()).sort((a, b) =>
          b.count - a.count || b.last - a.last
        )[0]?.value ?? null;
      }
      return null;
    }

    function record(name, duration, details) {
      if (!enabled) return;
      const value = Math.max(0, Number(duration) || 0);
      const timestamp = now();
      let metric = metrics.get(name);
      if (!metric) {
        metric = {
          samples: [], detailSamples: [], total: 0, max: 0, min: Infinity,
          slow: 0, last: 0, calls: 0, detailAccumulator: createDetailAccumulator(),
          detailCalls: 0
        };
        metrics.set(name, metric);
      }
      metric.samples.push({ at: timestamp, duration: value });
      metric.total += value;
      metric.calls += 1;
      metric.max = Math.max(metric.max, value);
      metric.min = Math.min(metric.min, value);
      metric.last = value;
      metric.slow += value >= SLOW_MS ? 1 : 0;
      if (details !== undefined) {
        metric.detailSamples.push({ at: timestamp, value: details });
        addDetailValue(metric.detailAccumulator, details);
        metric.detailCalls += 1;
      }
      prune(timestamp);
    }

    // Numeric diagnostic fields are averaged across every call in the active
    // window. Categorical fields use their most frequent value (latest wins
    // ties), so a transient empty frame cannot erase the dominant scene state.
    function aggregateDetailValues(values) {
      const present = values.filter(value => value !== undefined && value !== null);
      if (!present.length) return null;
      if (present.every(value => typeof value === "number" && Number.isFinite(value))) {
        return present.reduce((sum, value) => sum + value, 0) / present.length;
      }
      if (present.every(value => typeof value === "object" && !Array.isArray(value))) {
        const keys = new Set(present.flatMap(value => Object.keys(value)));
        const result = {};
        for (const key of keys) {
          const nested = present.filter(value => Object.prototype.hasOwnProperty.call(value, key))
            .map(value => value[key]);
          result[key] = aggregateDetailValues(nested);
        }
        return result;
      }
      const frequencies = new Map();
      for (const value of present) {
        const key = typeof value + ":" + String(value);
        const entry = frequencies.get(key) || { value, count: 0, lastIndex: -1 };
        entry.count += 1;
        entry.lastIndex = present.indexOf(value);
        frequencies.set(key, entry);
      }
      return Array.from(frequencies.values()).sort((a, b) =>
        b.count - a.count || b.lastIndex - a.lastIndex
      )[0].value;
    }

    function aggregateDetails(samples) {
      if (!samples.length) return null;
      const latest = samples[samples.length - 1].value;
      if (!latest || typeof latest !== "object" || Array.isArray(latest)) {
        return aggregateDetailValues(samples.map(sample => sample.value));
      }
      return aggregateDetailValues(samples.map(sample => sample.value));
    }

    function prune(timestamp = now()) {
      const cutoff = timestamp - WINDOW_MS;
      for (const [name, metric] of metrics) {
        while (metric.samples.length && metric.samples[0].at < cutoff) metric.samples.shift();
        while (metric.detailSamples.length && metric.detailSamples[0].at < cutoff) metric.detailSamples.shift();
        // Keep lifetime aggregates even when a metric has no samples in the current window.
      }
      frameIntervals = frameIntervals.filter(item => item.at >= cutoff);
      renderIntervals = renderIntervals.filter(item => item.at >= cutoff);
      longTasks = longTasks.filter(item => item.at >= cutoff);
    }

    function count(name, amount = 1, details) {
      if (!enabled) return;
      const entry = counters.get(name) || { value: 0, details: null };
      entry.value += Number(amount) || 0;
      if (details !== undefined) entry.details = details;
      counters.set(name, entry);
    }

    function gauge(name, value, details) {
      if (!enabled) return;
      gauges.set(name, { value: Number(value) || 0, details: details ?? null });
    }

    function measure(name, callback, details) {
      if (typeof callback !== "function") return undefined;
      if (!enabled) return callback();
      const startedAt = now();
      try {
        return callback();
      } finally {
        record(name, now() - startedAt, details);
      }
    }

    async function trackAsync(name, callback, details = {}) {
      if (typeof callback !== "function") return undefined;
      if (!enabled) return callback();
      const label = String(name || "unnamed").slice(0, 120);
      const metadata = details && typeof details === "object" ? details : {};
      const startedAt = now();
      try {
        const result = await callback();
        const durationMs = Math.max(0, now() - startedAt);
        record("activity." + label, durationMs, metadata);
        return result;
      } catch (error) {
        const durationMs = Math.max(0, now() - startedAt);
        record("activity." + label, durationMs, { ...metadata, failed: true });
        throw error;
      }
    }

    function frame(timestamp) {
      if (!enabled) return;
      const current = Number(timestamp) || now();
      if (lastFrameAt) {
        const duration = current - lastFrameAt;
        frameIntervals.push({ at: current, duration });
        lifetime.frames.count += 1;
        lifetime.frames.total += duration;
        lifetime.frames.min = Math.min(lifetime.frames.min, duration);
        lifetime.frames.max = Math.max(lifetime.frames.max, duration);
        lifetime.frames.slow += duration >= 33.3 ? 1 : 0;
      }
      lastFrameAt = current;
      prune(current);
    }

    function renderFrame(timestamp) {
      if (!enabled) return;
      const current = Number(timestamp) || now();
      if (lastRenderAt) {
        const duration = current - lastRenderAt;
        renderIntervals.push({ at: current, duration });
        lifetime.renders.count += 1;
        lifetime.renders.total += duration;
        lifetime.renders.min = Math.min(lifetime.renders.min, duration);
        lifetime.renders.max = Math.max(lifetime.renders.max, duration);
        lifetime.renders.slow += duration >= 33.3 ? 1 : 0;
      }
      lastRenderAt = current;
      prune(current);
    }

    function getSnapshot() {
      prune();
      const rows = [];
      for (const [name, metric] of metrics) {
        const values = metric.samples.map(sample => sample.duration);
        const total = values.reduce((sum, value) => sum + value, 0);
        const sorted = values.slice().sort((a, b) => a - b);
        rows.push({
          name, calls: values.length, totalMs: total,
          avgMs: values.length ? total / values.length : 0,
          maxMs: values.length ? Math.max(...values) : 0,
          p95Ms: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0,
          slowCalls: values.filter(value => value >= SLOW_MS).length,
          lastMs: values.length ? values[values.length - 1] : 0,
          details: aggregateDetails(metric.detailSamples),
          detailSamples: metric.detailSamples.length,
          allTime: {
            calls: metric.calls, totalMs: metric.total,
            avgMs: metric.calls ? metric.total / metric.calls : 0,
            minMs: metric.calls ? metric.min : 0, maxMs: metric.max,
            slowCalls: metric.slow,
            details: readDetailAccumulator(metric.detailAccumulator),
            detailSamples: metric.detailCalls
          }
        });
      }
      rows.sort((a, b) => b.totalMs - a.totalMs);
      const intervals = frameIntervals.map(item => item.duration);
      const averageFrameMs = intervals.length
        ? intervals.reduce((sum, value) => sum + value, 0) / intervals.length : 0;
      const fps = averageFrameMs > 0 ? 1000 / averageFrameMs : 0;
      const slowFrames = intervals.filter(value => value >= 33.3).length;
      const maxFrameMs = intervals.length ? Math.max(...intervals) : 0;
      const renderedIntervals = renderIntervals.map(item => item.duration);
      const averageRenderFrameMs = renderedIntervals.length
        ? renderedIntervals.reduce((sum, value) => sum + value, 0) / renderedIntervals.length : 0;
      const renderFps = averageRenderFrameMs > 0 ? 1000 / averageRenderFrameMs : 0;
      const slowRenderFrames = renderedIntervals.filter(value => value >= 33.3).length;
      const maxRenderFrameMs = renderedIntervals.length ? Math.max(...renderedIntervals) : 0;
      return {
        enabled, windowMs: WINDOW_MS, slowThresholdMs: SLOW_MS,
        fps, averageFrameMs, maxFrameMs, slowFrames, frameSamples: intervals.length,
        renderFps, averageRenderFrameMs, maxRenderFrameMs,
        slowRenderFrames, renderSamples: renderedIntervals.length,
        longTasks: longTasks.length,
        allTime: {
          frames: { ...lifetime.frames, avgMs: lifetime.frames.count ? lifetime.frames.total / lifetime.frames.count : 0,
            minMs: lifetime.frames.count ? lifetime.frames.min : 0 },
          renders: { ...lifetime.renders, avgMs: lifetime.renders.count ? lifetime.renders.total / lifetime.renders.count : 0,
            minMs: lifetime.renders.count ? lifetime.renders.min : 0 },
          longTasks: { ...lifetime.longTasks }
        },
        rows: rows.slice(0, MAX_ROWS),
        counters: Array.from(counters, ([name, entry]) => ({ name, value: entry.value, details: entry.details }))
          .sort((a, b) => b.value - a.value),
        gauges: Array.from(gauges, ([name, entry]) => ({ name, value: entry.value, details: entry.details }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        memory: root.performance?.memory ? {
          usedMB: root.performance.memory.usedJSHeapSize / 1048576,
          totalMB: root.performance.memory.totalJSHeapSize / 1048576,
          limitMB: root.performance.memory.jsHeapSizeLimit / 1048576
        } : null
      };
    }

    function format(value) { return Number(value || 0).toFixed(1); }

    function buildCompactReport(snapshot = getSnapshot()) {
      const lines = [
        "Knowcraft — отчёт производительности",
        `Окно: последние ${Math.round(snapshot.windowMs / 1000)} с · медленный вызов: ≥${format(snapshot.slowThresholdMs)} ms`,
        "",
        "ЦИКЛ ОБНОВЛЕНИЯ МИРА",
        `Частота: ${format(snapshot.fps)} /с · интервал: ${format(snapshot.averageFrameMs)} ms · максимум: ${format(snapshot.maxFrameMs)} ms`,
        `Интервалы ≥33 ms: ${snapshot.slowFrames} из ${snapshot.frameSamples}`,
        "",
        "ОТРИСОВКА VIEWPORT",
        `FPS: ${format(snapshot.renderFps)} · средний интервал: ${format(snapshot.averageRenderFrameMs)} ms · максимум: ${format(snapshot.maxRenderFrameMs)} ms`,
        `Кадры ≥33 ms: ${snapshot.slowRenderFrames} из ${snapshot.renderSamples} · Long tasks: ${snapshot.longTasks}`,
        "",
        "НАКОПИТЕЛЬНО С МОМЕНТА СБРОСА",
        `Цикл мира: ${snapshot.allTime.frames.count} интервалов · avg ${format(snapshot.allTime.frames.avgMs)} ms · min ${format(snapshot.allTime.frames.minMs)} · max ${format(snapshot.allTime.frames.max)} · ≥33 ms: ${snapshot.allTime.frames.slow}`,
        `Viewport: ${snapshot.allTime.renders.count} интервалов · avg ${format(snapshot.allTime.renders.avgMs)} ms · min ${format(snapshot.allTime.renders.minMs)} · max ${format(snapshot.allTime.renders.max)} · ≥33 ms: ${snapshot.allTime.renders.slow}`,
        `Long tasks: ${snapshot.allTime.longTasks.count} · суммарно ${format(snapshot.allTime.longTasks.total)} ms · max ${format(snapshot.allTime.longTasks.max)} ms`
      ];

      if (snapshot.memory) {
        lines.push(`Память JS: ${format(snapshot.memory.usedMB)} / ${format(snapshot.memory.limitMB)} MB`);
      }

      const rows = snapshot.rows.filter(row => row.calls > 0).slice(0, 10);
      lines.push("", "САМЫЕ ЗАТРАТНЫЕ ЭТАПЫ");
      if (!rows.length) {
        lines.push("Пока нет измерений.");
      } else {
        for (const row of rows) {
          lines.push(
            `• ${row.name}: Σ ${format(row.totalMs)} ms · avg ${format(row.avgMs)} · max ${format(row.maxMs)} · ${row.calls} выз. · медленных ${row.slowCalls}`,
          );
        }
      }

      const diagnosticNames = [
        "render.rock-shadows",
        "render.rock-shadow-path-draw",
        "render.rock-shadow-path-composite",
        "render.rock-shadow-path-fallback",
        "render.tile-obstacles-total"
      ];
      const diagnosticRows = diagnosticNames
        .map(name => snapshot.rows.find(row => row.name === name))
        .filter(row => row?.details);
      if (diagnosticRows.length) {
        lines.push("", "ДИАГНОСТИКА ТЕНЕЙ И ПРЕПЯТСТВИЙ");
        for (const row of diagnosticRows) {
          const details = JSON.stringify(row.details);
          const allTimeDetails = JSON.stringify(row.allTime.details);
          lines.push(`• ${row.name}: окно ${details.length > 420 ? details.slice(0, 417) + "..." : details}`);
          lines.push(`  накопительно (${row.allTime.detailSamples} выз.): ${allTimeDetails.length > 420 ? allTimeDetails.slice(0, 417) + "..." : allTimeDetails}`);
        }
      }

      const signals = [
        ...snapshot.gauges.map(item => ({ name: item.name, value: format(item.value),
          details: item.details ? JSON.stringify(item.details) : "" })),
        ...snapshot.counters.map(item => ({ name: item.name, value: String(item.value) }))
      ].slice(0, 8);
      if (signals.length) {
        lines.push("", "СОСТОЯНИЕ");
        for (const item of signals) lines.push(`• ${item.name}: ${item.value}${item.details ? " · " + item.details.slice(0, 360) : ""}`);
      }

      const botData = botSnapshot();
      lines.push("", "НАЗНАЧЕНИЯ ШТАБА");
      for (const assignment of botData.assignments) lines.push(JSON.stringify(assignment));
      for (const event of botData.history) lines.push(JSON.stringify(event));
      const loadingReport = root.KnowcraftWorldLoadingTiming?.getReportText?.();
      if (loadingReport) lines.push("", "ОТДЕЛЬНЫЙ ОТЧЁТ ЗАГРУЗКИ", loadingReport);

      return lines.join("\n");
    }

    function buildBotReport() {
      const data = botSnapshot();
      const active = data.assignments.filter(item => ["assigned", "executing", "awaiting_report"].includes(item.status));
      const lines = [
        "Knowcraft — отчёт назначений Штаба",
        "Время: " + new Date().toISOString(),
        "Назначений: " + data.assignments.length + " · активных: " + active.length,
        "",
        "РЕЕСТР НАЗНАЧЕНИЙ"
      ];
      if (!data.assignments.length) lines.push("Назначений пока нет.");
      for (const assignment of data.assignments) lines.push(JSON.stringify(assignment));
      const dispatchEvents = data.history.filter(event => event.type === "dispatch-diagnostic");
      lines.push("", "РЕШЕНИЯ ДИСПЕТЧЕРА ШТАБА");
      if (!dispatchEvents.length) lines.push("Диагностика решений пока не записана. Оставь F3 включённой и дождись запуска диспетчеризации.");
      for (const event of dispatchEvents) lines.push(JSON.stringify(event));
      lines.push("", "ИСТОРИЯ СОБЫТИЙ");
      if (!data.history.length) lines.push("Событий пока нет.");
      for (const event of data.history) lines.push(JSON.stringify(event));
      return lines.join("\n");
    }

    function buildStabilityReport() {
      const lines = [
        "Knowcraft — диагностика возврата во вкладку и зависаний",
        "Записано событий: " + eventHistory.length + " · лимит истории: 240",
        "Порог: главный поток ≥100 ms · полный тик ≥33 ms · подписчик ≥8 ms",
        "",
        "ХРОНОЛОГИЯ СОБЫТИЙ (новые внизу)"
      ];
      if (!eventHistory.length) lines.push("Событий пока нет. Оставь диагностику включённой и воспроизведи задержку.");
      for (const item of eventHistory) {
        if (stabilityEventTypes.has(item.type)) lines.push(JSON.stringify(item));
      }
      const snapshot = getSnapshot();
      lines.push("", "СВОДКА",
        "Текущая видимость: " + (root.document?.visibilityState || "unknown") +
        " · фокус окна: " + String(root.document?.hasFocus?.() ?? "unknown"),
        "Long tasks за окно: " + snapshot.longTasks,
        "Последние измерения: " + snapshot.rows.filter(row => row.calls).slice(0, 8)
          .map(row => row.name + "=" + format(row.maxMs) + "ms max/" + row.calls + "x").join(" · "));
      const diagnosticRows = snapshot.rows.filter(row => row.calls &&
        (row.name.startsWith("report.") || row.name.startsWith("render.command-type-total.")));
      if (diagnosticRows.length) {
        lines.push("", "ДИАГНОСТИКА ОБРАБОТКИ ОТЧЁТОВ И ОТРИСОВКИ");
        for (const row of diagnosticRows) {
          const details = row.details ? " · " + JSON.stringify(row.details).slice(0, 300) : "";
          lines.push("• " + row.name + "=" + format(row.maxMs) + "ms max/" + row.calls + "x" + details);
        }
      }
      return lines.join("\n");
    }

    function buildRuntimeReport() {
      const monitor = root.KnowcraftRuntimeActivityMonitor;
      const entries = monitor?.snapshot?.(200) || [];
      const lines = [
        "Knowcraft — глобальная активность главного потока",
        "Порог записи: " + (monitor?.thresholdMs ?? 8) + " ms · записей в буфере: " + (monitor?.size ?? 0),
        "",
        "ПОСЛЕДНИЕ ДЛИТЕЛЬНЫЕ CALLBACK (новые вверху)"
      ];
      if (!entries.length) lines.push("Длительных callback пока нет.");
      for (const item of entries) lines.push(JSON.stringify(item));
      lines.push("", "Вложенные измерения могут перекрываться; их длительности нельзя суммировать.");
      return lines.join("\n");
    }

    async function copyReport() {
      const report = activeTab === "bots" ? buildBotReport()
        : activeTab === "stability" ? buildStabilityReport()
        : activeTab === "runtime" ? buildRuntimeReport() : buildCompactReport();
      try {
        const clipboard = root.navigator?.clipboard;
        if (clipboard?.writeText) {
          await clipboard.writeText(report);
          return true;
        }
      } catch (_) { /* Fall through to the legacy clipboard path. */ }
      try {
        const textarea = root.document?.createElement("textarea");
        if (!textarea || !root.document.body) return false;
        textarea.value = report;
        textarea.setAttribute("readonly", "");
        textarea.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
        root.document.body.append(textarea);
        textarea.select();
        const copied = Boolean(root.document.execCommand?.("copy"));
        textarea.remove();
        return copied;
      } catch (_) {
        return false;
      }
    }

    function notifyStateChange() {
      if (typeof root.dispatchEvent !== "function" || typeof root.CustomEvent !== "function") return;
      root.dispatchEvent(new root.CustomEvent("knowcraft:world-profiler-state-change", {
        detail: { enabled }
      }));
    }

    function renderPanel() {
      if (!enabled) return;
      // Observe progress even while the panel is hidden; never drive bot behavior.
      if (!panel || !panelVisible) { botSnapshot(); return; }
      if (activeTab === "runtime") {
        const monitor = root.KnowcraftRuntimeActivityMonitor;
        const entries = monitor?.snapshot?.(100) || [];
        const runtimeRows = entries.map(item =>
          '<div style="padding:5px 2px;border-bottom:1px solid #28505a">' +
          '<b>' + escapeHtml(item.kind + " · " + item.label) + '</b> <strong>' + format(item.durationMs) + ' ms</strong><br>' +
          '<small>' + escapeHtml(item.source) + '</small>' +
          (item.scheduledDelayMs !== null && item.scheduledDelayMs !== undefined
            ? '<br><small>Задержка планирования: ' + format(item.latenessMs || 0) + ' ms · интервал: ' + format(item.scheduledDelayMs) + ' ms</small>' : '') +
          (item.failed ? '<br><small>Ошибка: ' + escapeHtml(item.error || "unknown") + '</small>' : '') +
          '</div>'
        ).join("");
        panel.innerHTML = '<div class="kw-prof-head"><b>Knowcraft · глобальная активность</b><span>Порог записи ≥' + monitor?.thresholdMs + ' ms</span></div>' +
          tabBar() + '<div class="kw-prof-summary">Записей: ' + (monitor?.size || 0) + ' · буфер: 400 · учитываются длительные callback главного потока</div>' +
          '<div class="kw-prof-summary">Источник берётся из стека места регистрации/планирования. Вложенные измерения перекрываются и не суммируются.</div>' +
          (runtimeRows || '<div>Длительных callback пока нет. Оставь мониторинг включённым и воспроизведи задержку.</div>') + actions();
        bindPanel(); return;
      }
      if (activeTab === "stability") {
        const eventsHtml = eventHistory.filter(item => stabilityEventTypes.has(item.type)).slice().reverse().map(item =>
          '<div style="padding:5px 2px;border-bottom:1px solid #28505a"><b>' + escapeHtml(item.type) + '</b> <small>' + escapeHtml(item.at) + '</small><br><span>' + escapeHtml(JSON.stringify(item.details)) + '</span></div>'
        ).join("");
        panel.innerHTML = '<div class="kw-prof-head"><b>Knowcraft · диагностика</b><span>F3 — скрыть</span></div>' +
          tabBar() + '<div class="kw-prof-summary">Событий: ' + eventHistory.length + ' / 240 · stall ≥100 ms · медленный тик/подписчик ≥8 ms</div>' +
          '<div class="kw-prof-summary">Подготовка земли: start ' + eventHistory.filter(item => item.type === "ground-prefetch-start").length +
          ' · complete ' + eventHistory.filter(item => item.type === "ground-prefetch-complete").length + '</div>' +
          (eventsHtml || '<div>Событий пока нет. Оставь F3 включённой и воспроизведи задержку.</div>') + actions();
        bindPanel(); return;
      }
      if (activeTab === "bots") {
        const data = botSnapshot();
        const active = data.assignments.filter(a => ["assigned", "executing", "awaiting_report"].includes(a.status));
        panel.innerHTML = '<div class="kw-prof-head"><b>Knowcraft · диагностика</b><span>F3 — скрыть</span></div>' +
          tabBar() + '<div class="kw-prof-summary">Назначений: ' + data.assignments.length + ' · активных: ' + active.length + '</div>' +
          (data.assignments.length ? data.assignments.map(a => {
            const target = a.target ? JSON.stringify(a.target) : "—";
            const route = Array.isArray(a.route) ? a.route.length : 0;
            const returnRoute = Array.isArray(a.returnRoute) ? a.returnRoute.length : 0;
            const routeText = Array.isArray(a.route) ? a.route.map(point => point.x + "," + point.y).join(" → ") : "не задан";
            const returnRouteText = Array.isArray(a.returnRoute) ? a.returnRoute.map(point => point.x + "," + point.y).join(" → ") : "не задан";
            const result = a.error || (a.result?.message || a.result?.status || "—");
            return '<div style="padding:6px;border-bottom:1px solid #28505a">' +
              escapeHtml(a.botId + " · " + a.taskId + " · база " + a.baseId) + '<br>' +
              escapeHtml("Задание: " + a.action + " · тип: " + a.kind + " · статус: " + (assignmentStatusLabels[a.status] || a.status)) + '<br>' +
              escapeHtml("Цель: " + target) + '<br>' +
              escapeHtml("Маршрут (" + route + "): " + routeText) + '<br>' +
              escapeHtml("Обратный маршрут (" + returnRoute + "): " + returnRouteText) + '<br>' +
              escapeHtml("Результат: " + result) +
              '</div>';
          }).join("") : '<div>Назначений пока нет.</div>') +
          '<div class="kw-prof-summary">История изменений назначений</div>' +
          (data.history.length ? data.history.slice().reverse().map(e => '<div style="padding:4px 2px;border-bottom:1px solid rgba(140,239,255,.12)">' +
            escapeHtml(e.at + " · " + e.type + " · " + (e.baseId || "") + " · " + (e.botId || "") + " · " + e.message) +
            (e.type === "dispatch-diagnostic" ? '<br><small>' + escapeHtml(JSON.stringify({ reason: e.reason, details: e.details }).slice(0, 1400)) + '</small>' : '') +
            '</div>').join("") : '<div>Событий пока нет.</div>') +
          actions();
        bindPanel(); return;
      }
      const snapshot = getSnapshot();
      const rows = snapshot.rows.map(row =>
        '<tr><td>' + escapeHtml(row.name) + '</td><td>' + format(row.totalMs) +
        '</td><td>' + format(row.avgMs) + '</td><td>' + format(row.maxMs) +
        '</td><td>' + row.calls + '</td><td>' + row.slowCalls + '</td></tr>'
      ).join("");
      const countersHtml = [
        ...snapshot.gauges.map(item => '<span>' + escapeHtml(item.name) + ': <b>' + format(item.value) + '</b>' + (item.details ? ' <small>' + escapeHtml(JSON.stringify(item.details).slice(0, 360)) + '</small>' : '') + '</span>'),
        ...snapshot.counters.map(item => '<span>' + escapeHtml(item.name) + ': <b>' + item.value + '</b></span>')
      ].join("");
      const memory = snapshot.memory
        ? ' · JS heap ' + format(snapshot.memory.usedMB) + '/' + format(snapshot.memory.limitMB) + ' MB'
        : "";
      panel.innerHTML =
        '<div class="kw-prof-head"><b>Knowcraft · диагностика</b><span>F3 — скрыть</span></div>' +
        tabBar() + '<div class="kw-prof-summary">tick ' + format(snapshot.fps) + '/s' +
        ' · цикл ' + format(snapshot.averageFrameMs) + ' ms · render ' + format(snapshot.renderFps) + ' FPS (' + format(snapshot.averageRenderFrameMs) + ' ms) · Long tasks ' + snapshot.longTasks +
        memory + '</div>' +
        '<table><thead><tr><th>Этап</th><th>Σ ms</th><th>avg</th><th>max</th><th>n</th><th>≥8 ms</th></tr></thead>' +
        '<tbody>' + (rows || '<tr><td colspan="6">Пока нет измерений</td></tr>') + '</tbody></table>' +
        '<div class="kw-prof-counters">' + countersHtml + '</div>' +
        actions();
      bindPanel();
    }
    function tabBar() {
      return '<div class="kw-prof-actions"><button type="button" data-tab="performance">Производительность</button>' +
        '<button type="button" data-tab="runtime">Активность</button>' +
        '<button type="button" data-tab="bots">Боты</button>' +
        '<button type="button" data-tab="stability">События</button></div>';
    }
    function actions() {
      return '<div class="kw-prof-actions"><button type="button" data-prof-copy>Скопировать отчёт</button>' +
        '<button type="button" data-prof-reset>Сбросить</button></div>';
    }
    function bindPanel() {
      for (const button of panel.querySelectorAll("[data-tab]")) {
        button.style.borderColor = button.dataset.tab === activeTab ? "#00eaff" : "#168aa0";
        button.addEventListener("click", () => { activeTab = button.dataset.tab; renderPanel(); });
      }
      panel.querySelector("[data-prof-copy]")?.addEventListener("click", copyReport, { once: true });
      panel.querySelector("[data-prof-reset]")?.addEventListener("click", reset, { once: true });
    }

    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
      })[char]);
    }

    function ensurePanel() {
      if (panel || !root.document?.body) return;
      panel = root.document.createElement("section");
      panel.id = "knowcraft-world-profiler";
      panel.style.cssText = "position:fixed;z-index:2147483000;top:12px;right:12px;width:min(760px,calc(100vw - 24px));max-height:65vh;overflow:auto;padding:12px;background:rgba(0,8,20,.96);border:1px solid #00eaff;border-radius:8px;color:#d9faff;font:12px/1.45 ui-monospace,monospace;box-shadow:0 0 18px rgba(0,234,255,.16);display:" + (panelVisible ? "block" : "none");
      const style = root.document.createElement("style");
      style.textContent = "#knowcraft-world-profiler .kw-prof-head,#knowcraft-world-profiler .kw-prof-actions{display:flex;justify-content:space-between;gap:12px;align-items:center}#knowcraft-world-profiler .kw-prof-summary{margin:8px 0;color:#8cefff}#knowcraft-world-profiler table{width:100%;border-collapse:collapse}#knowcraft-world-profiler th,#knowcraft-world-profiler td{padding:4px 6px;text-align:right;border-bottom:1px solid rgba(140,239,255,.15)}#knowcraft-world-profiler th:first-child,#knowcraft-world-profiler td:first-child{text-align:left}#knowcraft-world-profiler .kw-prof-counters{display:flex;flex-wrap:wrap;gap:6px 14px;margin:8px 0;color:#a9cbd2}#knowcraft-world-profiler button{background:#062333;color:#c9faff;border:1px solid #168aa0;border-radius:5px;padding:5px 9px;cursor:pointer}#knowcraft-world-profiler .kw-prof-actions:last-child{position:sticky;bottom:-12px;z-index:2;margin-top:8px;padding:8px 0 12px;background:rgba(0,8,20,.98);border-top:1px solid rgba(0,234,255,.35)}";
      root.document.head.append(style);
      root.document.body.append(panel);

    }

    function enable() {
      if (enabled) return;
      enabled = true;
      panelVisible = true;
      lastFrameAt = 0;
      lastRenderAt = 0;
      ensurePanel();
      notifyStateChange();
      startLifecycleDiagnostics();
      if (typeof root.PerformanceObserver === "function") {
        const supportedEntryTypes = root.PerformanceObserver.supportedEntryTypes;
        const supportsLongTask = Array.isArray(supportedEntryTypes) &&
          supportedEntryTypes.includes("longtask");
        if (supportsLongTask) {
          try {
            observer = new root.PerformanceObserver(list => {
              for (const entry of list.getEntries()) {
                longTasks.push({ at: now(), duration: entry.duration });
                if (entry.duration >= 50) event("browser.longtask", { durationMs: Math.round(entry.duration), startTime: Math.round(entry.startTime) });
                lifetime.longTasks.count += 1;
                lifetime.longTasks.total += entry.duration;
                lifetime.longTasks.max = Math.max(lifetime.longTasks.max, entry.duration);
              }
              prune();
            });
            observer.observe({ entryTypes: ["longtask"] });
          } catch (_) { observer = null; }
        }
      }
      refreshTimer = root.setInterval(renderPanel, 500);
      renderPanel();
    }

    function disable() {
      enabled = false;
      panelVisible = false;
      notifyStateChange();
      if (refreshTimer) root.clearInterval(refreshTimer);
      refreshTimer = 0;
      observer?.disconnect();
      observer = null;
      stopLifecycleDiagnostics();
      if (panel) panel.remove();
      panel = null;
      lastFrameAt = 0;
      lastRenderAt = 0;
    }

    function toggle() {
      panelVisible = !panelVisible;
      if (panelVisible) {
        if (!enabled) enable();
        ensurePanel();
        if (panel) panel.style.display = "block";
        renderPanel();
      } else if (panel) {
        panel.style.display = "none";
      }
      notifyStateChange();
    }

    function reset() {
      botHistory.length = 0;
      eventHistory.length = 0;
      metrics.clear();
      root.KnowcraftRuntimeActivityMonitor?.reset?.();
      counters.clear();
      gauges.clear();
      frameIntervals = [];
      renderIntervals = [];
      lastRenderAt = 0;
      longTasks = [];
      lifetime.frames = { count: 0, total: 0, min: Infinity, max: 0, slow: 0 };
      lifetime.renders = { count: 0, total: 0, min: Infinity, max: 0, slow: 0 };
      lifetime.longTasks = { count: 0, total: 0, max: 0 };
      detailCategorySequence = 0;
      lastFrameAt = 0;
      renderPanel();
    }

    function getReport() { return getSnapshot(); }

    if (options.enabled) enable();
    if (root.addEventListener) {
      root.addEventListener("keydown", event => {
        if (event.key === "F3" && !event.repeat) {
          event.preventDefault();
          toggle();
        }
      });
    }

    return Object.freeze({ enable, disable, toggle, reset, record, count, gauge, measure, trackAsync, frame, event, markReturnFrame, markReturnRender, getSnapshot, getReport, copyReport, renderFrame,
      setAssignmentSource: source => { assignmentSource = typeof source === "function" ? source : () => []; },
      get enabled() { return enabled; } });
  }

  return Object.freeze({ create });
});
