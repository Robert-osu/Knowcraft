/**
 * ROLE: authenticated browser transport for actor readiness and immutable published World bootstrap.
 * STATUS: PARTIAL — WebSocket session, actor projection, and initial Region snapshot transfer exist;
 * gameplay commands and live mutable-state replication remain disabled.
 */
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
    let playerActor = null;
    let snapshotMetadata = null;
    let snapshotRegions = new Map();
    let worldSnapshot = null;
    let snapshotPromise = null;
    let resolveSnapshot = null;
    let rejectSnapshot = null;

    function ensureSnapshotPromise() {
      if (!snapshotPromise) {
        snapshotPromise = new Promise((resolve, reject) => {
          resolveSnapshot = resolve;
          rejectSnapshot = reject;
        });
      }
      return snapshotPromise;
    }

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
        playerActor = Object.freeze({ ...actor, position: Object.freeze({ ...actor.position }) });
        window.dispatchEvent(new CustomEvent("knowcraft:server-actor-ready", {
          detail: { actor: playerActor }
        }));
      }
      if (message.type === "world.snapshot.begin") {
        if (!message.world || typeof message.world.world_id !== "string" ||
            typeof message.world.manifest_digest !== "string" ||
            !/^[a-f0-9]{64}$/.test(message.world.manifest_digest) ||
            !Number.isSafeInteger(message.regionCount) || message.regionCount < 1 ||
            message.world.region_count !== message.regionCount) {
          throw new Error("Gateway returned invalid World snapshot metadata");
        }
        snapshotMetadata = message.world;
        snapshotRegions = new Map();
        worldSnapshot = null;
        ensureSnapshotPromise();
      }
      if (message.type === "world.region.snapshot") {
        const region = message.region;
        if (!snapshotMetadata || !region || typeof region.region_id !== "string" ||
            !Number.isInteger(region.region_x) || !Number.isInteger(region.region_y) ||
            !Array.isArray(region.terrain?.tiles) || !Array.isArray(region.layers) ||
            snapshotRegions.has(region.region_id)) {
          throw new Error("Gateway returned an invalid or duplicate Region snapshot");
        }
        snapshotRegions.set(region.region_id, region);
      }
      if (message.type === "world.snapshot.end") {
        if (!snapshotMetadata || message.worldId !== snapshotMetadata.world_id ||
            message.regionCount !== snapshotMetadata.region_count ||
            snapshotRegions.size !== snapshotMetadata.region_count) {
          throw new Error("Gateway World snapshot is incomplete");
        }
        worldSnapshot = Object.freeze({
          world: Object.freeze({ ...snapshotMetadata }),
          regions: Object.freeze(Array.from(snapshotRegions.values()))
        });
        resolveSnapshot?.(worldSnapshot);
        window.dispatchEvent(new CustomEvent("knowcraft:world-snapshot-ready", {
          detail: { worldId: snapshotMetadata.world_id, regionCount: snapshotRegions.size }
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
            const error = new Error(message.message || message.code || "Gateway rejected the connection");
            rejectSnapshot?.(error);
            fail(error);
          }
        });
        socket.addEventListener("close", event => {
          setState(false, { code: event.code, reason: event.reason });
          connectionPromise = null;
          actorReady = false;
          playerActor = null;
          snapshotMetadata = null;
          snapshotRegions.clear();
          worldSnapshot = null;
          rejectSnapshot?.(new Error(event.reason || "Gateway connection closed before World snapshot"));
          snapshotPromise = null;
          resolveSnapshot = null;
          rejectSnapshot = null;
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
      getPlayerActor: () => playerActor,
      getWorldSnapshot: () => worldSnapshot,
      waitForWorldSnapshot: () => worldSnapshot ? Promise.resolve(worldSnapshot) : ensureSnapshotPromise(),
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
        playerActor = null;
        snapshotMetadata = null;
        snapshotRegions.clear();
        worldSnapshot = null;
        rejectSnapshot?.(new Error("WorldNetworkClient was destroyed"));
        snapshotPromise = null;
        resolveSnapshot = null;
        rejectSnapshot = null;
        setState(false, "destroyed");
        if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, "Client closed");
        socket = null;
        connectionPromise = null;
      }
    };
  }

  root.WorldNetworkClient = Object.freeze({ create });
})();