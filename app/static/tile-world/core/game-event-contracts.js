(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function isAgentTask(data) {
    return isRecord(data) && Number.isInteger(data.taskId) && data.taskId > 0 &&
      isNonEmptyString(data.action) && isNonEmptyString(data.worldId) &&
      (data.actorId === undefined || (isNonEmptyString(data.actorId) && isNonEmptyString(data.baseId))) &&
      (data.baseId === undefined || isNonEmptyString(data.baseId));
  }

  // Domain payload contracts live separately from event transport. Consumers
  // can inspect this catalog without depending on the bus implementation.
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
      data.queuedTasks >= 0 && isRecord(data.input) &&
      (data.actorId === undefined || (isNonEmptyString(data.actorId) && isNonEmptyString(data.baseId))),
    "robot.attributes.updated": data => isRecord(data) && isRecord(data.attributes) &&
      Object.keys(data.attributes).length > 0 &&
      Object.entries(data.attributes).every(([attributeId, value]) =>
        isNonEmptyString(attributeId) &&
        (value === null || (typeof value === "number" && Number.isFinite(value))))
  });

  namespace.GameEventContracts = Object.freeze({ contracts });
})();
