"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const moduleApi = require("../../app/static/robot-programmer/ui/fullscreen-controller.js");

function element(width = 1000) {
  const listeners = new Map();
  const attributes = {};
  return {
    style: { values: {}, setProperty(key, value) { this.values[key] = value; } },
    title: "",
    innerHTML: "",
    attributes,
    listeners,
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
    setAttribute(name, value) { attributes[name] = value; },
    getBoundingClientRect() { return { left: 0, width }; },
    captured: [],
    released: [],
    setPointerCapture(id) { this.captured.push(id); },
    hasPointerCapture(id) { return this.captured.includes(id); },
    releasePointerCapture(id) { this.released.push(id); },
    async requestFullscreen() {},
  };
}

test("controls fullscreen state, island host, and responsive split ratio", () => {
  const button = element(), shell = element(), pane = {};
  const splitter = element();
  const documentListeners = new Map();
  const documentRef = {
    fullscreenElement: null,
    addEventListener(name, fn) { documentListeners.set(name, fn); },
    removeEventListener(name) { documentListeners.delete(name); },
    async exitFullscreen() { this.fullscreenElement = null; }
  };
  const storageValues = new Map();
  const storage = {
    getItem(key) { return storageValues.get(key) ?? null; },
    setItem(key, value) { storageValues.set(key, value); }
  };
  const hostCalls = [];
  const controller = moduleApi.create({
    button, shell, islandPane: pane, splitter, documentRef, storage,
    setHost: host => hostCalls.push(host)
  });
  assert.equal(button.attributes["aria-pressed"], "false");
  assert.equal(hostCalls[0], null);
  controller.setSplitRatio(0.6);
  assert.equal(shell.style.values["--programmer-editor-width"], "60%");
  documentRef.fullscreenElement = shell;
  documentListeners.get("fullscreenchange")();
  assert.equal(button.attributes["aria-pressed"], "true");
  assert.equal(hostCalls.at(-1), pane);
  controller.destroy();
  assert.equal(documentListeners.size, 0);
  assert.equal(hostCalls.at(-1), null);
});

test("releases splitter capture and exits fullscreen on destroy", () => {
  const button = element(), shell = element(500), splitter = element();
  const documentRef = {
    fullscreenElement: shell,
    addEventListener() {},
    removeEventListener() {},
    async exitFullscreen() { this.fullscreenElement = null; }
  };
  const controller = moduleApi.create({
    button, shell, splitter, documentRef,
    storage: { getItem: () => null, setItem() {} }
  });
  splitter.listeners.get("pointerdown")({
    button: 0, pointerId: 7, clientX: 500, preventDefault() {}
  });
  assert.equal(splitter.attributes["aria-valuenow"], "64");
  controller.destroy();
  assert.deepEqual(splitter.released, [7]);
  assert.equal(documentRef.fullscreenElement, null);
});

test("clamps split ratio and handles fullscreen failures through callback", async () => {
  const button = element(), shell = element(), splitter = element();
  const errors = [];
  button.addEventListener = (name, fn) => { button.click = fn; };
  const documentRef = {
    fullscreenElement: null,
    addEventListener() {},
    removeEventListener() {}
  };
  const controller = moduleApi.create({
    button, shell, splitter, documentRef,
    storage: { getItem: () => null, setItem() {} },
    onError: error => errors.push(error)
  });
  assert.equal(controller.setSplitRatio(2), 0.75);
  shell.requestFullscreen = async () => { throw new Error("fullscreen denied"); };
  await button.click();
  assert.equal(errors[0].message, "fullscreen denied");
  controller.destroy();
});
