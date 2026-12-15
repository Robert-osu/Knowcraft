// KNOWLEDGE GRID — module boundaries (staged modularization)
// 01 bootstrap: DOM/canvas setup and dependency wiring
// 02 graph-model: graph entities, adjacency, spatial index, generation and mutation
// 03 persistence: graph snapshots and spider checkpoints (to be separated physically)
// 04 spider-runtime: agent lifecycle, route selection, movement and growth
// 05 renderer: static mesh, dynamic mesh and spider drawing
// 06 scheduler: animation frame coordination
// 07 viewport-controller: resize, theme, visibility and page lifecycle
(() => {
  const canvas = document.getElementById("knowledge-grid-background");
  if (!canvas) return;
  const baseCtx = canvas.getContext("2d", { alpha: true });
  if (!baseCtx) return;
  // Keep the cached mesh untouched. A background-colored mask sits between
  // the static mesh and the transparent dynamic overlay to cover old thread
  // positions while the cursor-displaced versions are drawn above it.
  const maskCanvas = document.createElement("canvas");
  maskCanvas.id = "knowledge-grid-mask";
  maskCanvas.setAttribute("aria-hidden", "true");
  canvas.insertAdjacentElement("afterend", maskCanvas);
  const maskCtx = maskCanvas.getContext("2d", { alpha: true });
  if (!maskCtx) return;
  const overlayCanvas = document.createElement("canvas");
  overlayCanvas.id = "knowledge-grid-dynamic";
  overlayCanvas.setAttribute("aria-hidden", "true");
  maskCanvas.insertAdjacentElement("afterend", overlayCanvas);
  const ctx = overlayCanvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  // [MODULE 01: RUNTIME / CANVAS ADAPTER]
  // Owns browser primitives only; domain logic must not be added here.
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pointer = { x: -10000, y: -10000, active: false };
  let width = 0, height = 0, dpr = 1, frame = 0, lastFrame = 0;
    // Keep transient elements separately so animation never scans the full graph.
  const dynamicNodes = new Set();
  const dynamicLinks = new Set();
  // [MODULE 02: GRAPH MODEL]
  // Identity and spatial indexes are delegated to graph-model.js.
  const graphModelFactory = window.KnowcraftGridGraphModel;
  if (!graphModelFactory) return;
  const graphModel = graphModelFactory.create(175);
  const nodes = graphModel.nodes;
  const links = graphModel.links;
  const crowdedNodeCandidates = new Set();
  let positionX = new Float32Array(0), positionY = new Float32Array(0);
  let palette = null;
  const staticCanvas = document.createElement("canvas");
  const staticCtx = staticCanvas.getContext("2d", { alpha: true });
  let staticCacheDirty = true;
  let allowInitialSpiderPlacement = false;
  let graphPersistenceReady = false;
  let graphInitialized = false;
  let graphRestoredFromStorage = false;

  // [MODULE 02B: GRAPH MODEL — topology generation]
  // Graph construction and deterministic geometry are delegated to graph-model.js.
  function addLink(a, b, type = "thread", alpha = 1) {
    return graphModel.addLink(a, b, type, alpha, {
      dynamicLinks,
      refreshCrowdedCandidate
    });
  }

  function buildGraph() {
    const built = graphModel.buildGraph({ width, height, refreshCrowdedCandidate });
    positionX = Float32Array.from(nodes, node => node.x);
    positionY = Float32Array.from(nodes, node => node.y);
    staticCacheDirty = true;
    saveGraph();
  }

  // [MODULE 03: PERSISTENCE]
  // Sole owner of serialized graph/checkpoint formats and storage I/O.
  // [MODULE 03: PERSISTENCE]
  // All storage I/O is delegated to the isolated persistence adapter.
  const persistence = window.KnowcraftGridPersistence;
  if (!persistence) return;
  let graphSaveTimer = 0;
  let graphDirty = false;

  function writeGraphSnapshot() {
    if (!graphPersistenceReady || !width || !height || !nodes.length) return false;
    try {
      if (!persistence.writeGraph({
        nodes, links, width, height, nextNodeId: graphModel.nextNodeId
      })) return false;
      graphDirty = false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function saveGraph() {
    if (!graphPersistenceReady) return;
    graphDirty = true;
    if (graphSaveTimer) return;
    graphSaveTimer = window.setTimeout(() => {
      graphSaveTimer = 0;
      if (graphDirty) writeGraphSnapshot();
    }, 3000);
  }

  function flushGraphSave() {
    if (graphSaveTimer) {
      clearTimeout(graphSaveTimer);
      graphSaveTimer = 0;
    }
    return !graphDirty || writeGraphSnapshot();
  }

  function restoreGraph() {
    const snapshot = persistence.readGraphSnapshot();
    if (!snapshot) return false;
    const restoredGraph = graphModel.hydrate(snapshot, width, height, refreshCrowdedCandidate);
    if (!restoredGraph) return false;
    positionX = Float32Array.from(nodes, node => node.x);
    positionY = Float32Array.from(nodes, node => node.y);
    staticCacheDirty = true;
    graphPersistenceReady = true;
    graphRestoredFromStorage = true;
    // Restoring is read-only. Do not schedule a graph rewrite just because
    // the page was opened or the viewport changed.
    return true;
  }

  // [MODULE 04: SPIDER RUNTIME]
  // The runtime owns agent state, route planning, movement and checkpoints.
  const spiderRuntimeFactory = window.KnowcraftGridSpiderRuntime;
  if (!spiderRuntimeFactory) return;
  const spiderRuntime = spiderRuntimeFactory.create({
    graphModel,
    persistence,
    getPointer: () => pointer,
    reducedMotion,
    getGraphRestored: () => graphRestoredFromStorage,
    getGraphReady: () => graphPersistenceReady,
    flushGraphSave,
    getViewport: () => ({ width, height }),
    dynamicNodes,
    dynamicLinks,
    crowdedNodeCandidates,
    refreshCrowdedCandidate,
    saveGraph,
    onGraphMutation: () => {
      positionX = Float32Array.from(nodes, node => node.x);
      positionY = Float32Array.from(nodes, node => node.y);
    },
    onGraphVisualChange: () => { staticCacheDirty = true; },
    getNow: () => performance.now()
  });
  // [MODULE 05: RENDERER]
  const rendererFactory = window.KnowcraftGridRenderer;
  if (!rendererFactory) return;
  const renderer = rendererFactory.create({
    canvas, baseCtx, maskCtx, ctx, staticCanvas, staticCtx,
    graphModel, spiderRuntime, dynamicNodes, dynamicLinks, reducedMotion,
    getViewport: () => ({ width, height }),
    getDpr: () => dpr,
    getPositionX: () => positionX,
    getPositionY: () => positionY,
    getPalette: () => palette,
    getPointer: () => pointer,
    isStaticCacheDirty: () => staticCacheDirty,
    clearStaticCacheDirty: () => { staticCacheDirty = false; }
  });
  function draw(now) { renderer.draw(now); }

  // [MODULE 06: SCHEDULER / SIMULATION LOOP]
  // Advances runtime state, then asks the renderer to present it.
  function animate(now) {
    frame = 0;
    if (document.hidden || reducedMotion.matches) return;
    const neural = document.documentElement.dataset.theme === "neural";
    // The neon canvas is decorative; 30 FPS is enough for its motion and halves
    // the amount of per-frame graph work compared with a 60 FPS loop.
    if (lastFrame && now - lastFrame < 1000 / 30) {
      frame = requestAnimationFrame(animate);
      return;
    }
    const dt = Math.min(40, now - (lastFrame || now));
    lastFrame = now;

    // Spider Runtime owns each agent's independent movement state.
    spiderRuntime.advance(dt, now);

    const completedRetractions = [];
    for (const node of dynamicNodes) {
      if (!node.retracting) continue;
      const retractProgress = Math.min(1, node.retractProgress + dt / 1050);
      graphModel.updateNode(node, {
        retractProgress,
        weight: Math.max(.01, node.retractStartedWeight * (1 - retractProgress)),
        alpha: 1 - retractProgress
      });
      if (retractProgress >= 1) completedRetractions.push(node);
    }
    if (completedRetractions.length) {
      for (const node of completedRetractions) {
        spiderRuntime.completeRetraction(node);
        crowdedNodeCandidates.delete(node);
      }
      graphModel.removeNodes(completedRetractions, {
        dynamicNodes, dynamicLinks, refreshCrowdedCandidate
      });
      positionX = Float32Array.from(nodes, node => node.x);
      positionY = Float32Array.from(nodes, node => node.y);
      staticCacheDirty = true;
      saveGraph();
    }

    // Fade newly woven threads in and removed threads out without rebuilding the canvas graph.
    for (const link of dynamicLinks) {
      if (link.retractFrom) continue;
      const alpha = link.alpha + ((link.targetAlpha ?? 1) - link.alpha) * .055;
      if (!link.fading && alpha > .985) {
        graphModel.updateLink(link, { alpha: 1, dynamic: false });
        dynamicLinks.delete(link);
        staticCacheDirty = true;
      } else {
        graphModel.updateLink(link, { alpha });
      }
    }
    for (const node of dynamicNodes) {
      if (node.waitingForSpider || node.retracting) continue;
      const alpha = node.alpha + (1 - node.alpha) * .045;
      if (alpha > .985) {
        graphModel.updateNode(node, { alpha: 1, dynamic: false });
        dynamicNodes.delete(node);
        staticCacheDirty = true;
      } else {
        graphModel.updateNode(node, { alpha });
      }
    }
    const expiredLinks = Array.from(dynamicLinks).filter(link => link.fading && link.alpha < .035);
    if (expiredLinks.length) {
      const expired = new Set(expiredLinks);
      graphModel.removeLinks(expiredLinks, { dynamicLinks });
      staticCacheDirty = true;
      saveGraph();
    }
    draw(now);
    frame = requestAnimationFrame(animate);
  }

  function scheduleDraw() {
    if (frame) return;
    if (!reducedMotion.matches && !document.hidden) {
      lastFrame = 0;
      frame = requestAnimationFrame(animate);
    } else {
      frame = requestAnimationFrame(() => { frame = 0; draw(); });
    }
  }

  // [MODULE 07A: VIEWPORT CONTROLLER — canvas sizing and theme]
  // Browser lifecycle adapter; never decides graph or spider identity.
  function refreshCanvasTheme() {
    const neural = document.documentElement.dataset.theme === "neural";
    const styles = getComputedStyle(document.documentElement);
    staticCacheDirty = true;
    palette = {
      background: styles.getPropertyValue("--bg").trim() || "#f5f6f8",
      line: styles.getPropertyValue("--grid-line").trim(),
      dot: styles.getPropertyValue("--grid-dot").trim(),
      violet: styles.getPropertyValue("--grid-dot-violet").trim(),
      gold: styles.getPropertyValue("--grid-dot-gold").trim()
    };
    const nextDpr = Math.min(window.devicePixelRatio || 1, neural ? 1 : 1.5);
    if (nextDpr !== dpr) {
      dpr = nextDpr;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      maskCanvas.width = canvas.width;
      maskCanvas.height = canvas.height;
      overlayCanvas.width = canvas.width;
      overlayCanvas.height = canvas.height;
      renderer.resetMask();
      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      maskCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  // [MODULE 07B: BOOTSTRAP + VIEWPORT CONTROLLER]
  // One-time initialization is currently here; move to BootstrapController
  // when modules are extracted. Later resize events only scale the live model.
  function resize() {
    const nextWidth = Math.max(1, window.innerWidth);
    const nextHeight = Math.max(1, window.innerHeight);
    const previousWidth = width;
    const previousHeight = height;
    const dimensionsChanged = nextWidth !== width || nextHeight !== height;
    width = nextWidth;
    height = nextHeight;
    refreshCanvasTheme();

    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    const backingStoreChanged = canvas.width !== pixelWidth || canvas.height !== pixelHeight ||
      maskCanvas.width !== pixelWidth || maskCanvas.height !== pixelHeight ||
      overlayCanvas.width !== pixelWidth || overlayCanvas.height !== pixelHeight;
    if (backingStoreChanged) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      maskCanvas.width = pixelWidth;
      maskCanvas.height = pixelHeight;
      overlayCanvas.width = pixelWidth;
      overlayCanvas.height = pixelHeight;
      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      maskCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderer.resetMask();
      staticCacheDirty = true;
    }

    // Initialize the graph exactly once. Later resizes scale the live graph
    // and spider positions; they never reload the snapshot or restart agents.
    if (!graphInitialized) {
      const restored = restoreGraph();
      if (!restored) {
        // If neither the primary nor backup graph snapshot can be restored,
        // the saved graph is unusable. Build a fresh, internally consistent
        // graph and allow it to be persisted with its initial spider positions.
        buildGraph();
        graphPersistenceReady = true;
        // buildGraph() runs before persistence is enabled, so its saveGraph()
        // call is intentionally ignored. Commit this graph before storing
        // spider node IDs that refer to it.
        const initialGraphSaved = writeGraphSnapshot();
        allowInitialSpiderPlacement = initialGraphSaved;
      }
      // A checkpoint is complete only when it contains three distinct node
      // IDs that actually exist in the graph we are about to use. A stale,
      // empty, or partial storage entry must not suppress saving fresh starts.
      const savedSpiderNodes = persistence.readSpiderCheckpoints();
      const savedSpiderIds = savedSpiderNodes.map(item => item?.nodeId);
      const hasCompleteSavedSpiderState = savedSpiderIds.length === 3 &&
        savedSpiderIds.every(Number.isInteger) &&
        new Set(savedSpiderIds).size === 3 &&
        savedSpiderIds.every(id => nodes.some(node => node.id === id));
      allowInitialSpiderPlacement = !hasCompleteSavedSpiderState;

      // Spider initialization is a separate phase: run exactly once after
      // either the saved graph has been restored or a new graph has been built.
      spiderRuntime.start();
      // Persist initial positions for a new graph, including recovery from
      // an unusable saved graph. Existing restored snapshots remain read-only.
      if (allowInitialSpiderPlacement && spiderRuntime.agents.length === 3) spiderRuntime.saveCheckpoints();
      graphInitialized = true;
    } else if (dimensionsChanged && previousWidth > 0 && previousHeight > 0) {
      const scaleX = width / previousWidth;
      const scaleY = height / previousHeight;
      graphModel.scaleNodes(scaleX, scaleY);
      positionX = Float32Array.from(nodes, node => node.x);
      positionY = Float32Array.from(nodes, node => node.y);
      graphModel.rebuildSpatialIndex(nodes);
      for (const agent of spiderRuntime.agents) spiderRuntime.updatePosition(agent);
      staticCacheDirty = true;
      // Normalized coordinates are unchanged by a resize; no forced save.
    }
    if (dimensionsChanged || backingStoreChanged || staticCacheDirty) scheduleDraw();
  }

  // [MODULE 07C: EVENT ADAPTERS]
  // Converts browser events into runtime requests; no domain rules here.
  window.addEventListener("pointermove", event => {
    if (event.pointerType === "touch" || reducedMotion.matches) return;
    pointer.x = event.clientX; pointer.y = event.clientY; pointer.active = true;
    scheduleDraw();
  }, { passive: true });
  window.addEventListener("pointerleave", () => {
    pointer.active = false;
    scheduleDraw();
  }, { passive: true });
  function flushAllPersistence() {
    flushGraphSave();
    spiderRuntime.saveCheckpoints();
  }
  window.addEventListener("pagehide", flushAllPersistence);
  window.addEventListener("beforeunload", flushAllPersistence);
  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("knowcraft:theme-change", () => {
    refreshCanvasTheme();
    scheduleDraw();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      flushAllPersistence();
    }
    else scheduleDraw();
  });
  reducedMotion.addEventListener?.("change", () => {
    pointer.active = false;
    if (reducedMotion.matches) { if (frame) cancelAnimationFrame(frame); frame = 0; draw(); }
    else scheduleDraw();
  });
  resize();
})();