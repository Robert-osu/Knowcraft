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
  let width = 0, height = 0, dpr = 1;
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
  function refreshCrowdedCandidate(node) {
    if (!node) return;
    const degree = (node.links || []).filter(link => !link.fading).length;
    if (degree >= 8) crowdedNodeCandidates.add(node);
    else crowdedNodeCandidates.delete(node);
  }
  let renderer = null;
  let allowInitialSpiderPlacement = false;
  let graphInitialized = false;

  // [MODULE 03: PERSISTENCE]
  const persistenceAdapter = window.KnowcraftGridPersistence;
  if (!persistenceAdapter) return;
  const graphPersistence = persistenceAdapter.createController({
    graphModel,
    getViewport: () => ({ width, height }),
    refreshCrowdedCandidate
  });

  // [MODULE 04: SPIDER RUNTIME]
  // The runtime owns agent state, route planning, movement and checkpoints.
  const spiderRuntimeFactory = window.KnowcraftGridSpiderRuntime;
  if (!spiderRuntimeFactory) return;
  const spiderRuntime = spiderRuntimeFactory.create({
    graphModel,
    persistence: graphPersistence,
    getPointer: () => pointer,
    reducedMotion,
    getGraphRestored: () => graphPersistence.restoredFromStorage,
    getGraphReady: () => graphPersistence.ready,
    flushGraphSave: () => graphPersistence.flushGraphSave(),
    getViewport: () => ({ width, height }),
    dynamicNodes,
    dynamicLinks,
    crowdedNodeCandidates,
    refreshCrowdedCandidate,
    saveGraph: () => graphPersistence.saveGraph(),
    onGraphMutation: () => renderer?.syncGraph(),
    onGraphVisualChange: () => renderer?.invalidate(),
    getNow: () => performance.now()
  });
  // [MODULE 05: RENDERER]
  const rendererFactory = window.KnowcraftGridRenderer;
  if (!rendererFactory) return;
  renderer = rendererFactory.create({
    document, canvas, baseCtx, maskCtx, ctx,
    graphModel, spiderRuntime, dynamicNodes, dynamicLinks, reducedMotion,
    getViewport: () => ({ width, height }),
    getDpr: () => dpr,
    getPointer: () => pointer
  });
  function draw(now) { renderer.draw(now); }

  // [MODULE 06: SCHEDULER / SIMULATION LOOP]
  // Advances runtime state, then asks the renderer to present it.
  // [MODULE 06: SCHEDULER]
  const schedulerFactory = window.KnowcraftGridScheduler;
  if (!schedulerFactory) return;
  const scheduler = schedulerFactory.create({
    render: draw,
    isHidden: () => document.hidden,
    isReducedMotion: () => reducedMotion.matches,
    requestFrame: callback => requestAnimationFrame(callback),
    cancelFrame: id => cancelAnimationFrame(id),
    spiderRuntime, graphModel, dynamicNodes, dynamicLinks, crowdedNodeCandidates,
    refreshCrowdedCandidate,
    onGraphMutation: () => renderer.syncGraph(),
    markCacheDirty: () => renderer.invalidate(),
    saveGraph: () => graphPersistence.saveGraph()
  });
  // [MODULE 07A: VIEWPORT CONTROLLER — canvas sizing and theme]
  // Browser lifecycle adapter; never decides graph or spider identity.
  // [MODULE 07: VIEWPORT CONTROLLER]
  const viewportFactory = window.KnowcraftGridViewportController;
  if (!viewportFactory) return;
  const viewport = viewportFactory.create({
    window, document, canvas, maskCanvas, overlayCanvas, baseCtx, maskCtx, ctx,
    renderer, scheduler,
    getViewportState: () => ({ width, height, dpr }),
    setViewportState: (nextWidth, nextHeight, nextDpr) => {
      width = nextWidth; height = nextHeight; dpr = nextDpr;
    },
    isGraphInitialized: () => graphInitialized,
    setGraphInitialized: value => { graphInitialized = value; },
    initializeGraph: () => {
    if (!graphInitialized) {
      const restored = graphPersistence.restoreGraph();
      if (restored) {
        renderer.syncGraph();
      } else {
        // Rebuild only when neither the primary nor backup snapshot is usable.
        graphModel.buildGraph({ width, height, refreshCrowdedCandidate });
        renderer.syncGraph();
        allowInitialSpiderPlacement = graphPersistence.saveInitialGraph();
      }
      // Checkpoints are meaningful only for the graph snapshot they belong to.
      const savedSpiderNodes = graphPersistence.restoredFromStorage
        ? graphPersistence.readSpiderCheckpoints() : [];
      const savedSpiderIds = savedSpiderNodes.map(item => item?.nodeId);
      const hasCompleteSavedSpiderState = savedSpiderIds.length === 3 &&
        savedSpiderIds.every(Number.isInteger) &&
        new Set(savedSpiderIds).size === 3 &&
        savedSpiderIds.every(id => graphModel.nodes.some(node => node.id === id));
      allowInitialSpiderPlacement = !hasCompleteSavedSpiderState;

      // Spider initialization is a separate phase: run exactly once after
      // either the saved graph has been restored or a new graph has been built.
      spiderRuntime.start();
      // Persist initial positions for a new graph, including recovery from
      // an unusable saved graph. Existing restored snapshots remain read-only.
      if (allowInitialSpiderPlacement && spiderRuntime.agents.length === 3) spiderRuntime.saveCheckpoints();
      }
    },
    resizeGraph: (scaleX, scaleY) => {
      graphModel.scaleNodes(scaleX, scaleY);
      renderer.syncGraph();
      for (const agent of spiderRuntime.agents) spiderRuntime.updatePosition(agent);
      renderer.invalidate();
    },
    setPalette: value => renderer.setPalette(value),
    markCacheDirty: () => renderer.invalidate(),
    isCacheDirty: () => renderer.isDirty()
  });

  // [MODULE 08: EVENT ADAPTERS]
  const eventAdaptersFactory = window.KnowcraftGridEventAdapters;
  if (!eventAdaptersFactory) return;
  const eventAdapters = eventAdaptersFactory.create({
    window, document, pointer, reducedMotion, scheduler, viewport,
    flushPersistence: () => {
      graphPersistence.flushGraphSave();
      spiderRuntime.saveCheckpoints();
    }
  });
  eventAdapters.attach();
  viewport.resize();

})();