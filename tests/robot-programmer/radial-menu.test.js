"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const radial = require("../../app/static/robot-programmer/ui/radial-menu.js");

test("builds radial menu entries from the node registry", () => {
  const options = radial.getOptions({
    getPaletteEntries: () => [
      { type: "move", icon: "↗", label: "Движение" },
      { type: "turn", icon: "↻", label: "Поворот" }
    ]
  });
  assert.deepEqual(options.map(item => item.kind), ["move", "turn"]);
  assert.equal(options[0].className, "is-move");
});

test("selects the pointer sector relative to the menu center", () => {
  const rect = { left: 0, top: 0, width: 320, height: 320 };
  assert.equal(radial.getSelectionIndex(rect, 160, 30, 4), 0);
  assert.equal(radial.getSelectionIndex(rect, 290, 160, 4), 1);
  assert.equal(radial.getSelectionIndex(rect, 160, 290, 4), 2);
  assert.equal(radial.getSelectionIndex(rect, 30, 160, 4), 3);
});

test("returns no selection in the center or outside the menu", () => {
  const rect = { left: 0, top: 0, width: 320, height: 320 };
  assert.equal(radial.getSelectionIndex(rect, 160, 160, 4), -1);
  assert.equal(radial.getSelectionIndex(rect, 500, 160, 4), -1);
  assert.equal(radial.getSelectionIndex(rect, 160, 160, 0), -1);
});

test("supports a single radial menu item", () => {
  const rect = { left: 0, top: 0, width: 320, height: 320 };
  assert.equal(radial.getSelectionIndex(rect, 160, 160, 1), 0);
});
