"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const geometry = require("../../app/static/robot-programmer/ui/selection-geometry.js");

test("normalizes selection bounds in every drag direction", () => {
  assert.deepEqual(geometry.boundsFromPoints({ x: 90, y: 80 }, { x: 10, y: 20 }), {
    left: 10, top: 20, right: 90, bottom: 80
  });
});

test("detects overlapping nodes at selection boundaries", () => {
  const bounds = { left: 10, top: 10, right: 50, bottom: 50 };
  assert.equal(geometry.intersects({ left: 50, top: 20, right: 70, bottom: 40 }, bounds), true);
  assert.equal(geometry.intersects({ left: 51, top: 20, right: 70, bottom: 40 }, bounds), false);
});

test("distinguishes a click from a drag using the configured threshold", () => {
  assert.equal(geometry.isDrag({ x: 10, y: 10 }, { x: 13, y: 13 }), false);
  assert.equal(geometry.isDrag({ x: 10, y: 10 }, { x: 15, y: 10 }), true);
});
