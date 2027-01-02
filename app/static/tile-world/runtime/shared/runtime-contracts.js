(() => {
  "use strict";

  const root = window.KnowcraftGameRuntime || (window.KnowcraftGameRuntime = {});
  const MODES = Object.freeze({ ACTIVE: "ACTIVE", BACKGROUND: "BACKGROUND", SUSPENDED: "SUSPENDED" });
  const MESSAGE_TYPES = Object.freeze({
    COMMAND: "world.command",
    SNAPSHOT: "world.snapshot",
    WORLD_SNAPSHOT_BEGIN: "world.snapshot.begin",
    WORLD_REGION_SNAPSHOT: "world.region.snapshot",
    WORLD_SNAPSHOT_END: "world.snapshot.end",
    EVENT: "world.event",
    ERROR: "world.error"
  });
  const COMMANDS = Object.freeze({
    PLAYER_ACTION: "player.action",
    BOT_TASK_REQUEST: "bot.task.request",
    BASE_COMMAND: "base.command"
  });

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function validateEnvelope(message) {
    if (!message || typeof message !== "object" || Array.isArray(message)) return { valid: false, reason: "message-not-object" };
    if (!isNonEmptyString(message.type)) return { valid: false, reason: "missing-type" };
    if (!isNonEmptyString(message.worldId)) return { valid: false, reason: "missing-world-id" };
    if (!Number.isInteger(message.protocolVersion) || message.protocolVersion < 1) return { valid: false, reason: "invalid-protocol-version" };
    return { valid: true };
  }

  root.Shared = Object.freeze({
    MODES,
    MESSAGE_TYPES,
    COMMANDS,
    PROTOCOL_VERSION: 1,
    validateEnvelope
  });
})();