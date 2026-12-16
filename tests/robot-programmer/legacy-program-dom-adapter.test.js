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
