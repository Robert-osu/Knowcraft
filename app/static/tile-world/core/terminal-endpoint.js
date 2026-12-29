(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const baseId = String(options.baseId || "").trim();
    const position = options.position;
    if (!baseId || !Number.isInteger(position?.x) || !Number.isInteger(position?.y)) {
      throw new TypeError("Terminal endpoint requires a base and an interactive tile");
    }
    const inbox = [];
    const outbox = [];
    const connectedBots = new Map();
    let destroyed = false;
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};

    function assertActive() {
      if (destroyed) throw new Error("Terminal endpoint is destroyed");
    }
    function atTerminal(tile) {
      return Number.isInteger(tile?.x) && Number.isInteger(tile?.y) &&
        tile.x === position.x && tile.y === position.y;
    }
    function connectBot(id) {
      assertActive();
      const key = String(id || "").trim();
      if (!key) throw new TypeError("Terminal connection requires a bot id");
      connectedBots.set(key, { connectedAt: Date.now(), lastPosition: null, present: false });
      onChange({ type: "terminal-bot-connected", baseId, botId: key });
      return () => disconnectBot(key);
    }
    function disconnectBot(id) {
      const key = String(id || "");
      if (!connectedBots.has(key)) return false;
      connectedBots.delete(key);
      onChange({ type: "terminal-bot-disconnected", baseId, botId: key });
      return true;
    }
    function observeBot(id, tile) {
      assertActive();
      const key = String(id || "");
      const bot = connectedBots.get(key);
      if (!bot) return false;
      const wasPresent = bot.present;
      bot.lastPosition = Number.isInteger(tile?.x) && Number.isInteger(tile?.y)
        ? { x: tile.x, y: tile.y } : null;
      bot.present = atTerminal(bot.lastPosition);
      if (wasPresent !== bot.present) {
        onChange({ type: "terminal-bot-presence", baseId, botId: key,
          present: bot.present, position: bot.lastPosition ? { ...bot.lastPosition } : null });
      }
      return bot.present;
    }
    function requirePresent(id) {
      const bot = connectedBots.get(String(id || ""));
      if (!bot || !bot.present || !atTerminal(bot.lastPosition)) {
        throw new Error("Bot must be physically present at the Terminal interface");
      }
      return bot;
    }
    function receive(id, message) {
      assertActive();
      requirePresent(id);
      const record = Object.freeze({ id: baseId + "-in-" + (inbox.length + 1),
        sourceId: String(id), receivedAt: Date.now(), payload: message });
      inbox.push(record);
      onChange({ type: "terminal-message-received", baseId, message: record });
      return record;
    }
    function issue(id, message) {
      assertActive();
      requirePresent(id);
      const record = Object.freeze({ id: baseId + "-out-" + (outbox.length + 1),
        targetId: String(id), issuedAt: Date.now(), payload: message });
      outbox.push(record);
      onChange({ type: "terminal-message-issued", baseId, message: record });
      return record;
    }
    function snapshot(items) {
      return items.map(item => ({ ...item, payload: JSON.parse(JSON.stringify(item.payload)) }));
    }
    return Object.freeze({
      baseId,
      getPosition: () => ({ ...position }),
      connectBot,
      disconnectBot,
      observeBot,
      isPresent: id => Boolean(connectedBots.get(String(id || ""))?.present),
      receive,
      issue,
      getInbox: () => snapshot(inbox),
      getOutbox: () => snapshot(outbox),
      getStatus: id => {
        const bot = connectedBots.get(String(id || ""));
        return { active: !destroyed, position: { ...position }, connected: Boolean(bot),
          present: Boolean(bot?.present), lastPosition: bot?.lastPosition ? { ...bot.lastPosition } : null,
          inboxCount: inbox.length, outboxCount: outbox.length };
      },
      destroy() {
        if (destroyed) return false;
        destroyed = true;
        connectedBots.clear();
        inbox.length = 0;
        outbox.length = 0;
        onChange({ type: "terminal-endpoint-destroyed", baseId });
        return true;
      }
    });
  }

  namespace.TerminalEndpoint = Object.freeze({ create });
})();