/**
 * ROLE: authenticated browser transport for actor readiness and active-Region replication.
 * STATUS: PARTIAL — compact Region catalog, bounded initial snapshot, streamed Region
 * load/unload, ordered actor events, and direction-only player command transport are wired.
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
    let snapshotExpectedRegionCount = 0;
    let snapshotRegionCatalog = [];
    let snapshotObjectCatalog = [];
    let snapshotRegions = new Map();
    let worldSnapshot = null;
    let snapshotPromise = null;
    let resolveSnapshot = null;
    let rejectSnapshot = null;
    let runtimeSnapshotMetadata = null;
    let runtimeSnapshotRegions = new Map();
    let runtimeWorldSnapshot = null;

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
            !Number.isSafeInteger(message.totalRegionCount) || message.totalRegionCount < 1 ||
            message.world.region_count !== message.totalRegionCount ||
            !Number.isSafeInteger(message.regionCount) || message.regionCount < 1 ||
            message.regionCount > message.totalRegionCount ||
            !Array.isArray(message.regionCatalog) ||
            message.regionCatalog.length !== message.totalRegionCount ||
            !Array.isArray(message.objectCatalog)) {
          throw new Error("Gateway returned invalid World snapshot metadata");
        }
        const catalogIds = new Set();
        const catalogCoordinates = new Set();
        for (const item of message.regionCatalog) {
          if (!item || typeof item.region_id !== "string" ||
              !Number.isInteger(item.region_x) || !Number.isInteger(item.region_y) ||
              catalogIds.has(item.region_id) ||
              catalogCoordinates.has(item.region_x + ":" + item.region_y)) {
            throw new Error("Gateway returned an invalid or duplicate Region catalog entry");
          }
          catalogIds.add(item.region_id);
          catalogCoordinates.add(item.region_x + ":" + item.region_y);
        }
        snapshotMetadata = message.world;
        snapshotExpectedRegionCount = message.regionCount;
        snapshotRegionCatalog = message.regionCatalog.map(item => Object.freeze({ ...item }));
        snapshotObjectCatalog = message.objectCatalog.map(item => Object.freeze({ ...item }));
        snapshotRegions = new Map();
        worldSnapshot = null;
        ensureSnapshotPromise();
      }
      if (message.type === "world.region.snapshot") {
        const region = message.region;
        if (!snapshotMetadata || !region || typeof region.region_id !== "string" ||
            !Number.isInteger(region.region_x) || !Number.isInteger(region.region_y) ||
            !Array.isArray(region.terrain?.tiles) || !Array.isArray(region.layers) ||
            !snapshotRegionCatalog.some(item => item.region_id === region.region_id) ||
            snapshotRegions.has(region.region_id)) {
          throw new Error("Gateway returned an invalid or duplicate Region snapshot");
        }
        snapshotRegions.set(region.region_id, region);
      }
      if (message.type === "world.snapshot.end") {
        if (!snapshotMetadata || message.worldId !== snapshotMetadata.world_id ||
            message.regionCount !== snapshotExpectedRegionCount ||
            snapshotRegions.size !== snapshotExpectedRegionCount) {
          throw new Error("Gateway World snapshot is incomplete");
        }
        worldSnapshot = Object.freeze({
          world: Object.freeze({ ...snapshotMetadata }),
          regionCatalog: Object.freeze(snapshotRegionCatalog.slice()),
          objects: Object.freeze(snapshotObjectCatalog.slice()),
          regions: Object.freeze(Array.from(snapshotRegions.values()))
        });
        window.dispatchEvent(new CustomEvent("knowcraft:world-snapshot-ready", {
          detail: { worldId: snapshotMetadata.world_id, regionCount: snapshotRegions.size }
        }));
      }
      if (message.type === "world.runtime.snapshot.begin") {
        if (!worldSnapshot || message.worldId !== worldSnapshot.world.world_id ||
            !Number.isSafeInteger(message.regionCount) ||
            message.regionCount !== worldSnapshot.regions.length) {
          throw new Error("Gateway returned invalid mutable World snapshot metadata");
        }
        runtimeSnapshotMetadata = message;
        runtimeSnapshotRegions = new Map();
        runtimeWorldSnapshot = null;
      }
      if (message.type === "world.region.runtime.snapshot") {
        const region = message.region;
        if (!runtimeSnapshotMetadata || !region ||
            typeof region.region_id !== "string" ||
            !Number.isSafeInteger(region.state_version) || region.state_version < 0 ||
            !Array.isArray(region.actors) ||
            !worldSnapshot.regions.some(item => item.region_id === region.region_id) ||
            runtimeSnapshotRegions.has(region.region_id)) {
          throw new Error("Gateway returned an invalid or duplicate mutable Region snapshot");
        }
        for (const actor of region.actors) {
          if (!actor || typeof actor.actor_id !== "string" ||
              typeof actor.player_id !== "string" ||
              actor.region_id !== region.region_id ||
              !Number.isSafeInteger(actor.position?.x) ||
              !Number.isSafeInteger(actor.position?.y)) {
            throw new Error("Gateway returned an invalid actor in mutable Region snapshot");
          }
        }
        runtimeSnapshotRegions.set(region.region_id, {
          region_id: region.region_id,
          state_version: region.state_version,
          event_index: Number.isSafeInteger(region.event_index) ? region.event_index : 2147483647,
          actors: region.actors.map(actor => Object.freeze({
            ...actor, position: Object.freeze({ ...actor.position }),
            spawn: actor.spawn ? Object.freeze({ ...actor.spawn }) : undefined
          }))
        });
      }
      if (message.type === "world.runtime.snapshot.end") {
        if (!runtimeSnapshotMetadata ||
            message.worldId !== runtimeSnapshotMetadata.worldId ||
            message.regionCount !== runtimeSnapshotMetadata.regionCount ||
            runtimeSnapshotRegions.size !== runtimeSnapshotMetadata.regionCount) {
          throw new Error("Gateway mutable World snapshot is incomplete");
        }
        runtimeWorldSnapshot = Object.freeze({
          worldId: message.worldId,
          regions: Object.freeze(Array.from(runtimeSnapshotRegions.values()))
        });
        resolveSnapshot?.(worldSnapshot);
        window.dispatchEvent(new CustomEvent("knowcraft:world-runtime-snapshot-ready", {
          detail: { worldId: message.worldId, regionCount: runtimeSnapshotRegions.size }
        }));
      }
      if (message.type === "world.region.load") {
        const region = message.region;
        const projection = message.runtime;
        const catalogEntry = snapshotRegionCatalog.find(item => item.region_id === region?.region_id);
        if (!runtimeWorldSnapshot || !catalogEntry ||
            !Number.isInteger(region.region_x) || !Number.isInteger(region.region_y) ||
            region.region_x !== catalogEntry.region_x || region.region_y !== catalogEntry.region_y ||
            !Array.isArray(region.terrain?.tiles) || !Array.isArray(region.layers) ||
            snapshotRegions.has(region.region_id) ||
            !projection || projection.region_id !== region.region_id ||
            !Number.isSafeInteger(projection.state_version) || projection.state_version < 0 ||
            !Number.isSafeInteger(projection.event_index) || !Array.isArray(projection.actors)) {
          throw new Error("Gateway returned an invalid or duplicate streamed Region");
        }
        const actors = projection.actors.map(actor => {
          if (!actor || typeof actor.actor_id !== "string" ||
              typeof actor.player_id !== "string" ||
              actor.region_id !== region.region_id ||
              !Number.isSafeInteger(actor.position?.x) ||
              !Number.isSafeInteger(actor.position?.y)) {
            throw new Error("Gateway returned an invalid actor in streamed Region snapshot");
          }
          return Object.freeze({
            ...actor,
            position: Object.freeze({ ...actor.position }),
            spawn: actor.spawn ? Object.freeze({ ...actor.spawn }) : undefined
          });
        });
        snapshotRegions.set(region.region_id, region);
        runtimeSnapshotRegions.set(region.region_id, {
          region_id: region.region_id,
          state_version: projection.state_version,
          event_index: projection.event_index,
          actors
        });
        worldSnapshot = Object.freeze({
          ...worldSnapshot,
          regions: Object.freeze(Array.from(snapshotRegions.values()))
        });
        runtimeWorldSnapshot = Object.freeze({
          worldId: runtimeWorldSnapshot.worldId,
          regions: Object.freeze(Array.from(runtimeSnapshotRegions.values()))
        });
        window.dispatchEvent(new CustomEvent("knowcraft:world-runtime-snapshot-ready", {
          detail: {
            worldId: runtimeWorldSnapshot.worldId,
            regionCount: runtimeSnapshotRegions.size,
            streamed: true
          }
        }));
        window.dispatchEvent(new CustomEvent("knowcraft:world-region-loaded", {
          detail: { worldId: worldSnapshot.world.world_id, region }
        }));
      }
      if (message.type === "world.region.unload") {
        const regionId = message.regionId;
        const localPlayerStillInRegion = runtimeSnapshotRegions.get(regionId)?.actors
          .some(actor => actor.player_id === playerActor?.player_id) || false;
        if (!runtimeWorldSnapshot || typeof regionId !== "string" ||
            !snapshotRegions.has(regionId) || localPlayerStillInRegion) {
          throw new Error("Gateway requested an invalid or unsafe Region unload");
        }
        snapshotRegions.delete(regionId);
        runtimeSnapshotRegions.delete(regionId);
        worldSnapshot = Object.freeze({
          ...worldSnapshot,
          regions: Object.freeze(Array.from(snapshotRegions.values()))
        });
        runtimeWorldSnapshot = Object.freeze({
          worldId: runtimeWorldSnapshot.worldId,
          regions: Object.freeze(Array.from(runtimeSnapshotRegions.values()))
        });
        window.dispatchEvent(new CustomEvent("knowcraft:world-runtime-snapshot-ready", {
          detail: {
            worldId: runtimeWorldSnapshot.worldId,
            regionCount: runtimeSnapshotRegions.size,
            streamed: true
          }
        }));
        window.dispatchEvent(new CustomEvent("knowcraft:world-region-unloaded", {
          detail: { worldId: worldSnapshot.world.world_id, regionId }
        }));
      }
      if (message.type === "world.region.event") {
        const event = message.event;
        const current = event && runtimeSnapshotRegions.get(event.region_id);
        if (!runtimeWorldSnapshot || !current ||
            typeof event.event_id !== "string" ||
            !Number.isSafeInteger(event.state_version) ||
            !Number.isSafeInteger(event.event_index) || event.event_index < 0 ||
            typeof event.event_type !== "string" ||
            !event.payload || typeof event.payload !== "object" ||
            Array.isArray(event.payload)) {
          throw new Error("Gateway returned an invalid Region event");
        }
        const newer = event.state_version > current.state_version ||
          (event.state_version === current.state_version &&
           event.event_index > current.event_index);
        if (newer) {
          if (event.event_type === "player.actor.spawned") {
            const actor = {
              actor_id: event.payload.actor_id,
              player_id: event.payload.player_id,
              kind: "player",
              region_id: event.payload.region_id,
              position: event.payload.position,
              spawn: event.payload.spawn
            };
            if (typeof actor.actor_id !== "string" ||
                typeof actor.player_id !== "string" ||
                actor.region_id !== event.region_id ||
                !Number.isSafeInteger(actor.position?.x) ||
                !Number.isSafeInteger(actor.position?.y)) {
              throw new Error("player.actor.spawned payload is invalid");
            }
            const actors = current.actors.filter(item => item.actor_id !== actor.actor_id);
            actors.push(Object.freeze({
              ...actor, position: Object.freeze({ ...actor.position }),
              spawn: actor.spawn ? Object.freeze({ ...actor.spawn }) : undefined
            }));
            runtimeSnapshotRegions.set(event.region_id, {
              ...current, state_version: event.state_version,
              event_index: event.event_index, actors
            });
          } else if (event.event_type === "player.actor.moved") {
            const actorId = event.payload.actor_id;
            const playerId = event.payload.player_id;
            const position = event.payload.position;
            const direction = event.payload.direction;
            if (
              typeof actorId !== "string" || typeof playerId !== "string" ||
              event.payload.region_id !== event.region_id ||
              !Number.isSafeInteger(position?.x) || !Number.isSafeInteger(position?.y) ||
              !["north", "south", "east", "west"].includes(direction)
            ) {
              throw new Error("player.actor.moved payload is invalid");
            }
            let found = false;
            const actors = current.actors.map(actor => {
              if (actor.actor_id !== actorId) return actor;
              if (actor.player_id !== playerId || actor.region_id !== event.region_id) {
                throw new Error("player.actor.moved identity does not match its Region projection");
              }
              found = true;
              return Object.freeze({
                ...actor, position: Object.freeze({ x: position.x, y: position.y })
              });
            });
            if (!found) throw new Error("player.actor.moved references an unknown actor");
            runtimeSnapshotRegions.set(event.region_id, {
              ...current, state_version: event.state_version,
              event_index: event.event_index, actors
            });
          } else if (event.event_type === "player.actor.transferred_out") {
            const actorId = event.payload.actor_id;
            const playerId = event.payload.player_id;
            const sourceRegionId = event.payload.source_region_id;
            const destinationRegionId = event.payload.destination_region_id;
            const destinationPosition = event.payload.destination_position;
            const direction = event.payload.direction;
            if (
              typeof actorId !== "string" || typeof playerId !== "string" ||
              sourceRegionId !== event.region_id ||
              typeof destinationRegionId !== "string" ||
              !Number.isSafeInteger(destinationPosition?.x) ||
              !Number.isSafeInteger(destinationPosition?.y) ||
              !["north", "south", "east", "west"].includes(direction)
            ) {
              throw new Error("player.actor.transferred_out payload is invalid");
            }
            let found = false;
            const actors = current.actors.filter(actor => {
              if (actor.actor_id !== actorId) return true;
              if (
                actor.player_id !== playerId ||
                actor.region_id !== event.region_id
              ) {
                throw new Error("player.actor.transferred_out identity does not match its source projection");
              }
              found = true;
              return false;
            });
            if (!found) throw new Error("player.actor.transferred_out references an unknown actor");
            runtimeSnapshotRegions.set(event.region_id, {
              ...current, state_version: event.state_version,
              event_index: event.event_index, actors
            });
          } else if (event.event_type === "player.actor.transferred_in") {
            const actorId = event.payload.actor_id;
            const playerId = event.payload.player_id;
            const sourceRegionId = event.payload.source_region_id;
            const destinationRegionId = event.payload.destination_region_id;
            const position = event.payload.position;
            const direction = event.payload.direction;
            if (
              typeof actorId !== "string" || typeof playerId !== "string" ||
              typeof sourceRegionId !== "string" ||
              destinationRegionId !== event.region_id ||
              !Number.isSafeInteger(position?.x) ||
              !Number.isSafeInteger(position?.y) ||
              !["north", "south", "east", "west"].includes(direction)
            ) {
              throw new Error("player.actor.transferred_in payload is invalid");
            }
            if (current.actors.some(actor =>
              actor.player_id === playerId && actor.actor_id !== actorId
            )) {
              throw new Error("player.actor.transferred_in conflicts with an existing player identity");
            }
            const actors = current.actors.filter(actor => actor.actor_id !== actorId);
            const spawn = event.payload.spawn && typeof event.payload.spawn === "object"
              ? Object.freeze({ ...event.payload.spawn }) : undefined;
            actors.push(Object.freeze({
              actor_id: actorId,
              player_id: playerId,
              kind: "player",
              region_id: event.region_id,
              position: Object.freeze({ x: position.x, y: position.y }),
              spawn
            }));
            runtimeSnapshotRegions.set(event.region_id, {
              ...current, state_version: event.state_version,
              event_index: event.event_index, actors
            });
          } else {
            runtimeSnapshotRegions.set(event.region_id, {
              ...current, state_version: event.state_version,
              event_index: event.event_index
            });
          }
          runtimeWorldSnapshot = Object.freeze({
            worldId: runtimeWorldSnapshot.worldId,
            regions: Object.freeze(Array.from(runtimeSnapshotRegions.values()))
          });
          window.dispatchEvent(new CustomEvent("knowcraft:world-event", { detail: event }));
        }
      }
      if (message.type === "gateway.error") {
        window.dispatchEvent(new CustomEvent("knowcraft:gateway-error", { detail: message }));
      }
    }

    function notifyRegionProjectionCleared() {
      const worldId = worldSnapshot?.world?.world_id || null;
      if (!worldId) return;
      const regionIds = Array.from(snapshotRegions.keys());
      snapshotRegions.clear();
      runtimeSnapshotRegions.clear();
      worldSnapshot = null;
      runtimeWorldSnapshot = null;
      for (const regionId of regionIds) {
        window.dispatchEvent(new CustomEvent("knowcraft:world-region-unloaded", {
          detail: { worldId, regionId, reason: "gateway-disconnected" }
        }));
      }
      window.dispatchEvent(new CustomEvent("knowcraft:world-runtime-snapshot-ready", {
        detail: { worldId, regionCount: 0, disconnected: true }
      }));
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
          notifyRegionProjectionCleared();
          snapshotMetadata = null;
          snapshotExpectedRegionCount = 0;
          snapshotRegionCatalog = [];
          snapshotObjectCatalog = [];
          snapshotRegions.clear();
          worldSnapshot = null;
          runtimeSnapshotMetadata = null;
          runtimeSnapshotRegions.clear();
          runtimeWorldSnapshot = null;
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
      getRuntimeWorldSnapshot: () => runtimeWorldSnapshot,
      getRuntimeRegionSnapshot: regionId => runtimeSnapshotRegions.get(regionId) || null,
      waitForWorldSnapshot({ signal } = {}) {
        if (runtimeWorldSnapshot) return Promise.resolve(worldSnapshot);
        const snapshot = ensureSnapshotPromise();
        if (!signal) return snapshot;
        if (signal.aborted) {
          const error = new Error("World snapshot wait was aborted");
          error.name = "AbortError";
          return Promise.reject(error);
        }
        return new Promise((resolve, reject) => {
          const cleanup = () => signal.removeEventListener("abort", onAbort);
          const onAbort = () => {
            cleanup();
            const error = new Error("World snapshot wait was aborted");
            error.name = "AbortError";
            reject(error);
          };
          signal.addEventListener("abort", onAbort, { once: true });
          snapshot.then(value => {
            cleanup();
            resolve(value);
          }, error => {
            cleanup();
            reject(error);
          });
          if (signal.aborted) onAbort();
        });
      },
      async sendCommand(command) {
        if (destroyed) throw new Error("WorldNetworkClient is destroyed");
        if (!connected || !transport && (!socket || socket.readyState !== WebSocket.OPEN)) {
          throw new Error("World transport is not connected");
        }
        if (!command || typeof command.commandId !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(command.commandId)) {
          throw new TypeError("Commands require a canonical UUID commandId");
        }
        const resolvedWorldId = worldId || worldSnapshot?.world?.world_id;
        if (typeof resolvedWorldId !== "string" || !resolvedWorldId.trim()) {
          throw new Error("Authoritative World identity is not ready for command submission");
        }
        const envelope = {
          type: root.Shared.MESSAGE_TYPES.COMMAND,
          protocolVersion: root.Shared.PROTOCOL_VERSION,
          worldId: resolvedWorldId,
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
        notifyRegionProjectionCleared();
        snapshotMetadata = null;
        snapshotExpectedRegionCount = 0;
        snapshotRegionCatalog = [];
        snapshotObjectCatalog = [];
        snapshotRegions.clear();
        worldSnapshot = null;
        runtimeSnapshotMetadata = null;
        runtimeSnapshotRegions.clear();
        runtimeWorldSnapshot = null;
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