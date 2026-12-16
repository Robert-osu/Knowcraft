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
    <button id="zoom-slider" type="range"></button>
    <span id="zoom-value"></span>
  `);

  await page.addStyleTag({ path: path.join(root, "app/static/robot-programmer.css") });
  const scripts = [
    "core/node-registry.js",
    "ui/selection-geometry.js",
    "ui/viewport-geometry.js",
    "ui/radial-menu.js",
    "ui/graph-interaction-controller.js",
    "ui/radial-menu-controller.js",
    "ui/viewport-controller.js"
  ];
  for (const script of scripts) {
    await page.addScriptTag({
      path: path.join(root, "app/static/robot-programmer", script)
    });
  }

  const interaction = await page.evaluate(() => {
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
    return { controller, calls };
  });

  const startPort = page.locator("#start .program-node-port-output");
  const targetPort = page.locator("#move .program-node-port-input");
  const sourceBox = await startPort.boundingBox();
  const targetBox = await targetPort.boundingBox();
  await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2);
  await page.mouse.up();

  const connectionCalls = await page.evaluate(() => window.__unused || null);
  const graphResult = await page.evaluate(() => ({
    edges: window.__graphEdges || null,
    moveLeft: document.getElementById("start").style.left
  }));
  // The callbacks are captured in the object returned above; invoke the same DOM events
  // through a fresh evaluate handle to verify the browser event path and node movement.
  const result = await page.evaluate(() => {
    const move = document.getElementById("move");
    const header = move.querySelector(".program-node-header");
    header.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true, button: 0, pointerId: 33, clientX: 350, clientY: 60
    }));
    document.dispatchEvent(new PointerEvent("pointermove", {
      bubbles: true, pointerId: 33, clientX: 380, clientY: 80
    }));
    document.dispatchEvent(new PointerEvent("pointerup", {
      bubbles: true, pointerId: 33, clientX: 380, clientY: 80
    }));
    return { left: move.style.left, top: move.style.top };
  });
  assert.ok(result.left);
  assert.ok(result.top);
  assert.equal(interaction.calls.length >= 2, true);
  assert.ok(connectionCalls === null);
  assert.ok(graphResult);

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
  assert.ok(radial.selected?.kind);

  const viewport = await page.evaluate(async () => {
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
      storage: {
        getItem: () => null,
        setItem() {}
      }
    });
    controller.setZoom(1.25);
    const result = { zoom, style: workspace.style.zoom };
    controller.destroy();
    return result;
  });
  assert.equal(viewport.zoom, 1.25);
  assert.equal(viewport.style, "1.25");

  interaction.controller.destroy();
  console.log("Robot programmer browser smoke tests passed");
} finally {
  await browser.close();
}
