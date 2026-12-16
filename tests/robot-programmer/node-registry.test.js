"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const registry = require("../../app/static/robot-programmer/core/node-registry.js");

test("registers only the four node types present in the ordinary programmer", () => {
  assert.deepEqual(registry.list().map(node => node.type), ["start", "move", "turn", "empty"]);
  assert.deepEqual(registry.getPaletteEntries().map(node => node.type), ["move", "turn", "empty"]);
  assert.equal(registry.has("test-1"), false);
});

test("creates nodes with independent defaults and normalized positions", () => {
  const node = registry.createNode("move", {
    id: "move-1",
    position: { x: 120, y: 45 }
  });
  assert.deepEqual(node, {
    id: "move-1",
    type: "move",
    position: { x: 120, y: 45 },
    params: { count: 1 }
  });
  node.params.count = 4;
  assert.equal(registry.createNode("move").params.count, 1);
});

test("validates movement count boundaries and rejects unknown parameters", () => {
  assert.deepEqual(registry.normalizeParams("move", { count: 99 }).errors, []);
  assert.match(registry.normalizeParams("move", { count: 0 }).errors[0], /1 to 99/);
  assert.match(registry.normalizeParams("move", { count: 100 }).errors[0], /1 to 99/);
  assert.match(registry.normalizeParams("move", { speed: 2 }).errors[0], /Unknown parameter/);
});

test("validates turn direction using the supported values", () => {
  assert.deepEqual(registry.normalizeParams("turn", { direction: "left" }).params, { direction: "left" });
  assert.deepEqual(registry.normalizeParams("turn", { direction: "right" }).errors, []);
  assert.match(registry.normalizeParams("turn", { direction: "back" }).errors[0], /unsupported/);
});

test("declares ports and pass-through behavior independently of world capabilities", () => {
  assert.deepEqual(registry.get("start").ports, { input: false, output: true });
  assert.deepEqual(registry.get("move").ports, { input: true, output: true });
  assert.equal(registry.get("empty").passThrough, true);
  assert.deepEqual(registry.get("empty").requiredCapabilities, []);
});

test("derives portable world requirements from the node definitions", () => {
  assert.deepEqual(registry.requiredCapabilities([
    { type: "start" },
    { type: "move" },
    { type: "turn" },
    { type: "move" },
    { type: "empty" }
  ]), ["movement.basic", "rotation.basic"]);
});

test("returns defensive copies so callers cannot mutate registry definitions", () => {
  const definition = registry.get("move");
  definition.defaultParams.count = 55;
  definition.ports.output = false;
  assert.equal(registry.get("move").defaultParams.count, 1);
  assert.equal(registry.get("move").ports.output, true);
});

test("rejects unknown node types", () => {
  assert.throws(() => registry.createNode("message"), /Unknown node type/);
  assert.match(registry.validateNode({ type: "message", params: {} })[0], /Unknown node type/);
});
