(() => {
  "use strict";
  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  const listeners = new Map();
  const EVENT_VERSION = 1;
  // Only durable world observations are replayable. Commands and transient
  // control events must never be delivered after their original moment.
  const REPLAYABLE_EVENTS = new Set(["mining.hit.observed", "scan.completed"]);
  const REPLAY_LIMIT_PER_EVENT = 64;
  const REPLAY_TTL_MS = 10 * 60 * 1000;
  const eventHistory = new Map();
  const contracts = namespace.GameEventContracts?.contracts;
  if (!contracts) throw new Error("Game event contracts must load before the event bus");
  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }
  function pruneHistory(eventName, now = Date.now()) {
    const history = eventHistory.get(eventName);
    if (!history) return [];
    const cutoff = now - REPLAY_TTL_MS;
    while (history.length && history[0].storedAt < cutoff) history.shift();
    if (!history.length) eventHistory.delete(eventName);
    return history;
  }
  function on(eventName, handler, options = {}) {
    if (typeof eventName !== "string" || !eventName || typeof handler !== "function") {
      throw new TypeError("A game event name and handler are required");
    }
    const handlers = listeners.get(eventName) || new Set();
    const monitor = window.KnowcraftRuntimeActivityMonitor;
    const source = monitor?.source?.() || "GameEvents";
    const measuredHandler = monitor
      ? event => monitor.measure("game-event", "event:" + eventName + (handler.name ? ":" + handler.name : ""),
          source, handler, null, [event], { eventName })
      : handler;
    handlers.add(measuredHandler);
    listeners.set(eventName, handlers);
    if (options?.replay === true && REPLAYABLE_EVENTS.has(eventName)) {
      const history = pruneHistory(eventName);
      for (const item of history) {
        try { measuredHandler(item.event); }
        catch (error) { console.error("[Knowcraft game events] Replay handler failed:", error); }
      }
    }
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      handlers.delete(measuredHandler);
      if (!handlers.size) listeners.delete(eventName);
    };
  }
  function dispatch(event) {
    for (const handler of [...(listeners.get(event.event) || [])]) {
      try { handler(event); }
      catch (error) { console.error("[Knowcraft game events]", error); }
    }
  }
  // Legacy API retained for existing consumers during gradual migration.
  function emit(eventName, amount = 1, data = {}) {
    if (typeof eventName !== "string" || !eventName) return false;
    const occurredAt = new Date().toISOString();
    const event = Object.freeze({
      event: eventName,
      eventVersion: EVENT_VERSION,
      eventId: globalThis.crypto?.randomUUID?.()
        || ("event-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)),
      occurredAt,
      amount: Math.max(1, Math.floor(Number(amount) || 1)),
      data: isRecord(data) ? data : {}
    });
    // The legacy emit() API remains permissive, but only valid domain
    // observations may enter the replay buffer.
    if (REPLAYABLE_EVENTS.has(eventName) && contracts[eventName]?.(event.data)) {
      const history = pruneHistory(eventName);
      history.push({ storedAt: Date.now(), event });
      if (history.length > REPLAY_LIMIT_PER_EVENT) {
        history.splice(0, history.length - REPLAY_LIMIT_PER_EVENT);
      }
      eventHistory.set(eventName, history);
    }
    dispatch(event);
    return true;
  }
  function publish(eventName, data = {}) {
    const validate = contracts[eventName];
    if (!validate) {
      console.warn("[Knowcraft game events] Unknown domain event:", eventName);
      return false;
    }
    if (!validate(data)) {
      console.warn("[Knowcraft game events] Invalid payload for " + eventName, data);
      return false;
    }
    return emit(eventName, 1, data);
  }
  namespace.GameEvents = Object.freeze({ on, emit, publish, contracts, eventVersion: EVENT_VERSION });
})();
