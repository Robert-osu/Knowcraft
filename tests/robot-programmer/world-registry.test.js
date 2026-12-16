"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const moduleApi = require("../../app/static/robot-programmer/core/world-registry.js");

test("registers and creates world adapters by type", () => {
  const registry = moduleApi.createRegistry();
  registry.register("mock", config => ({
    id: config.id,
    getInfo() { return { id: config.id, type: "mock" }; }, getCapabilities() {}, connect() {}, disconnect() {},
    run() {}, startLoop() {}, stop() {}, subscribe() {}
  }), { label: "Mock" });
  assert.equal(registry.has("mock"), true);
  assert.equal(registry.create("mock", { id: "world-a" }).id, "world-a");
  assert.equal(registry.list()[0].metadata.label, "Mock");
});

test("rejects duplicate adapter registrations and unknown types", () => {
  const registry = moduleApi.createRegistry();
  const factory = config => ({
    id: config.id, getInfo() { return { type: "mock" }; }, getCapabilities() {}, connect() {}, disconnect() {},
    run() {}, startLoop() {}, stop() {}, subscribe() {}
  });
  registry.register("mock", factory);
  assert.throws(() => registry.register("mock", factory), /already registered/);
  assert.throws(() => registry.create("missing"), /Unknown world adapter/);
});

test("rejects adapters that do not implement the WorldPort contract", () => {
  const registry = moduleApi.createRegistry();
  registry.register("broken", () => ({ id: "broken" }));
  assert.throws(() => registry.create("broken"), /missing methods/);
});


test("rejects world identity metadata that differs from its registered adapter", () => {
  const registry = moduleApi.createRegistry();
  registry.register("mock", config => ({
    id: config.id,
    getInfo: () => ({ id: "another-id", type: "mock" }),
    getCapabilities() {}, connect() {}, disconnect() {},
    run() {}, startLoop() {}, stop() {}, subscribe() {}
  }));
  assert.throws(() => registry.create("mock", { id: "world-1" }), /must match its session id/);
});

test("requires a stable world type for session isolation", () => {
  const registry = moduleApi.createRegistry();
  registry.register("no-type", config => ({
    id: config.id,
    getInfo() { return { id: config.id }; },
    getCapabilities() {}, connect() {}, disconnect() {},
    run() {}, startLoop() {}, stop() {}, subscribe() {}
  }));
  assert.throws(() => registry.create("no-type", { id: "world-1" }), /stable type/);
});
