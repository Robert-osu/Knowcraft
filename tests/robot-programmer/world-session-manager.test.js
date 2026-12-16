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
    getInfo: () => ({ id, connected }),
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
