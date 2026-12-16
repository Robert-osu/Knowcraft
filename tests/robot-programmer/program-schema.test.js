"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../../app/static/robot-programmer/core/program-schema.js");
const model = require("../../app/static/robot-programmer/core/program-model.js");

function legacy() {
  return {
    version: 5,
    nodes: [
      { id: "program-node-start", x: 20, y: 40, parameters: {} },
      { id: "program-node-move", x: 180, y: 40, parameters: { "program-node-move-count": "3" } },
      { id: "program-node-turn-quick-2", x: 340, y: 40, parameters: { "program-node-turn-quick-2-direction": "left" } },
      { id: "program-node-empty-quick-3", x: 500, y: 40, parameters: {} }
    ],
    connections: [
      { from: "program-node-start", to: "program-node-move" },
      { from: "program-node-move", to: "program-node-turn-quick-2" },
      { from: "program-node-turn-quick-2", to: "program-node-empty-quick-3" }
    ]
  };
}

test("migrates legacy version 5 snapshots into the canonical graph schema", () => {
  const result = schema.normalize(legacy());
  assert.equal(result.program.startNodeId, "program-node-start");
  assert.deepEqual(result.program.nodes.map(node => node.type), ["start", "move", "turn", "empty"]);
  assert.equal(result.program.nodes[1].params.count, 3);
  assert.equal(result.program.nodes[2].params.direction, "left");
  assert.equal(result.program.edges.length, 3);
});

test("migrates legacy test nodes by skipping them and reporting warnings", () => {
  const data = legacy();
  data.nodes.push({ id: "program-node-test-3-quick-9", x: 700, y: 40, parameters: {} });
  const result = schema.normalize(data);
  assert.equal(result.program.nodes.some(node => node.id.includes("test")), false);
  assert.ok(result.warnings.some(warning => warning.code === "LEGACY_NODE_SKIPPED"));
});

test("rejects legacy snapshots without a start node", () => {
  const data = legacy();
  data.nodes = data.nodes.filter(node => node.id !== "program-node-start");
  assert.throws(() => schema.normalize(data), /no start node/);
});

test("resets invalid legacy parameters to safe defaults with a warning", () => {
  const data = legacy();
  data.nodes[1].parameters["program-node-move-count"] = "500";
  const result = schema.normalize(data);
  assert.equal(result.program.nodes[1].params.count, 1);
  assert.ok(result.warnings.some(warning => warning.code === "LEGACY_PARAMS_RESET"));
});

test("serializes and parses canonical versioned programs", () => {
  const program = model.createProgram();
  const json = schema.serialize(program);
  const parsed = schema.normalize(json);
  assert.equal(parsed.program.startNodeId, "start");
  assert.equal(JSON.parse(json).format, schema.FORMAT);
});

test("rejects unsupported schema versions", () => {
  assert.throws(() => schema.normalize({
    format: schema.FORMAT,
    schemaVersion: 999,
    program: model.createProgram()
  }), /Unsupported program schema version/);
});

test("rejects malformed canonical graph data", () => {
  const program = model.createProgram();
  program.nodes.push({
    id: "unknown",
    type: "ghost",
    position: { x: 180, y: 40 },
    params: {}
  });
  assert.throws(() => schema.normalize(program), /Unknown node type/);
});


test("accepts every supported legacy snapshot version from 1 through 5", () => {
  for (const version of [1, 2, 3, 4, 5]) {
    const data = legacy();
    data.version = version;
    const result = schema.normalize(data);
    assert.equal(result.program.startNodeId, "program-node-start");
    assert.equal(result.program.nodes.length, 4);
  }
});


test("legacy migration derives capabilities only from the executable path", () => {
  const data = legacy();
  data.connections = [
    { from: "program-node-start", to: "program-node-move" }
  ];
  const result = schema.normalize(data);
  assert.deepEqual(result.program.requiredCapabilities, ["movement.basic"]);
  assert.ok(result.warnings.some(warning =>
    warning.code === "UNREACHABLE_NODE" && warning.nodeId === "program-node-turn-quick-2"
  ));
  assert.equal(result.warnings.some(warning =>
    warning.code === "CAPABILITY_METADATA_OUTDATED"
  ), false);
});
