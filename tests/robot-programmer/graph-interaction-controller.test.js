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

test("releases an active wire pointer capture when destroyed", () => {
  const captures = new Set();
  const workspace = {
    addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    setPointerCapture: id => captures.add(id),
    hasPointerCapture: id => captures.has(id),
    releasePointerCapture: id => captures.delete(id)
  };
  const output = {
    listener: null,
    addEventListener(name, fn) { if (name === "pointerdown") this.listener = fn; },
    removeEventListener() {}
  };
  const source = {
    id: "source",
    querySelector: selector => selector === ".program-node-header" ? null : null,
    querySelectorAll: () => []
  };
  let wire = null;
  const controller = controllerModule.create({
    workspace,
    documentRef: { addEventListener() {}, removeEventListener() {} },
    getNodes: () => [source], getEdges: () => [], setEdges() {},
    selectedNodes: new Set(), renderNodeSelection() {},
    getPort: (node, type) => type === "output" ? output : null,
    workspacePointFromClient: (x, y) => ({ x, y }),
    getWorkspaceZoom: () => 1, getWireState: () => wire,
    setWireState: value => { wire = value; }, draw() {}, save() {}
  });
  controller.registerNode(source);
  output.listener({
    button: 0, pointerId: 17, clientX: 10, clientY: 20,
    preventDefault() {}, stopPropagation() {}
  });
  assert.equal(captures.has(17), true);
  controller.destroy();
  assert.equal(captures.size, 0);
  assert.equal(wire, null);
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


test("replaces a source connection while wiring and commits only the new target", () => {
  const docListeners = new Map();
  const workspace = {
    addEventListener() {}, removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    setPointerCapture() {}
  };
  const makePort = () => ({ listeners: new Map(), addEventListener(n, f) { this.listeners.set(n, f); }, removeEventListener() {} });
  const sourcePort = makePort(), targetPort = makePort();
  const source = { id: "source", ports: { output: sourcePort, input: null }, querySelector: () => null, querySelectorAll: () => [] };
  const target = { id: "target", ports: { output: null, input: targetPort }, querySelector: () => null, querySelectorAll: () => [] };
  let edges = [{ from: "source", to: "old-target" }];
  let wire = null, saves = 0, draws = 0;
  const controller = controllerModule.create({
    workspace,
    documentRef: {
      addEventListener(name, fn) { if (!docListeners.has(name)) docListeners.set(name, []); docListeners.get(name).push(fn); },
      removeEventListener() {},
      elementFromPoint: () => ({ closest: () => ({ closest: () => target }) })
    },
    getNodes: () => [source, target],
    getEdges: () => edges,
    setEdges: value => { edges = value; },
    selectedNodes: new Set(),
    renderNodeSelection() {},
    getPort: (node, type) => node.ports[type],
    workspacePointFromClient: (x, y) => ({ x, y }),
    getWorkspaceZoom: () => 1,
    getWireState: () => wire,
    setWireState: value => { wire = value; },
    draw: () => { draws++; },
    save: () => { saves++; }
  });
  controller.registerNode(source);
  sourcePort.listeners.get("pointerdown")({
    button: 0, pointerId: 7, clientX: 10, clientY: 20,
    preventDefault() {}, stopPropagation() {}
  });
  assert.deepEqual(edges, []);
  assert.equal(wire.from, "source");
  const pointerUp = docListeners.get("pointerup");
  pointerUp.forEach(handler => handler({
    pointerId: 7, clientX: 100, clientY: 20
  }));
  assert.deepEqual(edges, [{ from: "source", to: "target" }]);
  assert.equal(wire, null);
  assert.equal(saves, 2);
  assert.equal(draws, 2);
  controller.destroy();
});

test("moves selected nodes on document pointer movement and commits on release", () => {
  const docListeners = new Map();
  const workspace = {
    clientWidth: 500, clientHeight: 400,
    addEventListener() {}, removeEventListener() {},
    setPointerCapture() {}
  };
  const headerListeners = new Map();
  const classes = new Set();
  const header = {
    addEventListener(name, fn) { headerListeners.set(name, fn); },
    removeEventListener() {}
  };
  const node = {
    id: "move",
    offsetLeft: 20, offsetTop: 30, offsetWidth: 80, offsetHeight: 40,
    style: {},
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); }
    },
    querySelector: () => header,
    querySelectorAll: () => []
  };
  const selected = new Set();
  let saves = 0;
  const controller = controllerModule.create({
    workspace,
    documentRef: {
      addEventListener(name, fn) { if (!docListeners.has(name)) docListeners.set(name, []); docListeners.get(name).push(fn); },
      removeEventListener() {}
    },
    getNodes: () => [node], getEdges: () => [], setEdges() {},
    selectedNodes: selected, renderNodeSelection() {},
    getPort: () => null,
    workspacePointFromClient: (x, y) => ({ x, y }),
    getWorkspaceZoom: () => 1, getWireState: () => null, setWireState() {},
    draw() {}, save() { saves++; }
  });
  controller.registerNode(node);
  headerListeners.get("pointerdown")({
    button: 0, pointerId: 8, clientX: 10, clientY: 10,
    target: { closest: () => null },
    preventDefault() {}
  });
  docListeners.get("pointermove")[0]({ pointerId: 8, clientX: 30, clientY: 20 });
  assert.equal(node.style.left, "40px");
  assert.equal(node.style.top, "40px");
  assert.equal(classes.has("is-dragging"), true);
  docListeners.get("pointerup").forEach(handler => handler({ pointerId: 8 }));
  assert.equal(classes.has("is-dragging"), false);
  assert.equal(saves, 1);
  controller.destroy();
});


test("delegates committed movement, connection, and parameter edits to model callbacks", () => {
  const docListeners = new Map();
  const workspace = {
    clientWidth: 500, clientHeight: 400,
    addEventListener() {}, removeEventListener() {}, setPointerCapture() {},
    getBoundingClientRect: () => ({ left: 0, top: 0 })
  };
  const headerListeners = new Map(), outputListeners = new Map(), inputListeners = new Map(), fieldListeners = new Map();
  const makePort = listeners => ({
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener() {}
  });
  const field = {
    addEventListener(name, fn) { fieldListeners.set(name, fn); },
    removeEventListener() {}
  };
  const makeNode = (id, portSet, left) => ({
    id, offsetLeft: left, offsetTop: 20, offsetWidth: 80, offsetHeight: 40,
    style: {}, classList: { add() {}, remove() {} },
    querySelector(selector) {
      if (selector === ".program-node-header") {
        return { addEventListener(name, fn) { headerListeners.set(id + ":" + name, fn); }, removeEventListener() {} };
      }
      return null;
    },
    querySelectorAll: () => id === "move" ? [field] : [],
    ports: portSet
  });
  const source = makeNode("start", { output: makePort(outputListeners) }, 20);
  const target = makeNode("move", { input: makePort(inputListeners) }, 160);
  let wire = null;
  const calls = [];
  const controller = controllerModule.create({
    workspace,
    documentRef: {
      addEventListener(name, fn) { if (!docListeners.has(name)) docListeners.set(name, []); docListeners.get(name).push(fn); },
      removeEventListener() {},
      elementFromPoint: () => ({ closest: () => ({ closest: () => target }) })
    },
    getNodes: () => [source, target], getEdges: () => [], setEdges() {},
    selectedNodes: new Set(), renderNodeSelection() {},
    getPort: (node, type) => node.ports[type],
    workspacePointFromClient: (x, y) => ({ x, y }),
    getWorkspaceZoom: () => 1, getWireState: () => wire, setWireState: value => { wire = value; },
    draw() {}, save() {},
    onDisconnectOutput: id => calls.push(["disconnect", id]),
    onConnectNodes: (from, to) => calls.push(["connect", from, to]),
    onNodesMoved: positions => calls.push(["move", positions]),
    onParamsChanged: node => calls.push(["params", node.id])
  });
  controller.registerNode(source);
  controller.registerNode(target);
  outputListeners.get("pointerdown")({
    button: 0, pointerId: 9, clientX: 30, clientY: 30,
    preventDefault() {}, stopPropagation() {}
  });
  docListeners.get("pointerup").forEach(fn => fn({ pointerId: 9, clientX: 180, clientY: 30 }));
  assert.deepEqual(calls.slice(0, 2), [["disconnect", "start"], ["connect", "start", "move"]]);
  fieldListeners.get("input")();
  assert.deepEqual(calls[2], ["params", "move"]);
  controller.destroy();
});
