(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const INTERACTION_COOLDOWN_MS = 1800;
  const VISIBLE_YIELD_MS = 36;
  const BUSY_YIELD_MS = 120;
  let lastInteractionAt = 0;
  let backgroundTasks = 0;
  for (const eventName of ["pointerdown", "keydown", "touchstart", "wheel"]) {
    window.addEventListener(eventName, () => { lastInteractionAt = Date.now(); }, { passive: true, capture: true });
  }
  function isVisible() { return document.visibilityState !== "hidden"; }
  function wait(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException("Task aborted", "AbortError"));
      const timer = window.setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, Math.max(0, ms));
      function abort() { window.clearTimeout(timer); reject(new DOMException("Task aborted", "AbortError")); }
      signal?.addEventListener("abort", abort, { once: true });
    });
  }
  async function yieldControl(options = {}) {
    const signal = options.signal;
    if (signal?.aborted) throw new DOMException("Task aborted", "AbortError");
    if (!isVisible()) {
      await new Promise((resolve, reject) => {
        const onVisible = () => {
          if (!isVisible()) return;
          document.removeEventListener("visibilitychange", onVisible);
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => { document.removeEventListener("visibilitychange", onVisible); reject(new DOMException("Task aborted", "AbortError")); };
        document.addEventListener("visibilitychange", onVisible);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      return;
    }
    const recentlyActive = Date.now() - lastInteractionAt < INTERACTION_COOLDOWN_MS;
    const minimumDelay = Number.isFinite(options.minimumDelay) ? options.minimumDelay : VISIBLE_YIELD_MS;
    const delay = options.priority === "interactive"
      ? minimumDelay
      : Math.max(minimumDelay, recentlyActive ? BUSY_YIELD_MS : 0);
    await wait(delay, signal);
  }
  async function runChunked(items, handler, options = {}) {
    const values = Array.isArray(items) ? items : [];
    const chunkSize = Math.max(1, Math.min(8, Math.floor(Number(options.chunkSize) || 1)));
    let completed = 0;
    for (let offset = 0; offset < values.length; offset += chunkSize) {
      if (options.signal?.aborted) throw new DOMException("Task aborted", "AbortError");
      const end = Math.min(values.length, offset + chunkSize);
      for (let index = offset; index < end; index += 1) { await handler(values[index], index); completed += 1; }
      if (end < values.length) await yieldControl({ signal: options.signal, priority: options.priority });
      options.onProgress?.({ completed, total: values.length });
    }
    return completed;
  }
  function schedule(task, options = {}) {
    if (typeof task !== "function") throw new TypeError("Background task must be a function.");
    const delay = Math.max(0, Number(options.delayMs) || 0);
    const timer = window.setTimeout(async () => {
      if (!isVisible()) { schedule(task, { ...options, delayMs: 1000 }); return; }
      backgroundTasks += 1;
      try {
        await yieldControl();
        const profiler = window.KnowcraftWorldProfiler;
        await (profiler?.trackAsync
          ? profiler.trackAsync("assistant.scheduler-task", task, { task: String(options.name || "unnamed").slice(0, 100) })
          : task());
      }
      catch (error) { if (error?.name !== "AbortError") console.warn("[Knowcraft scheduler] Background task failed:", error); }
      finally { backgroundTasks = Math.max(0, backgroundTasks - 1); }
    }, delay);
    return () => window.clearTimeout(timer);
  }
  root.workScheduler = Object.freeze({
    yield: yieldControl, runChunked, schedule, isVisible,
    getStatus: () => ({ backgroundTasks, recentlyInteracted: Date.now() - lastInteractionAt < INTERACTION_COOLDOWN_MS })
  });
})();