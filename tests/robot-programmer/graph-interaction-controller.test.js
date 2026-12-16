"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const controllerModule = require("../../app/static/robot-programmer/ui/graph-interaction-controller.js");

test("registers node interaction controller with explicit lifecycle cleanup", () => {
  const listeners = new Map();
  const documentListeners = new Map();
  const workspace = {
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
    getBoundingClientRect() { return { left: 0, top: 0 }; }
  };
  const documentRef = {
    addEventListener(name, fn) { documentListeners.set(name + ":" + documentListeners.size, fn); },
    removeEventListener(name, fn) {
      for (const [key, value] of documentListeners) if (key.startsWith(name + ":") && value === fn) documentListeners.delete(key);
    }
  };
  const controller = controllerModule.create({
    workspace,
    documentRef,
    getNodes: () => [],
    getEdges: () => [],
    setEdges() {},
    selectedNodes: new Set(),
    renderNodeSelection() {},
    getPort() { return null; },
    workspacePointFromClient: (x, y) => ({ x, y }),
    getWorkspaceZoom: () => 1,
    getWireState: () => null,
    setWireState() {},
    draw() {},
    save() {}
  });
  assert.equal(listeners.size, 4);
  assert.equal(documentListeners.size, 5);
  controller.destroy();
  assert.equal(listeners.size, 0);
  assert.equal(documentListeners.size, 0);
});

test("registers each node only once", () => {
  const portListeners = [];
  const headerListeners = [];
  const workspace = { addEventListener() {}, removeEventListener() {} };
  const documentRef = { addEventListener() {}, removeEventListener() {} };
  const node = {
    querySelector(selector) {
      return selector === ".program-node-header"
        ? { addEventListener: (...args) => headerListeners.push(args), removeEventListener() {} }
        : null;
    },
    querySelectorAll() { return []; }
  };
  const controller = controllerModule.create({
    workspace, documentRef,
    getNodes: () => [node], getEdges: () => [], setEdges() {},
    selectedNodes: new Set(), renderNodeSelection() {},
    getPort: () => ({ addEventListener: (...args) => portListeners.push(args), removeEventListener() {} }),
    workspacePointFromClient: () => ({ x: 0, y: 0 }),
    getWorkspaceZoom: () => 1, getWireState: () => null, setWireState() {},
    draw() {}, save() {}
  });
  controller.registerNode(node);
  controller.registerNode(node);
  assert.equal(headerListeners.length, 1);
  assert.equal(portListeners.length, 2);
  controller.destroy();
});
