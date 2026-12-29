(() => {
  "use strict";
  const root = window.KnowcraftGameRuntime || (window.KnowcraftGameRuntime = {});
  function create(options = {}) {
    const worldId = options.worldId;
    const transport = options.transport || null;
    let connected = false;
    let destroyed = false;
    return {
      setConnected(value) { connected = Boolean(value); },
      isConnected: () => connected,
      async sendCommand(command) {
        if (destroyed) throw new Error("WorldNetworkClient is destroyed");
        if (!connected || !transport || typeof transport.send !== "function") throw new Error("World transport is not connected");
        if (!command || typeof command.commandId !== "string" || !command.commandId.trim()) throw new TypeError("Commands require a unique commandId");
        const envelope = {
          type: root.Shared.MESSAGE_TYPES.COMMAND,
          protocolVersion: root.Shared.PROTOCOL_VERSION,
          worldId,
          commandId: command.commandId,
          payload: command.payload
        };
        return transport.send(envelope);
      },
      destroy() { destroyed = true; connected = false; }
    };
  }
  root.WorldNetworkClient = Object.freeze({ create });
})();