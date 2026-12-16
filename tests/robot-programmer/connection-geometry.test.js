"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const geometry = require("../../app/static/robot-programmer/ui/connection-geometry.js");

test("builds a cubic connection route when no obstacle is present", () => {
  const path = geometry.buildPath({ x: 10, y: 20 }, { x: 200, y: 80 });
  assert.match(path, /^M 10 20 C/);
  assert.match(path, /200 80$/);
});

test("routes around obstacles using an upper lane", () => {
  const path = geometry.buildPath(
    { x: 10, y: 100 },
    { x: 300, y: 100 },
    {
      obstacles: [{ left: 100, right: 180, top: 60, bottom: 140 }]
    }
  );
  assert.match(path, /Q/);
  assert.match(path, /y/);
  assert.match(path, /36/);
});

test("routes backwards connections above both endpoint nodes", () => {
  const path = geometry.buildPath(
    { x: 300, y: 100 },
    { x: 100, y: 140 },
    { targetOnLeft: true, sourceTop: 70, targetTop: 50 }
  );
  assert.match(path, /^M 300 100/);
  assert.match(path, /Q/);
});

test("rounded polyline handles straight and corner segments", () => {
  assert.equal(
    geometry.roundedPolyline([{ x: 0, y: 0 }, { x: 20, y: 0 }]),
    "M 0 0 L 20 0"
  );
  assert.match(geometry.roundedPolyline([
    { x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }
  ]), /Q/);
});
