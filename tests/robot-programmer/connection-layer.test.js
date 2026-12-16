"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const layerModule = require("../../app/static/robot-programmer/ui/connection-layer.js");

function pathElement() {
  const attributes = {};
  return {
    attributes,
    parentNode: { insertBefore() {} },
    setAttribute(name, value) { attributes[name] = String(value); },
    getAttribute(name) { return attributes[name] || ""; },
    remove() {}
  };
}

test("draws model edges into the SVG connection path and hit path", () => {
  const previous = global.window;
  global.window = {
    RobotProgrammerCore: {
      ConnectionGeometry: {
        buildPath: (a, b) => "M " + a.x + " " + a.y + " L " + b.x + " " + b.y
      }
    }
  };
  try {
    const sourcePort = { getBoundingClientRect: () => ({ left: 20, top: 20, width: 8, height: 8 }) };
    const targetPort = { getBoundingClientRect: () => ({ left: 180, top: 20, width: 8, height: 8 }) };
    const source = {
      id: "start",
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 80, height: 40 })
    };
    const target = {
      id: "move",
      getBoundingClientRect: () => ({ left: 160, top: 0, width: 80, height: 40 })
    };
    const visible = pathElement();
    const preview = pathElement();
    const hit = pathElement();
    const paths = [visible];
    const layer = layerModule.create({
      workspace: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      visiblePath: visible,
      previewPath: preview,
      hitPath: hit,
      edgePaths: paths,
      svgNS: "svg",
      getNodes: () => [source, target],
      getEdges: () => [{ from: "start", to: "move" }],
      getWireState: () => null,
      getWorkspaceZoom: () => 1,
      getPort: (node, type) => node === source
        ? (type === "output" ? sourcePort : null)
        : (type === "input" ? targetPort : null),
      renderMinimap() {},
      documentRef: { createElementNS: () => pathElement() }
    });
    layer.draw();
    assert.match(visible.getAttribute("d"), /^M 24 24 L 184 24$/);
    assert.equal(hit.getAttribute("d"), visible.getAttribute("d"));
    assert.equal(preview.getAttribute("d"), "");
  } finally {
    if (previous === undefined) delete global.window;
    else global.window = previous;
  }
});
