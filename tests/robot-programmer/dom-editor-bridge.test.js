"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const bridge = require("../../app/static/robot-programmer/adapters/dom-editor-bridge.js");

function element(id, classes, fields = {}, x = 0, y = 0) {
  return {
    id,
    offsetLeft: x,
    offsetTop: y,
    classList: { contains: name => classes.includes(name) },
    querySelector(selector) { return fields[selector] || null; }
  };
}

test("resolves node types from registry-owned DOM metadata", () => {
  assert.equal(bridge.typeForElement(element("start", ["program-node-start"])), "start");
  assert.equal(bridge.typeForElement(element("move", ["program-node-action"])), "move");
  assert.equal(bridge.typeForElement(element("turn", ["program-node-action", "program-node-turn"])), "turn");
  assert.equal(bridge.typeForElement(element("empty", ["program-node-empty"])), "empty");
  assert.equal(bridge.typeForElement(element("unknown", ["unregistered"])), null);
});

test("reads an editor graph into the canonical program model", () => {
  const nodes = [
    element("start", ["program-node-start"], {}, 10, 20),
    element("move-1", ["program-node-action"], {
      'input[type="number"]': { value: "4" }
    }, 180, 20),
    element("turn-1", ["program-node-action", "program-node-turn"], {
      select: { value: "left" }
    }, 360, 20)
  ];
  const program = bridge.readProgram({
    nodes,
    edges: [{ from: "start", to: "move-1" }, { from: "move-1", to: "turn-1" }],
    startNodeId: "start"
  });
  assert.deepEqual(program.nodes.map(node => node.type), ["start", "move", "turn"]);
  assert.equal(program.nodes[1].params.count, "4");
  assert.equal(program.nodes[2].params.direction, "left");
  assert.deepEqual(program.requiredCapabilities, ["movement.basic", "rotation.basic"]);
  assert.equal(program.edges.length, 2);
});

test("resolves the DOM template through the node registry", () => {
  const fakeDocument = {
    getElementById(id) { return { id }; }
  };
  assert.equal(bridge.templateForType("turn", fakeDocument).id, "program-node-turn");
  assert.equal(bridge.templateForType("missing", fakeDocument), null);
});


test("maps legacy dynamic node ids back to registry types without leaking DOM data into core", () => {
  const fakeDocument = {
    getElementById(id) { return { id }; }
  };
  const match = bridge.templateForSavedId("program-node-turn-quick-14", fakeDocument);
  assert.equal(match.type, "turn");
  assert.equal(match.template.id, "program-node-turn");
  assert.equal(match.suffix, "quick-14");
  assert.deepEqual(bridge.getLegacyParameters("move", "program-node-move-quick-1", { count: 6 }), {
    "program-node-move-quick-1-count": "6"
  });
});

test("keeps presentation selectors outside core node definitions", () => {
  const registry = require("../../app/static/robot-programmer/core/node-registry.js");
  assert.equal("domTemplateId" in registry.get("move"), false);
  assert.equal("domClasses" in registry.get("move"), false);
  assert.equal("domFields" in registry.get("move"), false);
});


test("reads edited parameters through the legacy DOM adapter", () => {
  const move = {
    classList: { contains: name => name === "program-node-action" },
    querySelector: selector => selector === 'input[type="number"]' ? { value: "7" } : null
  };
  assert.deepEqual(bridge.readNodeParams(move), {
    type: "move",
    params: { count: "7" }
  });
});
