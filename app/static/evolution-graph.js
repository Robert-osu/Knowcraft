import { createGraphInteractionController } from "./evolution-graph-interactions.js";
import { createGraphCreationController } from "./evolution-graph-creation.js";
import { createGraphLibraryController } from "./evolution-graph-library.js";
import { createGraphPropertiesController } from "./evolution-graph-properties.js";
import { createGraphRenderer } from "./evolution-graph-renderer.js";
import { createLibraryDataController } from "./evolution-graph-library-data.js";
import { createGraphDocumentController } from "./evolution-graph-documents.js";
import { createGraphLayout } from "./evolution-graph-layout.js";
import {
  BRANCHES, ROOT_NODE_IDS, getRootNodeId, isRootNodeId, normalizeGraph, createInitialGraph, createNode, connectNodes,
  removeNode, removeEdge, getNodeLevels, validateGraph, GraphModelError,
} from "./evolution-graph-model.js";

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const viewport = $("graph-viewport");
  const scene = $("graph-scene");
  const nodeLayer = $("graph-nodes");
  const connectorLayer = $("graph-connectors");
  const zoomValue = $("zoom-value");
  const properties = $("properties-content");
  const status = $("save-status");
  const createDialog = $("create-dialog");
  const createForm = $("create-form");
  const libraryDialog = $("library-dialog");
  const libraryCardList = $("library-card-list");
  let activeBranch = "round";

  let graph = createInitialGraph();
  let selectedId = null;
  let graphInteractionController = null;
  let libraryController = null;
  const graphLayout = createGraphLayout({ isRootNodeId, scene, connectorLayer });
  const layout = graphLayout.positions;
  const layoutMeta = graphLayout.meta;

  const makeId = () => `node-${crypto.randomUUID()}`;
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);

  function computeLayout() { graphLayout.compute(graph, activeBranch); }

  const libraryDataController = createLibraryDataController({ getGraph: () => graph });
  const graphDocumentController = createGraphDocumentController({
    getGraph: () => graph,
    setGraph: value => { graph = value; },
    createInitialGraph,
    normalizeGraph,
    setSelectedId: value => { selectedId = value; },
    render,
    loadLibrary,
    getElement: $,
    esc,
  });
  const markChanged = () => graphDocumentController.markChanged();
  const saveGraph = () => graphDocumentController.saveGraph();

  const getLibraryData = () => libraryDataController.getData();
  const getLibraryPairs = () => libraryDataController.getPairs();
  function getLibraryCard(cardId) { return libraryDataController.getCard(cardId); }
  function loadLibrary() { return libraryDataController.load(); }
  function openLibrary(nodeId) { return libraryController.open(nodeId); }

  const graphRenderer = createGraphRenderer({
    getGraph: () => graph,
    getActiveBranch: () => activeBranch,
    getSelectedId: () => selectedId,
    getLibraryCard,
    esc,
    isRootNodeId,
    getLayout: () => layout,
    getLayoutMeta: () => layoutMeta,
    connectorLayer,
  });
  function nodeMarkup(node) { return graphRenderer.nodeMarkup(node); }
  function renderEdges() { graphRenderer.renderEdges(graphInteractionController?.getConnectionPointer() || null); }

  const graphPropertiesController = createGraphPropertiesController({
    properties,
    getGraph: () => graph,
    getSelectedId: () => selectedId,
    setSelectedId: value => { selectedId = value; },
    getLibraryCard,
    getLibraryData,
    getLibraryPairs,
    markChanged,
    removeNode,
    openLibrary,
    render,
    esc,
    getBranches: () => BRANCHES,
  });
  function renderProperties() { graphPropertiesController.render(); }
  function render() {
    const hasSelectedNode = graph.nodes.some(node => node.id === selectedId);
    document.querySelector(".editor-layout").classList.toggle("has-selection", hasSelectedNode);
    computeLayout();
    const renderedPairs = new Set();
    const root = graph.roots?.[activeBranch] || { id: getRootNodeId(activeBranch), title: "Старт" };
    const rootMarkupHtml = `<article class="graph-node root-node" data-node-id="${esc(root.id)}" style="left:${layoutMeta.rootCenter}px">
      <div class="node-main"><span class="node-type">СТАРТ</span><strong>${esc(root.title || "Старт")}</strong><small>Начало дерева развития</small></div>
      <button class="connection-handle" type="button" aria-label="Выход к первому узлу"></button>
    </article>`;
    const nodeMarkupHtml = graph.nodes.filter(node => node.branch === activeBranch).map(node => {
      const pos = layout.get(node.id);
      if (node.pairId) {
        if (renderedPairs.has(node.pairId)) return "";
        renderedPairs.add(node.pairId);
        const members = graph.nodes.filter(item => item.pairId === node.pairId)
          .sort((a, b) => (a.pairSlot ?? 0) - (b.pairSlot ?? 0));
        const selected = members.some(item => item.id === selectedId);
        const title = members.find(item => item.pairTitle)?.pairTitle || "";
        const branchClass = node.branch === "round" ? "round-node" : "square-node";
        return `<div class="positioned-pair" data-pair-id="${esc(node.pairId)}" style="left:${pos.groupX}px;top:${pos.y - 105}px">
          <section class="pair-holder ${branchClass} has-input${selected ? " is-selected" : ""}">
            <div class="pair-holder-heading"><span class="pair-holder-kicker">РАЗВИЛКА</span><input class="pair-title-input" type="text" maxlength="80" placeholder="Название развилки" aria-label="Название развилки" data-pair-title="${esc(node.pairId)}" value="${esc(title)}"></div>
            <div class="pair-holder-slots">${members.map(nodeMarkup).join("")}</div>
          </section>
        </div>`;
      }
      return `<div class="positioned-node" style="left:${pos.x}px;top:${pos.y}px">${nodeMarkup(node)}</div>`;
    }).join("");
    nodeLayer.innerHTML = rootMarkupHtml + nodeMarkupHtml + insertionCellsMarkup();
    renderEdges();
    renderProperties();
    for (const tab of document.querySelectorAll("[data-graph-branch]")) {
      const isActive = tab.dataset.graphBranch === activeBranch;
      tab.classList.toggle("is-active", isActive);
      tab.setAttribute("aria-selected", String(isActive));
    }
    $("canvas-footnote").textContent = `Узлов: ${graph.nodes.length}. Нажмите «Добавить», чтобы создать следующий узел; ПКМ + перетаскивание — перемещение графа.`;
    $("check-graph").disabled = false;
  }

  const graphCreationController = createGraphCreationController({
    getGraph: () => graph,
    getActiveBranch: () => activeBranch,
    getLayout: () => layout,
    getLayoutMeta: () => layoutMeta,
    getRootNodeId,
    getBranches: () => BRANCHES,
    createNode,
    makeId,
    esc,
    createDialog,
    createForm,
    getElement: $,
    setSelectedId: value => { selectedId = value; },
    markChanged,
    render,
    GraphModelError,
  });
  function insertionCellsMarkup() { return graphCreationController.insertionCellsMarkup(); }

  nodeLayer.addEventListener("click", event => graphCreationController.handleInsertionClick(event));
  createForm.addEventListener("click", event => graphCreationController.handleCreateClick(event));

  nodeLayer.addEventListener("input", event => {
    const titleInput = event.target.closest("[data-pair-title]");
    if (!titleInput) return;
    const pairId = titleInput.dataset.pairTitle;
    for (const node of graph.nodes.filter(item => item.pairId === pairId)) node.pairTitle = titleInput.value;
    markChanged();
  });

  nodeLayer.addEventListener("click", event => {
    const libraryAction = event.target.closest("[data-open-library]");
    if (libraryAction) openLibrary(libraryAction.dataset.openLibrary);
  });

  graphInteractionController = createGraphInteractionController({
    viewport,
    scene,
    zoomValue,
    zoomInButton: $("zoom-in"),
    zoomOutButton: $("zoom-out"),
    zoomResetButton: $("zoom-reset"),
    nodeLayer,
    connectorLayer,
    getGraph: () => graph,
    getActiveBranch: () => activeBranch,
    getSelectedId: () => selectedId,
    setSelectedId: value => { selectedId = value; },
    getRootNodeId,
    isRootNodeId,
    connectNodes,
    removeEdge,
    markChanged,
    render,
    renderEdges,
    GraphModelError,
  });

  $("check-graph").addEventListener("click", () => {
    const result = validateGraph(graph);
    const issues = [...result.errors];
    for (const node of graph.nodes) {
      if (getNodeLevels(graph).get(node.id) === null) {
        issues.push({ code: "unreachable", nodeId: node.id });
      }
      if (node.type === "conditional" && !node.condition.trim()) issues.push({ code: "missing_condition", nodeId: node.id });
    }
    const pairs = new Map();
    for (const node of graph.nodes.filter(item => item.pairId)) pairs.set(node.pairId, (pairs.get(node.pairId) || 0) + 1);
    for (const [pairId, count] of pairs) if (count !== 2) issues.push({ code: "incomplete_pair", pairId });
    const cardUsage = new Map();
    for (const node of graph.nodes.filter(item => item.cardId)) {
      const key = `${node.branch}:${node.cardId}`;
      if (cardUsage.has(key)) issues.push({ code: "duplicate_card_in_branch", nodeId: node.id });
      else cardUsage.set(key, node.id);
    }
    if (!issues.length) alert("Проверка завершена: ошибок не обнаружено.");
    else alert("Проверка завершена. Найдено замечаний: " + issues.length + "\n" + issues.map(item => item.code).join("\n"));
  });

  $("fullscreen").addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch (error) { console.error("[Evolution graph] Fullscreen request failed:", error); }
  });
  $("save-graph").addEventListener("click", () => {
    if (!graphDocumentController.hasSavedGraph() && !graphDocumentController.isDirty()) markChanged();
    saveGraph();
  });
  $("my-graphs").addEventListener("click", () => graphDocumentController.openGraphsDialog());
  $("save-as").addEventListener("click", () => graphDocumentController.saveAsCopy());
  $("new-graph").addEventListener("click", () => graphDocumentController.createNewGraph());
  $("close-graphs").addEventListener("click", () => $("graphs-dialog").close());
  $("document-name").addEventListener("input", event => graphDocumentController.setName(event.target.value));
  $("document-name").addEventListener("blur", () => graphDocumentController.normalizeName());
  $("graph-document-list").addEventListener("click", async event => {
    const open = event.target.closest("[data-open-graph]");
    const copy = event.target.closest("[data-copy-graph]");
    const remove = event.target.closest("[data-delete-graph]");
    if (open) await graphDocumentController.openSavedGraph(open.dataset.openGraph);
    if (copy) await graphDocumentController.copyGraph(copy.dataset.copyGraph);
    if (remove) await graphDocumentController.deleteGraph(remove.dataset.deleteGraph);
  });
  window.addEventListener("beforeunload", event => {
    if (!graphDocumentController.isDirty()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      saveGraph();
    }
  });
  libraryController = createGraphLibraryController({
    libraryDialog,
    libraryCardList,
    getElement: $,
    getGraph: () => graph,
    getActiveBranch: () => activeBranch,
    getBranches: () => BRANCHES,
    libraryDataController,
    getLibraryCard,
    getLibraryPairs,
    markChanged,
    render,
    esc,
  });

  document.querySelectorAll("[data-graph-branch]").forEach(tab => tab.addEventListener("click", () => {
    if (activeBranch === tab.dataset.graphBranch) return;
    activeBranch = tab.dataset.graphBranch;
    selectedId = null;
    graphInteractionController.cancelConnection();
    render();
  }));

  graphInteractionController.initialize();
  render();
})();