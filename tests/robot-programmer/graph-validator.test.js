"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const model = require("../../app/static/robot-programmer/core/program-model.js");
const validator = require("../../app/static/robot-programmer/core/graph-validator.js");

function makeProgram(types = ["move", "turn"]) {
  let program = model.createProgram();
  types.forEach((type, index) => {
    program = model.addNode(program, {
      id: type + "-" + index,
      type,
      position: { x: 100 + index * 160, y: 40 },
      params: type === "move" ? { count: 2 } : type === "turn" ? { direction: "left" } : {}
    });
  });
  let previous = "start";
  types.forEach((type, index) => {
    const id = type + "-" + index;
    program = model.connectNodes(program, previous, id);
    previous = id;
  });
  return program;
}

test("accepts a valid registered graph and reports derived capabilities", () => {
  const result = validator.validateProgram(makeProgram());
  assert.equal(result.valid, true);
  assert.deepEqual(result.requiredCapabilities, ["movement.basic", "rotation.basic"]);
  assert.deepEqual(result.errors, []);
});

test("rejects unknown node types", () => {
  const program = makeProgram([]);
  program.nodes.push({
    id: "custom-unknown",
    type: "teleport",
    position: { x: 200, y: 40 },
    params: {}
  });
  const result = validator.validateProgram(program);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.code === "UNKNOWN_NODE_TYPE"));
});

test("rejects invalid node parameters using registry schemas", () => {
  const program = makeProgram(["move"]);
  program.nodes[1].params.count = 100;
  const result = validator.validateProgram(program);
  assert.ok(result.errors.some(error => error.code === "INVALID_NODE_PARAMS"));
});

test("rejects connections to a node without an input port", () => {
  const program = makeProgram([]);
  program.nodes.push({
    id: "second-start",
    type: "start",
    position: { x: 200, y: 40 },
    params: {}
  });
  program.edges.push({ id: "edge-start-start", from: "start", to: "second-start" });
  const result = validator.validateProgram(program);
  assert.ok(result.errors.some(error => error.code === "INPUT_PORT_NOT_SUPPORTED"));
  assert.ok(result.errors.some(error => error.code === "INVALID_START_NODE_COUNT"));
});

test("checks the selected world's capabilities before execution", () => {
  const program = makeProgram(["move", "turn"]);
  const result = validator.validateProgram(program, {
    worldCapabilities: ["movement.basic"]
  });
  assert.equal(result.valid, false);
  assert.deepEqual(result.unsupportedCapabilities, ["rotation.basic"]);
  assert.ok(result.errors.some(error =>
    error.code === "WORLD_CAPABILITY_UNSUPPORTED" &&
    error.capability === "rotation.basic"
  ));
});

test("accepts object-shaped world capability maps", () => {
  const result = validator.validateProgram(makeProgram(["move"]), {
    worldCapabilities: { "movement.basic": true, "rotation.basic": false }
  });
  assert.equal(result.valid, true);
});

test("warns about nodes disconnected from the start without rejecting the graph", () => {
  let program = makeProgram(["move"]);
  program = model.addNode(program, {
    id: "orphan",
    type: "empty",
    position: { x: 400, y: 40 },
    params: {}
  });
  const result = validator.validateProgram(program);
  assert.equal(result.valid, true);
  assert.ok(result.warnings.some(warning =>
    warning.code === "UNREACHABLE_NODE" && warning.nodeId === "orphan"
  ));
});

test("assertValid throws with structured diagnostics for an incompatible world", () => {
  const program = makeProgram(["turn"]);
  assert.throws(
    () => validator.assertValid(program, { worldCapabilities: [] }),
    error => error.validation?.unsupportedCapabilities.includes("rotation.basic")
  );
});

test("normalizes capability sets from arrays and capability objects", () => {
  assert.deepEqual([...validator.normalizeCapabilities(["a", "b"])], ["a", "b"]);
  assert.deepEqual([...validator.normalizeCapabilities({ a: true, b: false })], ["a"]);
});


test("ignores capabilities of action nodes that are not reachable from the start", () => {
  let program = makeProgram(["move"]);
  program = model.addNode(program, {
    id: "unused-turn",
    type: "turn",
    position: { x: 420, y: 40 },
    params: { direction: "left" }
  });
  const result = validator.validateProgram(program, {
    worldCapabilities: ["movement.basic"]
  });
  assert.equal(result.valid, true);
  assert.deepEqual(result.requiredCapabilities, ["movement.basic"]);
  assert.deepEqual(result.unsupportedCapabilities, []);
  assert.ok(result.warnings.some(warning =>
    warning.code === "UNREACHABLE_NODE" && warning.nodeId === "unused-turn"
  ));
});
