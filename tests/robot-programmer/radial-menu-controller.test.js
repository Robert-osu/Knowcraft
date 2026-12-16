"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const controllerModule = require("../../app/static/robot-programmer/ui/radial-menu-controller.js");

function fakeElement() {
  const listeners = new Map();
  const children = [];
  const classes = new Set();
  return {
    listeners, children, style: {}, dataset: {},
    classList: { toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } },
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
    setAttribute() {},
    appendChild(child) { children.push(child); },
    querySelectorAll() { return children; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 320 }; },
    contains(target) { return children.includes(target) || target === this; },
    remove() { this.removed = true; }
  };
}

test("opens a registry-driven menu, selects an option, and commits on Space release", () => {
  const docListeners = new Map();
  const workspace = fakeElement(), viewport = fakeElement();
  workspace.offsetWidth = 500; workspace.offsetHeight = 500;
  viewport.scrollLeft = 0; viewport.scrollTop = 0;
  let selected = null;
  const documentRef = {
    createElement: () => fakeElement(),
    addEventListener(name, fn) { if (!docListeners.has(name)) docListeners.set(name, []); docListeners.get(name).push(fn); },
    removeEventListener(name, fn) { docListeners.set(name, (docListeners.get(name) || []).filter(item => item !== fn)); }
  };
  const previous = global.RobotProgrammerCore;
  global.RobotProgrammerCore = {
    RadialMenu: {
      getOptions: () => [{ kind: "move", icon: "↗", label: "Движение", className: "is-move" }],
      getSelectionIndex: () => 0
    }
  };
  try {
    const controller = controllerModule.create({
      workspace, viewport, getZoom: () => 1,
      getRegistry: () => ({}),
      getLastPointer: () => ({ x: 100, y: 100 }),
      onPointerMove: () => {},
      onSelect: (kind, point) => { selected = { kind, point }; },
      documentRef
    });
    const keydown = docListeners.get("keydown")[0];
    const keyup = docListeners.get("keyup")[0];
    keydown({
      code: "Space", target: {}, repeat: false, altKey: false, ctrlKey: false, metaKey: false,
      preventDefault() {}, stopPropagation() {}
    });
    assert.equal(controller.isOpen(), true);
    keyup({ code: "Space", target: {}, preventDefault() {}, stopPropagation() {} });
    assert.deepEqual(selected, { kind: "move", point: { x: 100, y: 100 } });
    assert.equal(controller.isOpen(), false);
    controller.destroy();
  } finally {
    if (previous === undefined) delete global.RobotProgrammerCore;
    else global.RobotProgrammerCore = previous;
  }
});

test("destroys document listeners and closes an open menu", () => {
  const docListeners = new Map();
  const workspace = fakeElement(), viewport = fakeElement();
  const documentRef = {
    createElement: () => fakeElement(),
    addEventListener(name, fn) { if (!docListeners.has(name)) docListeners.set(name, []); docListeners.get(name).push(fn); },
    removeEventListener(name, fn) { docListeners.set(name, (docListeners.get(name) || []).filter(item => item !== fn)); }
  };
  const previous = global.RobotProgrammerCore;
  global.RobotProgrammerCore = { RadialMenu: { getOptions: () => [], getSelectionIndex: () => -1 } };
  try {
    const controller = controllerModule.create({
      workspace, viewport, getZoom: () => 1, getRegistry: () => ({}),
      getLastPointer: () => null, documentRef
    });
    controller.destroy();
    assert.equal([...docListeners.values()].flat().length, 0);
  } finally {
    if (previous === undefined) delete global.RobotProgrammerCore;
    else global.RobotProgrammerCore = previous;
  }
});
