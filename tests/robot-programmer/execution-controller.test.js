"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const controllerModule = require("../../app/static/robot-programmer/core/execution-controller.js");
const model = require("../../app/static/robot-programmer/core/program-model.js");

function program(type = "move") {
  let value = model.createProgram();
  value = model.addNode(value, {
    id: "action",
    type,
    position: { x: 200, y: 40 },
    params: type === "turn" ? { direction: "left" } : { count: 2 }
  });
  return model.connectNodes(value, "start", "action");
}

function world(id, capabilities = ["movement.basic", "rotation.basic"]) {
  const listeners = new Set();
  return {
    id,
    getCapabilities: () => capabilities,
    async run(plan) { return { accepted: true, worldId: id, plan }; },
    async startLoop(plan) { return { accepted: true, worldId: id, plan }; },
    async stop() { return { stopped: true, worldId: id }; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    getListenerCount() { return listeners.size; },
    emit(event) { listeners.forEach(listener => listener(event)); }
  };
}

test("compiles and executes only against the explicitly selected world", async () => {
  const worlds = new Map([["a", world("a")], ["b", world("b")]]);
  const manager = { get: id => worlds.get(id), getActive: () => worlds.get("a") };
  const controller = controllerModule.createExecutionController(manager);
  const result = await controller.runOnce(program(), "b");
  assert.equal(result.worldId, "b");
  assert.equal(result.plan.targetWorldId, "b");
  assert.equal(result.plan.commands[0].count, 2);
});

test("keeps one-shot execution active until the target world reports completion", async () => {
  const target = world("once-world");
  const manager = { get: () => target, getActive: () => target };
  const controller = controllerModule.createExecutionController(manager);
  await controller.runOnce(program(), "once-world");
  assert.equal(controller.getState("once-world").running, true);
  assert.equal(controller.getState("once-world").mode, "once");
  target.emit({ mode: "once", running: false, reason: "completed" });
  assert.equal(controller.getState("once-world").running, false);
  assert.equal(target.getListenerCount(), 0);
});

test("destroy removes active execution subscriptions without stopping unrelated worlds", async () => {
  const target = world("destroy-world");
  let stopped = 0;
  target.stop = async () => { stopped++; return { stopped: true }; };
  const manager = { get: () => target, getActive: () => target };
  const controller = controllerModule.createExecutionController(manager);
  await controller.startLoop(program(), "destroy-world");
  assert.equal(target.getListenerCount(), 1);
  controller.destroy();
  assert.equal(target.getListenerCount(), 0);
  assert.equal(controller.getState("destroy-world").running, false);
  assert.equal(stopped, 0);
});

test("blocks execution when the target world lacks a required capability", async () => {
  const manager = { get: () => world("no-turn", ["movement.basic"]), getActive: () => null };
  const controller = controllerModule.createExecutionController(manager);
  await assert.rejects(() => controller.runOnce(program("turn"), "no-turn"), /does not support required capability/);
});

test("does not fall back to another world when target id is unknown", async () => {
  const manager = { get: () => null, getActive: () => world("other") };
  const controller = controllerModule.createExecutionController(manager);
  await assert.rejects(() => controller.runOnce(program(), "missing"), /not connected/);
});

test("stops only the selected target world", async () => {
  const a = world("a"), b = world("b");
  let stoppedA = 0, stoppedB = 0;
  a.stop = async () => { stoppedA++; return { stopped: true }; };
  b.stop = async () => { stoppedB++; return { stopped: true }; };
  const manager = { get: id => ({ a, b })[id], getActive: () => a };
  const controller = controllerModule.createExecutionController(manager);
  await controller.stop("b");
  assert.equal(stoppedA, 0);
  assert.equal(stoppedB, 1);
});

test("clears loop execution state when the world emits a stop event", async () => {
  const target = world("loop-world");
  const manager = { get: () => target, getActive: () => target };
  const controller = controllerModule.createExecutionController(manager);
  await controller.startLoop(program(), "loop-world");
  assert.equal(controller.getState("loop-world").running, true);
  target.emit({ running: false, reason: "blocked" });
  assert.equal(controller.getState("loop-world").running, false);
});
