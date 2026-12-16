import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";

const root = process.cwd();
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  await page.setContent(`
    <div id="viewport" style="position:relative;width:800px;height:600px;overflow:auto;border:1px solid #888">
      <div id="workspace" tabindex="0" style="position:relative;width:1200px;height:900px">
        <div id="start" class="program-node" style="position:absolute;left:20px;top:40px;width:120px;height:70px">
          <div class="program-node-header">Start</div>
          <button class="program-node-port-output" style="position:absolute;right:-6px;top:30px;width:12px;height:12px"></button>
        </div>
        <div id="move" class="program-node" style="position:absolute;left:300px;top:40px;width:120px;height:70px">
          <div class="program-node-header">Move</div>
          <input id="move-count" type="number" value="1">
          <button class="program-node-port-input" style="position:absolute;left:-6px;top:30px;width:12px;height:12px"></button>
        </div>
      </div>
      <div id="minimap" style="position:absolute;right:0;bottom:0;width:180px;height:112px">
        <svg id="minimap-svg" width="180" height="112"></svg>
      </div>
    </div>
    <input id="zoom-slider" type="range">
    <span id="zoom-value"></span>
    <button id="export-json">Export</button>
    <button id="import-json">Import</button>
    <input id="import-file" type="file" accept="application/json">
    <div id="fullscreen-shell" style="display:flex;width:1000px;height:600px">
      <div id="island-pane"></div>
      <div id="splitter" tabindex="0"></div>
      <button id="fullscreen-button">Fullscreen</button>
    </div>
  `);

  await page.addStyleTag({ path: path.join(root, "app/static/robot-programmer.css") });
  for (const script of [
    "core/program-model.js",
    "core/node-registry.js",
    "core/program-schema.js",
    "core/graph-validator.js",
    "core/command-compiler.js",
    "core/world-registry.js",
    "core/world-session-manager.js",
    "core/execution-controller.js",
    "ui/selection-geometry.js",
    "ui/viewport-geometry.js",
    "ui/radial-menu.js",
    "ui/graph-interaction-controller.js",
    "ui/radial-menu-controller.js",
    "ui/viewport-controller.js",
    "ui/fullscreen-controller.js",
    "ui/program-file-controller.js"
  ]) {
    await page.addScriptTag({
      path: path.join(root, "app/static/robot-programmer", script)
    });
  }

  await page.evaluate(() => {
    const workspace = document.getElementById("workspace");
    const viewport = document.getElementById("viewport");
    const start = document.getElementById("start");
    const move = document.getElementById("move");
    const nodes = [start, move];
    let edges = [{ from: "start", to: "old-target" }];
    let wireState = null;
    const calls = [];
    const selectedNodes = new Set();
    const controller = RobotProgrammerCore.GraphInteractionController.create({
      workspace,
      documentRef: document,
      getNodes: () => nodes,
      getEdges: () => edges,
      setEdges: value => { edges = value; },
      selectedNodes,
      renderNodeSelection() {},
      getPort: (node, type) => node.querySelector(".program-node-port-" + type),
      workspacePointFromClient: (x, y) => ({ x, y }),
      getWorkspaceZoom: () => 1,
      getWireState: () => wireState,
      setWireState: value => { wireState = value; },
      draw() {},
      save() {},
      onDisconnectOutput: id => {
        calls.push(["disconnect", id]);
        edges = edges.filter(edge => edge.from !== id);
      },
      onConnectNodes: (from, to) => {
        calls.push(["connect", from, to]);
        edges = [...edges.filter(edge => edge.from !== from), { from, to }];
      },
      onNodesMoved: positions => calls.push(["move", positions]),
      onParamsChanged: node => calls.push(["params", node.id])
    });
    controller.registerNode(start);
    controller.registerNode(move);
    window.__graphTest = { controller, calls, getEdges: () => edges };
  });

  const sourcePort = await page.locator("#start .program-node-port-output").boundingBox();
  const targetPort = await page.locator("#move .program-node-port-input").boundingBox();
  await page.mouse.move(sourcePort.x + sourcePort.width / 2, sourcePort.y + sourcePort.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetPort.x + targetPort.width / 2, targetPort.y + targetPort.height / 2);
  await page.mouse.up();

  const header = await page.locator("#move .program-node-header").boundingBox();
  await page.mouse.move(header.x + header.width / 2, header.y + header.height / 2);
  await page.mouse.down();
  await page.mouse.move(header.x + header.width / 2 + 35, header.y + header.height / 2 + 25);
  await page.mouse.up();
  await page.locator("#move-count").fill("4");

  const graphResult = await page.evaluate(() => ({
    calls: window.__graphTest.calls,
    edges: window.__graphTest.getEdges(),
    left: document.getElementById("move").style.left,
    top: document.getElementById("move").style.top
  }));
  assert.deepEqual(graphResult.edges, [{ from: "start", to: "move" }]);
  assert.ok(graphResult.calls.some(call => call[0] === "disconnect"));
  assert.ok(graphResult.calls.some(call => call[0] === "connect"));
  assert.ok(graphResult.calls.some(call => call[0] === "move"));
  assert.ok(graphResult.calls.some(call => call[0] === "params"));
  assert.ok(Number.parseFloat(graphResult.left) > 300);
  assert.ok(Number.parseFloat(graphResult.top) > 40);

  const radial = await page.evaluate(() => {
    let pointer = { x: 400, y: 300 };
    let selected = null;
    const controller = RobotProgrammerCore.RadialMenuController.create({
      workspace: document.getElementById("workspace"),
      viewport: document.getElementById("viewport"),
      getZoom: () => 1,
      getRegistry: () => RobotProgrammerCore.NodeRegistry,
      getLastPointer: () => pointer,
      onPointer: value => { pointer = value; },
      onSelect: (kind, point) => { selected = { kind, point }; }
    });
    document.dispatchEvent(new KeyboardEvent("keydown", {
      code: "Space", bubbles: true, cancelable: true
    }));
    const menu = document.querySelector(".programmer-pie-menu");
    const rect = menu.getBoundingClientRect();
    controller.updateSelection(rect.left + rect.width / 2, rect.top + 28);
    document.dispatchEvent(new KeyboardEvent("keyup", {
      code: "Space", bubbles: true, cancelable: true
    }));
    const result = { selected, closed: !controller.isOpen() };
    controller.destroy();
    return result;
  });
  assert.equal(radial.closed, true);
  assert.equal(radial.selected?.kind, "move");

  const viewport = await page.evaluate(() => {
    const workspace = document.getElementById("workspace");
    const viewport = document.getElementById("viewport");
    let zoom = 1;
    const controller = RobotProgrammerCore.ViewportController.create({
      workspace,
      viewport,
      minimap: document.getElementById("minimap"),
      minimapSvg: document.getElementById("minimap-svg"),
      zoomSlider: document.getElementById("zoom-slider"),
      zoomValue: document.getElementById("zoom-value"),
      getNodes: () => [...workspace.querySelectorAll(".program-node")],
      getZoom: () => zoom,
      setZoomValue: value => { zoom = value; },
      draw() {},
      renderMinimap() {},
      storage: { getItem: () => null, setItem() {} }
    });
    controller.setZoom(1.25);
    const result = { zoom, style: workspace.style.zoom };
    controller.destroy();
    return result;
  });
  assert.equal(viewport.zoom, 1.25);
  assert.equal(viewport.style, "1.25");

  const fileIO = await page.evaluate(async () => {
    const statuses = [];
    window.__fileState = { imported: null };
    const controller = RobotProgrammerCore.ProgramFileController.create({
      exportButton: document.getElementById("export-json"),
      importButton: document.getElementById("import-json"),
      fileInput: document.getElementById("import-file"),
      serialize: () => '{"format":"robot-program","version":1}',
      importData: data => { window.__fileState.imported = data; return { warnings: [] }; },
      onStatus: message => statuses.push(message)
    });
    window.__fileController = controller;
    return { ready: true, statuses };
  });
  assert.equal(fileIO.ready, true);
  await page.locator("#import-json").click();
  await page.locator("#import-file").setInputFiles({
    name: "robot-program.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"version":1,"nodes":[]}'),
  });
  await page.waitForFunction(() => window.__fileState.imported !== null && document.getElementById("import-file").value === "");
  const importedData = await page.evaluate(() => ({
    value: document.getElementById("import-file").value,
    payload: window.__fileState.imported
  }));
  assert.equal(importedData.value, "");
  assert.equal(importedData.payload.version, 1);
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#export-json").click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), "robot-program.json");

  const fullscreen = await page.evaluate(() => {
    let host = null;
    let layouts = 0;
    const controller = RobotProgrammerCore.FullscreenController.create({
      button: document.getElementById("fullscreen-button"),
      shell: document.getElementById("fullscreen-shell"),
      islandPane: document.getElementById("island-pane"),
      splitter: document.getElementById("splitter"),
      storage: { getItem: () => null, setItem() {} },
      setHost: value => { host = value; },
      onLayout: () => { layouts++; }
    });
    window.__fullscreenController = controller;
    return { hostInitiallyNull: host === null, layouts };
  });
  assert.equal(fullscreen.hostInitiallyNull, true);
  await page.locator("#fullscreen-button").click();
  await page.waitForFunction(() =>
    document.fullscreenElement === document.getElementById("fullscreen-shell")
  );
  await page.locator("#fullscreen-button").click();
  await page.waitForFunction(() => document.fullscreenElement === null);
  await page.evaluate(() => window.__fullscreenController.destroy());
  await page.evaluate(() => window.__fileController.destroy());

  const multiWorld = await page.evaluate(async () => {
    const registry = RobotProgrammerCore.WorldRegistry.createRegistry();
    const records = new Map();
    registry.register("mock-world", config => {
      const record = { runs: [], loop: false, stopped: false };
      records.set(config.id, record);
      return {
        id: config.id,
        getInfo: () => ({ id: config.id, type: "mock-world", name: config.id }),
        getCapabilities: () => ["movement.basic", "rotation.basic"],
        connect: async () => {},
        disconnect: async () => {},
        run: async plan => { record.runs.push(plan); return { accepted: true }; },
        startLoop: async plan => { record.runs.push(plan); record.loop = true; return { accepted: true }; },
        stop: async () => { record.loop = false; record.stopped = true; },
        subscribe: () => () => {}
      };
    });
    const sessions = RobotProgrammerCore.WorldSessionManager.createSessionManager({ registry });
    await sessions.connect("mock-world", { id: "world-a" });
    await sessions.connect("mock-world", { id: "world-b" });
    let program = RobotProgrammerCore.ProgramModel.createProgram();
    program = RobotProgrammerCore.ProgramModel.addNode(program, {
      id: "move-1", type: "move", position: { x: 200, y: 40 }, params: { count: 2 }
    });
    program = RobotProgrammerCore.ProgramModel.connectNodes(program, "start", "move-1");
    const execution = RobotProgrammerCore.ExecutionController.createExecutionController(sessions);
    const once = await execution.runOnce(program, "world-a");
    await execution.startLoop(program, "world-a");
    const loop = await execution.startLoop(program, "world-b");
    await execution.stop("world-a");
    const secondStillRunning = execution.getState("world-b").running;
    await execution.stop("world-b");
    return {
      onceAccepted: once.accepted,
      loopAccepted: loop.accepted,
      targetA: records.get("world-a").runs[0]?.targetWorldId,
      targetB: records.get("world-b").runs[0]?.targetWorldId,
      secondStillRunning,
      stoppedA: records.get("world-a").stopped,
      stoppedB: records.get("world-b").stopped
    };
  });
  assert.equal(multiWorld.onceAccepted, true);
  assert.equal(multiWorld.loopAccepted, true);
  assert.equal(multiWorld.targetA, "world-a");
  assert.equal(multiWorld.targetB, "world-b");
  assert.equal(multiWorld.secondStillRunning, true);
  assert.equal(multiWorld.stoppedA, true);
  assert.equal(multiWorld.stoppedB, true);

  await page.evaluate(() => window.__graphTest.controller.destroy());
  console.log("Robot programmer browser smoke tests passed");
} finally {
  await browser.close();
}
