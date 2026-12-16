"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const adapterModule = require("../../app/static/robot-programmer/adapters/legacy-program-dom-adapter.js");

function node(id, x, y, fields = []) {
  return {
    id, offsetLeft: x, offsetTop: y, style: {},
    querySelectorAll: () => fields,
    querySelector: selector => fields.find(field => "#" + field.id === selector) || null,
    remove() { this.removed = true; }
  };
}

test("serializes a legacy DOM snapshot without reading viewport-relative bounds", () => {
  const start = node("start", 20, 40, [{ id: "start-label", value: "Start" }]);
  const move = node("move", 220, 40, [{ id: "move-count", value: "3" }]);
  const adapter = adapterModule.create({
    nodes: [start, move],
    nodeById: new Map([["start", start], ["move", move]]),
    startNode: start, moveNode: move, turnNode: node("turn", 0, 0),
    getEdges: () => [{ from: "start", to: "move" }],
    setEdges() {}, graphInteraction: { unregisterNode() {} },
    cloneNode() {}, registerNode() {}, domBridge: {},
    getQuickSequence: () => 0, setQuickSequence() {}
  });
  assert.deepEqual(adapter.snapshot(), {
    version: 5,
    nodes: [
      { id: "start", x: 20, y: 40, parameters: { "start-label": "Start" } },
      { id: "move", x: 220, y: 40, parameters: { "move-count": "3" } }
    ],
    connections: [{ from: "start", to: "move" }]
  });
});

test("rejects unsupported legacy snapshot versions before mutating the editor", () => {
  const start = node("start", 0, 0);
  const adapter = adapterModule.create({
    nodes: [start], nodeById: new Map([["start", start]]),
    startNode: start, moveNode: node("move", 0, 0), turnNode: node("turn", 0, 0),
    getEdges: () => [], setEdges() {}, graphInteraction: { unregisterNode() {} },
    cloneNode() {}, registerNode() {}, domBridge: {},
    getQuickSequence: () => 0, setQuickSequence() {},
    documentRef: {}
  });
  assert.throws(() => adapter.applyProgram({ version: 9, nodes: [] }), /Некорректный формат/);
  assert.equal(start.removed, undefined);
});


test("renders a canonical graph into legacy DOM nodes and restores its connections", () => {
  const start = node("program-node-start", 20, 40);
  const moveTemplate = { id: "program-node-move" };
  const move = node("program-node-move", 220, 40, [{ id: "program-node-move-count", value: "1" }]);
  const turn = node("program-node-turn", 400, 40);
  const nodes = [start, move, turn];
  const nodeById = new Map(nodes.map(item => [item.id, item]));
  let edges = [];
  let sequence = 0;
  const dynamicFields = [{ id: "program-node-move-quick-import-1-count", value: "" }];
  const dynamic = node("program-node-move-quick-import-1", 0, 0, dynamicFields);
  const domBridge = {
    templateForType: type => type === "move" ? moveTemplate : null,
    templateForSavedId: id => id === "program-node-move-quick-import-1"
      ? { template: moveTemplate, suffix: "quick-import-1" } : null,
    getLegacyParameters: (type, id, params) => ({ [id + "-count"]: String(params.count) })
  };
  const adapter = adapterModule.create({
    nodes, nodeById, startNode: start, moveNode: move, turnNode: turn,
    getEdges: () => edges, setEdges: value => { edges = value; },
    graphInteraction: { unregisterNode() {} },
    cloneNode: (template, suffix) => {
      dynamic.id = template.id + "-" + suffix;
      return dynamic;
    },
    registerNode() {},
    domBridge,
    getQuickSequence: () => sequence,
    setQuickSequence: value => { sequence = value; },
    documentRef: {},
    escapeSelector: value => value
  });
  const restored = adapter.applyCanonicalProgram({
    version: 1,
    startNodeId: "start",
    requiredCapabilities: ["movement.basic"],
    nodes: [
      { id: "start", type: "start", position: { x: 30, y: 50 }, params: {} },
      { id: "move-1", type: "move", position: { x: 250, y: 70 }, params: { count: 4 } }
    ],
    edges: [{ id: "edge-1", from: "start", to: "move-1" }]
  });
  assert.deepEqual(nodes.map(item => item.id), ["program-node-start", "program-node-move-quick-import-1"]);
  assert.equal(restored.startNodeId, "program-node-start");
  assert.deepEqual(restored.nodes.map(item => item.id), [
    "program-node-start",
    "program-node-move-quick-import-1"
  ]);
  assert.deepEqual(restored.edges.map(edge => [edge.from, edge.to]), [[
    "program-node-start",
    "program-node-move-quick-import-1"
  ]]);
  assert.equal(dynamic.style.left, "250px");
  assert.equal(dynamic.style.top, "70px");
  assert.equal(dynamicFields[0].value, "4");
  assert.deepEqual(edges, [{
    from: "program-node-start",
    to: "program-node-move-quick-import-1"
  }]);
});
