import {
  BRANCHES, ROOT_NODE_ID, createInitialGraph, createNode, connectNodes,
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
  let libraryData = null;
  let libraryPairs = new Map();
  let activeLibraryNodeId = null;
  let activeCollection = "common";
  let activeCategory = "all";
  let dependentOnly = false;
  let activeBranch = "round";

  let graph = createInitialGraph();
  let selectedId = null;
  let pendingCreate = null;
  let scale = 1, offsetX = 0, offsetY = 0;
  let panPointer = null;
  let connectionPointer = null;
  let layout = new Map();
  let layoutMeta = { rootCenter: 600, branchCenters: { round: 300, square: 900 }, branchStarts: { round: 0, square: 650 } };

  const makeId = () => `node-${crypto.randomUUID()}`;
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);

  let graphId = null;
  let graphName = "Новый граф";
  let dirty = false;
  let changeVersion = 0;
  let saveTimer = null;
  let saving = false;
  let saveAgain = false;

  function scheduleAutosave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveGraph(), 750);
  }

  function markChanged() {
    dirty = true;
    changeVersion += 1;
    status.textContent = "Есть несохранённые изменения";
    $("save-graph").disabled = false;
    scheduleAutosave();
  }

  async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
    if (!response.ok) {
      let detail = "Не удалось выполнить операцию с графом.";
      try { detail = (await response.json()).detail || detail; } catch {}
      throw new Error(detail);
    }
    return response.status === 204 ? null : response.json();
  }

  async function saveGraph() {
    clearTimeout(saveTimer);
    if (!dirty) return true;
    if (saving) { saveAgain = true; return false; }
    saving = true;
    let succeeded = true;
    try {
      do {
        saveAgain = false;
        const version = changeVersion;
        status.textContent = "Сохранение...";
        $("save-graph").disabled = true;
        const payload = { name: graphName.trim() || "Новый граф", graph };
        const saved = graphId
          ? await apiRequest(`/api/evolution-graphs/${encodeURIComponent(graphId)}`, { method: "PUT", body: JSON.stringify(payload) })
          : await apiRequest("/api/evolution-graphs", { method: "POST", body: JSON.stringify(payload) });
        graphId = saved.id;
        if (version === changeVersion) {
          dirty = false;
          status.textContent = "Сохранено";
          $("save-graph").disabled = true;
        } else {
          saveAgain = true;
        }
      } while (saveAgain);
    } catch (error) {
      succeeded = false;
      dirty = true;
      status.textContent = "Ошибка сохранения";
      $("save-graph").disabled = false;
      alert(error.message || "Не удалось сохранить граф.");
    } finally {
      saving = false;
    }
    return succeeded;
  }

  function confirmDiscardChanges() {
    return !dirty || confirm("Есть несохранённые изменения. Перейти без сохранения?");
  }

  async function applyDocument(documentData) {
    clearTimeout(saveTimer);
    saveTimer = null;
    graphId = documentData.id;
    graphName = documentData.name || "Новый граф";
    graph = documentData.graph;
    selectedId = null;
    dirty = false;
    changeVersion += 1;
    $("document-name").value = graphName;
    status.textContent = "Сохранено";
    $("save-graph").disabled = true;
    if (graph.nodes.some(node => node.cardId)) {
      try { await loadLibrary(); }
      catch (error) { console.warn("Не удалось загрузить библиотеку карточек:", error); }
    }
    render();
  }

  async function refreshGraphList() {
    const list = $("graph-document-list");
    list.innerHTML = '<div class="library-empty">Загружаю графы…</div>';
    try {
      const result = await apiRequest("/api/evolution-graphs");
      if (!result.graphs.length) {
        list.innerHTML = '<div class="library-empty">Пока нет сохранённых графов. Создайте первый граф.</div>';
        return;
      }
      list.innerHTML = result.graphs.map(item => `<article class="graph-document-row" data-graph-id="${esc(item.id)}">
        <div class="graph-document-info"><strong>${esc(item.name)}</strong><small>Изменён: ${esc(new Date(item.updated_at).toLocaleString())}</small></div>
        <div class="graph-document-actions">
          <button type="button" data-open-graph="${esc(item.id)}">Открыть</button>
          <button type="button" data-copy-graph="${esc(item.id)}">Копировать</button>
          <button type="button" data-delete-graph="${esc(item.id)}">Удалить</button>
        </div>
      </article>`).join("");
    } catch (error) {
      list.innerHTML = `<div class="library-empty">${esc(error.message)}</div>`;
    }
  }

  async function openGraphsDialog() {
    await refreshGraphList();
    $("graphs-dialog").showModal();
  }

  async function openSavedGraph(id) {
    if (saving) { alert("Дождитесь завершения сохранения текущего графа."); return; }
    if (!confirmDiscardChanges()) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      const documentData = await apiRequest(`/api/evolution-graphs/${encodeURIComponent(id)}`);
      await applyDocument(documentData);
      $("graphs-dialog").close();
    } catch (error) {
      if (dirty) scheduleAutosave();
      alert(error.message);
    }
  }

  async function createNewGraph() {
    if (saving) { alert("Дождитесь завершения сохранения текущего графа."); return; }
    if (!confirmDiscardChanges()) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    graph = createInitialGraph();
    graphId = null;
    graphName = "Новый граф";
    dirty = false;
    changeVersion += 1;
    selectedId = null;
    $("document-name").value = graphName;
    status.textContent = "Новый граф";
    $("save-graph").disabled = false;
    $("graphs-dialog").close();
    render();
  }

  async function saveAsCopy() {
    if (saving) { alert("Дождитесь завершения сохранения текущего графа."); return; }
    const hasSavedSource = Boolean(graphId);
    if (!hasSavedSource) {
      if (!dirty) markChanged();
      if (await saveGraph()) alert("Граф сохранён как новый документ. Для существующего графа можно создать отдельную копию.");
      return;
    }
    if (dirty && !(await saveGraph())) return;
    try {
      const copy = await apiRequest(`/api/evolution-graphs/${encodeURIComponent(graphId)}/copy`, { method: "POST" });
      await applyDocument(copy);
      alert("Создана отдельная копия графа.");
    } catch (error) { alert(error.message); }
  }

  function transform() {
    scene.style.transform = `translate(calc(-50% + ${offsetX}px), calc(-50% + ${offsetY}px)) scale(${scale})`;
    zoomValue.textContent = `${Math.round(scale * 100)}%`;
  }
  function setZoom(value) {
    scale = Math.max(.45, Math.min(1.8, value));
    transform();
  }
  $("zoom-in").addEventListener("click", () => setZoom(scale + .1));
  $("zoom-out").addEventListener("click", () => setZoom(scale - .1));
  $("zoom-reset").addEventListener("click", () => { scale = 1; offsetX = 0; offsetY = 0; transform(); });

  function groupNodes(nodes) {
    const groups = new Map();
    for (const node of nodes) {
      const key = node.pairId || node.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(node);
    }
    return [...groups.entries()].map(([key, members]) => ({
      key,
      members: [...members].sort((a, b) => (a.pairSlot ?? 0) - (b.pairSlot ?? 0)),
      width: members.some(node => node.pairId) ? 434 : (members[0]?.type === "conditional" ? 190 : 210),
    }));
  }

  function computeLayout() {
    // Созданные через «Добавить» узлы сохраняют логического родителя,
    // даже если связь между ними ещё не проведена вручную. Используем эти
    // метаданные только для раскладки, не добавляя реальные связи в граф.
    const layoutEdges = [...graph.edges];
    const linkedTargets = new Set(graph.edges.map(edge => edge.to));
    const layoutGroups = groupNodes(graph.nodes);
    for (const group of layoutGroups) {
      if (linkedTargets.has(group.key)) continue;
      const parentId = group.members.find(node => node.createdFrom)?.createdFrom;
      if (parentId && (parentId === ROOT_NODE_ID || graph.nodes.some(node => node.id === parentId))) {
        layoutEdges.push({ from: parentId, to: group.key });
      }
    }
    const layoutGraph = { ...graph, edges: layoutEdges };
    const levels = getNodeLevels(layoutGraph);
    layout = new Map();
    const branchRows = {};
    const branchWidths = {};
    let maxLevel = 0;

    // Сначала объединяем карточки каждой пары в один блок и определяем
    // реальную ширину каждого уровня, а не распределяем пары как одиночные узлы.
    for (const branch of ["round", "square"]) {
      const byLevel = new Map();
      for (const node of graph.nodes.filter(item => item.branch === branch)) {
        const level = levels.get(node.id) ?? 1;
        maxLevel = Math.max(maxLevel, level);
        if (!byLevel.has(level)) byLevel.set(level, []);
        byLevel.get(level).push(node);
        // Оставляем следующий уровень даже без карточек: на нём могут быть
        // только доступные точки добавления от узлов текущего уровня.
        if (!byLevel.has(level + 1)) byLevel.set(level + 1, []);
      }
      branchRows[branch] = [...byLevel.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([level, nodes]) => ({ level, groups: groupNodes(nodes) }));
      branchWidths[branch] = Math.max(
        640,
        ...branchRows[branch].map(row =>
          row.groups.reduce((sum, group) => sum + group.width, 0) + Math.max(0, row.groups.length - 1) * 70 + 120
        ),
      );
    }

    const sceneWidth = branchWidths[activeBranch];
    const rootCenter = sceneWidth / 2;
    layoutMeta = { rootCenter, branchCenters: { round: rootCenter, square: rootCenter }, branchStarts: { round: 0, square: 0 }, insertionPositions: new Map() };
    scene.style.width = `${sceneWidth}px`;
    const levelSpacing = 280;
    const sceneHeight = Math.max(560, 355 + maxLevel * levelSpacing);
    scene.style.height = `${sceneHeight}px`;
    connectorLayer.setAttribute("viewBox", `0 0 ${sceneWidth} ${sceneHeight}`);

    for (const branch of [activeBranch]) {
      const center = layoutMeta.branchCenters[branch];
      for (const row of branchRows[branch]) {
        const groups = row.groups;
        const gap = 70;
        const ordered = groups.map(group => {
          const incoming = layoutEdges.filter(edge => edge.to === group.key);
          const parentXs = incoming.map(edge => edge.from === ROOT_NODE_ID
            ? center
            : layout.get(edge.from)?.x
          ).filter(Number.isFinite);
          return { kind: "node", group, width: group.width, desired: parentXs.length
            ? parentXs.reduce((sum, value) => sum + value, 0) / parentXs.length
            : center };
        });

        // Точки «Добавить» участвуют в раскладке как элементы уровня.
        for (const parent of graph.nodes.filter(node =>
          node.branch === branch && (levels.get(node.id) ?? 1) + 1 === row.level
        )) {
          const outputs = parent.type === "conditional" ? ["yes", "no"] : [""];
          for (const outcome of outputs) {
            const hasCreatedChild = graph.nodes.some(child =>
              child.createdFrom === parent.id && (child.createdOutcome || "") === outcome
            );
            const hasConnectedChild = graph.edges.some(edge =>
              edge.from === parent.id && (edge.outcome || "") === outcome
            );
            if (hasCreatedChild || hasConnectedChild) continue;
            const parentX = layout.get(parent.id)?.x;
            if (!Number.isFinite(parentX)) continue;
            ordered.push({ kind: "insertion", parentId: parent.id, outcome, width: 164,
              desired: parentX + (outcome === "yes" ? -100 : outcome === "no" ? 100 : 0) });
          }
        }

        ordered.sort((a, b) => a.desired - b.desired);
        const offsets = [0];
        for (let index = 1; index < ordered.length; index += 1) {
          offsets[index] = offsets[index - 1] + ordered[index - 1].width / 2 + gap + ordered[index].width / 2;
        }
        const pools = [];
        for (let index = 0; index < ordered.length; index += 1) {
          pools.push({ value: ordered[index].desired - offsets[index], weight: 1, start: index, end: index });
          while (pools.length > 1 && pools[pools.length - 2].value > pools[pools.length - 1].value) {
            const right = pools.pop();
            const left = pools.pop();
            const weight = left.weight + right.weight;
            pools.push({ value: (left.value * left.weight + right.value * right.weight) / weight,
              weight, start: left.start, end: right.end });
          }
        }
        const centers = new Array(ordered.length);
        for (const pool of pools) {
          for (let index = pool.start; index <= pool.end; index += 1) centers[index] = pool.value + offsets[index];
        }
        // Центрируем весь уровень как единое целое после расчёта всех
        // карточек, пар и точек добавления. Раскладка не зависит от порядка вставки.
        if (centers.length) {
          const levelLeft = centers[0] - ordered[0].width / 2;
          const lastIndex = centers.length - 1;
          const levelRight = centers[lastIndex] + ordered[lastIndex].width / 2;
          const shift = center - (levelLeft + levelRight) / 2;
          for (let index = 0; index < centers.length; index += 1) centers[index] += shift;
        }
        for (let index = 0; index < ordered.length; index += 1) {
          const item = ordered[index];
          if (item.kind === "insertion") {
            layoutMeta.insertionPositions.set(item.parentId + ":" + item.outcome, centers[index]);
            continue;
          }
          const groupX = centers[index];
          if (item.group.members.some(node => node.pairId)) {
            for (const node of item.group.members) {
              const slotOffset = (node.pairSlot ?? 0) === 0 ? -104.5 : 104.5;
              layout.set(node.id, { x: groupX + slotOffset, y: 160 + (row.level - 1) * levelSpacing, level: row.level, groupX, groupWidth: item.group.width });
            }
          } else {
            const node = item.group.members[0];
            layout.set(node.id, { x: groupX, y: 330 + (row.level - 1) * levelSpacing, level: row.level, groupX, groupWidth: item.group.width });
          }
        }
      }
    }
  }

  function getLibraryCard(cardId) {
    return libraryData?.cards?.find(card => card.id === cardId) || null;
  }

  function nodeMarkup(node) {
    const isConditional = node.type === "conditional";
    const branchClass = node.branch === "round" ? "round-node" : "square-node";
    const card = node.cardId ? getLibraryCard(node.cardId) : null;
    const title = card?.name || node.title || (isConditional ? "Условие не задано" : "Пустой слот карточки");
    if (isConditional) {
      const hasIncoming = graph.edges.some(edge => edge.to === (node.pairId || node.id));
      return `<article class="graph-node conditional-node ${branchClass}${selectedId === node.id ? " is-selected" : ""}" data-node-id="${esc(node.id)}">
        ${hasIncoming ? '<span class="connection-input" aria-hidden="true"></span>' : ""}
        <button class="node-main" type="button"><span class="node-type">УСЛОВИЕ</span><strong>${esc(title)}</strong><small>${esc(node.condition || "Условие не задано")}</small></button>
        <button class="connection-handle conditional-output" data-outcome="yes" type="button" aria-label="Начать связь по условию Да"><span>Да</span></button>
        <button class="connection-handle conditional-output" data-outcome="no" type="button" aria-label="Начать связь по условию Нет"><span>Нет</span></button>
      </article>`;
    }
    const hasIncoming = !node.pairId && graph.edges.some(edge => edge.to === node.id);
    return `<article class="graph-node card-node ${node.pairId ? "pair-slot-node " : ""}${branchClass}${selectedId === node.id ? " is-selected" : ""}" data-node-id="${esc(node.id)}">
      ${hasIncoming ? '<span class="connection-input" aria-hidden="true"></span>' : ""}
      <button class="node-main" type="button"><span class="node-type">КАРТОЧКА ${node.pairId ? "· ПАРА" : ""}</span><strong>${esc(title)}</strong><small>${esc(card?.description || node.description || "Карточка ещё не выбрана")}</small></button>
      <button class="node-library-action" type="button" data-open-library="${esc(node.id)}">${card ? "Изменить карточку" : "＋ Выбрать карточку"}</button>
      <button class="connection-handle" type="button" aria-label="Начать связь от узла"></button>
    </article>`;
  }

  function renderEdges() {
    const paths = [];
    for (const edge of graph.edges) {
      const edgeBranch = graph.nodes.find(node => node.id === edge.to || node.pairId === edge.to)?.branch;
      if (edgeBranch !== activeBranch) continue;
      const targetNodes = graph.nodes.filter(node => node.pairId === edge.to);
      const targetNode = targetNodes[0] || graph.nodes.find(node => node.id === edge.to);
      const targetPositions = targetNodes.length
        ? targetNodes.map(node => layout.get(node.id)).filter(Boolean)
        : [layout.get(edge.to)].filter(Boolean);
      const target = targetPositions.length
        ? {
            x: targetNodes.length
              ? targetPositions.reduce((sum, pos) => sum + (pos.groupX ?? pos.x), 0) / targetPositions.length
              : targetPositions[0].x,
            y: targetPositions[0].y,
            isPair: targetNodes.length > 0,
          }
        : null;
      const sourceNode = graph.nodes.find(node => node.id === edge.from);
      const source = edge.from === ROOT_NODE_ID ? { x: layoutMeta.rootCenter + (targetNode?.branch === "round" ? -55 : 55), y: 133 } : layout.get(edge.from);
      if (!source || !target) continue;
      const sx = source.x, sy = edge.from === ROOT_NODE_ID ? source.y : source.y + (sourceNode?.pairId ? 74 : 65);
      const tx = target.x, ty = target.y - (target.isPair ? 105 : targetNode?.type === "conditional" ? 8 : 65);
      const mid = sy + Math.max(35, (ty - sy) / 2);
      paths.push(`<path class="graph-edge" d="M ${sx} ${sy} V ${mid} H ${tx} V ${ty}" data-from="${esc(edge.from)}" data-to="${esc(edge.to)}"></path>`);
      if (edge.outcome) {
        paths.push(`<text class="graph-edge-label" x="${(sx + tx) / 2}" y="${mid - 7}" text-anchor="middle">${edge.outcome === "yes" ? "Да" : "Нет"}</text>`);
      }
    }
    if (connectionPointer) {
      const source = connectionPointer.from === ROOT_NODE_ID ? { x: layoutMeta.rootCenter + (connectionPointer.rootBranch === "round" ? -55 : 55), y: 133 } : layout.get(connectionPointer.from);
      if (source) {
        const activeSourceNode = graph.nodes.find(node => node.id === connectionPointer.from);
        const sy = connectionPointer.from === ROOT_NODE_ID ? source.y : source.y + (activeSourceNode?.pairId ? 74 : activeSourceNode?.type === "conditional" ? 165 : 65);
        paths.push(`<path class="graph-edge is-drawing" d="M ${source.x} ${sy} L ${connectionPointer.x} ${connectionPointer.y}"></path>`);
      }
    }
    connectorLayer.innerHTML = paths.join("");
  }

  function renderProperties() {
    const node = graph.nodes.find(item => item.id === selectedId);
    if (!node) {
      properties.innerHTML = `<div class="properties-empty"><span class="empty-icon">◇</span><strong>Ничего не выбрано</strong><p>Выберите узел на холсте, чтобы посмотреть и изменить его свойства.</p></div>`;
      return;
    }
    const incoming = graph.edges.filter(edge => edge.to === (node.pairId || node.id));
    const outgoing = graph.edges.filter(edge => edge.from === node.id);
    const card = node.cardId ? getLibraryCard(node.cardId) : null;
    const categoryName = libraryData?.categories?.find(item => item.id === card?.category)?.name || card?.category || "";
    const cardDetails = card ? `<div class="property-card-details">
      <h3>Описание</h3><p>${esc(card.description)}</p>
      <h3>Категория</h3><p>${esc(categoryName)}</p>
      <h3>Механики</h3><ul>${(card.mechanics || []).map(item => `<li>${esc(item)}</li>`).join("") || "<li>Не указаны</li>"}</ul>
      <h3>Эффекты</h3><p>${(card.effects || []).map(esc).join(", ") || "Не заданы"}</p>
      <h3>Предпосылки</h3><ul>${(card.prerequisites || []).map(id => `<li>${esc(getLibraryCard(id)?.name || id)}</li>`).join("") || "<li>Нет</li>"}</ul>
      ${libraryPairs.has(card.id) ? `<h3>Парная альтернатива</h3><p>${esc(getLibraryCard(libraryPairs.get(card.id))?.name || libraryPairs.get(card.id))}</p>` : ""}
    </div>` : node.cardId ? `<div class="property-card-details"><h3>Описание</h3><p>${esc(node.description || "Описание не сохранено")}</p><p>Дополнительные данные карточки недоступны: библиотека не загружена.</p></div>` : "";
    properties.innerHTML = `<div class="property-form">
      <span class="property-branch ${node.branch}">${BRANCHES[node.branch].label}</span>
      <label>Название</label>
      <div class="property-node-title">${esc(card?.name || node.title || (node.type === "card" ? "Пустой слот карточки" : "Условие не задано"))}</div>
      ${node.type === "conditional" ? `<label for="node-condition">Условие</label><textarea id="node-condition" rows="4" placeholder="Опишите условие перехода">${esc(node.condition)}</textarea>` : `<button class="toolbar-button" id="open-card-library" type="button">${card ? "Заменить карточку" : "Выбрать карточку из библиотеки"}</button>${cardDetails}`}
      <div class="connection-summary"><strong>Связи</strong><span>Входящие: ${incoming.length}</span><span>Исходящие: ${outgoing.length}</span></div>
      <button class="toolbar-button danger-button" id="delete-node" type="button">Удалить узел</button>
    </div>`;
    if (node.type === "conditional") $("node-condition").addEventListener("change", event => { node.condition = event.target.value; markChanged(); });
    else $("open-card-library").addEventListener("click", () => openLibrary(node.id));
    $("delete-node").addEventListener("click", () => {
      if (!confirm("Удалить узел и все его связи?")) return;
      removeNode(graph, node.id);
      selectedId = null;
      markChanged();
      render();
    });
  }
  function render() {
    const hasSelectedNode = graph.nodes.some(node => node.id === selectedId);
    document.querySelector(".editor-layout").classList.toggle("has-selection", hasSelectedNode);
    computeLayout();
    const renderedPairs = new Set();
    const root = graph.root || { id: ROOT_NODE_ID, title: "Выбор робота" };
    const rootMarkupHtml = `<article class="graph-node root-node" data-node-id="${esc(ROOT_NODE_ID)}" style="left:${layoutMeta.rootCenter}px">
      <div class="node-main"><span class="node-type">СТАРТ</span><strong>${esc(root.title || "Выбор робота")}</strong><small>Выберите направление развития</small></div>
      <button class="connection-handle" data-root-branch="round" type="button" aria-label="Выход к круглому роботу"></button>
      <button class="connection-handle" data-root-branch="square" type="button" aria-label="Выход к квадратному роботу"></button>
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
        const hasIncoming = graph.edges.some(edge => edge.to === node.pairId);
        return `<div class="positioned-pair" data-pair-id="${esc(node.pairId)}" style="left:${pos.groupX}px;top:${pos.y - 105}px">
          <section class="pair-holder ${branchClass}${hasIncoming ? " has-input" : ""}${selected ? " is-selected" : ""}">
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

  function createPair(branch, from, outcome) {
    const pairId = `pair-${crypto.randomUUID()}`;
    for (let slot = 0; slot < 2; slot++) {
      const node = createNode(graph, { id: makeId(), type: "card", branch, title: "" });
      node.pairId = pairId;
      node.pairSlot = slot;
      node.pairTitle = "";
      node.createdFrom = from;
      node.createdOutcome = outcome || null;
    }
    return pairId;
  }
  function createConditional(branch, from, outcome) {
    const node = createNode(graph, { id: makeId(), type: "conditional", branch, title: "", condition: "" });
    node.createdFrom = from;
    node.createdOutcome = outcome || null;
    return node;
  }

  function insertionCellsMarkup() {
    const cells = [];
    const occupiedRootBranches = new Set([
      ...graph.edges
        .filter(edge => edge.from === ROOT_NODE_ID)
        .map(edge => graph.nodes.find(node => node.id === edge.to || node.pairId === edge.to)?.branch),
      ...graph.nodes.filter(node => node.createdFrom === ROOT_NODE_ID).map(node => node.branch),
    ].filter(Boolean));
    for (const branch of [activeBranch]) {
      if (occupiedRootBranches.has(branch)) continue;
      const x = layoutMeta.branchCenters[branch];
      cells.push(`<div class="insertion-cell-position" style="left:${x}px;top:195px"><button class="insertion-cell ${branch}" type="button" data-insert-from="${ROOT_NODE_ID}" data-insert-branch="${branch}" aria-label="Добавить узел в ветку: ${BRANCHES[branch].label}"><span class="insertion-plus">＋</span><span>Добавить</span></button></div>`);
    }
    for (const node of graph.nodes) {
      const pos = layout.get(node.id);
      if (!pos) continue;
      const outputs = node.type === "conditional"
        ? [{ outcome: "yes", label: "Да", offset: -100 }, { outcome: "no", label: "Нет", offset: 100 }]
        : [{ outcome: "", label: "Добавить", offset: 0 }];
      for (const output of outputs) {
        const alreadyHasCreatedChild = graph.nodes.some(child =>
          child.createdFrom === node.id && (child.createdOutcome || null) === (output.outcome || null)
        );
        if (alreadyHasCreatedChild) continue;
        if (output.outcome && graph.edges.some(edge => edge.from === node.id && edge.outcome === output.outcome)) continue;
        const x = layoutMeta.insertionPositions.get(node.id + ":" + output.outcome) ?? pos.x + output.offset;
        const label = output.outcome ? `${output.label} — добавить` : output.label;
        cells.push(`<div class="insertion-cell-position" style="left:${x}px;top:${pos.y + 180}px"><button class="insertion-cell ${node.branch}" type="button" data-insert-from="${esc(node.id)}" data-insert-branch="${node.branch}" data-insert-outcome="${output.outcome}" aria-label="${label}"><span class="insertion-plus">＋</span><span>${label}</span></button></div>`);
      }
    }
    return cells.join("");
  }

  nodeLayer.addEventListener("click", event => {
    const insertionCell = event.target.closest("[data-insert-from]");
    if (!insertionCell) return;
    pendingCreate = {
      from: insertionCell.dataset.insertFrom,
      branch: insertionCell.dataset.insertBranch,
      outcome: insertionCell.dataset.insertOutcome || null,
    };
    $("create-dialog-title").textContent = `Добавить узел — ${BRANCHES[pendingCreate.branch].label}`;
    createDialog.showModal();
  });

  createForm.addEventListener("click", event => {
    const action = event.target.closest("[data-create]")?.dataset.create;
    if (!action || !pendingCreate) return;
    const { from, branch, outcome } = pendingCreate;
    try {
      if (action === "pair") createPair(branch, from, outcome);
      else createConditional(branch, from, outcome);
      pendingCreate = null;
      selectedId = null;
      createDialog.close();
      markChanged();
      render();
    } catch (error) {
      alert(error instanceof GraphModelError ? error.message : "Не удалось добавить узел.");
    }
  });

  nodeLayer.addEventListener("input", event => {
    const titleInput = event.target.closest("[data-pair-title]");
    if (!titleInput) return;
    const pairId = titleInput.dataset.pairTitle;
    for (const node of graph.nodes.filter(item => item.pairId === pairId)) node.pairTitle = titleInput.value;
    markChanged();
  });

  nodeLayer.addEventListener("click", event => {
    const libraryAction = event.target.closest("[data-open-library]");
    if (libraryAction) { openLibrary(libraryAction.dataset.openLibrary); return; }
    if (event.target.closest(".connection-handle")) return;
    const node = event.target.closest("[data-node-id]");
    if (!node) return;
    selectedId = node.dataset.nodeId;
    render();
  });

  viewport.addEventListener("click", event => {
    // Снимаем выделение только при щелчке по свободному месту холста.
    if (event.target.closest("[data-node-id], .connection-handle, .graph-edge")) return;
    if (selectedId === null) return;
    selectedId = null;
    render();
  });

  function scenePoint(event) {
    const rect = scene.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
  }
  viewport.addEventListener("pointerdown", event => {
    // ПКМ всегда отвечает за панорамирование, в том числе поверх узлов и портов.
    if (event.button === 2) {
      event.preventDefault();
      panPointer = { id: event.pointerId, x: event.clientX, y: event.clientY, ox: offsetX, oy: offsetY };
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add("is-panning");
      return;
    }
    // Создание связей доступно только ЛКМ.
    if (event.button !== 0) return;
    const handle = event.target.closest(".connection-handle");
    if (!handle) return;
    event.preventDefault();
    const owner = handle.closest("[data-node-id]");
    connectionPointer = { id: event.pointerId, from: owner?.dataset.nodeId || ROOT_NODE_ID, rootBranch: handle.dataset.rootBranch || null, outcome: handle.dataset.outcome || null, ...scenePoint(event) };
    viewport.setPointerCapture(event.pointerId);
    renderEdges();
  });
  viewport.addEventListener("contextmenu", event => event.preventDefault());
  viewport.addEventListener("pointermove", event => {
    if (connectionPointer?.id === event.pointerId) {
      Object.assign(connectionPointer, scenePoint(event));
      renderEdges();
    } else if (panPointer?.id === event.pointerId) {
      offsetX = panPointer.ox + event.clientX - panPointer.x;
      offsetY = panPointer.oy + event.clientY - panPointer.y;
      transform();
    }
  });
  function stopPointer(event) {
    if (connectionPointer?.id === event.pointerId) {
      const sourceId = connectionPointer.from;
      const rootBranch = connectionPointer.rootBranch;
      const outcome = connectionPointer.outcome;
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const pairTarget = hit?.closest("[data-pair-id]")?.dataset.pairId;
      const nodeTarget = hit?.closest("[data-node-id]")?.dataset.nodeId;
      const targetId = pairTarget || nodeTarget;
      connectionPointer = null;
      if (targetId && targetId !== ROOT_NODE_ID) {
        try {
          connectNodes(graph, sourceId, targetId, rootBranch, outcome);
          markChanged();
        } catch (error) {
          alert(error instanceof GraphModelError ? error.message : "Не удалось создать связь.");
        }
      }
      render();
    }
    if (panPointer?.id === event.pointerId) {
      panPointer = null;
      viewport.classList.remove("is-panning");
    }
  }
  viewport.addEventListener("pointerup", stopPointer);
  viewport.addEventListener("pointercancel", stopPointer);
  viewport.addEventListener("lostpointercapture", event => {
    if (connectionPointer?.id === event.pointerId) { connectionPointer = null; renderEdges(); }
    if (panPointer?.id === event.pointerId) { panPointer = null; viewport.classList.remove("is-panning"); }
  });
  viewport.addEventListener("wheel", event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    setZoom(scale + (event.deltaY < 0 ? .06 : -.06));
  }, { passive: false });

  connectorLayer.addEventListener("click", event => {
    const path = event.target.closest("[data-from][data-to]");
    if (!path) return;
    if (!confirm("Удалить эту связь?")) return;
    removeEdge(graph, path.dataset.from, path.dataset.to);
    markChanged();
    render();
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
    if (!graphId && !dirty) markChanged();
    saveGraph();
  });
  $("my-graphs").addEventListener("click", () => openGraphsDialog());
  $("save-as").addEventListener("click", () => saveAsCopy());
  $("new-graph").addEventListener("click", () => createNewGraph());
  $("close-graphs").addEventListener("click", () => $("graphs-dialog").close());
  $("document-name").addEventListener("input", event => {
    graphName = event.target.value;
    markChanged();
  });
  $("document-name").addEventListener("blur", event => {
    const normalized = graphName.trim() || "Новый граф";
    if (normalized !== graphName) {
      graphName = normalized;
      event.target.value = normalized;
      markChanged();
    }
  });
  $("graph-document-list").addEventListener("click", async event => {
    const open = event.target.closest("[data-open-graph]");
    const copy = event.target.closest("[data-copy-graph]");
    const remove = event.target.closest("[data-delete-graph]");
    if (open) await openSavedGraph(open.dataset.openGraph);
    if (copy) {
      try {
        await apiRequest(`/api/evolution-graphs/${encodeURIComponent(copy.dataset.copyGraph)}/copy`, { method: "POST" });
        await refreshGraphList();
      } catch (error) { alert(error.message); }
    }
    if (remove) {
      const deletingActive = graphId === remove.dataset.deleteGraph;
      if (deletingActive && saving) { alert("Дождитесь завершения сохранения текущего графа."); return; }
      if (deletingActive && !confirmDiscardChanges()) return;
      if (!confirm("Удалить этот граф без возможности восстановления?")) return;
      if (deletingActive) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      try {
        await apiRequest(`/api/evolution-graphs/${encodeURIComponent(remove.dataset.deleteGraph)}`, { method: "DELETE" });
        await refreshGraphList();
        if (deletingActive) {
          graphId = null;
          graph = createInitialGraph();
          graphName = "Новый граф";
          dirty = false;
          changeVersion += 1;
          $("document-name").value = graphName;
          status.textContent = "Новый граф";
          $("save-graph").disabled = false;
          render();
        }
      } catch (error) {
        if (deletingActive && dirty) scheduleAutosave();
        alert(error.message);
      }
    }
  });
  window.addEventListener("beforeunload", event => {
    if (!dirty) return;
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
  function collectionFor(card) {
    const forms = card.compatible_forms || [];
    if (forms.includes("any") || (forms.includes("round") && forms.includes("square"))) return "common";
    if (forms.includes("round")) return "round";
    if (forms.includes("square")) return "square";
    return "common";
  }

  async function loadLibrary() {
    if (libraryData) return libraryData;
    const response = await fetch("/static/worlds/2d/evolution/library/index.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Не удалось загрузить библиотеку карточек.");
    const data = await response.json();
    if (!Array.isArray(data.cards) || !Array.isArray(data.categories)) throw new Error("Файл библиотеки имеет неверный формат.");
    libraryData = data;
    libraryPairs = new Map();
    for (const pair of data.pairing?.pairs || []) {
      if (pair.card_ids?.length === 2) {
        libraryPairs.set(pair.card_ids[0], pair.card_ids[1]);
        libraryPairs.set(pair.card_ids[1], pair.card_ids[0]);
      }
    }
    return libraryData;
  }

  function activeLibraryNode() {
    return graph.nodes.find(node => node.id === activeLibraryNodeId && node.type === "card") || null;
  }

  function cardIsCompatible(card, branch) {
    const forms = card.compatible_forms || [];
    return forms.includes("any") || forms.includes(branch) || (forms.includes("round") && forms.includes("square"));
  }

  function usedCardNode(cardId, branch, excludedIds = []) {
    return graph.nodes.find(node => node.branch === branch && node.cardId === cardId && !excludedIds.includes(node.id)) || null;
  }

  function renderLibrary() {
    const node = activeLibraryNode();
    if (!node || !libraryData) return;
    $("library-branch-label").textContent = `Ветка: ${BRANCHES[node.branch].label}. Общие карточки можно использовать по одному разу в каждой ветке.`;
    for (const tab of document.querySelectorAll("[data-library-collection]")) {
      tab.classList.toggle("is-active", tab.dataset.libraryCollection === activeCollection);
      tab.disabled = tab.dataset.libraryCollection !== "common" && tab.dataset.libraryCollection !== node.branch;
    }
    const categorySelect = $("library-category");
    if (categorySelect.options.length === 1) {
      const knownCategories = new Set();
      for (const category of libraryData.categories) {
        const option = document.createElement("option");
        option.value = category.id;
        option.textContent = category.name;
        categorySelect.append(option);
        knownCategories.add(category.id);
      }
      const unlistedCategories = [...new Set(libraryData.cards.map(card => card.category).filter(id => id && !knownCategories.has(id)))];
      for (const categoryId of unlistedCategories) {
        const option = document.createElement("option");
        option.value = categoryId;
        option.textContent = `${categoryId} (нет в справочнике)`;
        categorySelect.append(option);
      }
    }
    categorySelect.value = activeCategory;
    $("library-dependent").checked = dependentOnly;
    const sibling = node.pairId ? graph.nodes.find(item => item.pairId === node.pairId && item.id !== node.id) : null;
    const visible = libraryData.cards.filter(card =>
      collectionFor(card) === activeCollection &&
      cardIsCompatible(card, node.branch) &&
      (activeCategory === "all" || card.category === activeCategory) &&
      (!dependentOnly || (card.prerequisites || []).length > 0)
    );
    $("library-result-count").textContent = `Карточек: ${visible.length} из ${libraryData.cards.length}`;
    if (!visible.length) {
      libraryCardList.innerHTML = `<div class="library-empty">В этой коллекции пока нет карточек, подходящих для выбранной ветки и фильтров.</div>`;
      return;
    }
    libraryCardList.innerHTML = visible.map(card => {
      const category = libraryData.categories.find(item => item.id === card.category)?.name || card.category || "Без категории";
      const used = usedCardNode(card.id, node.branch, [node.id]);
      const alreadySelected = node.cardId === card.id;
      const pairedId = libraryPairs.get(card.id);
      const pairedCard = pairedId ? getLibraryCard(pairedId) : null;
      const pairedCompatible = pairedCard && cardIsCompatible(pairedCard, node.branch);
      const pairedUsed = pairedCard ? usedCardNode(pairedCard.id, node.branch, [node.id, ...(sibling ? [sibling.id] : [])]) : null;
      const pairButtonDisabled = !pairedCard || !pairedCompatible || !sibling || Boolean(used || pairedUsed);
      const pairLabel = !pairedCard ? "Нет парной карточки" : !pairedCompatible ? "Пара несовместима с формой" : pairedUsed ? "Вторая карточка уже используется" : sibling?.cardId && sibling.cardId !== pairedCard.id ? "Заменить и установить пару" : "Установить обе карточки";
      const usage = used ? "Уже используется в этой ветке" : alreadySelected ? "Уже установлена в этом слоте" : "Свободна в этой ветке";
      const prereq = (card.prerequisites || []).length ? `Зависимая · ${card.prerequisites.length} требований` : "Без предпосылок";
      return `<article class="library-card ${used ? "is-used" : ""}">
        <div class="library-card-heading"><strong>${esc(card.name)}</strong><span class="library-card-category">${esc(category)}</span></div>
        <p class="library-card-description">${esc(card.description)}</p>
        <div class="library-card-meta"><span class="library-chip">${esc(card.status || "без статуса")}</span><span class="library-chip">${esc(prereq)}</span><span class="library-chip ${used ? "used" : ""}">${esc(usage)}</span></div>
        ${pairedCard ? `<div class="library-card-pair">Парная альтернатива: <strong>${esc(pairedCard.name)}</strong>${pairedCard.description ? ` — ${esc(pairedCard.description)}` : ""}</div>` : ""}
        <div class="library-card-actions">
          <button class="primary" type="button" data-select-card="${esc(card.id)}" ${used ? "disabled" : ""}>Выбрать карточку</button>
          <button type="button" data-select-pair="${esc(card.id)}" ${pairButtonDisabled ? "disabled" : ""}>${esc(pairLabel)}</button>
        </div>
      </article>`;
    }).join("");
  }

  async function openLibrary(nodeId) {
    activeLibraryNodeId = nodeId;
    activeCollection = "common";
    activeCategory = "all";
    dependentOnly = false;
    libraryCardList.innerHTML = `<div class="library-empty">Загружаю библиотеку карточек…</div>`;
    libraryDialog.showModal();
    try {
      await loadLibrary();
      renderLibrary();
    } catch (error) {
      libraryCardList.innerHTML = `<div class="library-empty">${esc(error.message || "Не удалось загрузить библиотеку.")}</div>`;
    }
  }

  function assignLibraryCard(node, card) {
    node.cardId = card.id;
    node.title = card.name;
    node.description = card.description || "";
  }

  function selectLibraryCard(cardId, withPair) {
    const node = activeLibraryNode();
    const card = getLibraryCard(cardId);
    if (!node || !card) return;
    if (!cardIsCompatible(card, node.branch)) {
      alert("Эта карточка несовместима с выбранной формой робота.");
      return;
    }
    const sibling = node.pairId ? graph.nodes.find(item => item.pairId === node.pairId && item.id !== node.id) : null;
    const excluded = [node.id, ...(withPair && sibling ? [sibling.id] : [])];
    if (usedCardNode(card.id, node.branch, excluded)) {
      alert("Эта карточка уже используется в выбранной ветке.");
      return;
    }
    let pairedCard = null;
    if (withPair) {
      if (!sibling) { alert("У этого узла не найдена вторая карточка пары."); return; }
      pairedCard = getLibraryCard(libraryPairs.get(card.id));
      if (!pairedCard || !cardIsCompatible(pairedCard, node.branch)) {
        alert("Парная карточка несовместима с выбранной формой робота.");
        return;
      }
      if (usedCardNode(pairedCard.id, node.branch, excluded)) {
        alert("Парная карточка уже используется в другой части этой ветки.");
        return;
      }
      if (sibling.cardId && sibling.cardId !== pairedCard.id) {
        if (!confirm(`Во втором слоте уже установлена карточка «${getLibraryCard(sibling.cardId)?.name || sibling.title}». Заменить её парной карточкой «${pairedCard.name}»?`)) return;
      }
    }
    assignLibraryCard(node, card);
    if (withPair && sibling && pairedCard) assignLibraryCard(sibling, pairedCard);
    markChanged();
    libraryDialog.close();
    render();
  }

  document.querySelectorAll("[data-library-collection]").forEach(tab => tab.addEventListener("click", () => {
    activeCollection = tab.dataset.libraryCollection;
    renderLibrary();
  }));
  $("library-category").addEventListener("change", event => { activeCategory = event.target.value; renderLibrary(); });
  $("library-dependent").addEventListener("change", event => { dependentOnly = event.target.checked; renderLibrary(); });
  libraryCardList.addEventListener("click", event => {
    const single = event.target.closest("[data-select-card]");
    const pair = event.target.closest("[data-select-pair]");
    if (single) selectLibraryCard(single.dataset.selectCard, false);
    if (pair) selectLibraryCard(pair.dataset.selectPair, true);
  });
  $("close-library").addEventListener("click", () => libraryDialog.close());

  document.querySelectorAll("[data-graph-branch]").forEach(tab => tab.addEventListener("click", () => {
    if (activeBranch === tab.dataset.graphBranch) return;
    activeBranch = tab.dataset.graphBranch;
    selectedId = null;
    connectionPointer = null;
    render();
  }));

  transform();
  render();
})();