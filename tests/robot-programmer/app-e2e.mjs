import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";

const staticRoot = path.resolve(process.cwd(), "app/static");
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary"
};

const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  const relative = pathname.startsWith("/static/")
    ? pathname.slice("/static/".length)
    : pathname.replace(/^\//, "");
  const file = path.resolve(staticRoot, relative || "index.html");
  if (file !== staticRoot && !file.startsWith(staticRoot + path.sep)) {
    response.writeHead(403).end("Forbidden");
    return;
  }
  fs.readFile(file, (error, bytes) => {
    if (error) {
      response.writeHead(404).end("Not found");
      return;
    }
    response.writeHead(200, { "content-type": mime[path.extname(file)] || "application/octet-stream" });
    response.end(bytes);
  });
});

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const origin = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch({ headless: true });

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("requestfailed", request => failedRequests.push({
    url: request.url(), error: request.failure()?.errorText
  }));

  // The E2E suite exercises the real application markup and programmer modules.
  // Unrelated application subsystems and the Three.js scene are intentionally stubbed.
  for (const pattern of [
    "**/static/app.js*",
    "**/static/knowledge-grid/**",
    "**/static/knowledge-grid.js*",
    "**/static/spider*",
    "**/static/island.js*"
  ]) {
    await page.route(pattern, route => route.abort());
  }

  await page.addInitScript(() => {
    const seedKey = "__robot-programmer-e2e-seeded";
    if (!localStorage.getItem(seedKey)) {
      const legacy = {
        version: 5,
        nodes: [
          { id: "program-node-start", x: 20, y: 210, parameters: {} },
          { id: "program-node-move", x: 260, y: 210, parameters: { "program-node-move-count": "2" } }
        ],
        connections: [{ from: "program-node-start", to: "program-node-move" }]
      };
      localStorage.setItem("knowcraft:robot-programmer:program:default", "{broken-json");
      localStorage.setItem("devroadmap.robot-programmer.v1", JSON.stringify(legacy));
      localStorage.setItem(seedKey, "1");
    }

    window.__robotCalls = [];
    window.__robotStopCalls = 0;
    let activeMode = null;
    window.__robotActiveMode = null;
    const emit = detail => window.dispatchEvent(new CustomEvent(
      "devroadmap:program-loop-state", { detail }
    ));
    window.DevRoadmapRobot = {
      runProgram(commands) {
        activeMode = "once";
        window.__robotActiveMode = activeMode;
        window.__robotCalls.push({ mode: "once", commands });
        emit({ mode: "once", running: true });
        return true;
      },
      startProgramLoop(commands) {
        activeMode = "loop";
        window.__robotActiveMode = activeMode;
        window.__robotCalls.push({ mode: "loop", commands });
        emit({ mode: "loop", running: true });
        return true;
      },
      stopProgramLoop() {
        window.__robotStopCalls++;
        const mode = activeMode || "loop";
        activeMode = null;
        window.__robotActiveMode = null;
        emit({ mode, running: false, reason: "stopped" });
        return true;
      },
      runSteps() { return true; },
      stepForward() { return true; }
    };
    window.__completeRobotProgram = () => {
      const mode = activeMode || "once";
      activeMode = null;
      window.__robotActiveMode = null;
      emit({ mode, running: false, reason: "completed" });
    };
    window.DevRoadmapIsland = {
      setProgrammerHost(element) { window.__programmerHost = element || null; }
    };
  });

  await page.goto(origin + "/index.html", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  const startup = await page.evaluate(() => ({
    readyState: document.readyState,
    core: Object.keys(window.RobotProgrammerCore || {}),
    hasUI: Boolean(window.RobotProgrammerUI),
    hasRuntime: Boolean(window.RobotProgrammerWorldRuntime),
    programmerScripts: [...document.scripts].map(script => script.src).filter(src =>
      src.includes("robot-programmer")
    )
  }));
  if (!startup.hasUI || !startup.hasRuntime) {
    throw new Error("Programmer bootstrap failed: " + JSON.stringify({
      startup, pageErrors, consoleErrors, failedRequests
    }));
  }
  await page.evaluate(() => {
    document.getElementById("programmer-view").classList.remove("hidden");
  });

  const restored = await page.evaluate(() => {
    const program = window.RobotProgrammerCore.programmerController.getProgram();
    return {
      types: program.nodes.map(node => node.type),
      edges: program.edges.map(edge => [edge.from, edge.to]),
      saved: Boolean(localStorage.getItem("knowcraft:robot-programmer:program:default"))
    };
  });
  assert.deepEqual(restored.types, ["start", "move"]);
  assert.deepEqual(restored.edges, [["program-node-start", "program-node-move"]]);
  assert.equal(restored.saved, true);

  await page.locator("#programmer-play").click();
  await page.waitForFunction(() =>
    window.__robotCalls.some(call => call.mode === "loop")
  );
  assert.match(await page.locator("#programmer-play").textContent(), /Стоп/);
  await page.evaluate(() => {
    window.__playClickCount = 0;
    window.__playButtonRef = document.getElementById("programmer-play");
    window.__playEvents = [];
    window.__playButtonRef.addEventListener("click", () => {
      window.__playClickCount++;
    });
    for (const type of ["pointerdown", "pointerup", "click"]) {
      document.addEventListener(type, event => {
        window.__playEvents.push({ type, target: event.target?.id || event.target?.tagName });
      }, true);
    }
  });
  await page.locator("#programmer-play").click();
  await page.waitForTimeout(250);
  const stoppedUI = await page.evaluate(() => ({
    text: document.getElementById("programmer-play").textContent,
    status: document.getElementById("programmer-run-status").textContent,
    state: window.RobotProgrammerWorldRuntime.execution.getState("current-island"),
    activeMode: window.__robotActiveMode,
    stopCalls: window.__robotStopCalls,
    playClicks: window.__playClickCount,
    sameButton: window.__playButtonRef === document.getElementById("programmer-play"),
    playEvents: window.__playEvents,
    button: (() => {
      const button = document.getElementById("programmer-play");
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return {
        disabled: button.disabled,
        connected: button.isConnected,
        pointerEvents: getComputedStyle(button).pointerEvents,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        hit: hit ? { tag: hit.tagName, id: hit.id, className: hit.className } : null
      };
    })(),
    calls: window.__robotCalls
  }));
  assert.equal(stoppedUI.state.running, false, JSON.stringify(stoppedUI));
  assert.equal(stoppedUI.activeMode, null, JSON.stringify(stoppedUI));
  assert.match(stoppedUI.text, /Плей/, JSON.stringify(stoppedUI));

  await page.locator("#programmer-run-once").click();
  await page.waitForFunction(() =>
    window.__robotCalls.filter(call => call.mode === "once").length === 1
  );
  assert.equal(await page.evaluate(() =>
    window.RobotProgrammerWorldRuntime.execution.getState("current-island").running
  ), true);
  const stopsBeforeOneShot = await page.evaluate(() => window.__robotStopCalls);
  await page.locator("#programmer-play").click();
  await page.waitForFunction(() =>
    !window.RobotProgrammerWorldRuntime.execution.getState("current-island").running
  );
  assert.equal(await page.evaluate(() => window.__robotStopCalls), stopsBeforeOneShot + 1);

  await page.waitForTimeout(350);
  await page.locator("#programmer-run-once").click();
  await page.waitForFunction(() =>
    window.__robotCalls.filter(call => call.mode === "once").length === 2
  );
  assert.equal(await page.evaluate(() =>
    window.RobotProgrammerWorldRuntime.execution.getState("current-island").running
  ), true);
  await page.evaluate(() => window.__completeRobotProgram());
  await page.waitForFunction(() =>
    !window.RobotProgrammerWorldRuntime.execution.getState("current-island").running
  );

  // The application deliberately rate-limits ordinary clicks; wait between import actions.
  await page.waitForTimeout(350);
  const importJson = await page.evaluate(() => {
    const model = window.RobotProgrammerCore.ProgramModel;
    let program = model.createProgram();
    program = model.addNode(program, {
      id: "imported-move",
      type: "move",
      position: { x: 260, y: 210 },
      params: { count: 3 }
    });
    program = model.connectNodes(program, "start", "imported-move");
    return window.RobotProgrammerCore.ProgramSchema.serialize(program);
  });
  await page.locator("#programmer-import-json").click();
  await page.locator("#programmer-import-file").setInputFiles({
    name: "robot-program.json",
    mimeType: "application/json",
    buffer: Buffer.from(importJson)
  });
  await page.waitForFunction(() =>
    window.RobotProgrammerCore.programmerController.getProgram().nodes
      .some(node => node.type === "move" && node.params.count === 3)
  );

  await page.waitForTimeout(350);
  await page.locator("#programmer-import-json").click();
  await page.locator("#programmer-import-file").setInputFiles({
    name: "invalid-program.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"format":"knowcraft-robot-program","schemaVersion":999}')
  });
  await page.waitForFunction(() =>
    document.getElementById("programmer-run-status").textContent.includes("Ошибка JSON")
  );
  assert.equal(await page.evaluate(() =>
    window.RobotProgrammerCore.programmerController.getProgram().nodes
      .find(node => node.type === "move").params.count
  ), 3);

  const worlds = await page.evaluate(async () => {
    const records = window.__mockWorldRecords = new Map();
    window.RobotProgrammerWorldRuntime.registerAdapter("mock-world", config => {
      const listeners = new Set();
      const record = { runs: [], stopped: 0, disconnected: false };
      records.set(config.id, record);
      return {
        id: config.id,
        getInfo: () => ({ id: config.id, type: "mock-world", name: config.id }),
        getCapabilities: () => ["movement.basic", "rotation.basic"],
        async connect() {},
        async disconnect() { record.disconnected = true; },
        async run(plan) {
          record.runs.push({ mode: "once", plan });
          return { accepted: true };
        },
        async startLoop(plan) {
          record.runs.push({ mode: "loop", plan });
          return { accepted: true };
        },
        async stop() {
          record.stopped++;
          listeners.forEach(listener => listener({
            worldId: config.id, mode: "loop", running: false, reason: "stopped"
          }));
          return { stopped: true };
        },
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        }
      };
    });
    await window.RobotProgrammerWorldRuntime.connect("mock-world", { id: "mock-a" });
    await window.RobotProgrammerWorldRuntime.connect("mock-world", { id: "mock-b" });
    return [...document.getElementById("programmer-world-select").options].map(option => option.value);
  });
  assert.ok(worlds.includes("mock-a") && worlds.includes("mock-b"));
  await page.locator("#programmer-world-select").selectOption("mock-b");
  await page.locator("#programmer-play").click();
  await page.waitForFunction(() =>
    window.__mockWorldRecords.get("mock-b").runs.length === 1
  );
  await page.locator("#programmer-play").click();
  const isolated = await page.evaluate(() => ({
    target: window.__mockWorldRecords.get("mock-b").runs[0].plan.targetWorldId,
    otherRuns: window.__mockWorldRecords.get("mock-a").runs.length,
    stoppedB: window.__mockWorldRecords.get("mock-b").stopped
  }));
  assert.equal(isolated.target, "mock-b");
  assert.equal(isolated.otherRuns, 0);
  assert.equal(isolated.stoppedB, 1);

  await page.evaluate(async () => {
    await window.RobotProgrammerWorldRuntime.disconnect("mock-a");
    await window.RobotProgrammerUI.destroy();
  });
  assert.equal(await page.evaluate(() => typeof window.RobotProgrammerUI), "undefined");

  // Re-mount the real page and verify that the canonical imported program survives.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() =>
    Boolean(window.RobotProgrammerUI && window.RobotProgrammerWorldRuntime &&
      window.RobotProgrammerCore?.programmerController)
  );
  await page.evaluate(() => {
    document.getElementById("programmer-view").classList.remove("hidden");
  });
  const remounted = await page.evaluate(() => {
    const program = window.RobotProgrammerCore.programmerController.getProgram();
    return program.nodes.find(node => node.type === "move")?.params.count;
  });
  assert.equal(remounted, 3);
  assert.deepEqual(pageErrors, []);
  console.log("Robot programmer full-page E2E passed");
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
