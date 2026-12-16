"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const storageModule = require("../../app/static/robot-programmer/core/program-storage.js");
const model = require("../../app/static/robot-programmer/core/program-model.js");

function memoryStorage() {
  const values = new Map();
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); }
  };
}

test("saves and loads independent named programs", () => {
  const storage = storageModule.createStorageAdapter({ storage: memoryStorage() });
  const first = model.createProgram();
  const second = model.createProgram({ startNodeId: "start-2" });
  storage.save("backend", first);
  storage.save("python", second);
  assert.equal(storage.load("backend").program.startNodeId, "start");
  assert.equal(storage.load("python").program.startNodeId, "start-2");
});

test("lists programs and reports malformed saved entries", () => {
  const raw = memoryStorage();
  const storage = storageModule.createStorageAdapter({ storage: raw, prefix: "test:" });
  storage.save("valid", model.createProgram());
  raw.setItem("test:broken", "{");
  const items = storage.list();
  assert.equal(items.length, 2);
  assert.ok(items.some(item => item.id === "broken" && item.error));
});

test("reports malformed encoded IDs without aborting the storage listing", () => {
  const raw = memoryStorage();
  raw.setItem("test:%E0%A4%A", "{");
  const storage = storageModule.createStorageAdapter({ storage: raw, prefix: "test:" });
  const items = storage.list();
  assert.equal(items.length, 1);
  assert.ok(items[0].error);
  assert.equal(items[0].id, "%E0%A4%A");
});

test("removes only the requested program", () => {
  const storage = storageModule.createStorageAdapter({ storage: memoryStorage() });
  storage.save("one", model.createProgram());
  storage.save("two", model.createProgram());
  storage.remove("one");
  assert.equal(storage.load("one"), null);
  assert.ok(storage.load("two"));
});

test("requires a non-empty program id", () => {
  const storage = storageModule.createStorageAdapter({ storage: memoryStorage() });
  assert.throws(() => storage.save("", model.createProgram()), /Program id is required/);
});
