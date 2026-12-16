"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const shortcuts = require("../../app/static/robot-programmer/ui/keyboard-shortcuts.js");

test("routes Delete and physical Ctrl+C/Ctrl+V only when editor is focused", () => {
  let handler;
  const calls = [];
  const controller = shortcuts.create({
    documentRef: {
      addEventListener(name, fn) { handler = fn; },
      removeEventListener() {}
    },
    isFocused: () => true,
    isEditable: () => false,
    hasSelection: () => true,
    onDelete: () => calls.push("delete"),
    onCopy: () => calls.push("copy"),
    onPaste: () => { calls.push("paste"); return true; }
  });
  const event = (values = {}) => ({
    key: "", code: "", ctrlKey: false, metaKey: false, altKey: false,
    repeat: false, isComposing: false, target: {},
    preventDefault() {}, stopPropagation() {}, ...values
  });
  handler(event({ key: "Delete" }));
  handler(event({ code: "KeyC", ctrlKey: true }));
  handler(event({ code: "KeyV", metaKey: true }));
  assert.deepEqual(calls, ["delete", "copy", "paste"]);
  controller.destroy();
});

test("does not hijack shortcuts outside the workspace or editable fields", () => {
  let handler;
  let calls = 0;
  shortcuts.create({
    documentRef: { addEventListener(name, fn) { handler = fn; }, removeEventListener() {} },
    isFocused: () => false,
    isEditable: target => target.editable,
    hasSelection: () => true,
    onDelete: () => calls++,
    onCopy: () => calls++,
    onPaste: () => { calls++; return true; }
  });
  const event = values => ({ key: "", code: "", ctrlKey: true, repeat: false, isComposing: false, target: {}, preventDefault() {}, stopPropagation() {}, ...values });
  handler(event({ key: "Delete" }));
  handler(event({ code: "KeyC" }));
  handler(event({ code: "KeyV", target: { editable: true } }));
  assert.equal(calls, 0);
});
