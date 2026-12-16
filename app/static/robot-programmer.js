(() => {
  "use strict";

  const workspace = document.getElementById("programmer-workspace");
  const status = document.getElementById("programmer-run-status");
  let workspaceViewport = null;
  let minimap = null;
  let minimapSvg = null;
  let minimapView = null;
  const visiblePath = document.getElementById("programmer-main-connection");
  const previewPath = document.getElementById("programmer-preview-connection");
  const hitPath = document.getElementById("programmer-connection-hit");
  const startNode = document.getElementById("program-node-start");
  const moveNode = document.getElementById("program-node-move");
  const turnNode = document.getElementById("program-node-turn");
  const emptyNode = document.getElementById("program-node-empty");
  if (!workspace || !visiblePath || !previewPath || !startNode || !moveNode || !turnNode || !emptyNode) return;

  function cloneNode(source, suffix, left) {
    const factory = window.RobotProgrammerCore?.DomNodeFactory;
    if (!factory) throw new Error("Фабрика DOM-нод не загружена");
    return factory.cloneTemplate(source, {
      suffix,
      left,
      top: 210,
      workspace
    });
  }

  startNode.style.left = "20px";
  startNode.style.top = "210px";
  moveNode.style.left = "260px";
  moveNode.style.top = "210px";
  turnNode.style.left = "500px";
  turnNode.style.top = "210px";
  const moveNode2 = cloneNode(moveNode, "2", 740);
  const turnNode2 = cloneNode(turnNode, "2", 980);
  const moveNode3 = cloneNode(moveNode, "3", 1220);
  const turnNode3 = cloneNode(turnNode, "3", 1460);
  const nodes = [startNode, moveNode, turnNode, moveNode2, turnNode2, moveNode3, turnNode3];
  const actionNodes = nodes.filter(node => node !== startNode);
  let quickNodeSequence = 0;
  let lastWorkspacePointer = null;

  function addQuickNode(kind, point) {
    if (!point) return;
    const registry = window.RobotProgrammerCore?.NodeRegistry;
    if (!registry?.has(kind)) return;
    const source = window.RobotProgrammerCore?.DomEditorBridge?.templateForType(kind);
    if (!source) return;
    const sequence = ++quickNodeSequence;
    const node = cloneNode(source, "quick-" + sequence, 0);
    node.style.left = Math.max(0, Math.min(workspace.offsetWidth - node.offsetWidth, point.x - node.offsetWidth / 2)) + "px";
    node.style.top = Math.max(0, Math.min(workspace.offsetHeight - node.offsetHeight, point.y - node.offsetHeight / 2)) + "px";
    nodes.push(node);
    nodeById.set(node.id, node);
    registerDynamicNode(node);
    try {
      const edited = window.RobotProgrammerCore.DomEditorBridge.readNodeParams(node);
      programmerController?.addNode({
        id: node.id,
        type: edited.type,
        position: { x: node.offsetLeft, y: node.offsetTop },
        params: edited.params
      });
    } catch (error) {
      graphInteraction.unregisterNode(node);
      nodeById.delete(node.id);
      nodes.splice(nodes.indexOf(node), 1);
      node.remove();
      if (status) status.textContent = error.message;
      return;
    }
    selectedNodes.clear();
    selectedNodes.add(node);
    renderNodeSelection();
    draw();
    save();
  }

  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const storageKey = "devroadmap.robot-programmer.v1";
  let programStorage = null;
  let programmerController = null;
  try {
    programStorage = window.RobotProgrammerCore?.ProgramStorage?.createStorageAdapter();
    programmerController = window.RobotProgrammerCore?.ProgrammerController?.create({
      storage: programStorage,
      programId: "default"
    });
    if (programmerController) {
      window.RobotProgrammerCore.programmerController = programmerController;
    }
  } catch (error) {
    console.warn("Не удалось инициализировать контроллер программ:", error);
  }
  let wireState = null;
  let edges = [{ from: startNode.id, to: moveNode.id }];
  const svgNS = "http://www.w3.org/2000/svg";
  const edgePaths = [visiblePath];
  const selectedNodes = new Set();
  const invalidDraftNodes = new Set();

  function renderNodeSelection() {
    nodes.forEach(node => node.classList.toggle("is-selected", selectedNodes.has(node)));
  }

  function deleteSelectedNodes() {
    const removable = Array.from(selectedNodes).filter(node => node !== startNode);
    if (!removable.length) {
      if (selectedNodes.has(startNode) && status) {
        status.textContent = "Стартовую ноду удалить нельзя";
      }
      return false;
    }

    const removedIds = new Set(removable.map(node => node.id));
    try {
      programmerController?.removeNodes([...removedIds]);
    } catch (error) {
      if (status) status.textContent = error.message;
      return false;
    }
    removable.forEach(node => {
      graphInteraction.unregisterNode(node);
      nodeById.delete(node.id);
      node.remove();
      const index = nodes.indexOf(node);
      if (index !== -1) nodes.splice(index, 1);
    });

    invalidDraftNodes.forEach(id => { if (removedIds.has(id)) invalidDraftNodes.delete(id); });
    edges = programmerController
      ? programmerController.getProgram().edges.map(edge => ({ from: edge.from, to: edge.to }))
      : edges.filter(edge => !removedIds.has(edge.from) && !removedIds.has(edge.to));
    if (wireState && removedIds.has(wireState.from)) wireState = null;
    selectedNodes.clear();
    renderNodeSelection();
    draw();
    save();
    return true;
  }

  const nodeClipboardKey = storageKey + ".node-clipboard";

  function copySelectedNodes() {
    const copied = Array.from(selectedNodes).filter(node => node !== startNode);
    if (!copied.length) return false;

    const left = Math.min(...copied.map(node => node.offsetLeft));
    const top = Math.min(...copied.map(node => node.offsetTop));
    const copiedIds = new Set(copied.map(node => node.id));
    const payload = {
      version: 1,
      nodes: copied.map(node => ({
        type: window.RobotProgrammerCore.DomEditorBridge.typeForElement(node) || "move",
        x: node.offsetLeft - left,
        y: node.offsetTop - top,
        values: Array.from(node.querySelectorAll("input, select, textarea")).map(field => field.value)
      })),
      connections: edges.filter(edge => copiedIds.has(edge.from) && copiedIds.has(edge.to))
        .map(edge => ({ from: copied.findIndex(node => node.id === edge.from), to: copied.findIndex(node => node.id === edge.to) }))
    };

    const serialized = JSON.stringify(payload);
    try {
      localStorage.setItem(nodeClipboardKey, serialized);
    } catch (error) {
      console.warn("Не удалось сохранить буфер нод:", error);
      if (status) status.textContent = "Не удалось сохранить копию нод";
      return false;
    }

    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(serialized).catch(() => {});
    }
    if (status) status.textContent = copied.length === 1
      ? "Нода скопирована"
      : "Скопировано нод: " + copied.length;
    return true;
  }

  function pasteCopiedNodes() {
    let serialized = null;
    try {
      serialized = localStorage.getItem(nodeClipboardKey);
    } catch (error) {
      console.warn("Не удалось прочитать буфер нод:", error);
    }
    if (!serialized) return false;

    let payload;
    try {
      payload = JSON.parse(serialized);
    } catch {
      return false;
    }
    if (payload?.version !== 1 || !Array.isArray(payload.nodes) || !payload.nodes.length) return false;

    const created = [];

    payload.nodes.forEach((saved, index) => {
      const template = window.RobotProgrammerCore.DomEditorBridge.templateForType(saved.type);
      if (!template) return;
      const node = cloneNode(template, "quick-" + (++quickNodeSequence), 0);
      Array.from(node.querySelectorAll("input, select, textarea")).forEach((field, fieldIndex) => {
        if (saved.values && saved.values[fieldIndex] !== undefined) {
          field.value = String(saved.values[fieldIndex]);
        }
      });
      nodes.push(node);
      nodeById.set(node.id, node);
      registerDynamicNode(node);
      created[index] = node;
    });

    if (!created.some(Boolean)) return false;

    // Вставляем группу около курсора, а если курсор вне редактора — в центре видимой области.
    const viewportRect = workspaceViewport?.getBoundingClientRect();
    const pointerInsideViewport = viewportRect && lastWorkspacePointer &&
      lastWorkspacePointer.x >= viewportRect.left && lastWorkspacePointer.x <= viewportRect.right &&
      lastWorkspacePointer.y >= viewportRect.top && lastWorkspacePointer.y <= viewportRect.bottom;
    const anchorX = workspaceViewport
      ? ((workspaceViewport.scrollLeft + (pointerInsideViewport
          ? lastWorkspacePointer.x - viewportRect.left
          : workspaceViewport.clientWidth / 2)) / workspaceZoom)
      : workspace.offsetWidth / 2;
    const anchorY = workspaceViewport
      ? ((workspaceViewport.scrollTop + (pointerInsideViewport
          ? lastWorkspacePointer.y - viewportRect.top
          : workspaceViewport.clientHeight / 2)) / workspaceZoom)
      : workspace.offsetHeight / 2;
    const groupWidth = Math.max(...created.map((node, index) =>
      node ? (Number(payload.nodes[index].x) || 0) + node.offsetWidth : 0));
    const groupHeight = Math.max(...created.map((node, index) =>
      node ? (Number(payload.nodes[index].y) || 0) + node.offsetHeight : 0));
    const baseX = Math.max(0, Math.min(workspace.offsetWidth - groupWidth,
      anchorX - groupWidth / 2));
    const baseY = Math.max(0, Math.min(workspace.offsetHeight - groupHeight,
      anchorY - groupHeight / 2));

    created.forEach((node, index) => {
      if (!node) return;
      node.style.left = (baseX + (Number(payload.nodes[index].x) || 0)) + "px";
      node.style.top = (baseY + (Number(payload.nodes[index].y) || 0)) + "px";
    });

    (payload.connections || []).forEach(edge => {
      const from = created[edge.from];
      const to = created[edge.to];
      if (from && to && from !== to) edges.push({ from: from.id, to: to.id });
    });

    if (!created.some(Boolean)) return false;
    selectedNodes.clear();
    created.filter(Boolean).forEach(node => selectedNodes.add(node));
    renderNodeSelection();
    draw();
    try {
      buildProgramGraph();
      save();
    } catch (error) {
      if (status) status.textContent = error.message;
      if (programmerController) {
        try {
          selectedNodes.clear();
          applyCanonicalProgram(programmerController.getProgram());
          renderNodeSelection();
          draw();
        } catch (_) {}
      }
      return false;
    }
    if (status) status.textContent = created.filter(Boolean).length === 1
      ? "Нода вставлена"
      : "Вставлено нод: " + created.filter(Boolean).length;
    return true;
  }

  // Give the actual workspace keyboard focus when the user interacts with it.
  // This works identically in the normal and expanded editor layouts.
  workspace.tabIndex = 0;
  function onWorkspaceFocusPointerDown(event) {
    if (isEditableTarget(event.target)) return;
    workspace.focus({ preventScroll: true });
  }
  workspace.addEventListener("pointerdown", onWorkspaceFocusPointerDown, true);

  function isEditableTarget(target) {
    return target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input, textarea, select, button"));
  }

  function isProgrammerWorkspaceFocused(event) {
    const target = event.target;
    return workspace.contains(target) || document.activeElement === workspace;
  }

  function onDocumentFocusPointerDown(event) {
    if (!workspace.contains(event.target) && document.activeElement === workspace) {
      workspace.blur();
    }
  }
  document.addEventListener("pointerdown", onDocumentFocusPointerDown, true);

  const keyboardShortcuts = window.RobotProgrammerCore.KeyboardShortcuts.create({
    documentRef: document,
    isFocused: isProgrammerWorkspaceFocused,
    isEditable: isEditableTarget,
    hasSelection: () => selectedNodes.size > 0,
    onDelete: deleteSelectedNodes,
    onCopy: copySelectedNodes,
    onPaste: pasteCopiedNodes
  });

  function port(node, type) {
    return node.querySelector(".program-node-port-" + type);
  }

  let workspaceZoom = 1;

  function workspacePointFromClient(clientX, clientY) {
    const area = workspace.getBoundingClientRect();
    return {
      x: (clientX - area.left) / workspaceZoom,
      y: (clientY - area.top) / workspaceZoom
    };
  }

  const connectionLayer = window.RobotProgrammerCore.ConnectionLayer.create({
    workspace,
    visiblePath,
    previewPath,
    hitPath,
    edgePaths,
    svgNS,
    getNodes: () => nodes,
    getEdges: () => edges,
    getWireState: () => wireState,
    getWorkspaceZoom: () => workspaceZoom,
    getPort: port,
    renderMinimap: () => renderMinimap(),
    documentRef: document
  });

  function draw(pointer) {
    connectionLayer.draw(pointer);
  }

  const graphInteraction = window.RobotProgrammerCore.GraphInteractionController.create({
    workspace,
    documentRef: document,
    getNodes: () => nodes,
    getEdges: () => edges,
    setEdges: next => { edges = next; },
    selectedNodes,
    renderNodeSelection,
    getPort: port,
    workspacePointFromClient,
    getWorkspaceZoom: () => workspaceZoom,
    getWireState: () => wireState,
    setWireState: next => { wireState = next; },
    draw,
    save,
    onNodesMoved: positions => {
      try {
        programmerController?.moveNodes(positions);
      } catch (error) {
        if (status) status.textContent = error.message;
      }
    },
    onConnectNodes: (from, to) => {
      try {
        programmerController?.connectNodes(from, to);
      } catch (error) {
        if (status) status.textContent = error.message;
      }
      syncEdgesFromModel();
    },
    onDisconnectOutput: from => {
      try {
        programmerController?.disconnectNodeOutput(from);
      } catch (error) {
        if (status) status.textContent = error.message;
      }
      syncEdgesFromModel();
    },
    onParamsChanged: node => commitNodeParams(node)
  });

  const legacyDomAdapter = window.RobotProgrammerCore.LegacyProgramDomAdapter.create({
    nodes,
    nodeById,
    startNode,
    moveNode,
    turnNode,
    getEdges: () => edges,
    setEdges: next => { edges = next; },
    graphInteraction,
    cloneNode,
    registerNode: registerDynamicNode,
    domBridge: window.RobotProgrammerCore.DomEditorBridge,
    getQuickSequence: () => quickNodeSequence,
    setQuickSequence: value => { quickNodeSequence = value; },
    documentRef: document,
    escapeSelector: value => CSS.escape(value)
  });

  function registerDynamicNode(node) {
    graphInteraction.registerNode(node);
  }

  function snapshot() {
    return legacyDomAdapter.snapshot();
  }

  function save() {
    if (invalidDraftNodes.size) {
      if (status) status.textContent = "Исправь параметры нод с ошибками перед сохранением";
      return false;
    }
    try {
      programmerController?.save();
    } catch (error) {
      console.warn("Не удалось сохранить каноническую программу:", error);
      if (status) status.textContent = "Сохранение отменено: " + error.message;
      return false;
    }
    try {
      // Legacy snapshot is a rollback aid, never a prerequisite for canonical persistence.
      localStorage.setItem(storageKey, JSON.stringify(snapshot()));
    } catch (error) {
      console.warn("Не удалось обновить legacy snapshot:", error);
    }
    return true;
  }

  function applyProgram(data) {
    invalidDraftNodes.clear();
    return legacyDomAdapter.applyProgram(data);
  }

  function applyCanonicalProgram(program) {
    invalidDraftNodes.clear();
    return legacyDomAdapter.applyCanonicalProgram(program);
  }

  function restore() {
    try {
      if (programmerController) {
        try {
          const canonical = programmerController.load();
          if (canonical?.program) {
            const restoredProgram = applyCanonicalProgram(canonical.program);
            programmerController.replaceProgram(restoredProgram);
            if (canonical.warnings.length && status) {
              status.textContent = "Программа восстановлена с предупреждениями: " + canonical.warnings.length;
            }
            return;
          }
        } catch (canonicalError) {
          // A damaged canonical record must not hide the legacy recovery snapshot.
          console.warn("Каноническое сохранение повреждено; пробуем резервный снимок:", canonicalError);
        }
      }
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        applyProgram(JSON.parse(raw));
        if (programmerController) {
          programmerController.replaceProgram(buildProgramGraph());
          programmerController.save();
        }
      } else if (programmerController) {
        programmerController.replaceProgram(buildProgramGraph());
      }
    } catch (error) {
      console.warn("Не удалось восстановить программу робота:", error);
      if (status) status.textContent = "Не удалось прочитать сохранённую программу";
    }
  }

  const programFileController = window.RobotProgrammerCore.ProgramFileController.create({
    exportButton: document.getElementById("programmer-export-json"),
    importButton: document.getElementById("programmer-import-json"),
    fileInput: document.getElementById("programmer-import-file"),
    serialize: () => {
      if (!save()) throw new Error("Есть ноды с некорректными параметрами");
      if (programmerController) return programmerController.exportData();
      return window.RobotProgrammerCore.ProgramSchema.serialize(buildProgramGraph());
    },
    importData: data => {
      // Validate and migrate before touching either the DOM or the current model.
      const normalized = window.RobotProgrammerCore.ProgramSchema.normalize(data);
      const previousProgram = programmerController?.getProgram() || null;
      const previousSnapshot = previousProgram ? null : snapshot();
      try {
        if (data && Array.isArray(data.connections) && [1, 2, 3, 4].includes(data.version)) {
          // Legacy versions 1–4 store normalized percentage coordinates.
          // Restore them through the legacy DOM importer before committing the canonical model.
          applyProgram(data);
          if (programmerController) programmerController.replaceProgram(buildProgramGraph());
        } else {
          const importedProgram = applyCanonicalProgram(normalized.program);
          programmerController?.replaceProgram(importedProgram);
        }
        if (!save()) throw new Error("Не удалось сохранить импортированную программу");
        draw();
        return normalized;
      } catch (error) {
        // Keep the previous canonical program authoritative if rendering or persistence fails.
        if (previousProgram) {
          try {
            const restoredPrevious = applyCanonicalProgram(previousProgram);
            programmerController.replaceProgram(restoredPrevious);
          } catch (rollbackError) {
            console.error("Не удалось восстановить DOM после ошибки импорта:", rollbackError);
          }
        } else if (previousSnapshot) {
          try { applyProgram(previousSnapshot); } catch (_) {}
        }
        draw();
        throw error;
      }
    },
    onStatus: message => {
      if (status) status.textContent = message;
    },
    documentRef: document,
    URLRef: URL,
    BlobClass: Blob,
    FileReaderClass: FileReader
  });

  restore();

  // Ноды не двигаем автоматически: центрируем только обзор редактора.
  draw();

  const fullscreenButton = document.getElementById("programmer-fullscreen");
  const workspaceShell = workspace.closest(".programmer-workspace-shell");
  workspaceViewport = document.getElementById("programmer-viewport");
  const radialMenuController = window.RobotProgrammerCore.RadialMenuController.create({
    workspace,
    viewport: workspaceViewport,
    getZoom: () => workspaceZoom,
    getRegistry: () => window.RobotProgrammerCore.NodeRegistry,
    getLastPointer: () => lastWorkspacePointer,
    onPointer: point => { lastWorkspacePointer = point; },
    onSelect: (kind, point) => addQuickNode(kind, point),
    documentRef: document
  });
  minimap = document.getElementById("programmer-minimap");
  minimapSvg = document.getElementById("programmer-minimap-svg");
  minimapView = window.RobotProgrammerCore.MinimapView.create({
    svg: minimapSvg,
    workspace,
    viewport: workspaceViewport,
    getNodes: () => nodes,
    getEdges: () => edges,
    getStartNode: () => startNode,
    getZoom: () => workspaceZoom,
    documentRef: document
  });

  function renderMinimap() {
    minimapView?.render();
  }

  const viewportController = window.RobotProgrammerCore.ViewportController.create({
    workspace,
    viewport: workspaceViewport,
    minimap,
    minimapSvg,
    zoomSlider: document.getElementById("programmer-zoom"),
    zoomValue: document.getElementById("programmer-zoom-value"),
    getNodes: () => nodes,
    getZoom: () => workspaceZoom,
    setZoomValue: value => { workspaceZoom = value; },
    draw,
    renderMinimap,
    documentRef: document,
    windowRef: window,
    storage: localStorage,
    storageKey: storageKey + ".camera"
  });
  const islandPane = document.getElementById("programmer-island-canvas-host");
  const islandSplitter = document.getElementById("programmer-island-splitter");
  const playButton = document.getElementById("programmer-play");
  const worldSelect = document.getElementById("programmer-world-select");
  let programLoopRunning = false;
  let activeWorldId = "current-island";
  let worldStateUnsubscribe = null;

  const worldRegistry = window.RobotProgrammerCore.WorldRegistry.createRegistry();
  worldRegistry.register(
    "current-island",
    config => window.RobotProgrammerCore.CurrentIslandWorldAdapter.create(config),
    { label: "Текущий остров" }
  );
  const worldSessions = window.RobotProgrammerCore.WorldSessionManager.createSessionManager({
    registry: worldRegistry
  });
  const executionController = window.RobotProgrammerCore.ExecutionController
    .createExecutionController(worldSessions);

  function refreshWorldOptions() {
    if (!worldSelect) return;
    const worlds = worldSessions.list();
    const selected = worlds.some(world => world.id === activeWorldId)
      ? activeWorldId
      : worlds[0]?.id || "current-island";
    worldSelect.replaceChildren();
    if (!worlds.length) {
      const option = document.createElement("option");
      option.value = "current-island";
      option.textContent = "Текущий остров";
      worldSelect.appendChild(option);
    } else {
      worlds.forEach(world => {
        const option = document.createElement("option");
        option.value = world.id;
        option.textContent = world.name || world.id;
        worldSelect.appendChild(option);
      });
    }
    activeWorldId = selected;
    worldSelect.value = selected;
  }

  function renderLoopState(event) {
    if (event?.worldId && event.worldId !== activeWorldId) return;
    const running = Boolean(event?.running);
    programLoopRunning = running;
    if (playButton) {
      playButton.textContent = running ? "■ Стоп" : "▶ Плей";
      playButton.setAttribute("aria-pressed", String(running));
      playButton.classList.toggle("is-active", running);
    }
    if (status && event?.reason === "blocked") {
      status.textContent = "Путь заблокирован — цикл остановлен";
    } else if (status && event?.reason === "fall") {
      status.textContent = "Робот падает — цикл остановлен";
    } else if (status && running && event?.mode === "once") {
      status.textContent = "Программа выполняется…";
    } else if (status && running) {
      status.textContent = "Программа выполняется по кругу…";
    } else if (status && event?.reason === "completed") {
      status.textContent = "Программа завершена";
    } else if (status && event?.reason === "stopped") {
      status.textContent = "Программа остановлена";
    }
  }

  function watchActiveWorld() {
    worldStateUnsubscribe?.();
    worldStateUnsubscribe = null;
    if (worldSessions.get(activeWorldId)) {
      worldStateUnsubscribe = worldSessions.subscribe(activeWorldId, renderLoopState);
    }
  }

  async function connectWorld(type, config = {}) {
    if (uiDestroyed) throw new Error("Программатор уже закрыт");
    const info = await worldSessions.connect(type, config);
    if (uiDestroyed) {
      await worldSessions.disconnect(info.id);
      return info;
    }
    if (!activeWorldId || !worldSessions.get(activeWorldId)) activeWorldId = info.id;
    refreshWorldOptions();
    watchActiveWorld();
    return info;
  }

  async function ensureActiveWorld() {
    if (worldSessions.get(activeWorldId)) return worldSessions.get(activeWorldId);
    if (activeWorldId === "current-island") {
      await connectWorld("current-island", { id: "current-island" });
      return worldSessions.get(activeWorldId);
    }
    throw new Error("Выбранный мир не подключён");
  }

  window.RobotProgrammerWorldRuntime = Object.freeze({
    registry: worldRegistry,
    sessions: worldSessions,
    execution: executionController,
    registerAdapter: (type, factory, metadata) => worldRegistry.register(type, factory, metadata),
    connect: connectWorld,
    disconnect: async worldId => {
      try {
        return await worldSessions.disconnect(worldId);
      } finally {
        refreshWorldOptions();
        watchActiveWorld();
      }
    },
    list: () => worldSessions.list()
  });

  function onWorldSelectChange() {
    const nextId = worldSelect.value;
    try {
      worldSessions.setActive(nextId);
      activeWorldId = nextId;
      watchActiveWorld();
      const executionState = executionController.getState(activeWorldId);
      programLoopRunning = Boolean(executionState.running);
      renderLoopState({ worldId: activeWorldId, ...executionState });
    } catch (error) {
      if (status) status.textContent = error.message;
      refreshWorldOptions();
    }
  }
  worldSelect?.addEventListener("change", onWorldSelectChange);

  function syncEdgesFromModel() {
    if (!programmerController) return;
    edges = programmerController.getProgram().edges.map(edge => ({
      from: edge.from,
      to: edge.to
    }));
    draw();
  }

  function commitNodeParams(node) {
    try {
      const edited = window.RobotProgrammerCore.DomEditorBridge.readNodeParams(node);
      programmerController?.updateNodeParams(node.id, edited.params);
      invalidDraftNodes.delete(node.id);
    } catch (error) {
      invalidDraftNodes.add(node.id);
      if (status) status.textContent = "Некорректные параметры ноды: " + error.message;
    }
  }

  function buildProgramGraph() {
    const bridge = window.RobotProgrammerCore?.DomEditorBridge;
    if (!bridge) throw new Error("DOM bridge программатора не загружен");
    const program = bridge.readProgram({
      nodes,
      edges,
      startNodeId: startNode.id
    });
    if (programmerController) {
      programmerController.replaceProgram(program);
      return programmerController.getProgram();
    }
    return program;
  }

  function getProgramGraph() {
    if (invalidDraftNodes.size) {
      if (status) status.textContent = "Исправь параметры нод с ошибками перед запуском";
      return null;
    }
    const currentProgram = programmerController
      ? programmerController.getProgram()
      : buildProgramGraph();
    if (!currentProgram.edges.some(edge => edge.from === currentProgram.startNodeId)) {
      if (status) status.textContent = "Сначала соедини ноды";
      return null;
    }
    try {
      const program = currentProgram;
      const validation = window.RobotProgrammerCore.GraphValidator.validateProgram(program);
      if (!validation.valid) {
        throw new Error(validation.errors.map(item => item.message).join("; "));
      }
      const hasActions = window.RobotProgrammerCore.CommandCompiler.compile(program).commands.length > 0;
      if (!hasActions) {
        if (status) status.textContent = "В программе пока нет действий";
        return null;
      }
      return program;
    } catch (error) {
      if (status) status.textContent = error.message;
      return null;
    }
  }

  async function onPlayButtonClick() {
    if (executionController.getState(activeWorldId).running) {
      try {
        await executionController.stop(activeWorldId);
      } catch (error) {
        if (status) status.textContent = error.message;
      } finally {
        // Keep the UI correct for adapters whose stop() does not emit a state event.
        programLoopRunning = false;
        renderLoopState({ worldId: activeWorldId, running: false, reason: "stopped", mode: "loop" });
      }
      return;
    }
    const program = getProgramGraph();
    if (!program) return;
    try {
      await ensureActiveWorld();
      const result = await executionController.startLoop(program, activeWorldId);
      const running = executionController.getState(activeWorldId).running;
      programLoopRunning = running;
      renderLoopState({ worldId: activeWorldId, running, mode: "loop" });
      if (!result.accepted && status) status.textContent = "Мир отклонил программу";
      save();
    } catch (error) {
      programLoopRunning = false;
      renderLoopState({ worldId: activeWorldId, running: false });
      if (status) status.textContent = error.message;
    }
  }
  playButton?.addEventListener("click", onPlayButtonClick);

  // One-shot execution uses the same world-aware controller as loop execution.
  const runSinglePass = async () => {
    const program = getProgramGraph();
    if (!program) return;
    try {
      await ensureActiveWorld();
      const result = await executionController.runOnce(program, activeWorldId);
      if (!result.accepted && status) {
        status.textContent = "Мир отклонил программу";
      } else if (status && executionController.getState(activeWorldId).running) {
        status.textContent = "Программа выполняется…";
      }
      save();
    } catch (error) {
      if (status) status.textContent = error.message;
    }
  };
  const runOnceButton = document.getElementById("programmer-run-once");
  const runStepButton = document.getElementById("programmer-run-step");
  runOnceButton?.addEventListener("click", runSinglePass);
  runStepButton?.addEventListener("click", runSinglePass);

  nodes.forEach(registerDynamicNode);

  let resizeObserver = null;
  function onWindowResize() { draw(); }
  if ("ResizeObserver" in window) {
    resizeObserver = new ResizeObserver(onWindowResize);
    resizeObserver.observe(workspace);
  } else {
    window.addEventListener("resize", onWindowResize);
  }
  const fullscreenController = window.RobotProgrammerCore.FullscreenController.create({
    button: fullscreenButton,
    shell: workspaceShell,
    islandPane,
    splitter: islandSplitter,
    documentRef: document,
    storage: localStorage,
    storageKey: "devroadmap:programmer-split:v1",
    setHost: element => window.RobotProgrammerCore.CurrentIslandHostAdapter?.setHost(element),
    onLayout: viewportController.centerAfterLayout,
    onError: error => {
      console.warn("Не удалось переключить полноэкранный режим:", error);
      if (status) status.textContent = "Не удалось открыть редактор на весь экран";
    }
  });

  let uiDestroyed = false;
  async function destroyProgrammerUI() {
    if (uiDestroyed) return;
    uiDestroyed = true;
    save();
    workspace.removeEventListener("pointerdown", onWorkspaceFocusPointerDown, true);
    document.removeEventListener("pointerdown", onDocumentFocusPointerDown, true);
    worldSelect?.removeEventListener("change", onWorldSelectChange);
    playButton?.removeEventListener("click", onPlayButtonClick);
    runOnceButton?.removeEventListener("click", runSinglePass);
    runStepButton?.removeEventListener("click", runSinglePass);
    resizeObserver?.disconnect();
    if (!resizeObserver) window.removeEventListener("resize", onWindowResize);
    worldStateUnsubscribe?.();
    worldStateUnsubscribe = null;
    graphInteraction.destroy();
    radialMenuController.destroy();
    keyboardShortcuts.destroy();
    programFileController.destroy();
    viewportController.destroy();
    fullscreenController.destroy();
    executionController.destroy();
    await worldSessions.disconnectAll();
    delete window.RobotProgrammerWorldRuntime;
    delete window.RobotProgrammerUI;
  }

  window.RobotProgrammerUI = Object.freeze({ destroy: destroyProgrammerUI });
})();