"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const viewportModule = require("../../app/static/robot-programmer/ui/viewport-controller.js");

function fakeElement() {
  const listeners = new Map();
  const captures = new Set();
  return {
    listeners, captures, style: {}, scrollLeft: 0, scrollTop: 0,
    clientWidth: 400, clientHeight: 200, scrollWidth: 1200, scrollHeight: 800,
    offsetWidth: 1200, offsetHeight: 800,
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 200 }; },
    scrollTo({ left, top }) { this.scrollLeft = left; this.scrollTop = top; },
    classList: { add() {}, remove() {} },
    focus() {},
    setPointerCapture(id) { captures.add(id); },
    hasPointerCapture(id) { return captures.has(id); },
    releasePointerCapture(id) { captures.delete(id); }
  };
}

test("restores saved camera state and updates zoom through the injected state port", () => {
  const workspace = fakeElement(), viewport = fakeElement(), minimap = fakeElement(), minimapSvg = fakeElement();
  const storage = new Map([["camera", JSON.stringify({ centerX: 400, centerY: 300, zoom: 1.2 })]]);
  const storagePort = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const frames = [];
  const windowRef = {
    requestAnimationFrame: callback => frames.push(callback),
    addEventListener() {}, removeEventListener() {},
    setTimeout: callback => { frames.push(callback); return frames.length; },
    clearTimeout() {}
  };
  const documentRef = { addEventListener() {}, removeEventListener() {}, querySelector: () => null };
  let zoom = 1;
  let draws = 0, minimapDraws = 0;
  const controller = viewportModule.create({
    workspace, viewport, minimap, minimapSvg,
    zoomSlider: fakeElement(), zoomValue: { textContent: "" },
    getNodes: () => [{ offsetLeft: 100, offsetTop: 100, offsetWidth: 80, offsetHeight: 40 }],
    getZoom: () => zoom,
    setZoomValue: value => { zoom = value; },
    draw: () => { draws++; },
    renderMinimap: () => { minimapDraws++; },
    documentRef, windowRef, storage: storagePort, storageKey: "camera"
  });
  while (frames.length) frames.shift()();
  assert.equal(zoom, 1.2);
  assert.equal(viewport.scrollLeft, 280);
  assert.equal(viewport.scrollTop, 260);
  controller.setZoom(1.4);
  assert.equal(zoom, 1.4);
  assert.ok(draws > 0);
  assert.ok(minimapDraws > 0);
  controller.destroy();
});

test("releases viewport and minimap pointer captures on destroy", () => {
  const workspace = fakeElement(), viewport = fakeElement();
  const minimap = fakeElement(), minimapSvg = fakeElement();
  const windowRef = {
    requestAnimationFrame: callback => callback(),
    addEventListener() {}, removeEventListener() {},
    setTimeout: () => 1, clearTimeout() {}
  };
  const controller = viewportModule.create({
    workspace, viewport, minimap, minimapSvg,
    getNodes: () => [],
    getZoom: () => 1, setZoomValue() {},
    draw() {}, renderMinimap() {},
    documentRef: { addEventListener() {}, removeEventListener() {}, querySelector: () => null },
    windowRef,
    storage: { getItem: () => null, setItem() {} }
  });
  viewport.listeners.get("pointerdown")({
    button: 2, pointerId: 31, clientX: 20, clientY: 20,
    target: { closest: () => null }, preventDefault() {}
  });
  minimap.listeners.get("pointerdown")({ pointerId: 32, clientX: 20, clientY: 20 });
  assert.equal(viewport.captures.has(31), true);
  assert.equal(minimap.captures.has(32), true);
  controller.destroy();
  assert.equal(viewport.captures.size, 0);
  assert.equal(minimap.captures.size, 0);
});

test("ignores queued layout callbacks after destroy", () => {
  const workspace = fakeElement(), viewport = fakeElement();
  const frames = [];
  let draws = 0;
  const windowRef = {
    requestAnimationFrame: callback => frames.push(callback),
    addEventListener() {}, removeEventListener() {},
    setTimeout: () => 1, clearTimeout() {}
  };
  const controller = viewportModule.create({
    workspace, viewport, getNodes: () => [],
    getZoom: () => 1, setZoomValue() {},
    draw() { draws++; }, renderMinimap() {},
    documentRef: { addEventListener() {}, removeEventListener() {}, querySelector: () => null },
    windowRef, storage: { getItem: () => null, setItem() {} }
  });
  controller.destroy();
  while (frames.length) frames.shift()();
  assert.equal(draws, 0);
});

test("clamps zoom and persists the camera center", () => {
  const workspace = fakeElement(), viewport = fakeElement();
  const values = new Map();
  const windowRef = { requestAnimationFrame: callback => callback(), addEventListener() {}, removeEventListener() {}, setTimeout: () => 1, clearTimeout() {} };
  const controller = viewportModule.create({
    workspace, viewport, getNodes: () => [],
    getZoom: () => 1, setZoomValue() {},
    draw() {}, renderMinimap() {},
    documentRef: { addEventListener() {}, removeEventListener() {}, querySelector: () => null },
    windowRef,
    storage: { getItem: () => null, setItem: (key, value) => values.set(key, value) },
    storageKey: "camera"
  });
  assert.equal(controller.setZoom(4), 1.5);
  controller.saveCameraState();
  assert.ok(JSON.parse(values.get("camera")).centerX >= 0);
  controller.destroy();
});
