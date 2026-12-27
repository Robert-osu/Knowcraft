((root, factory) => {
  const api = factory(root);
  const profiler = api.create({
    enabled: true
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
  const MAX_ROWS = 20;

  function create(options = {}) {
    let enabled = false;
    const metrics = new Map();
    const counters = new Map();
    const gauges = new Map();
    let panel = null;
    let panelVisible = true;
    let refreshTimer = 0;
    let observer = null;
    let lastFrameAt = 0;
    let frameIntervals = [];
    let renderIntervals = [];
    let lastRenderAt = 0;
    let longTasks = [];

    function now() { return root.performance?.now?.() ?? Date.now(); }

    function record(name, duration, details) {
      if (!enabled) return;
      const value = Math.max(0, Number(duration) || 0);
      const timestamp = now();
      let metric = metrics.get(name);
      if (!metric) {
        metric = { samples: [], detailSamples: [], total: 0, max: 0, slow: 0, last: 0, calls: 0 };
        metrics.set(name, metric);
      }
      metric.samples.push({ at: timestamp, duration: value });
      metric.total += value;
      metric.calls += 1;
      metric.max = Math.max(metric.max, value);
      metric.last = value;
      metric.slow += value >= SLOW_MS ? 1 : 0;
      if (details !== undefined) metric.detailSamples.push({ at: timestamp, value: details });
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
        if (!metric.samples.length) metrics.delete(name);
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

    function frame(timestamp) {
      if (!enabled) return;
      const current = Number(timestamp) || now();
      if (lastFrameAt) frameIntervals.push({ at: current, duration: current - lastFrameAt });
      lastFrameAt = current;
      prune(current);
    }

    function renderFrame(timestamp) {
      if (!enabled) return;
      const current = Number(timestamp) || now();
      if (lastRenderAt) renderIntervals.push({ at: current, duration: current - lastRenderAt });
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
          detailSamples: metric.detailSamples.length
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
        `Кадры ≥33 ms: ${snapshot.slowRenderFrames} из ${snapshot.renderSamples} · Long tasks: ${snapshot.longTasks}`
      ];

      if (snapshot.memory) {
        lines.push(`Память JS: ${format(snapshot.memory.usedMB)} / ${format(snapshot.memory.limitMB)} MB`);
      }

      const rows = snapshot.rows.filter(row => row.calls > 0).slice(0, 18);
      lines.push("", "САМЫЕ ЗАТРАТНЫЕ ЭТАПЫ");
      if (!rows.length) {
        lines.push("Пока нет измерений.");
      } else {
        for (const row of rows) {
          lines.push(
            `• ${row.name}: Σ ${format(row.totalMs)} ms · avg ${format(row.avgMs)} · max ${format(row.maxMs)} · ${row.calls} выз. · медленных ${row.slowCalls}`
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
          lines.push(`• ${row.name}: ${details.length > 420 ? details.slice(0, 417) + "..." : details}`);
        }
      }

      const signals = [
        ...snapshot.gauges.map(item => ({ name: item.name, value: format(item.value) })),
        ...snapshot.counters.map(item => ({ name: item.name, value: String(item.value) }))
      ].slice(0, 20);
      if (signals.length) {
        lines.push("", "СОСТОЯНИЕ");
        for (const item of signals) lines.push(`• ${item.name}: ${item.value}`);
      }

      const loadingReport = root.KnowcraftWorldLoadingTiming?.getReportText?.();
      if (loadingReport) lines.push("", "ОТДЕЛЬНЫЙ ОТЧЁТ ЗАГРУЗКИ", loadingReport);

      return lines.join("\n");
    }

    async function copyReport() {
      const report = buildCompactReport();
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
      if (!panel || !enabled || !panelVisible) return;
      const snapshot = getSnapshot();
      const rows = snapshot.rows.map(row =>
        '<tr><td>' + escapeHtml(row.name) + '</td><td>' + format(row.totalMs) +
        '</td><td>' + format(row.avgMs) + '</td><td>' + format(row.maxMs) +
        '</td><td>' + row.calls + '</td><td>' + row.slowCalls + '</td></tr>'
      ).join("");
      const countersHtml = [
        ...snapshot.gauges.map(item => '<span>' + escapeHtml(item.name) + ': <b>' + format(item.value) + '</b></span>'),
        ...snapshot.counters.map(item => '<span>' + escapeHtml(item.name) + ': <b>' + item.value + '</b></span>')
      ].join("");
      const memory = snapshot.memory
        ? ' · JS heap ' + format(snapshot.memory.usedMB) + '/' + format(snapshot.memory.limitMB) + ' MB'
        : "";
      panel.innerHTML =
        '<div class="kw-prof-head"><b>Knowcraft · диагностика</b><span>F3 — скрыть</span></div>' +
        '<div class="kw-prof-summary">tick ' + format(snapshot.fps) + '/s' +
        ' · цикл ' + format(snapshot.averageFrameMs) + ' ms · render ' + format(snapshot.renderFps) + ' FPS (' + format(snapshot.averageRenderFrameMs) + ' ms) · Long tasks ' + snapshot.longTasks +
        memory + '</div>' +
        '<table><thead><tr><th>Этап</th><th>Σ ms</th><th>avg</th><th>max</th><th>n</th><th>≥8 ms</th></tr></thead>' +
        '<tbody>' + (rows || '<tr><td colspan="6">Пока нет измерений</td></tr>') + '</tbody></table>' +
        '<div class="kw-prof-counters">' + countersHtml + '</div>' +
        '<div class="kw-prof-actions"><button type="button" data-prof-copy>Скопировать отчёт</button>' +
        '<button type="button" data-prof-reset>Сбросить</button></div>';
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
      style.textContent = "#knowcraft-world-profiler .kw-prof-head,#knowcraft-world-profiler .kw-prof-actions{display:flex;justify-content:space-between;gap:12px;align-items:center}#knowcraft-world-profiler .kw-prof-summary{margin:8px 0;color:#8cefff}#knowcraft-world-profiler table{width:100%;border-collapse:collapse}#knowcraft-world-profiler th,#knowcraft-world-profiler td{padding:4px 6px;text-align:right;border-bottom:1px solid rgba(140,239,255,.15)}#knowcraft-world-profiler th:first-child,#knowcraft-world-profiler td:first-child{text-align:left}#knowcraft-world-profiler .kw-prof-counters{display:flex;flex-wrap:wrap;gap:6px 14px;margin:8px 0;color:#a9cbd2}#knowcraft-world-profiler button{background:#062333;color:#c9faff;border:1px solid #168aa0;border-radius:5px;padding:5px 9px;cursor:pointer}";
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
      if (typeof root.PerformanceObserver === "function") {
        const supportedEntryTypes = root.PerformanceObserver.supportedEntryTypes;
        const supportsLongTask = Array.isArray(supportedEntryTypes) &&
          supportedEntryTypes.includes("longtask");
        if (supportsLongTask) {
          try {
            observer = new root.PerformanceObserver(list => {
              for (const entry of list.getEntries()) {
                longTasks.push({ at: now(), duration: entry.duration });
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
      metrics.clear();
      counters.clear();
      gauges.clear();
      frameIntervals = [];
      renderIntervals = [];
      lastRenderAt = 0;
      longTasks = [];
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

    return Object.freeze({ enable, disable, toggle, reset, record, count, gauge, measure, frame, getSnapshot, getReport, copyReport, renderFrame,
      get enabled() { return enabled; } });
  }

  return Object.freeze({ create });
});
