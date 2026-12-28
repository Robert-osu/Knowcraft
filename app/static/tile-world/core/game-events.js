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
  const contracts = Object.freeze({
    "mining.strike.requested": data => isRecord(data),
    "mining.strike.resolved": data => isRecord(data) && isRecord(data.diagnostic),
    "mining.hit.observed": data => isRecord(data) && isNonEmptyString(data.eventId) &&
      isNonEmptyString(data.worldSessionId) && isNonEmptyString(data.observedAt),
    "mining.resource.depleted": data => isRecord(data) && isNonEmptyString(data.eventId) &&
      isNonEmptyString(data.worldSessionId) && isNonEmptyString(data.observedAt),
    "player.input.received": data => isRecord(data) && isNonEmptyString(data.worldSessionId) &&
      ["movement", "mining", "scan", "interaction"].includes(data.type) && isNonEmptyString(data.code),
    "scan.started": data => isRecord(data) && isNonEmptyString(data.worldSessionId) &&
      Number.isInteger(data.tileX) && Number.isInteger(data.tileY),
    "scan.stopped": data => isRecord(data) && isNonEmptyString(data.worldSessionId) &&
      isNonEmptyString(data.reason),
    "scan.completed": data => isRecord(data) && isNonEmptyString(data.worldSessionId) &&
      isRecord(data.target) && Number.isInteger(data.target.tileX) && Number.isInteger(data.target.tileY),
    "agent.task.started": data => isAgentTask(data),
    "agent.task.completed": data => isAgentTask(data),
    "agent.task.failed": data => isAgentTask(data) && isNonEmptyString(data.message),
    "agent.task.cancelled": data => isAgentTask(data) && isNonEmptyString(data.reason),
    "agent.status.changed": data => isRecord(data) && isNonEmptyString(data.worldId) &&
      isRecord(data.status) && isNonEmptyString(data.status.state) &&
      Number.isInteger(data.status.queuedTasks) && data.status.queuedTasks >= 0,
    "agent.task.interrupted": data => isRecord(data) && isNonEmptyString(data.worldId) &&
      isNonEmptyString(data.reason) && Number.isInteger(data.queuedTasks) &&
      data.queuedTasks >= 0 && isRecord(data.input)
  });
  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }
  function isAgentTask(data) {
    return isRecord(data) && Number.isInteger(data.taskId) && data.taskId > 0 &&
      isNonEmptyString(data.action) && isNonEmptyString(data.worldId);
  }
  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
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
    handlers.add(handler);
    listeners.set(eventName, handlers);
    if (options?.replay === true && REPLAYABLE_EVENTS.has(eventName)) {
      const history = pruneHistory(eventName);
      for (const item of history) {
        try { handler(item.event); }
        catch (error) { console.error("[Knowcraft game events] Replay handler failed:", error); }
      }
    }
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      handlers.delete(handler);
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
    if (REPLAYABLE_EVENTS.has(eventName)) {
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
