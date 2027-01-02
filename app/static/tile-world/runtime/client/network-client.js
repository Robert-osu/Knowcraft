(() => {
  "use strict";
  const root = window.KnowcraftGameRuntime || (window.KnowcraftGameRuntime = {});

  function create(options = {}) {
    const worldId = options.worldId;
    let transport = options.transport || null;
    let socket = null;
    let connected = false;
    let destroyed = false;
    let connectionPromise = null;
    let actorReady = false;

    function setState(value, detail) {
      connected = Boolean(value);
      if (typeof options.onStateChange === "function") {
        options.onStateChange({ connected, detail: detail || null });
      }
    }

    function emit(message) {
      if (typeof options.onMessage === "function") options.onMessage(message);
      window.dispatchEvent(new CustomEvent("knowcraft:gateway-message", { detail: message }));
      if (message.type === "player.actor.ready") {
        const actor = message.actor;
        if (!actor || typeof actor.actor_id !== "string" ||
            typeof actor.player_id !== "string" ||
            typeof actor.region_id !== "string" ||
            !Number.isSafeInteger(actor.position?.x) ||
            !Number.isSafeInteger(actor.position?.y)) {
          throw new Error("Gateway returned an invalid player.actor.ready projection");
        }
        actorReady = true;
        window.dispatchEvent(new CustomEvent("knowcraft:server-actor-ready", {
          detail: { actor }
        }));
      }
      if (message.type === "gateway.error") {
        window.dispatchEvent(new CustomEvent("knowcraft:gateway-error", { detail: message }));
      }
    }

    function socketUrl() {
      if (typeof options.url === "string" && options.url.trim()) return options.url;
      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      return scheme + "//" + window.location.host + "/api/game/ws";
    }

    function connect() {
      if (destroyed) return Promise.reject(new Error("WorldNetworkClient is destroyed"));
      if (actorReady && connected) return Promise.resolve(true);
      if (connectionPromise) return connectionPromise;
      if (typeof WebSocket !== "function") {
        return Promise.reject(new Error("WebSocket is not available in this browser"));
      }

      connectionPromise = new Promise((resolve, reject) => {
        let settled = false;
        const fail = error => {
          if (settled) return;
          settled = true;
          reject(error instanceof Error ? error : new Error(String(error || "Gateway connection failed")));
        };
        try {
          socket = new WebSocket(socketUrl());
        } catch (error) {
          fail(error);
          connectionPromise = null;
          return;
        }
        socket.addEventListener("open", () => setState(false, "websocket-open"));
        socket.addEventListener("message", event => {
          if (typeof event.data !== "string") {
            socket.close(1003, "Expected text JSON messages");
            fail(new Error("Gateway sent a non-text message"));
            return;
          }
          let message;
          try { message = JSON.parse(event.data); }
          catch (_) {
            socket.close(1003, "Expected JSON messages");
            fail(new Error("Gateway sent invalid JSON"));
            return;
          }
          if (!message || typeof message !== "object" || Array.isArray(message) ||
              typeof message.type !== "string") {
            socket.close(1003, "Invalid message envelope");
            fail(new Error("Gateway sent an invalid message envelope"));
            return;
          }
          try { emit(message); }
          catch (error) {
            socket.close(1003, "Invalid player actor projection");
            fail(error);
            return;
          }
          if (message.type === "gateway.connected") {
            setState(true, message);
          } else if (message.type === "player.actor.ready") {
            setState(true, message);
            if (!settled) {
              settled = true;
              resolve(true);
            }
          } else if (message.type === "gateway.error") {
            fail(new Error(message.message || message.code || "Gateway rejected the connection"));
          }
        });
        socket.addEventListener("close", event => {
          setState(false, { code: event.code, reason: event.reason });
          connectionPromise = null;
          actorReady = false;
          if (!settled) fail(new Error(event.reason || "Gateway connection closed before actor readiness"));
        });
        socket.addEventListener("error", () => {
          if (!settled) fail(new Error("Unable to connect to the Knowcraft Gateway"));
        });
      });
      return connectionPromise;
    }

    return {
      connect,
      setConnected(value) { setState(value); },
      isConnected: () => connected,
      isActorReady: () => actorReady,
      async sendCommand(command) {
        if (destroyed) throw new Error("WorldNetworkClient is destroyed");
        if (!connected || !transport && (!socket || socket.readyState !== WebSocket.OPEN)) {
          throw new Error("World transport is not connected");
        }
        if (!command || typeof command.commandId !== "string" || !command.commandId.trim()) {
          throw new TypeError("Commands require a unique commandId");
        }
        const envelope = {
          type: root.Shared.MESSAGE_TYPES.COMMAND,
          protocolVersion: root.Shared.PROTOCOL_VERSION,
          worldId,
          commandId: command.commandId,
          payload: command.payload
        };
        if (transport && typeof transport.send === "function") return transport.send(envelope);
        socket.send(JSON.stringify(envelope));
        return true;
      },
      destroy() {
        destroyed = true;
        actorReady = false;
        setState(false, "destroyed");
        if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, "Client closed");
        socket = null;
        connectionPromise = null;
      }
    };
  }

  root.WorldNetworkClient = Object.freeze({ create });
})();