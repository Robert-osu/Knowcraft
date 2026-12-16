"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const factory = require("../../app/static/robot-programmer/adapters/dom-node-factory.js");

test("clones a template and rewrites descendant ids and labels", () => {
  const child = { id: "program-node-move-count" };
  const label = { htmlFor: "program-node-move-count" };
  const source = {
    id: "program-node-move",
    cloneNode() {
      return {
        hidden: true,
        id: this.id,
        style: {},
        querySelectorAll(selector) {
          return selector === "[id]" ? [child] : [label];
        }
      };
    }
  };
  const appended = [];
  const clone = factory.cloneTemplate(source, {
    suffix: "quick-4",
    left: 300,
    top: 180,
    workspace: { appendChild(node) { appended.push(node); } }
  });
  assert.equal(clone.id, "program-node-move-quick-4");
  assert.equal(clone.hidden, false);
  assert.equal(child.id, "program-node-move-quick-4-count");
  assert.equal(label.htmlFor, "program-node-move-quick-4-count");
  assert.deepEqual(clone.style, { left: "300px", top: "180px" });
  assert.equal(appended[0], clone);
});

test("rejects missing template or workspace", () => {
  assert.throws(() => factory.cloneTemplate(null, {}), /template element/);
  assert.throws(() => factory.cloneTemplate({ cloneNode() {} }, {}), /workspace element/);
});
