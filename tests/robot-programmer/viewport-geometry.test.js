"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const geometry = require("../../app/static/robot-programmer/ui/viewport-geometry.js");

test("clamps and rounds zoom within configured limits", () => {
  assert.equal(geometry.clampZoom(1.234, 0.4, 1.5), 1.23);
  assert.equal(geometry.clampZoom(0.1, 0.4, 1.5), 0.4);
  assert.equal(geometry.clampZoom(2, 0.4, 1.5), 1.5);
});

test("preserves the content point under the pointer when zoom changes", () => {
  const result = geometry.scrollForZoom({
    scrollLeft: 100, scrollTop: 80,
    localX: 50, localY: 40,
    oldZoom: 1, newZoom: 1.5
  });
  assert.deepEqual(result, { scrollLeft: 175, scrollTop: 140 });
});

test("maps viewport scroll and zoom to minimap rectangle", () => {
  assert.deepEqual(geometry.minimapViewport({
    mapWidth: 180, mapHeight: 112,
    contentWidth: 900, contentHeight: 560,
    scrollLeft: 100, scrollTop: 50,
    clientWidth: 450, clientHeight: 280, zoom: 1
  }), { x: 20, y: 10, width: 90, height: 56 });
});

test("maps minimap pointer to a centered viewport scroll target", () => {
  assert.deepEqual(geometry.scrollForMinimapPointer({
    clientX: 50, clientY: 25,
    rect: { left: 0, top: 0, width: 100, height: 50 },
    contentWidth: 1000, contentHeight: 500,
    zoom: 1, clientWidth: 400, clientHeight: 200
  }), { scrollLeft: 300, scrollTop: 150 });
});

test("centers the viewport on node bounds and clamps to scroll extents", () => {
  assert.deepEqual(geometry.centerScroll({
    bounds: { left: 100, top: 100, right: 300, bottom: 200 },
    zoom: 1, clientWidth: 200, clientHeight: 100,
    scrollWidth: 1000, scrollHeight: 800
  }), { left: 100, top: 100 });
});
