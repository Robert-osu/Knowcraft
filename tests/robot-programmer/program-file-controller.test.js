"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const moduleApi = require("../../app/static/robot-programmer/ui/program-file-controller.js");

function element() {
  const listeners = new Map();
  return {
    listeners, value: "", clicked: 0,
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
    click() { this.clicked++; }
  };
}

test("exports canonical JSON through a downloadable Blob", () => {
  const exportButton = element(), importButton = element(), fileInput = element();
  const statuses = [], downloads = [];
  const controller = moduleApi.create({
    exportButton, importButton, fileInput,
    serialize: () => '{"format":"knowcraft-robot-program"}',
    importData() {},
    onStatus: value => statuses.push(value),
    BlobClass: class BlobMock { constructor(parts, options) { this.parts = parts; this.options = options; } },
    URLRef: {
      createObjectURL(blob) { downloads.push(blob); return "blob:program"; },
      revokeObjectURL(url) { downloads.push(url); }
    },
    documentRef: { createElement: () => ({ click() { downloads.push("clicked"); } }) }
  });
  exportButton.listeners.get("click")();
  assert.equal(downloads.length, 3);
  assert.equal(statuses[0], "Программа экспортирована в JSON");
  controller.destroy();
  assert.equal(exportButton.listeners.size, 0);
});

test("opens file picker and imports parsed JSON data", () => {
  const exportButton = element(), importButton = element(), fileInput = element();
  const statuses = [], imports = [];
  class Reader {
    readAsText() { this.result = '{"version":5}'; this.onload(); }
  }
  const controller = moduleApi.create({
    exportButton, importButton, fileInput,
    serialize: () => "{}",
    importData: data => { imports.push(data); return { warnings: [] }; },
    onStatus: value => statuses.push(value),
    FileReaderClass: Reader,
    BlobClass: class {},
    URLRef: { createObjectURL: () => "blob:", revokeObjectURL() {} },
    documentRef: { createElement: () => element() }
  });
  importButton.listeners.get("click")();
  assert.equal(fileInput.clicked, 1);
  fileInput.value = "chosen.json";
  fileInput.listeners.get("change")({ target: { files: [{ name: "program.json" }] } });
  assert.deepEqual(imports, [{ version: 5 }]);
  assert.equal(fileInput.value, "");
  assert.equal(statuses[0], "Программа загружена из JSON");
  controller.destroy();
});

test("aborts pending reads and ignores callbacks after destroy", () => {
  const fileInput = element();
  const imports = [];
  let reader;
  class Reader {
    constructor() { reader = this; }
    readAsText() {}
    abort() { this.aborted = true; this.onabort?.(); }
  }
  const controller = moduleApi.create({
    fileInput,
    serialize: () => "{}",
    importData: value => imports.push(value),
    FileReaderClass: Reader,
    documentRef: { createElement: () => element() }
  });
  controller.importFile({ name: "pending.json" });
  controller.destroy();
  assert.equal(reader.aborted, true);
  reader.result = '{"version":5}';
  reader.onload();
  assert.deepEqual(imports, []);
});

test("reports invalid JSON and resets file input", () => {
  const fileInput = element(), statuses = [];
  class Reader {
    readAsText() { this.result = "not-json"; this.onload(); }
  }
  const controller = moduleApi.create({
    fileInput,
    serialize: () => "{}",
    importData() {},
    onStatus: value => statuses.push(value),
    FileReaderClass: Reader,
    documentRef: { createElement: () => element() }
  });
  fileInput.value = "bad.json";
  controller.importFile({ name: "bad.json" });
  assert.equal(fileInput.value, "");
  assert.equal(statuses[0], "Ошибка JSON: программа не изменена");
  controller.destroy();
});
