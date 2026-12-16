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
  return {
    id,
    getCapabilities: () => capabilities,
    async run(plan) { return { accepted: true, worldId: id, plan }; },
    async startLoop(plan) { return { accepted: true, worldId: id, plan }; },
    async stop() { return { stopped: true, worldId: id }; }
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
