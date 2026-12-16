"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const model = require("../../app/static/robot-programmer/core/program-model.js");

test("creates an independent program model with a stable start node", () => {
  const program = model.createProgram();
  assert.equal(program.startNodeId, "start");
  assert.deepEqual(program.nodes[0], {
    id: "start",
    type: "start",
    position: { x: 20, y: 40 },
    params: {}
  });
  assert.deepEqual(model.validateProgram(program), []);
});

test("adds and moves nodes without mutating the previous model", () => {
  const initial = model.createProgram();
  const withMove = model.addNode(initial, {
    id: "move-1",
    type: "move",
    position: { x: 200, y: 40 },
    params: { steps: 2 }
  });
  const moved = model.moveNodes(withMove, { "move-1": { x: 240, y: 80 } });
  assert.equal(initial.nodes.length, 1);
  assert.deepEqual(withMove.nodes[1].position, { x: 200, y: 40 });
  assert.deepEqual(moved.nodes[1].position, { x: 240, y: 80 });
});

test("allows multiple incoming edges but only one outgoing edge per node", () => {
  let program = model.createProgram();
  for (const id of ["move-1", "move-2", "turn-1"]) {
    program = model.addNode(program, {
      id,
      type: id.startsWith("turn") ? "turn" : "move",
      position: { x: 100, y: 100 },
      params: {}
    });
  }
  program = model.connectNodes(program, "start", "move-1");
  program = model.connectNodes(program, "move-1", "turn-1");
  const secondIncoming = model.connectNodes(program, "move-2", "turn-1");
  assert.equal(secondIncoming.edges.filter(edge => edge.to === "turn-1").length, 2);
  assert.throws(() => model.connectNodes(secondIncoming, "move-1", "move-2"), /cycle|outgoing/i);
});

test("reconnecting an output replaces its previous edge", () => {
  let program = model.createProgram();
  for (const id of ["move-1", "move-2"]) {
    program = model.addNode(program, {
      id,
      type: "move",
      position: { x: 100, y: 100 },
      params: {}
    });
  }
  program = model.connectNodes(program, "start", "move-1");
  program = model.connectNodes(program, "start", "move-2");
  assert.deepEqual(program.edges.map(edge => [edge.from, edge.to]), [["start", "move-2"]]);
});

test("prevents deleting the start node and removes incident edges", () => {
  let program = model.createProgram();
  program = model.addNode(program, {
    id: "move-1",
    type: "move",
    position: { x: 100, y: 100 },
    params: {}
  });
  program = model.connectNodes(program, "start", "move-1");
  assert.throws(() => model.removeNodes(program, ["start"]), /Start node/);
  const result = model.removeNodes(program, ["move-1"]);
  assert.equal(result.nodes.length, 1);
  assert.equal(result.edges.length, 0);
});

test("rejects cyclic graphs and dangling edges", () => {
  let program = model.createProgram();
  program = model.addNode(program, {
    id: "move-1",
    type: "move",
    position: { x: 100, y: 100 },
    params: {}
  });
  program = model.addNode(program, {
    id: "turn-1",
    type: "turn",
    position: { x: 200, y: 100 },
    params: {}
  });
  const invalid = {
    ...program,
    edges: [
      { from: "start", to: "move-1" },
      { from: "move-1", to: "turn-1" },
      { from: "turn-1", to: "move-1" }
    ]
  };
  assert.ok(model.validateProgram(invalid).some(error => /cycle/i.test(error)));
  assert.ok(model.validateProgram({
    ...program,
    edges: [{ from: "start", to: "missing" }]
  }).some(error => /missing node/i.test(error)));
});

test("stores world capability requirements as portable program metadata", () => {
  const program = model.setRequiredCapabilities(
    model.createProgram(),
    ["movement.basic", "rotation.basic", "movement.basic"]
  );
  assert.deepEqual(program.requiredCapabilities, ["movement.basic", "rotation.basic"]);
  assert.equal(model.createProgram().requiredCapabilities.length, 0);
});
