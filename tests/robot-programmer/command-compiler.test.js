"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const model = require("../../app/static/robot-programmer/core/program-model.js");
const compiler = require("../../app/static/robot-programmer/core/command-compiler.js");

function build(types) {
  let program = model.createProgram();
  types.forEach((type, index) => {
    program = model.addNode(program, {
      id: type + "-" + index,
      type,
      position: { x: 200 + index * 160, y: 40 },
      params: type === "move" ? { count: index + 1 } :
        type === "turn" ? { direction: index % 2 ? "left" : "right" } : {}
    });
    program = model.connectNodes(program,
      index === 0 ? "start" : types[index - 1] + "-" + (index - 1),
      type + "-" + index);
  });
  return program;
}

test("compiles a linear graph to portable commands", () => {
  const plan = compiler.compile(build(["move", "turn"]), { targetWorldId: "island-1" });
  assert.deepEqual(plan.commands, [
    { type: "move", count: 1 },
    { type: "turn", direction: "left" }
  ]);
  assert.equal(plan.targetWorldId, "island-1");
  assert.deepEqual(plan.requiredCapabilities, ["movement.basic", "rotation.basic"]);
});

test("preserves adjacent movement nodes as separate commands", () => {
  const program = build(["move", "move", "empty", "move"]);
  const plan = compiler.compile(program);
  assert.deepEqual(plan.commands, [
    { type: "move", count: 1 },
    { type: "move", count: 2 },
    { type: "move", count: 4 }
  ]);
  assert.deepEqual(plan.sourceNodeIds, ["move-0", "move-1", "empty-2", "move-3"]);
});

test("does not combine moves across a turn", () => {
  const plan = compiler.compile(build(["move", "turn", "move"]));
  assert.deepEqual(plan.commands, [
    { type: "move", count: 1 },
    { type: "turn", direction: "left" },
    { type: "move", count: 3 }
  ]);
});

test("empty nodes compile as pass-through nodes", () => {
  const plan = compiler.compile(build(["empty", "move"]));
  assert.deepEqual(plan.commands, [{ type: "move", count: 2 }]);
  assert.deepEqual(plan.sourceNodeIds, ["empty-0", "move-1"]);
});

test("rejects plans unsupported by the selected world", () => {
  assert.throws(
    () => compiler.compile(build(["turn"]), { worldCapabilities: [] }),
    error => error.validation?.unsupportedCapabilities.includes("rotation.basic")
  );
});

test("rejects malformed parameters instead of silently clamping them", () => {
  const program = build(["move"]);
  program.nodes[1].params.count = 100;
  assert.throws(() => compiler.compile(program), /count must be an integer/);
});

test("compiling does not mutate the source graph", () => {
  const program = build(["move", "move"]);
  const before = JSON.stringify(program);
  compiler.compile(program);
  assert.equal(JSON.stringify(program), before);
});


test("does not require capabilities for detached action nodes", () => {
  let program = build(["move"]);
  program = model.addNode(program, {
    id: "detached-turn",
    type: "turn",
    position: { x: 520, y: 40 },
    params: { direction: "left" }
  });
  const plan = compiler.compile(program, {
    worldCapabilities: ["movement.basic"]
  });
  assert.deepEqual(plan.requiredCapabilities, ["movement.basic"]);
  assert.ok(plan.warnings.some(warning =>
    warning.code === "UNREACHABLE_NODE" && warning.nodeId === "detached-turn"
  ));
});
