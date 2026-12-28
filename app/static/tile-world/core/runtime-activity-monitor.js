(() => {
  "use strict";

  const root = window;
  const MAX_RECORDS = 400;
  const DEFAULT_THRESHOLD_MS = 8;
  const records = [];
  let enabled = true;
  let sequence = 0;
  const wrappedListeners = new WeakMap();
  const native = {
    addEventListener: EventTarget.prototype.addEventListener,
    removeEventListener: EventTarget.prototype.removeEventListener,
    setTimeout: root.setTimeout.bind(root),
    setInterval: root.setInterval.bind(root),
    clearTimeout: root.clearTimeout.bind(root),
    clearInterval: root.clearInterval.bind(root),
    requestAnimationFrame: root.requestAnimationFrame?.bind(root),
    cancelAnimationFrame: root.cancelAnimationFrame?.bind(root),
    requestIdleCallback: root.requestIdleCallback?.bind(root),
    cancelIdleCallback: root.cancelIdleCallback?.bind(root)
  };

  function now() { return root.performance?.now?.() ?? Date.now(); }

  function sourceFromStack(stack) {
    const lines = String(stack || "").split("\n").slice(2);
    const infrastructure = /(?:runtime-activity-monitor|world-loop|game-events|bot-processor|world-profiler)\.js/;
    const line = lines.find(value => /\/static\//.test(value) && !infrastructure.test(value));
    if (!line) return "unknown";
    const match = line.match(/(?:https?:\/\/[^/]+)?(\/static\/[^:)]+)(?::(\d+))?/);
    return match ? match[1] + (match[2] ? ":" + match[2] : "") : line.trim().slice(0, 180);
  }

  function callerSource() {
    try { return sourceFromStack(new Error().stack); } catch (_) { return "unknown"; }
  }

  function record(kind, label, source, durationMs, details = {}) {
    if (!enabled || durationMs < DEFAULT_THRESHOLD_MS) return;
    records.push({
      id: ++sequence,
      at: new Date().toISOString(),
      elapsedMs: Math.round(now()),
      kind,
      label: String(label || "callback").slice(0, 100),
      source: String(source || "unknown").slice(0, 220),
      durationMs: Math.round(durationMs * 10) / 10,
      ...details
    });
    if (records.length > MAX_RECORDS) records.splice(0, records.length - MAX_RECORDS);
  }

  function measure(kind, label, source, callback, thisArg, args, details = {}) {
    if (!enabled || typeof callback !== "function") return Reflect.apply(callback, thisArg, args);
    const startedAt = now();
    let failure = null;
    try {
      return Reflect.apply(callback, thisArg, args);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      record(kind, label, source, now() - startedAt, failure
        ? { ...details, failed: true, error: String(failure?.message || failure).slice(0, 180) }
        : details);
    }
  }

  function wrapEventListener(target, type, listener, capture) {
    if (!listener || (typeof listener !== "function" && typeof listener.handleEvent !== "function")) return listener;
    let byTarget = wrappedListeners.get(target);
    if (!byTarget) { byTarget = new Map(); wrappedListeners.set(target, byTarget); }
    const key = String(type) + "|" + Boolean(capture);
    let byListener = byTarget.get(key);
    if (!byListener) { byListener = new WeakMap(); byTarget.set(key, byListener); }
    let wrapper = byListener.get(listener);
    if (wrapper) return wrapper;
    const source = callerSource();
    const label = "event:" + String(type);
    wrapper = typeof listener === "function"
      ? function (...args) { return measure("event", label, source, listener, this, args, { target: target === root.document ? "document" : target === root ? "window" : "element" }); }
      : { handleEvent(event) { return measure("event", label, source, listener.handleEvent, listener, [event], { target: target === root.document ? "document" : target === root ? "window" : "element" }); } };
    byListener.set(listener, wrapper);
    return wrapper;
  }

  if (native.addEventListener && !root.__knowcraftActivityEventsPatched) {
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      return native.addEventListener.call(this, type, wrapEventListener(this, type, listener, capture), options);
    };
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      const byTarget = wrappedListeners.get(this);
      const wrapper = byTarget?.get(String(type) + "|" + capture)?.get(listener);
      return native.removeEventListener.call(this, type, wrapper || listener, options);
    };
    root.__knowcraftActivityEventsPatched = true;
  }

  function wrapScheduled(kind, callback, source, delay, args) {
    if (typeof callback !== "function") return callback;
    const label = kind + (typeof callback.name === "string" && callback.name ? ":" + callback.name : "");
    const scheduledAt = now();
    return function (...callbackArgs) {
      const lateness = Number.isFinite(delay) && delay > 0 ? Math.max(0, now() - scheduledAt - delay) : 0;
      return measure(kind, label, source, callback, this, callbackArgs, { scheduledDelayMs: Number.isFinite(delay) ? delay : null, latenessMs: Math.round(lateness * 10) / 10 });
    };
  }

  function patchTimer(name, clearName, kind) {
    const original = root[name];
    if (typeof original !== "function" || root["__knowcraftActivity" + name]) return;
    root[name] = function (callback, delay, ...args) {
      const source = callerSource();
      const wrapped = wrapScheduled(kind, callback, source, Number(delay) || 0, args);
      const id = original.call(root, wrapped, delay, ...args);
      return id;
    };
    root["__knowcraftActivity" + name] = true;
    const clear = root[clearName];
    if (typeof clear === "function" && !root["__knowcraftActivity" + clearName]) {
      root[clearName] = function (id) { return clear.call(root, id); };
      root["__knowcraftActivity" + clearName] = true;
    }
  }

  patchTimer("setTimeout", "clearTimeout", "timer");
  patchTimer("setInterval", "clearInterval", "interval");

  function patchMessageHandler(proto, property, kind) {
    if (!proto) return;
    let owner = proto;
    let descriptor = null;
    while (owner && !descriptor) {
      descriptor = Object.getOwnPropertyDescriptor(owner, property);
      if (!descriptor) owner = Object.getPrototypeOf(owner);
    }
    if (!descriptor?.configurable || typeof descriptor.set !== "function" || typeof descriptor.get !== "function") return;
    Object.defineProperty(proto, property, {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      get() { return descriptor.get.call(this); },
      set(callback) {
        if (typeof callback !== "function") return descriptor.set.call(this, callback);
        const source = callerSource();
        const wrapped = function (...args) {
          return measure(kind, property, source, callback, this, args);
        };
        descriptor.set.call(this, wrapped);
      }
    });
  }

  if (typeof root.Worker === "function") {
    patchMessageHandler(root.Worker.prototype, "onmessage", "worker-message");
    patchMessageHandler(root.Worker.prototype, "onerror", "worker-error");
    patchMessageHandler(root.Worker.prototype, "onmessageerror", "worker-message-error");
  }
  if (typeof root.MessagePort === "function") {
    patchMessageHandler(root.MessagePort.prototype, "onmessage", "message-port");
    patchMessageHandler(root.MessagePort.prototype, "onmessageerror", "message-port-error");
  }

  if (typeof root.queueMicrotask === "function" && !root.__knowcraftActivityMicrotaskPatched) {
    const original = root.queueMicrotask.bind(root);
    root.queueMicrotask = callback => {
      const source = callerSource();
      return original(() => measure("microtask", callback?.name || "queueMicrotask", source, callback, root, []));
    };
    root.__knowcraftActivityMicrotaskPatched = true;
  }

  if (native.requestAnimationFrame && !root.__knowcraftActivityRafPatched) {
    const original = native.requestAnimationFrame;
    root.requestAnimationFrame = callback => {
      const source = callerSource();
      return original(timestamp => measure("animation-frame", callback?.name || "requestAnimationFrame", source, callback, root, [timestamp]));
    };
    root.__knowcraftActivityRafPatched = true;
  }

  if (native.requestIdleCallback && !root.__knowcraftActivityIdlePatched) {
    const original = native.requestIdleCallback;
    root.requestIdleCallback = (callback, options) => {
      const source = callerSource();
      return original(deadline => measure("idle", callback?.name || "requestIdleCallback", source, callback, root, [deadline]), options);
    };
    root.__knowcraftActivityIdlePatched = true;
  }

  function snapshot(limit = 80) {
    return records.slice(-Math.max(1, Math.min(MAX_RECORDS, Number(limit) || 80))).reverse();
  }

  function reset() { records.length = 0; }
  function setEnabled(value) { enabled = Boolean(value); return enabled; }

  root.KnowcraftRuntimeActivityMonitor = Object.freeze({
    record,
    measure,
    source: callerSource,
    snapshot,
    reset,
    setEnabled,
    get enabled() { return enabled; },
    get size() { return records.length; },
    thresholdMs: DEFAULT_THRESHOLD_MS
  });
})();