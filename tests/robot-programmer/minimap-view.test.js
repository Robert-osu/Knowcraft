"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const minimapModule = require("../../app/static/robot-programmer/ui/minimap-view.js");

function element() {
  const attributes = {};
  return {
    attributes,
    children: [],
    setAttribute(name, value) { attributes[name] = String(value); },
    appendChild(child) { this.children.push(child); },
    insertBefore(child) { this.children.push(child); },
    remove() {}
  };
}

test("renders nodes, edges, start marker, and viewport into reusable SVG elements", () => {
  const previous = global.window;
  global.window = {
    RobotProgrammerCore: {
      ViewportGeometry: {
        minimapViewport: () => ({ x: 10, y: 12, width: 80, height: 50 })
      }
    }
  };
  try {
    const svg = element();
    const start = { id: "start", offsetLeft: 0, offsetTop: 0, offsetWidth: 80, offsetHeight: 40 };
    const move = { id: "move", offsetLeft: 200, offsetTop: 100, offsetWidth: 80, offsetHeight: 40 };
    const view = minimapModule.create({
      svg,
      workspace: { offsetWidth: 900, offsetHeight: 560 },
      viewport: { scrollLeft: 20, scrollTop: 10, clientWidth: 400, clientHeight: 200 },
      getNodes: () => [start, move],
      getEdges: () => [{ from: "start", to: "move" }],
      getStartNode: () => start,
      getZoom: () => 1,
      documentRef: { createElementNS: () => element() }
    });
    view.render();
    assert.equal(svg.children.length, 5);
    assert.equal(svg.children[2].attributes.class, "programmer-minimap-node is-start");
    assert.equal(svg.children[4].attributes.x, "10");
    assert.equal(svg.children[4].attributes.width, "80");
  } finally {
    if (previous === undefined) delete global.window;
    else global.window = previous;
  }
});
