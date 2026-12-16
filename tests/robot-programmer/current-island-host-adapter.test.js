"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const adapter = require("../../app/static/robot-programmer/adapters/current-island-host-adapter.js");

test("forwards the host element to the island presentation adapter", () => {
  const previous = global.window;
  const calls = [];
  global.window = { DevRoadmapIsland: { setProgrammerHost: element => calls.push(element) } };
  try {
    const host = {};
    assert.equal(adapter.setHost(host), true);
    assert.equal(adapter.setHost(null), true);
    assert.deepEqual(calls, [host, null]);
  } finally {
    if (previous === undefined) delete global.window;
    else global.window = previous;
  }
});

test("does not fail when the island presentation layer is unavailable", () => {
  const previous = global.window;
  global.window = {};
  try {
    assert.equal(adapter.setHost({}), false);
  } finally {
    if (previous === undefined) delete global.window;
    else global.window = previous;
  }
});
