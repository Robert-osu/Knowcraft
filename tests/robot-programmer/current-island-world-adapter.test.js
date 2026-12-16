"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const adapterModule = require("../../app/static/robot-programmer/adapters/current-island-world-adapter.js");

async function withWindow(callback) {
  const previous = global.window;
  const listeners = new Map();
  const robotCalls = [];
  const robot = {
    runProgram(commands) { robotCalls.push(["run", commands]); return true; },
    startProgramLoop(commands) { robotCalls.push(["loop", commands]); return true; },
    stopProgramLoop() { robotCalls.push(["stop"]); return true; }
  };
  global.window = {
    DevRoadmapRobot: robot,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    dispatch(type, detail) {
      for (const listener of listeners.get(type) || []) listener({ detail });
    }
  };
  try { return await callback({ robot, robotCalls, listeners }); }
  finally {
    if (previous === undefined) delete global.window;
    else global.window = previous;
  }
}

test("exposes the island through the standard WorldPort contract", async () => {
  await withWindow(async ({ robotCalls }) => {
    const world = adapterModule.create();
    assert.equal(world.id, "current-island");
    assert.equal(world.exclusive, true);
    assert.deepEqual(world.getCapabilities(), ["movement.basic", "rotation.basic"]);
    await world.connect();
    await world.run({ commands: [{ type: "move", count: 2 }] });
    await world.startLoop({ commands: [{ type: "turn", direction: "left" }] });
    await world.stop();
    assert.deepEqual(robotCalls.map(call => call[0]), ["run", "loop", "stop"]);
  });
});

test("scopes legacy loop state events to the adapter world id", async () => {
  await withWindow(({ listeners }) => {
    const world = adapterModule.create({ id: "island-alpha" });
    let received = null;
    const unsubscribe = world.subscribe(event => { received = event; });
    const handler = [...listeners.get("devroadmap:program-loop-state")][0];
    handler({ detail: { running: true } });
    assert.deepEqual(received, { worldId: "island-alpha", running: true });
    unsubscribe();
    assert.equal(listeners.get("devroadmap:program-loop-state").size, 0);
  });
});

test("preserves event mode while enforcing the adapter world id", async () => {
  await withWindow(({ listeners }) => {
    const world = adapterModule.create({ id: "island-beta" });
    let received = null;
    world.subscribe(event => { received = event; });
    const handler = [...listeners.get("devroadmap:program-loop-state")][0];
    handler({ detail: { mode: "once", running: false, reason: "completed", worldId: "spoofed" } });
    assert.deepEqual(received, {
      mode: "once", running: false, reason: "completed", worldId: "island-beta"
    });
  });
});

test("disconnect stops the world and releases all adapter subscriptions", async () => {
  await withWindow(async ({ listeners }) => {
    const world = adapterModule.create();
    await world.connect();
    world.subscribe(() => {});
    world.subscribe(() => {});
    assert.equal(listeners.get("devroadmap:program-loop-state").size, 2);
    await world.disconnect();
    assert.equal(listeners.get("devroadmap:program-loop-state").size, 0);
    assert.equal(world.getInfo().connected, false);
  });
});

test("refuses execution before connection", async () => {
  await withWindow(async () => {
    const world = adapterModule.create();
    await assert.rejects(() => world.run({ commands: [] }), /not connected/);
  });
});
