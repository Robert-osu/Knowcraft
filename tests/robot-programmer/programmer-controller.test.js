"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const controllerModule = require("../../app/static/robot-programmer/application/programmer-controller.js");
const model = require("../../app/static/robot-programmer/core/program-model.js");

function createController() {
  return controllerModule.create();
}

test("owns a defensive program snapshot and replaces program atomically", () => {
  const controller = createController();
  const next = model.createProgram();
  const result = controller.replaceProgram(next);
  result.program.nodes[0].position.x = 900;
  assert.equal(controller.getProgram().nodes[0].position.x, 20);
});

test("adds, updates, moves, connects, and removes through model operations", () => {
  const controller = createController();
  controller.addNode({
    id: "move-1", type: "move", position: { x: 200, y: 40 }, params: { count: 2 }
  });
  controller.updateNodeParams("move-1", { count: 5 });
  controller.moveNodes({ "move-1": { x: 240, y: 80 } });
  controller.connectNodes("start", "move-1");
  assert.equal(controller.getProgram().nodes[1].params.count, 5);
  assert.deepEqual(controller.getProgram().nodes[1].position, { x: 240, y: 80 });
  controller.removeNodes(["move-1"]);
  assert.equal(controller.getProgram().nodes.length, 1);
  assert.equal(controller.getProgram().edges.length, 0);
});

test("rejects invalid parameter updates without changing current program", () => {
  const controller = createController();
  controller.addNode({ id: "move-1", type: "move", position: { x: 100, y: 20 } });
  const before = JSON.stringify(controller.getProgram());
  assert.throws(() => controller.updateNodeParams("move-1", { count: 100 }), /1 to 99/);
  assert.equal(JSON.stringify(controller.getProgram()), before);
});

test("compiles the owned model for a selected world", () => {
  const controller = createController();
  controller.addNode({ id: "move-1", type: "move", position: { x: 100, y: 20 }, params: { count: 3 } });
  controller.connectNodes("start", "move-1");
  const plan = controller.compile({
    targetWorldId: "sandbox-1",
    worldCapabilities: ["movement.basic"]
  });
  assert.equal(plan.targetWorldId, "sandbox-1");
  assert.deepEqual(plan.commands, [{ type: "move", count: 3 }]);
});

test("rejects replacement of an invalid graph without losing previous state", () => {
  const controller = createController();
  const before = JSON.stringify(controller.getProgram());
  const invalid = model.createProgram();
  invalid.nodes[0].type = "not-start";
  assert.throws(() => controller.replaceProgram(invalid));
  assert.equal(JSON.stringify(controller.getProgram()), before);
});

test("imports and exports versioned program data", () => {
  const controller = createController();
  const program = model.createProgram();
  controller.importData(program);
  const serialized = controller.exportData();
  assert.equal(JSON.parse(serialized).format, "knowcraft-robot-program");
  assert.equal(controller.getProgram().startNodeId, "start");
});

test("persists and loads through the injected storage port", () => {
  let saved = null;
  const storage = {
    save(id, program) { saved = { id, program }; },
    load(id) { return saved?.id === id ? { program: saved.program, warnings: [] } : null; }
  };
  const controller = controllerModule.create({ storage, programId: "project-a" });
  controller.addNode({ id: "move-1", type: "move", position: { x: 100, y: 20 } });
  assert.equal(controller.save(), true);
  const restored = controllerModule.create({ storage, programId: "project-a" });
  assert.equal(restored.load().program.nodes.length, 2);
});
