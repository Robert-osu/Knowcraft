"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const registryModule = require("../../app/static/robot-programmer/core/world-registry.js");
const sessionsModule = require("../../app/static/robot-programmer/core/world-session-manager.js");

function makeWorld(id) {
  let connected = false;
  let stopped = 0;
  const listeners = new Set();
  return {
    id,
    getInfo: () => ({ id, type: "mock", connected }),
    getCapabilities: () => ["movement.basic"],
    async connect() { connected = true; },
    async disconnect() { connected = false; },
    async run() { return { accepted: true }; },
    async startLoop() { return { accepted: true }; },
    async stop() { stopped++; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    get stopped() { return stopped; }
  };
}

test("keeps multiple world sessions isolated and tracks active target", async () => {
  const registry = registryModule.createRegistry();
  registry.register("mock", config => makeWorld(config.id));
  const manager = sessionsModule.createSessionManager({ registry });
  await manager.connect("mock", { id: "world-a" });
  await manager.connect("mock", { id: "world-b" });
  assert.equal(manager.list().length, 2);
  assert.equal(manager.getActive().id, "world-a");
  manager.setActive("world-b");
  assert.equal(manager.getActive().id, "world-b");
  await manager.disconnect("world-a");
  assert.equal(manager.get("world-a"), null);
  assert.equal(manager.get("world-b").id, "world-b");
});

test("disconnect stops only the requested world", async () => {
  const registry = registryModule.createRegistry();
  const worlds = new Map();
  registry.register("mock", config => {
    const world = makeWorld(config.id);
    worlds.set(config.id, world);
    return world;
  });
  const manager = sessionsModule.createSessionManager({ registry });
  await manager.connect("mock", { id: "one" });
  await manager.connect("mock", { id: "two" });
  await manager.disconnect("one");
  assert.equal(worlds.get("one").stopped, 1);
  assert.equal(worlds.get("two").stopped, 0);
});

test("rejects duplicate connected world ids", async () => {
  const registry = registryModule.createRegistry();
  registry.register("mock", config => makeWorld(config.id));
  const manager = sessionsModule.createSessionManager({ registry });
  await manager.connect("mock", { id: "same" });
  await assert.rejects(() => manager.connect("mock", { id: "same" }), /already connected/);
});


test("prevents multiple connections to an exclusive singleton world type", async () => {
  const registry = registryModule.createRegistry();
  registry.register("singleton", config => ({
    id: config.id,
    exclusive: true,
    getInfo: () => ({ id: config.id, type: "singleton" }),
    getCapabilities: () => [],
    async connect() {},
    async disconnect() {},
    async run() {},
    async startLoop() {},
    async stop() {},
    subscribe() { return () => {}; }
  }));
  const manager = sessionsModule.createSessionManager({ registry });
  await manager.connect("singleton", { id: "island-a" });
  await assert.rejects(() => manager.connect("singleton", { id: "island-b" }), /Only one session/);
});

test("disconnectAll waits for in-flight world connections before cleanup", async () => {
  const registry = registryModule.createRegistry();
  let releaseConnect;
  let disconnectCalls = 0;
  registry.register("slow", config => ({
    id: config.id,
    getInfo: () => ({ id: config.id, type: "slow" }),
    getCapabilities: () => [],
    async connect() { await new Promise(resolve => { releaseConnect = resolve; }); },
    async disconnect() { disconnectCalls++; },
    async run() {},
    async startLoop() {},
    async stop() {},
    subscribe() { return () => {}; }
  }));
  const manager = sessionsModule.createSessionManager({ registry });
  const connecting = manager.connect("slow", { id: "slow-world" });
  await Promise.resolve();
  const closing = manager.disconnectAll();
  releaseConnect();
  await connecting;
  await closing;
  assert.equal(manager.get("slow-world"), null);
  assert.equal(disconnectCalls, 1);
});

test("coalesces concurrent disconnect requests for one world", async () => {
  const registry = registryModule.createRegistry();
  let stopCalls = 0;
  let disconnectCalls = 0;
  let releaseStop;
  registry.register("mock", config => ({
    id: config.id,
    getInfo: () => ({ id: config.id, type: "mock" }),
    getCapabilities: () => [],
    async connect() {},
    async disconnect() { disconnectCalls++; },
    async run() {},
    async startLoop() {},
    async stop() {
      stopCalls++;
      await new Promise(resolve => { releaseStop = resolve; });
    },
    subscribe() { return () => {}; }
  }));
  const manager = sessionsModule.createSessionManager({ registry });
  await manager.connect("mock", { id: "shared" });
  const first = manager.disconnect("shared");
  const second = manager.disconnect("shared");
  await Promise.resolve();
  assert.equal(stopCalls, 1);
  releaseStop();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(disconnectCalls, 1);
  assert.equal(manager.get("shared"), null);
});

test("cleans up a failed connection attempt", async () => {
  let disconnected = 0;
  const registry = registryModule.createRegistry();
  registry.register("broken", config => ({
    id: config.id,
    getInfo: () => ({ id: config.id, type: "broken" }),
    getCapabilities: () => [],
    async connect() { throw new Error("connect failed"); },
    async disconnect() { disconnected++; },
    async run() {},
    async startLoop() {},
    async stop() {},
    subscribe() { return () => {}; }
  }));
  const manager = sessionsModule.createSessionManager({ registry });
  await assert.rejects(() => manager.connect("broken", { id: "broken-1" }), /connect failed/);
  assert.equal(disconnected, 1);
  assert.equal(manager.list().length, 0);
});
