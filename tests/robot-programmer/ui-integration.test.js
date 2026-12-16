"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const indexHtml = fs.readFileSync(path.join(root, "app/static/index.html"), "utf8");
const programmerJs = fs.readFileSync(path.join(root, "app/static/robot-programmer.js"), "utf8");
const islandJs = fs.readFileSync(path.join(root, "app/static/island.js"), "utf8");

function scriptPosition(src) {
  const position = indexHtml.indexOf(src);
  assert.notEqual(position, -1, "Missing script tag: " + src);
  return position;
}

test("loads core, application, adapters, and UI modules before the legacy editor entrypoint", () => {
  const ordered = [
    "/static/robot-programmer/core/program-model.js",
    "/static/robot-programmer/core/node-registry.js",
    "/static/robot-programmer/core/graph-validator.js",
    "/static/robot-programmer/core/command-compiler.js",
    "/static/robot-programmer/core/program-schema.js",
    "/static/robot-programmer/core/program-storage.js",
    "/static/robot-programmer/application/programmer-controller.js",
    "/static/robot-programmer/core/world-registry.js",
    "/static/robot-programmer/core/world-session-manager.js",
    "/static/robot-programmer/core/execution-controller.js",
    "/static/robot-programmer/adapters/current-island-world-adapter.js",
    "/static/robot-programmer/adapters/current-island-host-adapter.js",
    "/static/robot-programmer/adapters/dom-editor-bridge.js",
    "/static/robot-programmer/adapters/dom-node-factory.js",
    "/static/robot-programmer/adapters/legacy-program-dom-adapter.js",
    "/static/robot-programmer/ui/radial-menu.js",
    "/static/robot-programmer/ui/radial-menu-controller.js",
    "/static/robot-programmer/ui/keyboard-shortcuts.js",
    "/static/robot-programmer/ui/program-file-controller.js",
    "/static/robot-programmer/ui/connection-geometry.js",
    "/static/robot-programmer/ui/connection-layer.js",
    "/static/robot-programmer/ui/selection-geometry.js",
    "/static/robot-programmer/ui/viewport-geometry.js",
    "/static/robot-programmer/ui/viewport-controller.js",
    "/static/robot-programmer/ui/minimap-view.js",
    "/static/robot-programmer/ui/fullscreen-controller.js",
    "/static/robot-programmer/ui/graph-interaction-controller.js",
    "/static/robot-programmer.js"
  ];
  const positions = ordered.map(scriptPosition);
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
  ordered.forEach(src => {
    assert.equal(indexHtml.split(src).length - 1, 1, "Duplicate script tag: " + src);
  });
});

test("ordinary programmer UI does not call world runtime globals directly", () => {
  assert.doesNotMatch(programmerJs, /DevRoadmapRobot|DevRoadmapIsland/);
});

test("test-only nodes are not present in the ordinary programmer UI or restore path", () => {
  assert.doesNotMatch(programmerJs, /program-node-test|configureTestNode/);
});

test("execution and persistence go through the application controller and world runtime", () => {
  assert.match(programmerJs, /programmerController\.getProgram\(\)/);
  assert.match(programmerJs, /executionController\.runOnce/);
  assert.match(programmerJs, /executionController\.startLoop/);
  assert.match(programmerJs, /executionController\.getState\(activeWorldId\)\.running/);
});


test("declares viewport and minimap state before programmer bootstrap uses it", () => {
  const restoreCall = programmerJs.indexOf("  restore();");
  for (const declaration of [
    "let workspaceViewport = null",
    "let minimap = null",
    "let minimapSvg = null",
    "let minimapView = null"
  ]) {
    const position = programmerJs.indexOf(declaration);
    assert.ok(position >= 0 && position < restoreCall, "Missing early declaration: " + declaration);
  }
});

test("declares restore status before restoring saved data", () => {
  const statusDeclaration = programmerJs.indexOf('const status = document.getElementById("programmer-run-status")');
  const restoreCall = programmerJs.indexOf("  restore();");
  assert.ok(statusDeclaration >= 0 && restoreCall > statusDeclaration);
});

test("validates imports before mutation and restores the prior model on failure", () => {
  const importStart = programmerJs.indexOf("importData: data => {");
  const importEnd = programmerJs.indexOf("\n    },", importStart);
  const importBlock = programmerJs.slice(importStart, importEnd);
  assert.ok(importStart >= 0 && importEnd > importStart);
  assert.ok(importBlock.indexOf("ProgramSchema.normalize(data)") <
    importBlock.indexOf("applyCanonicalProgram(normalized.program)"));
  assert.match(importBlock, /previousProgram = programmerController\?\.getProgram\(\)/);
  assert.match(importBlock, /programmerController\.replaceProgram\(previousProgram\)/);
  assert.match(importBlock, /applyCanonicalProgram\(previousProgram\)/);
});

test("island runtime reports one-shot lifecycle and prevents overlapping execution", () => {
  assert.match(islandJs, /programRunningOnce = true/);
  assert.match(islandJs, /notifyProgramLoopState\(false, "completed", "once"\)/);
  assert.match(islandJs, /robot\.programLoop \|\| robot\.programRunningOnce/);
  assert.match(indexHtml, /island\.js\?v=robot-program-state-events-2/);
});

test("play-stop toggle bypasses the global click throttle", () => {
  assert.match(indexHtml, /id="programmer-play"[^>]*data-allow-rapid-click/);
  assert.match(indexHtml, /closest\("\[data-allow-rapid-click\]"\)/);
});

test("keeps one-shot execution active until a matching world completion event", () => {
  const controller = fs.readFileSync(
    path.join(root, "app/static/robot-programmer/core/execution-controller.js"), "utf8"
  );
  assert.match(controller, /event\?\.mode === "once" && event\.running === false/);
  assert.match(controller, /activeRuns\.set\(world\.id, \{ mode: "once", plan, unsubscribe \}\)/);
});

test("initializes minimap state before constructing the minimap and viewport controllers", () => {
  const declaration = programmerJs.indexOf("let minimapView = null");
  const assignment = programmerJs.indexOf("minimapView = window.RobotProgrammerCore.MinimapView.create");
  const viewport = programmerJs.indexOf("ViewportController.create");
  assert.ok(declaration >= 0 && declaration < programmerJs.indexOf("  restore();"));
  assert.ok(declaration < assignment);
  assert.ok(assignment < viewport);
});


test("composes the modular editor, world runtime, and file controllers", () => {
  for (const marker of [
    "GraphInteractionController.create",
    "RadialMenuController.create",
    "KeyboardShortcuts.create",
    "ProgramFileController.create",
    "LegacyProgramDomAdapter.create",
    "ViewportController.create",
    "FullscreenController.create",
    "WorldRegistry.createRegistry",
    "CurrentIslandWorldAdapter.create",
    "createExecutionController(worldSessions)"
  ]) {
    assert.ok(programmerJs.includes(marker), "Missing integration: " + marker);
  }
  assert.doesNotMatch(programmerJs, /function startWire|function finishWire|function finishNodeDrag/);
  assert.doesNotMatch(programmerJs, /legacyLayoutCollapsed/);
});


test("commits editor operations through ProgrammerController instead of rebuilding on every save", () => {
  for (const marker of [
    "programmerController?.addNode",
    "programmerController?.removeNodes",
    "programmerController?.moveNodes",
    "programmerController?.connectNodes",
    "programmerController?.disconnectNodeOutput",
    "programmerController?.updateNodeParams"
  ]) {
    assert.ok(programmerJs.includes(marker), "Missing model operation: " + marker);
  }
  const saveStart = programmerJs.indexOf("function save()");
  const saveEnd = programmerJs.indexOf("function applyProgram", saveStart);
  assert.ok(saveStart >= 0 && saveEnd > saveStart);
  assert.doesNotMatch(programmerJs.slice(saveStart, saveEnd), /buildProgramGraph/);
  assert.match(programmerJs, /const currentProgram = programmerController/);
  assert.match(programmerJs, /invalidDraftNodes\.size/);
});


test("exposes deterministic teardown for all controllers and observers", () => {
  for (const marker of [
    "window.RobotProgrammerUI = Object.freeze({ destroy: destroyProgrammerUI })",
    "graphInteraction.destroy()",
    "radialMenuController.destroy()",
    "keyboardShortcuts.destroy()",
    "programFileController.destroy()",
    "viewportController.destroy()",
    "fullscreenController.destroy()",
    "resizeObserver?.disconnect()",
    "executionController.destroy()",
    "worldSessions.disconnectAll()"
  ]) {
    assert.ok(programmerJs.includes(marker), "Missing teardown: " + marker);
  }
});
