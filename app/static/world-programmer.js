(() => {
  "use strict";

  const workspace = document.getElementById("programmer-workspace");
  const visiblePath = document.getElementById("programmer-main-connection");
  const previewPath = document.getElementById("programmer-preview-connection");
  const hitPath = document.getElementById("programmer-connection-hit");
  const startNode = document.getElementById("program-node-start");
  const moveNode = document.getElementById("program-node-move");
  const turnNode = document.getElementById("program-node-turn");
  const emptyNode = document.getElementById("program-node-empty");
  const animationNode = document.getElementById("program-node-animation");
  const messageNode = document.getElementById("program-node-message");
  const variableNode = document.getElementById("program-node-variable");
  const branchNode = document.getElementById("program-node-branch");
  const atmosphereNode = document.getElementById("program-node-atmosphere");
  const blockNode = document.getElementById("program-node-block");
  const clusterNode = document.getElementById("program-node-cluster");
  const islandNode = document.getElementById("program-node-island");
  const terrainChunkNode = document.getElementById("program-node-terrain-chunk");
  const terrainHeightNode = document.getElementById("program-node-terrain-height");
  const terrainNoiseNode = document.getElementById("program-node-terrain-noise");
  const terrainSlopeNode = document.getElementById("program-node-terrain-slope");
  const terrainMaterialNode = document.getElementById("program-node-terrain-material");
  const terrainWaterNode = document.getElementById("program-node-terrain-water");
  const terrainSizeNode = document.getElementById("program-node-terrain-size");
  const terrainBuildNode = document.getElementById("program-node-terrain-build");
  if (!workspace || !visiblePath || !previewPath || !startNode || !moveNode || !turnNode || !emptyNode || !animationNode || !messageNode || !variableNode || !branchNode || !atmosphereNode || !blockNode || !clusterNode || !islandNode || !terrainChunkNode || !terrainHeightNode || !terrainNoiseNode || !terrainSlopeNode || !terrainMaterialNode || !terrainWaterNode || !terrainSizeNode || !terrainBuildNode) return;

  function copyFormState(source, target) {
    const sourceFields = source.querySelectorAll("input, select, textarea");
    const targetFields = target.querySelectorAll("input, select, textarea");
    sourceFields.forEach((field, index) => {
      const copy = targetFields[index];
      if (!copy) return;
      if (field instanceof HTMLInputElement) {
        copy.value = field.value;
        if (field.type === "checkbox" || field.type === "radio") {
          copy.checked = field.checked;
          copy.indeterminate = field.indeterminate;
        }
      } else if (field instanceof HTMLSelectElement) {
        copy.selectedIndex = field.selectedIndex;
        Array.from(field.options).forEach((option, optionIndex) => {
          if (copy.options[optionIndex]) copy.options[optionIndex].selected = option.selected;
        });
      } else if (field instanceof HTMLTextAreaElement) {
        copy.value = field.value;
      }
    });
  }

  function cloneNode(source, suffix, left) {
    const clone = source.cloneNode(true);
    copyFormState(source, clone);
    clone.hidden = false;
    clone.id = source.id + "-" + suffix;
    clone.querySelectorAll("[id]").forEach(field => {
      field.id = field.id.replace(source.id, clone.id);
    });
    clone.querySelectorAll("[for]").forEach(field => {
      field.htmlFor = field.htmlFor.replace(source.id, clone.id);
    });
    clone.style.left = left + "px";
    clone.style.top = "210px";
    workspace.appendChild(clone);
    return clone;
  }

  function centerStartNode() {
    startNode.style.left = Math.max(0, (workspace.offsetWidth - startNode.offsetWidth) / 2) + "px";
    startNode.style.top = Math.max(0, (workspace.offsetHeight - startNode.offsetHeight) / 2) + "px";
  }
  centerStartNode();
  [moveNode, turnNode, emptyNode, animationNode, messageNode, variableNode, branchNode, atmosphereNode, blockNode, clusterNode, islandNode, terrainChunkNode, terrainHeightNode, terrainNoiseNode, terrainSlopeNode, terrainMaterialNode, terrainSizeNode, terrainBuildNode].forEach(node => {
    node.hidden = true;
  });
  const nodes = [startNode];
  const actionNodes = [];
  let quickNodeSequence = 0;
  const customFunctionsStorageKey = "devroadmap.world-programmer.v1.functions";
  const isNumberedTestFunction = item =>
    /^(?:тест|test)\\s*[-_]?\\s*\\d+$/i.test(item?.name?.trim() || "");
  let customFunctions = [];
  try {
    const savedFunctions = JSON.parse(localStorage.getItem(customFunctionsStorageKey) || "[]");
    if (Array.isArray(savedFunctions)) customFunctions = savedFunctions.filter(item =>
      item && typeof item.id === "string" && typeof item.name === "string" &&
      !isNumberedTestFunction(item) &&
      Array.isArray(item.commands) && Number.isInteger(item.entryIndex) &&
      item.entryIndex >= 0 && item.entryIndex < item.commands.length);
    localStorage.setItem(customFunctionsStorageKey, JSON.stringify(customFunctions));
  } catch (error) {
    console.warn("Не удалось восстановить библиотеку пользовательских нод:", error);
  }
  let quickMenu = null;
  let quickMenuPosition = null;
  let quickMenuOptions = [];
  let quickMenuActiveIndex = -1;
  let lastWorkspacePointer = null;

  function closeQuickNodeMenu() {
    if (!quickMenu) return;
    quickMenu.remove();
    quickMenu = null;
    quickMenuPosition = null;
    quickMenuOptions = [];
    quickMenuActiveIndex = -1;
  }

  function updateQuickNodeMenuSelection(clientX, clientY) {
    if (!quickMenu || !quickMenuOptions.length) return;
    const rect = quickMenu.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const dx = clientX - centerX;
    const dy = clientY - centerY;
    const distance = Math.hypot(dx, dy);
    const radius = Math.min(rect.width, rect.height) / 2;
    let nextIndex = -1;

    if (quickMenuOptions.length === 1 && distance <= radius) {
      nextIndex = 0;
    } else if (distance >= 18 && distance <= radius) {
      const step = (Math.PI * 2) / quickMenuOptions.length;
      const angle = Math.atan2(dy, dx);
      const relativeAngle = (angle + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
      nextIndex = Math.min(quickMenuOptions.length - 1, Math.floor(relativeAngle / step));
    }

    if (nextIndex === quickMenuActiveIndex) return;
    quickMenuActiveIndex = nextIndex;
    quickMenu.querySelectorAll(".programmer-pie-option").forEach((button, index) => {
      button.classList.toggle("is-active", index === nextIndex);
    });

  }

  const commonNodeCategories = [
    { id: "control", label: "Управление", icon: "⑂", nodes: [
      { kind: "branch", icon: "⑂", label: "Условие", className: "is-branch" },
      { kind: "function-call", icon: "ƒ", label: "Вызов функции", className: "is-function" }
    ] },
    { id: "variables", label: "Переменные", icon: "x=", nodes: [
      { kind: "variable", icon: "x=", label: "Переменная", className: "is-variable" }
    ] },
    { id: "communication", label: "Сообщения", icon: "💬", nodes: [
      { kind: "message", icon: "💬", label: "Сообщение", className: "is-message" }
    ] },
    { id: "utility", label: "Служебные", icon: "◇", nodes: [
      { kind: "empty", icon: "◇", label: "Пустая нода", className: "is-empty" }
    ] }
  ];
  const eventNodeCategories = {
    initialize: [{ id: "preparation", label: "Подготовка", icon: "⚙", nodes: [
      { kind: "atmosphere", icon: "☁", label: "Атмосфера", className: "is-atmosphere" },
      { kind: "block", icon: "▦", label: "Создать блок", className: "is-block" },
      { kind: "cluster", icon: "▦", label: "Собрать большой блок", className: "is-cluster" },
      { kind: "terrain-chunk", icon: "▦", label: "Область: один чанк", className: "is-terrain-chunk" },
      { kind: "terrain-height", icon: "↗", label: "Высота", className: "is-terrain-height" },
      { kind: "terrain-noise", icon: "〰", label: "Шум", className: "is-terrain-noise" },
      { kind: "terrain-slope", icon: "∠", label: "Уклон", className: "is-terrain-slope" },
      { kind: "terrain-material", icon: "◈", label: "Правило породы", className: "is-terrain-material" },
      { kind: "terrain-water", icon: "≈", label: "Уровень воды", className: "is-terrain-water" },
      { kind: "terrain-size", icon: "▦", label: "Правило размера", className: "is-terrain-size" },
      { kind: "terrain-build", icon: "▧", label: "Сборка поверхности", className: "is-terrain-build" },
      { kind: "animation", icon: "▶", label: "Анимация", className: "is-animation" }
    ] }],
    start: [{ id: "startup", label: "Действия запуска", icon: "▶", nodes: [
      { kind: "move", icon: "↗", label: "Движение", className: "is-move" },
      { kind: "turn", icon: "↻", label: "Поворот", className: "is-turn" },
      { kind: "animation", icon: "▶", label: "Анимация", className: "is-animation" }
    ] }],
    update: [{ id: "frame", label: "Действия кадра", icon: "↻", nodes: [
      { kind: "move", icon: "↗", label: "Движение", className: "is-move" },
      { kind: "turn", icon: "↻", label: "Поворот", className: "is-turn" },
      { kind: "animation", icon: "▶", label: "Анимация", className: "is-animation" }
    ] }],
    "fixed-update": [{ id: "physics", label: "Физика", icon: "▦", nodes: [
      { kind: "move", icon: "↗", label: "Движение", className: "is-move" },
      { kind: "turn", icon: "↻", label: "Поворот", className: "is-turn" }
    ] }],
    pause: [{ id: "pause-actions", label: "Обработка паузы", icon: "Ⅱ", nodes: [
      { kind: "message", icon: "💬", label: "Сообщение", className: "is-message" }
    ] }],
    destroy: [{ id: "cleanup", label: "Завершение", icon: "⌫", nodes: [
      { kind: "empty", icon: "◇", label: "Пустая нода", className: "is-empty" }
    ] }]
  };

  function renderQuickNodeMenu(point, options, categoryId = "") {
    const menu = document.createElement("div");
    menu.className = "programmer-pie-menu";
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", categoryId ? "Ноды категории" : "Категории нод");
    const diameter = 420;
    const radius = options.length === 1 ? 0 : 175;
    const sectorAngle = (Math.PI * 2) / options.length;
    options.forEach((option, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "programmer-pie-option " + (option.className || "");
      button.dataset.nodeKind = option.kind;
      button.innerHTML = '<span class="programmer-pie-icon">' + option.icon + '</span><span>' + option.label + '</span>';
      button.setAttribute("aria-label", option.label);
      const angle = -Math.PI / 2 + (index + 0.5) * sectorAngle;
      button.style.left = (50 + Math.cos(angle) * radius / diameter * 100) + "%";
      button.style.top = (50 + Math.sin(angle) * radius / diameter * 100) + "%";
      menu.appendChild(button);
    });
    const left = Math.max(8, Math.min(workspace.offsetWidth - diameter - 8, point.x - diameter / 2));
    const top = Math.max(8, Math.min(workspace.offsetHeight - diameter - 8, point.y - diameter / 2));
    menu.style.left = left + "px";
    menu.style.top = top + "px";
    workspace.appendChild(menu);
    quickMenu = menu;
    quickMenuOptions = options;
    quickMenuActiveIndex = -2;
  }

  function openQuickNodeMenu(clientX, clientY, categoryId = "") {
    closeQuickNodeMenu();
    const area = workspace.getBoundingClientRect();
    const point = {
      x: Math.max(0, Math.min(workspace.offsetWidth, (clientX - area.left) / workspaceZoom)),
      y: Math.max(0, Math.min(workspace.offsetHeight, (clientY - area.top) / workspaceZoom))
    };
    quickMenuPosition = point;
    const categories = [...commonNodeCategories, ...(eventNodeCategories[activeEventId] || [])];
    if (!categoryId) {
      const options = categories.map(category => ({
        kind: "category:" + category.id, icon: category.icon, label: category.label,
        className: "is-category"
      }));
      renderQuickNodeMenu(point, options);
      updateQuickNodeMenuSelection(clientX, clientY);
      return;
    }
    const category = categories.find(item => item.id === categoryId);
    if (!category) return;
    const options = category.nodes.map(item => ({ ...item }));
    options.push({ kind: "back-to-categories", icon: "←", label: "Назад", className: "is-category-back" });
    renderQuickNodeMenu(point, options, categoryId);
    updateQuickNodeMenuSelection(clientX, clientY);
  }

  function configureTestNode(node, number) {
    node.classList.remove("program-node-action");
    node.classList.add("program-node-test");
    const icon = node.querySelector(".program-node-icon");
    const title = node.querySelector(".program-node-header span:not(.program-node-icon)");
    const bodyTitle = node.querySelector(".program-node-body strong");
    const bodyHint = node.querySelector(".program-node-body small");
    if (icon) icon.textContent = number;
    if (title) title.textContent = "Тест " + number;
    if (bodyTitle) bodyTitle.textContent = "Тестовая нода " + number;
    if (bodyHint) bodyHint.textContent = "Демонстрационный элемент";
  }

  function addQuickNode(kind) {
    if (!quickMenu || !quickMenuPosition) return;
    const point = { ...quickMenuPosition };
    closeQuickNodeMenu();
    if (kind.startsWith("category:")) {
      const categoryId = kind.slice("category:".length);
      const area = workspace.getBoundingClientRect();
      const clientX = area.left + point.x * workspaceZoom;
      const clientY = area.top + point.y * workspaceZoom;
      openQuickNodeMenu(clientX, clientY, categoryId);
      return;
    }
    if (kind === "back-to-categories") {
      const area = workspace.getBoundingClientRect();
      openQuickNodeMenu(area.left + point.x * workspaceZoom, area.top + point.y * workspaceZoom);
      return;
    }
    const isFunctionCall = kind === "function-call";
    const isTest = kind.startsWith("test-");
    if (isFunctionCall) {
      const node = createFunctionNode(point);
      if (!node) return;
      selectedNodes.clear();
      selectedNodes.add(node);
      renderNodeSelection();
      draw();
      save();
      return;
    }
    const source = kind === "move" || isTest ? moveNode :
      kind === "turn" ? turnNode : kind === "animation" ? animationNode :
      kind === "message" ? messageNode : kind === "variable" ? variableNode :
      kind === "branch" ? branchNode : kind === "atmosphere" ? atmosphereNode :
      kind === "block" ? blockNode : kind === "cluster" ? clusterNode : kind === "island" ? islandNode :
      kind === "terrain-chunk" ? terrainChunkNode : kind === "terrain-height" ? terrainHeightNode :
      kind === "terrain-noise" ? terrainNoiseNode : kind === "terrain-slope" ? terrainSlopeNode :
      kind === "terrain-material" ? terrainMaterialNode : kind === "terrain-water" ? terrainWaterNode : kind === "terrain-size" ? terrainSizeNode :
      kind === "terrain-build" ? terrainBuildNode : emptyNode;
    const sequence = ++quickNodeSequence;
    const node = cloneNode(source, "quick-" + sequence, 0);
    if (isTest) {
      const number = kind.slice(5);
      node.id = "program-node-test-" + number + "-quick-" + sequence;
      configureTestNode(node, number);
    }
    node.style.left = Math.max(0, Math.min(workspace.offsetWidth - node.offsetWidth, point.x - node.offsetWidth / 2)) + "px";
    node.style.top = Math.max(0, Math.min(workspace.offsetHeight - node.offsetHeight, point.y - node.offsetHeight / 2)) + "px";
    nodes.push(node);
    nodeById.set(node.id, node);
    registerDynamicNode(node);
    if (node.classList.contains("program-node-atmosphere")) applyAtmosphereNode(node);
    selectedNodes.clear();
    selectedNodes.add(node);
    renderNodeSelection();
    draw();
    save();
  }

  // Явно снимаем фокус с поля ввода при клике по другой части редактора.
  // Некоторые обработчики перетаскивания вызывают preventDefault() на pointerdown,
  // из-за чего браузер не выполняет обычный переход фокуса.
  document.addEventListener("pointerdown", event => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) ||
        !active.matches("input, textarea, select")) return;
    if (event.target === active || active.contains(event.target)) return;

    // Отложенный blur выполняется после стандартной обработки pointerdown.
    // Это важно для нативного select: браузер иначе может сохранить ему фокус.
    requestAnimationFrame(() => {
      if (document.activeElement === active) active.blur();
    });
  }, true);

  // Снимаем фокус со всех выпадающих списков нод после выбора значения.
  // Делегированный обработчик покрывает как новые, так и старые ноды.
  document.addEventListener("change", event => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || !workspace.contains(select)) return;
    requestAnimationFrame(() => {
      if (document.activeElement === select) select.blur();
    });
  }, true);

  document.addEventListener("pointermove", event => {
    lastWorkspacePointer = { x: event.clientX, y: event.clientY };
    updateQuickNodeMenuSelection(event.clientX, event.clientY);
  }, { passive: true });

  document.addEventListener("keydown", event => {
    if (event.code !== "Space" || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    const focusedFullscreenButton = target instanceof HTMLElement &&
      (target.id === "programmer-fullscreen" || target.id === "world-runtime-toggle");
    const focusedSelect = target instanceof HTMLSelectElement && workspace.contains(target);
    const editable = target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input, textarea, select"));
    if (editable && !focusedSelect) return;

    // Если нативный select удержал фокус после клика снаружи,
    // пробел должен открыть меню редактора, а не повторно раскрыть список.
    if (focusedSelect) target.blur();

    const pointerInsideViewport = workspaceViewport && lastWorkspacePointer && (() => {
      const rect = workspaceViewport.getBoundingClientRect();
      return lastWorkspacePointer.x >= rect.left && lastWorkspacePointer.x <= rect.right &&
        lastWorkspacePointer.y >= rect.top && lastWorkspacePointer.y <= rect.bottom;
    })();

    // Пока используется Space в редакторе, браузер не должен прокручивать страницу
    // или активировать сфокусированную кнопку.
    if (quickMenu || pointerInsideViewport || focusedFullscreenButton) {
      event.preventDefault();
      event.stopPropagation();
    }

    if (quickMenu || !pointerInsideViewport) return;
    openQuickNodeMenu(lastWorkspacePointer.x, lastWorkspacePointer.y);
  }, true);

  // Выбор фиксируется только при отпускании пробела: пока клавиша зажата,
  // курсор свободно перемещается между пунктами кругового меню.
  document.addEventListener("keyup", event => {
    if (event.code !== "Space" || !quickMenu) return;
    event.preventDefault();
    event.stopPropagation();
    const selectedOption = quickMenuOptions[quickMenuActiveIndex];
    if (selectedOption) addQuickNode(selectedOption.kind);
    else closeQuickNodeMenu();
  }, true);

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && quickMenu) closeQuickNodeMenu();
  });
  document.addEventListener("pointerdown", event => {
    if (quickMenu && !quickMenu.contains(event.target)) closeQuickNodeMenu();
  });
  // Clicking the empty center of the radial menu dismisses it without adding a node.
  document.addEventListener("click", event => {
    if (quickMenu && event.target === quickMenu) closeQuickNodeMenu();
  });

  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const storageKey = "devroadmap.world-programmer.v1";
  const scenesStorageKey = storageKey + ".scenes";
  const worldEvents = [
    { id: "initialize", label: "Инициализация" },
    { id: "start", label: "Запуск" },
    { id: "update", label: "Обновление" },
    { id: "fixed-update", label: "Фиксированное обновление" },
    { id: "pause", label: "Пауза" },
    { id: "destroy", label: "Завершение" }
  ];
  let activeEventId = "initialize";
  const startNodeDescriptions = {
    initialize: "Подготовить мир перед его запуском",
    start: "Выполнить один раз при запуске мира",
    update: "Выполнять каждый кадр, пока мир активен",
    "fixed-update": "Выполнять с фиксированным интервалом времени",
    pause: "Выполнить при переходе мира на паузу",
    destroy: "Выполнить перед завершением мира и очистить ресурсы"
  };
  function updateStartNodeDescription() {
    const description = startNode.querySelector(".program-node-body small");
    if (description) description.textContent = startNodeDescriptions[activeEventId] || "";
  }
  const activeEventStorageKey = storageKey + ".active-event";
  try {
    const savedEventId = localStorage.getItem(activeEventStorageKey);
    if (["initialize", "start", "update", "fixed-update", "pause", "destroy"].includes(savedEventId)) {
      activeEventId = savedEventId;
    }
  } catch (_) {}
  updateStartNodeDescription();
  let scenePrograms = {};
  let refreshWorldPreview = null;
  let dragState = null;
  let wireState = null;
  let edges = [];
  const svgNS = "http://www.w3.org/2000/svg";
  const edgePaths = [visiblePath];
  const selectedNodes = new Set();
  const registeredNodes = new WeakSet();
  let selectionBox = null;
  let selectionState = null;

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
    removable.forEach(node => {
      nodeById.delete(node.id);
      node.remove();
      const index = nodes.indexOf(node);
      if (index !== -1) nodes.splice(index, 1);
    });

    edges = edges.filter(edge => !removedIds.has(edge.from) && !removedIds.has(edge.to));
    if (wireState && removedIds.has(wireState.from)) wireState = null;
    selectedNodes.clear();
    renderNodeSelection();
    draw();
    save();
    return true;
  }

  document.addEventListener("keydown", event => {
    if (event.key !== "Delete" || event.repeat || event.isComposing) return;
    const target = event.target;
    if (target instanceof HTMLElement &&
        (target.isContentEditable || target.matches("input, textarea, select"))) return;
    if (!selectedNodes.size) return;

    event.preventDefault();
    event.stopPropagation();
    deleteSelectedNodes();
  }, true);

  const nodeClipboardKey = storageKey + ".node-clipboard";

  function isEditableTarget(target) {
    return target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input, textarea, select"));
  }

  function getClipboardTemplate(node) {
    return [
      moveNode, turnNode, emptyNode, animationNode, messageNode, variableNode,
      branchNode, atmosphereNode, blockNode, clusterNode, islandNode,
      terrainChunkNode, terrainHeightNode, terrainNoiseNode, terrainSlopeNode,
      terrainMaterialNode, terrainSizeNode, terrainBuildNode
    ].find(template => node.id === template.id || node.id.startsWith(template.id + "-quick-")) || null;
  }

  function copySelectedNodes() {
    const copied = Array.from(selectedNodes).filter(node => node !== startNode);
    if (!copied.length) return false;

    const left = Math.min(...copied.map(node => node.offsetLeft));
    const top = Math.min(...copied.map(node => node.offsetTop));
    const copiedIds = new Set(copied.map(node => node.id));
    const payload = {
      version: 2,
      nodes: copied.map(node => {
        const template = getClipboardTemplate(node);
        const fields = Array.from(node.querySelectorAll("input, select, textarea")).map(field => ({
          value: field.value,
          checked: "checked" in field ? field.checked : undefined
        }));
        return {
          templateId: template?.id || null,
          functionId: node.classList.contains("program-node-function") ? (node.dataset.functionId || "") : "",
          x: node.offsetLeft - left,
          y: node.offsetTop - top,
          fields
        };
      }),
      connections: edges.filter(edge => copiedIds.has(edge.from) && copiedIds.has(edge.to))
        .map(edge => ({
          from: copied.findIndex(node => node.id === edge.from),
          to: copied.findIndex(node => node.id === edge.to),
          fromPort: edge.fromPort || "output"
        }))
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
    if (![1, 2].includes(payload?.version) || !Array.isArray(payload.nodes) || !payload.nodes.length) return false;

    const templates = [
      moveNode, turnNode, emptyNode, animationNode, messageNode, variableNode,
      branchNode, atmosphereNode, blockNode, clusterNode, islandNode,
      terrainChunkNode, terrainHeightNode, terrainNoiseNode, terrainSlopeNode,
      terrainMaterialNode, terrainSizeNode, terrainBuildNode
    ];
    const created = [];

    payload.nodes.forEach((saved, index) => {
      let node = null;
      if (saved.functionId) {
        node = createFunctionNode({ x: 0, y: 0 }, saved.functionId);
      } else {
        let template = saved.templateId
          ? templates.find(item => item.id === saved.templateId)
          : null;

        // Поддержка старого формата буфера версии 1.
        if (!template && payload.version === 1) {
          const legacy = {
            turn: turnNode, animation: animationNode, message: messageNode,
            variable: variableNode, branch: branchNode, atmosphere: atmosphereNode,
            empty: emptyNode, move: moveNode
          };
          template = legacy[saved.type] || null;
        }
        if (!template) return;
        node = cloneNode(template, "quick-" + (++quickNodeSequence), 0);
        nodes.push(node);
        nodeById.set(node.id, node);
        registerDynamicNode(node);
      }

      if (!node) return;
      const fields = Array.from(node.querySelectorAll("input, select, textarea"));
      if (Array.isArray(saved.fields)) {
        fields.forEach((field, fieldIndex) => {
          const state = saved.fields[fieldIndex];
          if (!state) return;
          if (state.value !== undefined) field.value = String(state.value);
          if (state.checked !== undefined && "checked" in field) field.checked = Boolean(state.checked);
        });
      } else if (Array.isArray(saved.values)) {
        fields.forEach((field, fieldIndex) => {
          if (saved.values[fieldIndex] !== undefined) field.value = String(saved.values[fieldIndex]);
        });
      }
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
      if (from && to && from !== to) edges.push({ from: from.id, to: to.id, fromPort: edge.fromPort || "output" });
    });

    selectedNodes.clear();
    created.filter(Boolean).forEach(node => selectedNodes.add(node));
    renderNodeSelection();
    draw();
    save();
    if (status) status.textContent = created.filter(Boolean).length === 1
      ? "Нода вставлена"
      : "Вставлено нод: " + created.filter(Boolean).length;
    return true;
  }

  document.addEventListener("keydown", event => {
    if (event.isComposing || isEditableTarget(event.target)) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

    // Не перехватываем Ctrl+C, если пользователь выделил обычный текст страницы.
    const textSelection = window.getSelection();
    if (textSelection && !textSelection.isCollapsed && textSelection.toString()) return;

    // Физические коды клавиш работают и при русской раскладке.
    const key = event.code;
    if (key === "KeyC" && selectedNodes.size) {
      event.preventDefault();
      event.stopPropagation();
      copySelectedNodes();
    } else if (key === "KeyV") {
      if (pasteCopiedNodes()) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  }, true);

  function nodeRectInWorkspace(node) {
    return {
      left: node.offsetLeft,
      top: node.offsetTop,
      right: node.offsetLeft + node.offsetWidth,
      bottom: node.offsetTop + node.offsetHeight
    };
  }

  function updateSelectionBox(event) {
    if (!selectionState || selectionState.pointerId !== event.pointerId || !selectionBox) return;
    const area = workspace.getBoundingClientRect();
    const x = (event.clientX - area.left) / workspaceZoom;
    const y = (event.clientY - area.top) / workspaceZoom;
    const left = Math.min(selectionState.startX, x);
    const top = Math.min(selectionState.startY, y);
    const width = Math.abs(x - selectionState.startX);
    const height = Math.abs(y - selectionState.startY);
    Object.assign(selectionBox.style, {
      left: left + "px", top: top + "px",
      width: width + "px", height: height + "px"
    });
  }

  function finishSelection(event) {
    if (!selectionState || selectionState.pointerId !== event.pointerId) return;
    const area = workspace.getBoundingClientRect();
    const x = (event.clientX - area.left) / workspaceZoom;
    const y = (event.clientY - area.top) / workspaceZoom;
    const bounds = {
      left: Math.min(selectionState.startX, x),
      top: Math.min(selectionState.startY, y),
      right: Math.max(selectionState.startX, x),
      bottom: Math.max(selectionState.startY, y)
    };
    if (Math.abs(x - selectionState.startX) > 4 || Math.abs(y - selectionState.startY) > 4) {
      if (!selectionState.additive) selectedNodes.clear();
      nodes.forEach(node => {
        const rect = nodeRectInWorkspace(node);
        const intersects = rect.right >= bounds.left && rect.left <= bounds.right &&
          rect.bottom >= bounds.top && rect.top <= bounds.bottom;
        if (intersects) selectedNodes.add(node);
      });
    } else if (!selectionState.additive) {
      selectedNodes.clear();
    }
    selectionBox?.remove();
    selectionBox = null;
    selectionState = null;
    renderNodeSelection();
  }

  workspace.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.target !== workspace) return;
    const area = workspace.getBoundingClientRect();
    selectionState = {
      pointerId: event.pointerId,
      startX: (event.clientX - area.left) / workspaceZoom,
      startY: (event.clientY - area.top) / workspaceZoom,
      additive: event.ctrlKey || event.metaKey || event.shiftKey
    };
    selectionBox = document.createElement("div");
    selectionBox.className = "programmer-selection-box";
    workspace.appendChild(selectionBox);
    workspace.setPointerCapture(event.pointerId);
    updateSelectionBox(event);
    event.preventDefault();
  });
  workspace.addEventListener("pointermove", updateSelectionBox);
  workspace.addEventListener("pointerup", finishSelection);
  workspace.addEventListener("pointercancel", finishSelection);

  const status = document.getElementById("programmer-run-status");
  let workspaceViewport = null;
  let minimap = null;
  let minimapSvg = null;

  function port(node, type) {
    return node.querySelector(`.program-node-port[data-port="${type}"]`) || node.querySelector(".program-node-port-" + type);
  }

  let workspaceZoom = 1;
  const minZoom = 0.4;
  const maxZoom = 1.5;

  function pointFor(element) {
    const area = workspace.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    return {
      x: (rect.left + rect.width / 2 - area.left) / workspaceZoom,
      y: (rect.top + rect.height / 2 - area.top) / workspaceZoom
    };
  }

  function portDirection(node, portElement, fallback) {
    if (!node || !portElement) return fallback;
    const nodeRect = node.getBoundingClientRect();
    const portRect = portElement.getBoundingClientRect();
    const nodeCenter = nodeRect.left + nodeRect.width / 2;
    const portCenter = portRect.left + portRect.width / 2;
    return portCenter < nodeCenter ? -1 : 1;
  }

  function roundedPolyline(points, radius = 12) {
    if (points.length < 2) return "";
    const parts = ["M", points[0].x, points[0].y];

    for (let index = 1; index < points.length - 1; index++) {
      const previous = points[index - 1];
      const corner = points[index];
      const next = points[index + 1];
      const inX = corner.x - previous.x;
      const inY = corner.y - previous.y;
      const outX = next.x - corner.x;
      const outY = next.y - corner.y;
      const inLength = Math.hypot(inX, inY);
      const outLength = Math.hypot(outX, outY);
      const cross = inX * outY - inY * outX;

      if (inLength < 0.001 || outLength < 0.001 || Math.abs(cross) < 0.001) {
        parts.push("L", corner.x, corner.y);
        continue;
      }

      const r = Math.min(radius, inLength / 2, outLength / 2);
      const entry = {
        x: corner.x - inX / inLength * r,
        y: corner.y - inY / inLength * r
      };
      const exit = {
        x: corner.x + outX / outLength * r,
        y: corner.y + outY / outLength * r
      };
      parts.push("L", entry.x, entry.y, "Q", corner.x, corner.y, exit.x, exit.y);
    }

    const last = points[points.length - 1];
    parts.push("L", last.x, last.y);
    return parts.join(" ");
  }

  function curve(a, b, sourceNode, targetNode, sourcePort, targetPort) {
    const sourceDirection = portDirection(sourceNode, sourcePort, 1);
    // Даже во время перетаскивания свободный конец имитирует входной порт: линия подходит к нему слева направо.
    const targetDirection = portDirection(targetNode, targetPort, -1);
    const startStub = { x: a.x + sourceDirection * 24, y: a.y };
    const endStub = { x: b.x + targetDirection * 24, y: b.y };
    const left = Math.min(a.x, b.x, startStub.x, endStub.x);
    const right = Math.max(a.x, b.x, startStub.x, endStub.x);
    const top = Math.min(a.y, b.y);
    const bottom = Math.max(a.y, b.y);
    const area = workspace.getBoundingClientRect();
    // Все координаты маршрута должны быть в локальных координатах SVG.
    // getBoundingClientRect() возвращает экранные координаты с учётом zoom.
    const obstacles = nodes.filter(node => node !== sourceNode && node !== targetNode).map(node => {
      const rect = node.getBoundingClientRect();
      return {
        left: (rect.left - area.left) / workspaceZoom,
        right: (rect.right - area.left) / workspaceZoom,
        top: (rect.top - area.top) / workspaceZoom,
        bottom: (rect.bottom - area.top) / workspaceZoom
      };
    }).filter(rect =>
      rect.right > left + 8 && rect.left < right - 8 &&
      rect.bottom > top - 12 && rect.top < bottom + 12
    );

    // При соединении с нодой слева нельзя вести кривую напрямую:
    // она может пройти под карточками. Обходим обе связанные ноды сверху.
    if (targetNode && b.x < a.x) {
      const sourceRect = sourceNode.getBoundingClientRect();
      const targetRect = targetNode.getBoundingClientRect();
      const lane = Math.max(12, Math.min(
        (sourceRect.top - area.top) / workspaceZoom,
        (targetRect.top - area.top) / workspaceZoom
      ) - 24);
      return roundedPolyline([
        a,
        startStub,
        { x: startStub.x, y: lane },
        { x: endStub.x, y: lane },
        { x: endStub.x, y: b.y },
        b
      ], 12);
    }

    // Если между концами есть другая нода, ведём линию через свободный коридор над ней.
    if (obstacles.length) {
      const lane = Math.max(12, Math.min(...obstacles.map(rect => rect.top)) - 24);
      return roundedPolyline([
        a,
        startStub,
        { x: startStub.x, y: lane },
        { x: endStub.x, y: lane },
        { x: endStub.x, y: b.y },
        b
      ], 12);
    }

    const bend = Math.max(32, Math.min(72, Math.abs(b.x - a.x) * 0.42));
    return "M " + a.x + " " + a.y +
      " C " + (a.x + sourceDirection * bend) + " " + a.y +
      ", " + (b.x + targetDirection * bend) + " " + b.y +
      ", " + b.x + " " + b.y;
  }

  function draw(pointer) {
    while (edgePaths.length < edges.length) {
      const path = document.createElementNS(svgNS, "path");
      visiblePath.parentNode.insertBefore(path, previewPath);
      edgePaths.push(path);
    }
    // Удаляем SVG-пути соединений, которые больше не соответствуют рёбрам.
    // Первый путь — это исходный #programmer-main-connection из HTML.
    // Его нельзя удалять: при повторном добавлении связи он используется как точка вставки.
    // Удаляем только дополнительные пути, созданные динамически.
    while (edgePaths.length > Math.max(1, edges.length)) {
      edgePaths.pop()?.remove();
    }
    edgePaths.forEach((path, index) => {
      const edge = edges[index];
      if (!edge) {
        path.setAttribute("d", "");
        return;
      }
      const from = nodes.find(node => node.id === edge.from);
      const to = nodes.find(node => node.id === edge.to);
      const sourcePort = edge.fromPort || "output";
      path.setAttribute("d", from && to ? curve(pointFor(port(from, sourcePort)), pointFor(port(to, "input")), from, to, port(from, sourcePort), port(to, "input")) : "");
    });
    if (hitPath) hitPath.setAttribute("d", edges[0] ? edgePaths[0].getAttribute("d") : "");

    renderMinimap();
    if (wireState) {
      const from = nodes.find(node => node.id === wireState.from);
      if (!from) return;
      const cursor = pointer || wireState.pointer;
      const sourcePort = wireState.fromPort || "output";
      previewPath.setAttribute("d", curve(pointFor(port(from, sourcePort)), cursor, from, null, port(from, sourcePort), null));
    } else {
      previewPath.setAttribute("d", "");
    }
  }

  function snapshot() {
    const area = workspace.getBoundingClientRect();
    return {
      version: 5,
      functions: customFunctions,
      nodes: nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return {
          id: node.id,
          functionId: node.classList.contains("program-node-function") ? node.dataset.functionId : undefined,
          x: area.width ? (rect.left - area.left) / area.width : 0,
          y: area.height ? (rect.top - area.top) / area.height : 0,
          parameters: Object.fromEntries(Array.from(node.querySelectorAll("input, select, textarea"))
            .filter(field => field.id)
            .map(field => [field.id, {
              value: field.value,
              ...(field.type === "checkbox" || field.type === "radio" ? { checked: field.checked } : {})
            }]))
        };
      }),
      connections: edges.map(edge => ({ from: edge.from, to: edge.to, fromPort: edge.fromPort || "output" }))
    };
  }

  function save() {
    try {
      scenePrograms[activeEventId] = snapshot();
      localStorage.setItem(scenesStorageKey, JSON.stringify(scenePrograms));
    } catch (error) {
      console.warn("Не удалось сохранить сценарий события мира:", error);
    }
    refreshWorldPreview?.();
  }

  function applyProgram(data) {
    if (!data || ![1, 2, 3, 4, 5].includes(data.version) || !Array.isArray(data.nodes)) {
      throw new Error("Некорректный формат программы");
    }

    // Пользовательские ноды входят в файл программы вместе с экземплярами,
    // поэтому их можно восстановить и добавить из обычного меню нод.
    if (Array.isArray(data.functions)) {
      const definitions = new Map(customFunctions.map(item => [item.id, item]));
      data.functions.forEach(item => {
        if (item && typeof item.id === "string" && typeof item.name === "string" &&
            !isNumberedTestFunction(item) &&
            Array.isArray(item.commands) && Number.isInteger(item.entryIndex) &&
            item.entryIndex >= 0 && item.entryIndex < item.commands.length) {
          definitions.set(item.id, item);
        }
      });
      customFunctions = Array.from(definitions.values());
      try {
        localStorage.setItem(customFunctionsStorageKey, JSON.stringify(customFunctions));
      } catch (error) {
        console.warn("Не удалось сохранить библиотеку пользовательских нод:", error);
      }
    }

    data.nodes.forEach(saved => {
      if (!saved || typeof saved.id !== "string" || nodeById.has(saved.id)) return;
      const testMatch = saved.id.match(/^program-node-test-([1-5])-quick-(\d+)$/);
      if (saved.functionId && customFunctions.some(item => item.id === saved.functionId)) {
        const definition = customFunctions.find(item => item.id === saved.functionId);
        const functionNode = document.createElement("article");
        functionNode.className = "program-node program-node-function";
        functionNode.id = saved.id;
        const functionSequence = Number.parseInt(saved.id.split("-").pop(), 10);
        if (Number.isFinite(functionSequence)) quickNodeSequence = Math.max(quickNodeSequence, functionSequence);
        functionNode.dataset.functionId = definition.id;
        functionNode.innerHTML = '<span class="program-node-port program-node-port-input" data-port="input" aria-label="Вход"></span><span class="program-node-port program-node-port-output" data-port="output" aria-label="Выход"></span><header class="program-node-header"><span class="program-node-icon">ƒ</span><span>Вызов ноды</span><span class="program-node-menu">•••</span></header><div class="program-node-body"><strong>Пользовательская нода</strong><select data-role="function-select" aria-label="Выбрать пользовательскую ноду"></select><small>Выполнить выбранную последовательность</small></div>';
        const functionSelect = functionNode.querySelector('[data-role="function-select"]');
        customFunctions.forEach(item => {
          const option = document.createElement("option");
          option.value = item.id;
          option.textContent = item.name;
          functionSelect.appendChild(option);
        });
        functionSelect.value = definition.id;
        functionSelect.addEventListener("change", () => {
          if (functionSelect.value) functionNode.dataset.functionId = functionSelect.value;
          else delete functionNode.dataset.functionId;
          save();
        });
        functionNode.style.left = "0px";
        functionNode.style.top = "0px";
        workspace.appendChild(functionNode);
        nodes.push(functionNode);
        nodeById.set(functionNode.id, functionNode);
        registerDynamicNode(functionNode);
        return;
      }
      const template = testMatch ? moveNode :
        saved.id.startsWith(moveNode.id + "-quick-") ? moveNode :
        saved.id.startsWith(turnNode.id + "-quick-") ? turnNode :
        saved.id.startsWith(animationNode.id + "-quick-") ? animationNode :
        saved.id.startsWith(messageNode.id + "-quick-") ? messageNode :
        saved.id.startsWith(variableNode.id + "-quick-") ? variableNode :
        saved.id.startsWith(branchNode.id + "-quick-") ? branchNode :
        saved.id.startsWith(atmosphereNode.id + "-quick-") ? atmosphereNode :
        saved.id.startsWith(blockNode.id + "-quick-") ? blockNode :
        saved.id.startsWith(clusterNode.id + "-quick-") ? clusterNode :
        saved.id.startsWith(islandNode.id + "-quick-") ? islandNode :
        saved.id.startsWith(terrainChunkNode.id + "-quick-") ? terrainChunkNode :
        saved.id.startsWith(terrainHeightNode.id + "-quick-") ? terrainHeightNode :
        saved.id.startsWith(terrainNoiseNode.id + "-quick-") ? terrainNoiseNode :
        saved.id.startsWith(terrainSlopeNode.id + "-quick-") ? terrainSlopeNode :
        saved.id.startsWith(terrainMaterialNode.id + "-quick-") ? terrainMaterialNode :
        saved.id.startsWith(terrainSizeNode.id + "-quick-") ? terrainSizeNode :
        saved.id.startsWith(terrainBuildNode.id + "-quick-") ? terrainBuildNode :
        saved.id.startsWith(emptyNode.id + "-quick-") ? emptyNode : null;
      if (!template) return;
      const suffix = testMatch ? "quick-" + testMatch[2] : saved.id.slice(template.id.length + 1);
      const dynamicNode = cloneNode(template, suffix, 0);
      if (testMatch) {
        dynamicNode.id = saved.id;
        configureTestNode(dynamicNode, testMatch[1]);
      }
      nodes.push(dynamicNode);
      nodeById.set(dynamicNode.id, dynamicNode);
      registerDynamicNode(dynamicNode);
      const sequence = Number.parseInt(suffix.replace("quick-", ""), 10);
      if (Number.isFinite(sequence)) quickNodeSequence = Math.max(quickNodeSequence, sequence);
    });

    data.nodes.forEach(saved => {
      const node = nodes.find(item => item.id === saved.id);
      if (!node) return;

      if (Number.isFinite(saved.x)) {
        const x = Math.max(0, Math.min(1, saved.x));
        node.style.left = (x * 100) + "%";
      }
      if (Number.isFinite(saved.y)) {
        const y = Math.max(0, Math.min(1, saved.y));
        node.style.top = (y * 100) + "%";
      }

      if (saved.parameters && typeof saved.parameters === "object") {
        Object.entries(saved.parameters).forEach(([id, value]) => {
          const field = node.querySelector("#" + CSS.escape(id));
          if (!field) return;
          // Новый формат хранит value и checked отдельно; старые сохранения со скалярным value поддерживаются.
          const state = value && typeof value === "object" ? value : { value };
          if (state.checked !== undefined && (field.type === "checkbox" || field.type === "radio")) {
            field.checked = Boolean(state.checked);
          }
          if (typeof state.value === "string" || typeof state.value === "number") {
            if (field.tagName === "SELECT" && node.classList.contains("program-node-animation") &&
                !Array.from(field.options).some(option => option.value === String(state.value))) {
              field.dataset.savedValue = String(state.value);
            } else {
              field.value = String(state.value);
            }
          }
        });
      }
    });

    if (data.version === 2 && Array.isArray(data.connections)) {
      edges = data.connections.filter(edge => edge && edge.from === startNode.id && edge.to === moveNode.id).slice(0, 1);
    } else if ([3, 4, 5].includes(data.version) && Array.isArray(data.connections)) {
      const idMap = {
        "program-node-move": moveNode.id,
        "program-node-turn": turnNode.id
      };
      const valid = data.connections.map(edge => edge && ({
        from: idMap[edge.from] || edge.from,
        to: idMap[edge.to] || edge.to,
        fromPort: edge.fromPort === "true" || edge.fromPort === "false" ? edge.fromPort : "output"
      })).filter(edge => edge && nodeById.has(edge.from) && nodeById.has(edge.to) && edge.from !== edge.to &&
        (edge.fromPort === "output" || nodeById.get(edge.from).classList.contains("program-node-branch")));
      edges = valid.filter((edge, index) => valid.findIndex(item => item.from === edge.from && item.fromPort === edge.fromPort) === index);
    }
  }

  function seedInitialTerrainGraph() {
    clearActiveGraph();
    const centerX = Number.parseFloat(startNode.style.left) || workspace.offsetWidth / 2;
    const centerY = Number.parseFloat(startNode.style.top) || workspace.offsetHeight / 2;
    const x0 = Math.max(24, centerX - 705);
    const y0 = Math.max(24, centerY - 180);
    const sequence = [
      { template: atmosphereNode, x: x0 + 240, y: y0 },
      { template: terrainChunkNode, x: x0 + 480, y: y0 },
      { template: terrainHeightNode, x: x0 + 720, y: y0 },
      { template: terrainNoiseNode, x: x0 + 960, y: y0 },
      { template: terrainSlopeNode, x: x0 + 1200, y: y0 + 260 },
      { template: terrainMaterialNode, x: x0 + 960, y: y0 + 260, kind: "small-sand", min: 0, max: 3, slopeMin: 0, slopeMax: 0.8 },
      { template: terrainMaterialNode, x: x0 + 720, y: y0 + 260, kind: "small-dirt", min: 1, max: 5, slopeMin: 0, slopeMax: 0.8 },
      { template: terrainMaterialNode, x: x0 + 480, y: y0 + 260, kind: "small-stone", min: 2, max: 12, slopeMin: 0.2, slopeMax: 1 },
      { template: terrainSizeNode, x: x0 + 360, y: y0 + 260, sizeRule: true },
      { template: terrainWaterNode, x: x0 + 240, y: y0 + 520, waterRule: true },
      { template: terrainBuildNode, x: x0 + 240, y: y0 + 260 }
    ];
    startNode.style.left = x0 + "px";
    startNode.style.top = y0 + "px";
    let previous = startNode;
    sequence.forEach(item => {
      const node = cloneNode(item.template, "quick-" + (++quickNodeSequence), item.x);
      node.style.top = item.y + "px";
      if (item.kind) {
        node.querySelector('[data-role="terrain-material-kind"]').value = item.kind;
        node.querySelector('[data-role="terrain-material-height-min"]').value = String(item.min);
        node.querySelector('[data-role="terrain-material-height-max"]').value = String(item.max);
        node.querySelector('[data-role="terrain-material-slope-min"]').value = String(item.slopeMin);
        node.querySelector('[data-role="terrain-material-slope-max"]').value = String(item.slopeMax);
      }
      if (item.waterRule) {
        node.querySelector('[data-role="terrain-water-level"]').value = "2.5";
      }
      if (item.sizeRule) {
        node.querySelector('[data-role="terrain-size-kind"]').value = "small-stone";
        node.querySelector('[data-role="terrain-size-layer"]').value = "foundation";
        node.querySelector('[data-role="terrain-size-mode"]').value = "large";
        node.querySelector('[data-role="terrain-size-chance"]').value = "100";
      }
      nodes.push(node);
      nodeById.set(node.id, node);
      registerDynamicNode(node);
      edges.push({ from: previous.id, to: node.id, fromPort: "output" });
      previous = node;
    });
    draw();
    renderMinimap();
  }

  function restore() {
    try {
      const savedScenes = localStorage.getItem(scenesStorageKey);
      if (savedScenes) {
        const parsedScenes = JSON.parse(savedScenes);
        if (parsedScenes && typeof parsedScenes === "object" && !Array.isArray(parsedScenes)) {
          scenePrograms = parsedScenes;
        }
      } else {
        // Совместимость с прежней версией: старый единый граф становится инициализацией.
        const legacyProgram = localStorage.getItem(storageKey);
        if (legacyProgram) {
          scenePrograms.initialize = JSON.parse(legacyProgram);
          localStorage.setItem(scenesStorageKey, JSON.stringify(scenePrograms));
        }
      }
      const initialProgram = scenePrograms[activeEventId];
      const hasOnlyStart = initialProgram && Array.isArray(initialProgram.nodes) && initialProgram.nodes.length <= 1;
      const legacyIslandOnly = activeEventId === "initialize" && initialProgram &&
        Array.isArray(initialProgram.nodes) &&
        initialProgram.nodes.some(item => item?.id?.startsWith("program-node-island-quick-")) &&
        !initialProgram.nodes.some(item => item?.id?.includes("program-node-terrain-")) &&
        initialProgram.nodes.every(item => item?.id === startNode.id ||
          item?.id?.startsWith("program-node-island-quick-") ||
          item?.id?.startsWith("program-node-atmosphere-quick-"));
      const seededTerrainGraph = activeEventId === "initialize" &&
        (!initialProgram || hasOnlyStart || legacyIslandOnly);
      if (initialProgram && !legacyIslandOnly && !(activeEventId === "initialize" && hasOnlyStart)) applyProgram(initialProgram);
      else if (activeEventId === "initialize") seedInitialTerrainGraph();
      if (initialProgram && !seededTerrainGraph &&
          !initialProgram.nodes?.some(item => item?.id?.includes("program-node-terrain-"))) centerStartNode();
      save();
    } catch (error) {
      console.warn("Не удалось восстановить сценарии мира:", error);
      if (status) status.textContent = "Не удалось прочитать сохранённый сценарий";
    }
  }

  function clearActiveGraph() {
    selectedNodes.clear();
    closeQuickNodeMenu();
    nodes.slice().forEach(node => {
      if (node !== startNode) node.remove();
    });
    nodes.splice(0, nodes.length, startNode);
    nodeById.clear();
    nodeById.set(startNode.id, startNode);
    edges = [];
    quickNodeSequence = 0;
    centerStartNode();
    renderNodeSelection();
  }

  function switchWorldEvent(nextEventId) {
    if (!worldEvents.some(event => event.id === nextEventId) || nextEventId === activeEventId) return;
    save();
    activeEventId = nextEventId;
    updateStartNodeDescription();
    try { localStorage.setItem(activeEventStorageKey, activeEventId); } catch (_) {}
    clearActiveGraph();
    const savedProgram = scenePrograms[activeEventId];
    if (savedProgram) {
      try {
        applyProgram(savedProgram);
        centerStartNode();
      } catch (error) {
        console.warn("Не удалось открыть сценарий события:", activeEventId, error);
        if (status) status.textContent = "Не удалось открыть сценарий события";
      }
    } else {
      save();
    }
    draw();
    renderMinimap();
    refreshWorldPreview?.();
    if (status) {
      const event = worldEvents.find(item => item.id === activeEventId);
      status.textContent = "Сценарий: " + event.label;
    }
  }

  function exportJson() {
    save();
    const blob = new Blob([JSON.stringify(snapshot(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "robot-program.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  function importJson(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || ""));
        applyProgram(data);
        save();
        draw();
        if (status) status.textContent = "Программа загружена из JSON";
      } catch (error) {
        console.warn("Не удалось импортировать программу:", error);
        if (status) status.textContent = "Ошибка JSON: программа не изменена";
      }
    };
    reader.readAsText(file);
  }

  restore();
  const worldEventSelect = document.getElementById("world-event-select");
  if (worldEventSelect) {
    worldEventSelect.value = activeEventId;
    worldEventSelect.addEventListener("change", () => switchWorldEvent(worldEventSelect.value));
  }

  // Ноды не двигаем автоматически: центрируем только обзор редактора.
  draw();

  const fullscreenButton = document.getElementById("programmer-fullscreen");
  const runtimeToggle = document.getElementById("world-runtime-toggle");

  function syncRuntimeToggle() {
    const enabled = runtimeToggle?.getAttribute("aria-pressed") !== "false";
    runtimeToggle?.classList.toggle("is-on", enabled);
    runtimeToggle?.classList.toggle("is-off", !enabled);
    if (runtimeToggle) {
      runtimeToggle.setAttribute("aria-pressed", String(enabled));
      runtimeToggle.setAttribute("aria-label", enabled ? "Остановить предпросмотр" : "Запустить предпросмотр");
      runtimeToggle.title = enabled ? "Остановить предпросмотр" : "Запустить предпросмотр";
    }
    window.worldRuntime?.setEnabled?.(enabled);
  }

  runtimeToggle?.addEventListener("click", () => {
    const enabled = runtimeToggle.getAttribute("aria-pressed") !== "true";
    runtimeToggle.setAttribute("aria-pressed", String(enabled));
    syncRuntimeToggle();
  });

  window.addEventListener("world-runtime-ready", syncRuntimeToggle);
  if (window.worldRuntime) syncRuntimeToggle();
  const workspaceShell = workspace.closest(".programmer-workspace-shell");
  workspaceViewport = document.getElementById("programmer-viewport");
  const splitLayout = document.getElementById("world-editor-split-layout");
  const splitHandle = document.getElementById("world-editor-hsplit");
  const splitStorageKey = storageKey + ".split";
  let splitDrag = null;
  try {
    const storedRatio = Number(localStorage.getItem(splitStorageKey));
    if (Number.isFinite(storedRatio) && storedRatio >= 0.3 && storedRatio <= 0.75) {
      workspaceShell.style.setProperty("--world-editor-left", (storedRatio * 100) + "%");
    }
  } catch (_) {}

  function setEditorSplit(clientX) {
    if (!splitLayout || !workspaceShell) return;
    const rect = splitLayout.getBoundingClientRect();
    const ratio = Math.max(0.3, Math.min(0.75, (clientX - rect.left) / rect.width));
    workspaceShell.style.setProperty("--world-editor-left", (ratio * 100) + "%");
    requestAnimationFrame(() => { draw(); renderMinimap(); });
    try { localStorage.setItem(splitStorageKey, String(ratio)); } catch (_) {}
  }
  splitHandle?.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    splitDrag = { pointerId: event.pointerId };
    splitHandle.setPointerCapture(event.pointerId);
    document.body.classList.add("world-editor-resizing");
    event.preventDefault();
  });
  splitHandle?.addEventListener("pointermove", event => {
    if (splitDrag && splitDrag.pointerId === event.pointerId) setEditorSplit(event.clientX);
  });
  function finishSplitDrag(event) {
    if (!splitDrag || splitDrag.pointerId !== event.pointerId) return;
    splitDrag = null;
    document.body.classList.remove("world-editor-resizing");
    centerViewportAfterLayout();
  }
  splitHandle?.addEventListener("pointerup", finishSplitDrag);
  splitHandle?.addEventListener("pointercancel", finishSplitDrag);
  splitHandle?.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const rect = splitLayout.getBoundingClientRect();
    const currentRatio = parseFloat(getComputedStyle(workspaceShell).getPropertyValue("--world-editor-left")) / 100 || 0.56;
    setEditorSplit(rect.left + rect.width * currentRatio + (event.key === "ArrowLeft" ? -30 : 30));
  });
  minimap = document.getElementById("programmer-minimap");
  minimapSvg = document.getElementById("programmer-minimap-svg");
  // Сохраняем положение камеры в координатах холста, а не в пикселях окна:
  // так оно корректно восстанавливается и при изменении размера окна.
  const cameraStorageKey = storageKey + ".camera";
  let savedCamera = null;
  let restoringCamera = false;
  let cameraSaveTimer = null;
  try {
    const rawCamera = localStorage.getItem(cameraStorageKey);
    const parsedCamera = rawCamera ? JSON.parse(rawCamera) : null;
    if (parsedCamera && Number.isFinite(parsedCamera.centerX) &&
        Number.isFinite(parsedCamera.centerY) && Number.isFinite(parsedCamera.zoom)) {
      savedCamera = {
        centerX: parsedCamera.centerX,
        centerY: parsedCamera.centerY,
        zoom: Math.max(minZoom, Math.min(maxZoom, parsedCamera.zoom))
      };
    }
  } catch (error) {
    console.warn("Не удалось прочитать положение камеры:", error);
  }

  function saveCameraState() {
    if (restoringCamera || !workspaceViewport || workspaceViewport.clientWidth <= 0) return;
    savedCamera = {
      centerX: (workspaceViewport.scrollLeft + workspaceViewport.clientWidth / 2) / workspaceZoom,
      centerY: (workspaceViewport.scrollTop + workspaceViewport.clientHeight / 2) / workspaceZoom,
      zoom: workspaceZoom
    };
    try {
      localStorage.setItem(cameraStorageKey, JSON.stringify(savedCamera));
    } catch (error) {
      console.warn("Не удалось сохранить положение камеры:", error);
    }
  }

  function scheduleCameraSave() {
    if (restoringCamera) return;
    if (cameraSaveTimer !== null) window.clearTimeout(cameraSaveTimer);
    cameraSaveTimer = window.setTimeout(() => {
      cameraSaveTimer = null;
      saveCameraState();
    }, 140);
  }

  function restoreCameraOrCenter() {
    if (!workspaceViewport || workspaceViewport.clientWidth <= 0 || workspaceViewport.clientHeight <= 0) return false;
    if (!savedCamera) {
      centerViewportOnWorkspace();
      saveCameraState();
      return true;
    }
    restoringCamera = true;
    setWorkspaceZoom(savedCamera.zoom);
    workspaceViewport.scrollLeft = savedCamera.centerX * workspaceZoom - workspaceViewport.clientWidth / 2;
    workspaceViewport.scrollTop = savedCamera.centerY * workspaceZoom - workspaceViewport.clientHeight / 2;
    restoringCamera = false;
    renderMinimap();
    draw();
    return true;
  }

  workspaceViewport?.addEventListener("scroll", scheduleCameraSave, { passive: true });
  window.addEventListener("pagehide", () => {
    if (cameraSaveTimer !== null) window.clearTimeout(cameraSaveTimer);
    cameraSaveTimer = null;
    saveCameraState();
  });


  // Панорамирование рабочей области правой кнопкой мыши.
  let panState = null;
  workspaceViewport?.addEventListener("contextmenu", event => event.preventDefault());
  workspaceViewport?.addEventListener("pointerdown", event => {
    if (event.button !== 2 || event.target.closest("#programmer-minimap")) return;
    panState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: workspaceViewport.scrollLeft,
      scrollTop: workspaceViewport.scrollTop
    };
    workspaceViewport.setPointerCapture(event.pointerId);
    workspaceViewport.classList.add("is-panning");
    event.preventDefault();
  });
  workspaceViewport?.addEventListener("pointermove", event => {
    if (!panState || panState.pointerId !== event.pointerId) return;
    workspaceViewport.scrollLeft = panState.scrollLeft - (event.clientX - panState.startX);
    workspaceViewport.scrollTop = panState.scrollTop - (event.clientY - panState.startY);
    renderMinimap();
    event.preventDefault();
  });
  const stopPan = event => {
    if (!panState || panState.pointerId !== event.pointerId) return;
    panState = null;
    workspaceViewport.classList.remove("is-panning");
    saveCameraState();
  };
  workspaceViewport?.addEventListener("pointerup", stopPan);
  workspaceViewport?.addEventListener("pointercancel", stopPan);
  const zoomSlider = document.getElementById("programmer-zoom");
  const zoomValue = document.getElementById("programmer-zoom-value");

  function setWorkspaceZoom(nextZoom, anchorX, anchorY) {
    if (!workspaceViewport) return;
    const next = Math.max(minZoom, Math.min(maxZoom, Math.round(nextZoom * 100) / 100));
    const old = workspaceZoom;
    if (Math.abs(next - old) < 0.001) return;

    const viewportRect = workspaceViewport.getBoundingClientRect();
    const x = anchorX ?? viewportRect.left + workspaceViewport.clientWidth / 2;
    const y = anchorY ?? viewportRect.top + workspaceViewport.clientHeight / 2;
    const localX = x - viewportRect.left;
    const localY = y - viewportRect.top;
    const contentX = (workspaceViewport.scrollLeft + localX) / old;
    const contentY = (workspaceViewport.scrollTop + localY) / old;

    workspaceZoom = next;
    workspace.style.zoom = String(next);
    workspaceViewport.scrollLeft = contentX * next - localX;
    workspaceViewport.scrollTop = contentY * next - localY;
    if (zoomSlider) zoomSlider.value = String(Math.round(next * 100));
    if (zoomValue) zoomValue.textContent = Math.round(next * 100) + "%";
    draw();
  }

  zoomSlider?.addEventListener("input", () => {
    setWorkspaceZoom(Number(zoomSlider.value) / 100);
    saveCameraState();
  });
  workspaceViewport?.addEventListener("wheel", event => {
    event.preventDefault();
    setWorkspaceZoom(workspaceZoom + (event.deltaY < 0 ? 0.05 : -0.05), event.clientX, event.clientY);
    saveCameraState();
  }, { passive: false });

  centerViewportAfterLayout();
  const minimapNS = "http://www.w3.org/2000/svg";
  let minimapDragging = false;
  let minimapBackground = null;
  let minimapViewport = null;
  const minimapEdgePaths = [];
  const minimapNodeRects = [];

  function renderMinimap() {
    if (!minimapSvg || !workspaceViewport) return;
    const mapWidth = 180;
    const mapHeight = 112;
    // Мини-карта использует реальные размеры холста без CSS zoom.
    const contentWidth = Math.max(1, workspace.offsetWidth);
    const contentHeight = Math.max(1, workspace.offsetHeight);
    const scaleX = mapWidth / contentWidth;
    const scaleY = mapHeight / contentHeight;

    // Постоянные SVG-элементы переиспользуются: обновляем атрибуты вместо
    // полного удаления и повторного создания DOM при каждом движении.
    if (!minimapBackground) {
      minimapBackground = document.createElementNS(minimapNS, "rect");
      minimapBackground.setAttribute("width", mapWidth);
      minimapBackground.setAttribute("height", mapHeight);
      minimapBackground.setAttribute("rx", "7");
      minimapBackground.setAttribute("class", "programmer-minimap-bg");
      minimapSvg.appendChild(minimapBackground);
    }

    while (minimapEdgePaths.length < edges.length) {
      const line = document.createElementNS(minimapNS, "path");
      line.setAttribute("class", "programmer-minimap-edge");
      minimapSvg.insertBefore(line, minimapNodeRects[0] || minimapViewport);
      minimapEdgePaths.push(line);
    }
    while (minimapEdgePaths.length > edges.length) {
      minimapEdgePaths.pop()?.remove();
    }
    edges.forEach((edge, index) => {
      const from = nodeById.get(edge.from);
      const to = nodeById.get(edge.to);
      const line = minimapEdgePaths[index];
      if (!from || !to) {
        line.setAttribute("d", "");
        return;
      }
      line.setAttribute("d", `M ${(from.offsetLeft + from.offsetWidth / 2) * scaleX} ${(from.offsetTop + from.offsetHeight / 2) * scaleY} L ${(to.offsetLeft + to.offsetWidth / 2) * scaleX} ${(to.offsetTop + to.offsetHeight / 2) * scaleY}`);
    });

    while (minimapNodeRects.length < nodes.length) {
      const rect = document.createElementNS(minimapNS, "rect");
      rect.setAttribute("rx", "2");
      minimapSvg.insertBefore(rect, minimapViewport);
      minimapNodeRects.push(rect);
    }
    while (minimapNodeRects.length > nodes.length) {
      minimapNodeRects.pop()?.remove();
    }
    nodes.forEach((node, index) => {
      const rect = minimapNodeRects[index];
      rect.setAttribute("x", node.offsetLeft * scaleX);
      rect.setAttribute("y", node.offsetTop * scaleY);
      rect.setAttribute("width", Math.max(3, node.offsetWidth * scaleX));
      rect.setAttribute("height", Math.max(3, node.offsetHeight * scaleY));
      rect.setAttribute("class", "programmer-minimap-node" + (node === startNode ? " is-start" : ""));
    });

    if (!minimapViewport) {
      minimapViewport = document.createElementNS(minimapNS, "rect");
      minimapViewport.setAttribute("class", "programmer-minimap-viewport");
      minimapSvg.appendChild(minimapViewport);
    }
    // scrollLeft/clientWidth измеряются в экранных пикселях с учётом zoom.
    minimapViewport.setAttribute("x", (workspaceViewport.scrollLeft / workspaceZoom) * scaleX);
    minimapViewport.setAttribute("y", (workspaceViewport.scrollTop / workspaceZoom) * scaleY);
    minimapViewport.setAttribute("width", Math.min(mapWidth, (workspaceViewport.clientWidth / workspaceZoom) * scaleX));
    minimapViewport.setAttribute("height", Math.min(mapHeight, (workspaceViewport.clientHeight / workspaceZoom) * scaleY));
  }

  function moveViewportFromMinimap(event) {
    if (!minimapSvg || !workspaceViewport) return;
    const rect = minimapSvg.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    // Координаты клика переводим из мини-карты в координаты холста,
    // затем учитываем текущий масштаб редактора.
    workspaceViewport.scrollLeft = x * workspace.offsetWidth * workspaceZoom - workspaceViewport.clientWidth / 2;
    workspaceViewport.scrollTop = y * workspace.offsetHeight * workspaceZoom - workspaceViewport.clientHeight / 2;
    renderMinimap();
  }

  minimap?.addEventListener("pointerdown", event => {
    minimapDragging = true;
    minimap.setPointerCapture(event.pointerId);
    moveViewportFromMinimap(event);
  });
  minimap?.addEventListener("pointermove", event => {
    if (minimapDragging) moveViewportFromMinimap(event);
  });
  minimap?.addEventListener("pointerup", () => { minimapDragging = false; saveCameraState(); });
  minimap?.addEventListener("pointercancel", () => { minimapDragging = false; });
  workspaceViewport?.addEventListener("scroll", renderMinimap, { passive: true });



  fullscreenButton?.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement === workspaceShell) {
        await document.exitFullscreen();
      } else if (!document.fullscreenElement && workspaceShell?.requestFullscreen) {
        await workspaceShell.requestFullscreen();
      }
    } catch (error) {
      console.warn("Не удалось переключить полноэкранный режим:", error);
      if (status) status.textContent = "Не удалось открыть редактор на весь экран";
    }
  });
  function syncFullscreenButton() {
    const active = document.fullscreenElement === workspaceShell;
    if (!fullscreenButton) return;
    fullscreenButton.innerHTML = active
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
    fullscreenButton.setAttribute("aria-label", active ? "Выйти из полноэкранного режима" : "На весь экран");
    fullscreenButton.title = active ? "Выйти из полноэкранного режима" : "На весь экран";
    fullscreenButton.setAttribute("aria-pressed", String(active));
    
    centerViewportAfterLayout();
  }

  document.addEventListener("fullscreenchange", syncFullscreenButton);
  syncFullscreenButton();

  document.getElementById("programmer-export-json")?.addEventListener("click", exportJson);
  const importInput = document.getElementById("programmer-import-file");
  document.getElementById("programmer-import-json")?.addEventListener("click", () => importInput?.click());
  importInput?.addEventListener("change", () => {
    if (importInput.files && importInput.files[0]) importJson(importInput.files[0]);
    importInput.value = "";
  });

  function syncObjectAnimationOptions(names) {
    if (!Array.isArray(names) || !names.length) return;
    const selects = [animationNode.querySelector("select"),
      ...nodes.filter(node => node.classList.contains("program-node-animation"))
        .map(node => node.querySelector("select"))].filter(Boolean);
    selects.forEach(select => {
      const selected = select.value || select.dataset.savedValue || "";
      select.replaceChildren();
      names.forEach(name => {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = name;
        select.appendChild(option);
      });
      select.value = names.includes(selected) ? selected : names[0];
      delete select.dataset.savedValue;
    });
    animationNode.querySelector(".program-node-body small").textContent =
      names.length + " анимаций доступно";
  }

  window.addEventListener("devroadmap:object-animations-ready", event => {
    syncObjectAnimationOptions(event.detail?.names);
  });

  function buildCommands() {
    function parseNodeValue(value) {
      const trimmed = String(value).trim();
      if (/^-?(?:\\d+\\.?\\d*|\\.\\d+)$/.test(trimmed)) return Number(trimmed);
      return trimmed;
    }
    function outgoing(nodeId, portName = "output") {
      return edges.find(edge => edge.from === nodeId && (edge.fromPort || "output") === portName)?.to || null;
    }
    function resolveExecutable(nodeId, portName = "output") {
      let current = outgoing(nodeId, portName);
      const seen = new Set();
      while (current) {
        if (seen.has(current)) return null;
        seen.add(current);
        const node = nodeById.get(current);
        if (!node) return null;
        if (!node.classList.contains("program-node-empty")) return current;
        current = outgoing(current, "output");
      }
      return null;
    }

    // Снимок всех реальных соединений, достижимых от стартовой ноды.
    // Проходим и через пустые ноды, так как они тоже являются частью маршрута.
    const reachableConnections = [];
    const visitedGraphNodes = new Set([startNode.id]);
    const graphPending = [startNode.id];
    while (graphPending.length) {
      const from = graphPending.pop();
      edges.forEach(edge => {
        if (edge.from !== from) return;
        reachableConnections.push({
          from: edge.from,
          fromPort: edge.fromPort || "output",
          to: edge.to,
          toPort: edge.toPort || "input"
        });
        if (edge.to && !visitedGraphNodes.has(edge.to)) {
          visitedGraphNodes.add(edge.to);
          graphPending.push(edge.to);
        }
      });
    }
    reachableConnections.sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b))
    );
    const connectionSignature = JSON.stringify(reachableConnections);

    const entryId = resolveExecutable(startNode.id);
    if (!entryId) return { commands: [], entryIndex: -1, connectionSignature };
    const reachable = new Set();
    const pending = [entryId];
    while (pending.length) {
      const id = pending.pop();
      if (!id || reachable.has(id)) continue;
      const node = nodeById.get(id);
      if (!node || node.classList.contains("program-node-empty")) continue;
      reachable.add(id);
      if (node.classList.contains("program-node-branch")) {
        const yes = resolveExecutable(id, "true");
        const no = resolveExecutable(id, "false");
        if (!yes || !no) throw new Error("Подключи обе ветки ноды условия: «Да» и «Нет»");
        pending.push(yes, no);
      } else {
        const next = resolveExecutable(id);
        if (next) pending.push(next);
      }
    }

    const ids = [...reachable];
    const indexById = new Map(ids.map((id, index) => [id, index]));
    const commands = ids.map(id => {
      const node = nodeById.get(id);
      if (node.classList.contains("program-node-function")) {
        const functionId = node.querySelector('[data-role="function-select"]')?.value || node.dataset.functionId;
        const definition = customFunctions.find(item => item.id === functionId);
        if (!definition) throw new Error("Выбери пользовательскую ноду из списка");
        node.dataset.functionId = definition.id;
        return { type: "jump", nodeId: id, nextIndex: indexById.get(resolveExecutable(id)) ?? -1, functionDefinition: definition };
      }
      if (node.classList.contains("program-node-island")) {
        const read = (role, fallback) => node.querySelector('[data-role="' + role + '"]')?.value ?? fallback;
        return { type: "island", nodeId: id, radius: Math.max(3, Math.min(14, Number(read("island-radius", 7)) || 7)), height: Math.max(2, Math.min(7, Number(read("island-height", 3)) || 3)), roughness: Math.max(0, Math.min(100, Number(read("island-roughness", 25)) || 0)), waterLevel: Math.max(-3, Math.min(4, Number(read("island-water", 0)) || 0)), depth: Math.max(1, Math.min(6, Number(read("island-depth", 3)) || 3)), seed: Math.max(1, Math.min(999999, Number(read("island-seed", 1)) || 1)), nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      const terrainValue = role => node.querySelector('[data-role="' + role + '"]')?.value;
      const terrainNumber = (role, fallback) => {
        const value = Number(terrainValue(role) ?? fallback);
        return Number.isFinite(value) ? value : fallback;
      };
      if (node.classList.contains("program-node-terrain-chunk")) {
        const size = Number(terrainValue("terrain-chunk-size") || 16);
        return { type: "terrain-chunk", nodeId: id, size: [8, 16, 32].includes(size) ? size : 16,
          chunkX: Math.max(-999, Math.min(999, Math.round(terrainNumber("terrain-chunk-x", 0)))),
          chunkZ: Math.max(-999, Math.min(999, Math.round(terrainNumber("terrain-chunk-z", 0)))),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-terrain-height")) {
        return { type: "terrain-height", nodeId: id,
          base: Math.max(1, Math.min(10, terrainNumber("terrain-height-base", 3))),
          amplitude: Math.max(0, Math.min(6, terrainNumber("terrain-height-amplitude", 2.5))),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-terrain-noise")) {
        return { type: "terrain-noise", nodeId: id,
          scale: Math.max(0.03, Math.min(1, terrainNumber("terrain-noise-scale", 0.12))),
          strength: Math.max(0, Math.min(3, terrainNumber("terrain-noise-strength", 1))),
          seed: Math.max(1, Math.min(999999, Math.round(terrainNumber("terrain-noise-seed", 21)))),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-terrain-slope")) {
        return { type: "terrain-slope", nodeId: id,
          influence: Math.max(0, Math.min(2, terrainNumber("terrain-slope-influence", 1))),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-terrain-material")) {
        const kind = ["small-sand", "small-dirt", "small-stone"].includes(terrainValue("terrain-material-kind"))
          ? terrainValue("terrain-material-kind") : "small-dirt";
        return { type: "terrain-material", nodeId: id, kind,
          heightMin: terrainNumber("terrain-material-height-min", 0),
          heightMax: terrainNumber("terrain-material-height-max", 3),
          slopeMin: Math.max(0, Math.min(1, terrainNumber("terrain-material-slope-min", 0))),
          slopeMax: Math.max(0, Math.min(1, terrainNumber("terrain-material-slope-max", 1))),
          blend: Math.max(0.1, Math.min(4, terrainNumber("terrain-material-blend", 1))),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-terrain-water")) {
        return { type: "terrain-water", nodeId: id,
          level: Math.max(1, Math.min(16, terrainNumber("terrain-water-level", 2.5))),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-terrain-size")) {
        const kind = ["small-sand", "small-dirt", "small-stone", "small-water"].includes(terrainValue("terrain-size-kind"))
          ? terrainValue("terrain-size-kind") : "small-stone";
        const layer = ["surface", "foundation", "both"].includes(terrainValue("terrain-size-layer"))
          ? terrainValue("terrain-size-layer") : "foundation";
        const size = terrainValue("terrain-size-mode") === "large" ? "large" : "small";
        return { type: "terrain-size", nodeId: id, kind, layer, size,
          probability: Math.max(0, Math.min(100, terrainNumber("terrain-size-chance", 100))),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-terrain-build")) {
        return { type: "terrain-build", nodeId: id,
          depth: Math.max(1, Math.min(8, Math.round(terrainNumber("terrain-build-depth", 3)))),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }

      if (node.classList.contains("program-node-cluster")) {
        const blockKind = node.querySelector('[data-role="cluster-kind"]')?.value || "small-sand";
        return { type: "cluster", nodeId: id, blockKind,
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-block")) {
        const blockKind = node.querySelector('[data-role="block-kind"]')?.value || "small-sand";
        return { type: "block", nodeId: id, blockKind,
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-atmosphere")) {
        const skyColor = node.querySelector('[data-role="atmosphere-sky"]')?.value || "#9bbbd4";
        const fogEnabled = Boolean(node.querySelector('[data-role="atmosphere-fog"]')?.checked);
        const fogDistance = Math.max(20, Math.min(160, Number(node.querySelector('[data-role="atmosphere-distance"]')?.value) || 72));
        const ambientIntensity = Math.max(0, Math.min(3, Number(node.querySelector('[data-role="atmosphere-ambient"]')?.value) || 0));
        const sunColor = node.querySelector('[data-role="atmosphere-sun-color"]')?.value || "#ffffff";
        const sunIntensity = Math.max(0, Math.min(4, Number(node.querySelector('[data-role="atmosphere-sun"]')?.value) || 0));
        return { type: "atmosphere", nodeId: id, skyColor, fogEnabled, fogDistance,
          ambientIntensity, sunColor, sunIntensity,
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-branch")) {
        const variable = (node.querySelector('[data-role="variable-name"]')?.value || "").trim();
        const operator = node.querySelector('[data-role="condition-operator"]')?.value || "==";
        const rawValue = (node.querySelector('[data-role="condition-value"]')?.value || "").trim();
        if (!variable) throw new Error("Укажи имя переменной в ноде условия");
        if (!/^[a-zA-Zа-яА-ЯёЁ_][a-zA-Zа-яА-ЯёЁ0-9_]*$/.test(variable)) throw new Error("Некорректное имя переменной в условии");
        if (!rawValue) throw new Error("Укажи значение для сравнения");
        return { type: "branch", nodeId: id, variable, operator, value: parseNodeValue(rawValue),
          trueIndex: indexById.get(resolveExecutable(id, "true")) ?? -1,
          falseIndex: indexById.get(resolveExecutable(id, "false")) ?? -1 };
      }
      if (node.classList.contains("program-node-variable")) {
        const name = (node.querySelector('[data-role="variable-name"]')?.value || "").trim();
        const rawValue = (node.querySelector('[data-role="variable-value"]')?.value || "").trim();
        if (!name) throw new Error("Укажи имя переменной");
        if (!/^[a-zA-Zа-яА-ЯёЁ_][a-zA-Zа-яА-ЯёЁ0-9_]*$/.test(name)) throw new Error("Имя переменной: буквы, цифры и подчёркивание");
        if (!rawValue) throw new Error("Укажи значение переменной");
        const scope = node.querySelector('[data-role="variable-scope"]')?.value === "local" ? "local" : "global";
        return { type: "set", nodeId: id, scope, name, value: parseNodeValue(rawValue),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-turn")) {
        return { type: "turn", nodeId: id, direction: node.querySelector("select")?.value === "left" ? "left" : "right",
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-animation")) {
        const name = node.querySelector("select")?.value || "";
        if (!name) throw new Error("Выбери анимацию персонажа");
        return { type: "animation", nodeId: id, name, nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-message")) {
        const message = (node.querySelector("textarea")?.value || "").trim();
        if (!message) throw new Error("Напиши сообщение для персонажа");
        return { type: "say", nodeId: id, text: message.slice(0, 120),
          nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      if (node.classList.contains("program-node-action")) {
        const field = node.querySelector('input[type="number"]');
        const parsed = Number.parseInt(field?.value || "1", 10);
        const count = Number.isFinite(parsed) ? Math.max(1, Math.min(99, parsed)) : 1;
        if (field) field.value = String(count);
        return { type: "move", nodeId: id, count, nextIndex: indexById.get(resolveExecutable(id)) ?? -1 };
      }
      return null;
    }).filter(Boolean);
    for (let index = 0; index < commands.length; index++) {
      const command = commands[index];
      if (command.type !== "jump" || !command.functionDefinition) continue;
      const definition = command.functionDefinition;
      if (!Array.isArray(definition.commands) || !Number.isInteger(definition.entryIndex) ||
          definition.entryIndex < 0 || definition.entryIndex >= definition.commands.length) {
        throw new Error("У пользовательской ноды повреждена внутренняя программа");
      }
      const hasOwnMaterialRules = definition.commands.some(item => item.type === "terrain-material");
      // Если функция содержит правила пород, ставим перед её входом служебную
      // команду сброса. Все индексы внутренних переходов считаем от nestedOffset.
      const resetIndex = commands.length;
      const nestedOffset = resetIndex + (hasOwnMaterialRules ? 1 : 0);
      if (hasOwnMaterialRules) {
        commands.push({
          type: "terrain-material-reset",
          nodeId: command.nodeId + "::__material-reset",
          nextIndex: nestedOffset + definition.entryIndex
        });
      }
      // После последней внутренней ноды управление возвращается в граф вызывающей ноды.
      const continuationIndex = command.nextIndex;
      // Старые сохранённые функции ещё не содержат outputIndex/outputPort.
      // Для них продолжаем выполнение из всех конечных выходов, иначе
      // программа обрывается внутри пользовательской ноды.
      const hasExplicitOutput = Number.isInteger(definition.outputIndex) &&
        definition.outputIndex >= 0 && definition.outputIndex < definition.commands.length;
      const nested = definition.commands.map((item, nestedIndex) => {
        const copy = { ...item, nodeId: command.nodeId + "::" + nestedIndex };
        const isDefinedOutput = hasExplicitOutput && nestedIndex === definition.outputIndex;
        if (copy.type === "branch") {
          copy.trueIndex = Number.isInteger(copy.trueIndex) && copy.trueIndex >= 0
            ? copy.trueIndex + nestedOffset
            : (!hasExplicitOutput || (isDefinedOutput && definition.outputPort === "true"))
              ? continuationIndex : -1;
          copy.falseIndex = Number.isInteger(copy.falseIndex) && copy.falseIndex >= 0
            ? copy.falseIndex + nestedOffset
            : (!hasExplicitOutput || (isDefinedOutput && definition.outputPort === "false"))
              ? continuationIndex : -1;
        } else if (Number.isInteger(copy.nextIndex)) {
          copy.nextIndex = copy.nextIndex >= 0
            ? copy.nextIndex + nestedOffset
            : (!hasExplicitOutput || (isDefinedOutput && definition.outputPort === "output"))
              ? continuationIndex : -1;
        }
        return copy;
      });
      delete command.functionDefinition;
      command.nextIndex = hasOwnMaterialRules
        ? resetIndex
        : nestedOffset + definition.entryIndex;
      commands.push(...nested);
    }
    const entryIndex = indexById.get(entryId) ?? -1;
    const visitState = new Uint8Array(commands.length);
    let hasCycle = false;
    function visit(index) {
      if (!Number.isInteger(index) || index < 0 || index >= commands.length || hasCycle) return;
      if (visitState[index] === 1) {
        hasCycle = true;
        return;
      }
      if (visitState[index] === 2) return;
      visitState[index] = 1;
      const command = commands[index];
      const next = command.type === "branch"
        ? [command.trueIndex, command.falseIndex]
        : [command.nextIndex];
      next.forEach(visit);
      visitState[index] = 2;
    }
    visit(entryIndex);
    return { commands, entryIndex, hasCycle, connectionSignature };
  }
  function nodeTypeForFunction(node) {
    if (node.classList.contains("program-node-island")) return "island";
    if (node.classList.contains("program-node-branch")) return "branch";
    if (node.classList.contains("program-node-atmosphere")) return "atmosphere";
    if (node.classList.contains("program-node-terrain-chunk")) return "terrain-chunk";
    if (node.classList.contains("program-node-terrain-height")) return "terrain-height";
    if (node.classList.contains("program-node-terrain-noise")) return "terrain-noise";
    if (node.classList.contains("program-node-terrain-slope")) return "terrain-slope";
    if (node.classList.contains("program-node-terrain-material")) return "terrain-material";
    if (node.classList.contains("program-node-terrain-water")) return "terrain-water";
    if (node.classList.contains("program-node-terrain-size")) return "terrain-size";
    if (node.classList.contains("program-node-terrain-build")) return "terrain-build";
    if (node.classList.contains("program-node-block")) return "block";
    if (node.classList.contains("program-node-cluster")) return "cluster";
    if (node.classList.contains("program-node-variable")) return "variable";
    if (node.classList.contains("program-node-turn")) return "turn";
    if (node.classList.contains("program-node-animation")) return "animation";
    if (node.classList.contains("program-node-message")) return "message";
    if (node.classList.contains("program-node-empty")) return "empty";
    if (node.classList.contains("program-node-action")) return "move";
    return null;
  }

  function refreshFunctionNodeSelects() {
    workspace.querySelectorAll('.program-node-function [data-role="function-select"]').forEach(select => {
      const previousId = select.value || select.closest(".program-node-function")?.dataset.functionId || "";
      const options = customFunctions.map(item => {
        const option = document.createElement("option");
        option.value = item.id;
        option.textContent = item.name;
        return option;
      });
      select.replaceChildren(...options);
      const hasPrevious = customFunctions.some(item => item.id === previousId);
      const selectedId = hasPrevious ? previousId : (customFunctions[0]?.id || "");
      select.value = selectedId;
      select.disabled = customFunctions.length === 0;
      const node = select.closest(".program-node-function");
      if (node) {
        if (selectedId) node.dataset.functionId = selectedId;
        else delete node.dataset.functionId;
      }
    });
    save();
  }

  function createFunctionNode(point, savedFunctionId = "") {
    const node = document.createElement("article");
    node.className = "program-node program-node-function";
    node.id = "program-node-function-quick-" + (++quickNodeSequence);
    const selectedId = customFunctions.some(item => item.id === savedFunctionId)
      ? savedFunctionId : (customFunctions[0]?.id || "");
    if (selectedId) node.dataset.functionId = selectedId;
    const options = customFunctions.map(item =>
      '<option value="' + item.id.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;") + '">' +
      item.name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") + '</option>'
    ).join("");
    node.innerHTML = '<span class="program-node-port program-node-port-input" data-port="input" aria-label="Вход"></span><span class="program-node-port program-node-port-output" data-port="output" aria-label="Выход"></span><header class="program-node-header"><span class="program-node-icon">ƒ</span><span>Вызов ноды</span><span class="program-node-menu">•••</span></header><div class="program-node-body"><strong>Пользовательская нода</strong><select data-role="function-select" aria-label="Выбрать пользовательскую ноду">' +
      (options || '<option value="">Нет сохранённых нод</option>') + '</select><small>Выполнить выбранную последовательность</small></div>';
    const select = node.querySelector('[data-role="function-select"]');
    if (select) {
      select.value = selectedId;
      select.disabled = customFunctions.length === 0;
      select.addEventListener("change", () => {
        if (select.value) node.dataset.functionId = select.value;
        else delete node.dataset.functionId;
        save();
      });
    }
    node.style.left = Math.max(0, Math.min(workspace.offsetWidth - 210, point.x - 105)) + "px";
    node.style.top = Math.max(0, Math.min(workspace.offsetHeight - 140, point.y - 70)) + "px";
    workspace.appendChild(node);
    nodes.push(node);
    nodeById.set(node.id, node);
    registerDynamicNode(node);
    return node;
  }

  function createFunctionFromSelection(requestedName) {
    const selected = Array.from(selectedNodes).filter(node => node !== startNode);
    if (!selected.length) {
      if (status) status.textContent = "Выдели ноды, из которых нужно создать функцию";
      return;
    }
    if (selected.some(node => node.classList.contains("program-node-function"))) {
      if (status) status.textContent = "Пока нельзя включать пользовательские функции в другие функции";
      return;
    }
    const selectedIds = new Set(selected.map(node => node.id));
    const entries = edges.filter(edge => selectedIds.has(edge.to) && !selectedIds.has(edge.from));
    if (entries.length !== 1) {
      if (status) status.textContent = "Для функции нужна одна входная нода — выдели одну связанную последовательность";
      return;
    }
    // Выход определяется так же, как вход: по единственному соединению,
    // пересекающему границу выделенной группы наружу.
    const exits = edges.filter(edge => selectedIds.has(edge.from) && !selectedIds.has(edge.to));
    if (exits.length !== 1) {
      if (status) status.textContent = "Для функции нужен один выход — соедини последнюю ноду с продолжением программы";
      return;
    }
    if (typeof requestedName !== "string") {
      openFunctionNameDialog();
      return;
    }
    const name = requestedName;
    const cleanName = name.trim().slice(0, 40);
    if (!cleanName) {
      if (status) status.textContent = "Укажи название функции";
      return;
    }

    const savedMap = new Map(nodeById);
    const savedEdges = edges;
    const tempNodes = selected.map((original, index) => {
      const clone = original.cloneNode(true);
      // cloneNode не гарантирует перенос изменённых пользователем свойств
      // value/checked/selected. Компиляция функции должна читать именно
      // текущее состояние выделенных нод, а не значения из HTML-шаблонов.
      copyFormState(original, clone);
      clone.id = "custom-function-node-" + index;
      clone.dataset.functionSource = nodeTypeForFunction(original) || "";
      return clone;
    });
    const tempIdByOriginal = new Map(selected.map((original, index) => [original.id, tempNodes[index].id]));
    const tempEntryId = tempIdByOriginal.get(entries[0].to);
    const exit = exits[0];
    const tempExitId = tempIdByOriginal.get(exit.from);
    const tempEdges = [{ from: startNode.id, to: tempEntryId }];
    edges.forEach(edge => {
      if (selectedIds.has(edge.from) && selectedIds.has(edge.to)) {
        tempEdges.push({ from: tempIdByOriginal.get(edge.from), to: tempIdByOriginal.get(edge.to), fromPort: edge.fromPort || "output" });
      }
    });
    let plan;
    try {
      nodeById.clear();
      nodeById.set(startNode.id, startNode);
      tempNodes.forEach(node => nodeById.set(node.id, node));
      edges = tempEdges;
      plan = buildCommands();
      const executableCount = selected.filter(node => !node.classList.contains("program-node-empty")).length;
      if (!plan.commands.length || plan.commands.length !== executableCount) {
        throw new Error("Выделенные ноды должны образовывать одну связанную программу без отдельных фрагментов");
      }
    } catch (error) {
      if (status) status.textContent = error.message || "Не удалось создать функцию";
      return;
    } finally {
      nodeById.clear();
      savedMap.forEach((node, id) => nodeById.set(id, node));
      edges = savedEdges;
    }

    const outputIndex = plan.commands.findIndex(command => command.nodeId === tempExitId);
    if (outputIndex < 0) {
      if (status) status.textContent = "Не удалось определить выход пользовательской ноды";
      return;
    }
    const outputPort = exit.fromPort || "output";
    const outputCommand = plan.commands[outputIndex];
    if (outputCommand.type === "branch" ? !["true", "false"].includes(outputPort) : outputPort !== "output") {
      if (status) status.textContent = "Выход функции должен быть подключён к обычному выходному порту ноды";
      return;
    }
    const definition = {
      id: "function-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7),
      name: cleanName,
      commands: plan.commands,
      entryIndex: plan.entryIndex,
      outputIndex,
      outputPort
    };
    customFunctions.push(definition);
    try {
      localStorage.setItem(customFunctionsStorageKey, JSON.stringify(customFunctions));
    } catch (error) {
      customFunctions.pop();
      if (status) status.textContent = "Не удалось сохранить библиотеку пользовательских нод";
      return;
    }
    refreshFunctionNodeSelects();
    if (status) status.textContent = "Нода «" + cleanName + "» добавлена в меню нод. Списки вызова обновлены.";
  }

  let functionNameDialog = null;

  function closeFunctionNameDialog() {
    if (!functionNameDialog) return;
    functionNameDialog.hidden = true;
    const trigger = document.getElementById("programmer-create-function");
    trigger?.focus({ preventScroll: true });
  }

  function openFunctionNameDialog() {
    if (!workspaceShell) return;
    if (!functionNameDialog) {
      functionNameDialog = document.createElement("div");
      functionNameDialog.className = "programmer-function-dialog";
      functionNameDialog.hidden = true;
      functionNameDialog.innerHTML = '<form class="programmer-function-dialog-card" role="dialog" aria-modal="true" aria-labelledby="programmer-function-dialog-title"><h3 id="programmer-function-dialog-title">Новая пользовательская нода</h3><label for="programmer-function-name">Название</label><input id="programmer-function-name" name="functionName" type="text" maxlength="40" autocomplete="off" placeholder="Например, Обойти препятствие"><p class="programmer-function-dialog-error" aria-live="polite"></p><div class="programmer-function-dialog-actions"><button class="secondary-button" type="button" data-function-dialog-cancel>Отмена</button><button class="primary-button" type="submit">Создать ноду</button></div></form>';
      workspaceShell.appendChild(functionNameDialog);
      const form = functionNameDialog.querySelector("form");
      const input = functionNameDialog.querySelector("input");
      const error = functionNameDialog.querySelector(".programmer-function-dialog-error");
      form.addEventListener("submit", event => {
        event.preventDefault();
        const value = input.value.trim();
        if (!value) {
          error.textContent = "Укажи название функции";
          input.focus();
          return;
        }
        closeFunctionNameDialog();
        createFunctionFromSelection(value);
      });
      functionNameDialog.querySelector("[data-function-dialog-cancel]").addEventListener("click", closeFunctionNameDialog);
      functionNameDialog.addEventListener("pointerdown", event => {
        if (event.target === functionNameDialog) closeFunctionNameDialog();
      });
      functionNameDialog.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          closeFunctionNameDialog();
        }
      });
    }
    const input = functionNameDialog.querySelector("input");
    const error = functionNameDialog.querySelector(".programmer-function-dialog-error");
    input.value = "Функция " + (customFunctions.length + 1);
    error.textContent = "";
    functionNameDialog.hidden = false;
    requestAnimationFrame(() => {
      input.focus();
      input.select();
    });
  }

  document.getElementById("programmer-create-function")?.addEventListener("click", openFunctionNameDialog);

  function startWire(event, sourceNode, sourcePort = "output", originalTargetId = null) {
    if (event.button !== 0) return;
    const area = workspace.getBoundingClientRect();
    const originalEdge = originalTargetId
      ? edges.find(item => item.from === sourceNode.id &&
          item.to === originalTargetId && (item.fromPort || "output") === sourcePort)
      : null;
    edges = edges.filter(item => item.from !== sourceNode.id || (item.fromPort || "output") !== sourcePort);
    wireState = {
      from: sourceNode.id,
      fromPort: sourcePort,
      originalTargetId,
      originalEdge: originalEdge ? { ...originalEdge } : null,
      pointerId: event.pointerId,
      pointer: { x: (event.clientX - area.left) / workspaceZoom, y: (event.clientY - area.top) / workspaceZoom }
    };
    // Capture on the stable workspace, not on a port/node that may move
    // underneath the pointer while the connection is being dragged.
    workspace.setPointerCapture(event.pointerId);
    save();
    draw(wireState.pointer);
    event.preventDefault();
    event.stopPropagation();
  }

  function applyAtmosphereNode(node) {
    const skyColor = node.querySelector('[data-role="atmosphere-sky"]')?.value || "#9bbbd4";
    const fogEnabled = Boolean(node.querySelector('[data-role="atmosphere-fog"]')?.checked);
    const distance = Math.max(20, Math.min(160, Number(node.querySelector('[data-role="atmosphere-distance"]')?.value) || 72));
    const ambientIntensity = Math.max(0, Math.min(3, Number(node.querySelector('[data-role="atmosphere-ambient"]')?.value) || 0));
    const sunColor = node.querySelector('[data-role="atmosphere-sun-color"]')?.value || "#ffffff";
    const sunIntensity = Math.max(0, Math.min(4, Number(node.querySelector('[data-role="atmosphere-sun"]')?.value) || 0));
    return { skyColor, fogEnabled, fogColor: skyColor,
      fogNear: Math.max(8, distance * 0.25), fogFar: distance,
      ambientIntensity, sunColor, sunIntensity };
  }

  function previewAtmosphereCommand(command) {
    const distance = Math.max(20, Math.min(160, Number(command.fogDistance) || 72));
    window.worldRuntime?.setAtmosphere?.({
      skyColor: command.skyColor || "#9bbbd4",
      fogEnabled: Boolean(command.fogEnabled),
      fogColor: command.skyColor || "#9bbbd4",
      fogNear: Math.max(8, distance * 0.25),
      fogFar: distance,
      ambientIntensity: Math.max(0, Math.min(3, Number(command.ambientIntensity) || 0)),
      sunColor: command.sunColor || "#ffffff",
      sunIntensity: Math.max(0, Math.min(4, Number(command.sunIntensity) || 0))
    });
  }

  // Общий контекст программы. Каждая нода получает состояние предыдущей
  // и передаёт обновлённое состояние дальше. Вызовы пользовательских нод уже
  // раскрыты в общий граф, поэтому для них не нужен отдельный путь обработки.
  function createProgramContext() {
    return {
      terrain: {
        chunk: { size: 16, x: 0, z: 0 },
        height: { base: 3, amplitude: 2.5 },
        noise: { scale: 0.12, strength: 1, seed: 21 },
        slope: { influence: 1 },
        water: { level: null },
        materials: [
          { kind: "small-sand", heightMin: 0, heightMax: 3, slopeMin: 0, slopeMax: 0.8, blend: 1.5 },
          { kind: "small-dirt", heightMin: 1, heightMax: 5, slopeMin: 0, slopeMax: 0.8, blend: 1.4 },
          { kind: "small-stone", heightMin: 2, heightMax: 12, slopeMin: 0.2, slopeMax: 1, blend: 1.2 }
        ],
        sizeRules: [],
        depth: 3
      },
      atmosphere: null,
      materialsOverridden: false,
      variables: { global: {}, local: {} }
    };
  }

  function cloneProgramContext(context) {
    return {
      terrain: {
        chunk: { ...context.terrain.chunk },
        height: { ...context.terrain.height },
        noise: { ...context.terrain.noise },
        slope: { ...context.terrain.slope },
        water: context.terrain.water ? { ...context.terrain.water } : { level: null },
        materials: context.terrain.materials.map(rule => ({ ...rule })),
        sizeRules: context.terrain.sizeRules.map(rule => ({ ...rule })),
        depth: context.terrain.depth
      },
      atmosphere: context.atmosphere ? { ...context.atmosphere } : null,
      materialsOverridden: context.materialsOverridden,
      variables: {
        global: { ...context.variables.global },
        local: { ...context.variables.local }
      }
    };
  }

  function applyCommandToProgramContext(context, command) {
    const terrain = context.terrain;
    if (command.type === "terrain-chunk") {
      terrain.chunk = { size: command.size, x: command.chunkX, z: command.chunkZ };
    } else if (command.type === "terrain-height") {
      terrain.height = { base: command.base, amplitude: command.amplitude };
    } else if (command.type === "terrain-noise") {
      terrain.noise = { scale: command.scale, strength: command.strength, seed: command.seed };
    } else if (command.type === "terrain-slope") {
      terrain.slope = { influence: command.influence };
    } else if (command.type === "terrain-water") {
      terrain.water = { level: command.level };
    } else if (command.type === "terrain-material-reset") {
      // Пользовательская функция со своей цепочкой пород начинает новый набор.
      // Он заменяет все правила, накопленные до вызова функции.
      terrain.materials = [];
      context.materialsOverridden = true;
    } else if (command.type === "terrain-material") {
      if (!context.materialsOverridden) {
        terrain.materials = [];
        context.materialsOverridden = true;
      }
      const nextRule = {
        kind: command.kind,
        heightMin: Math.min(command.heightMin, command.heightMax),
        heightMax: Math.max(command.heightMin, command.heightMax),
        slopeMin: Math.min(command.slopeMin, command.slopeMax),
        slopeMax: Math.max(command.slopeMin, command.slopeMax),
        blend: command.blend
      };
      // Сохраняем все правила цепочки: несколько диапазонов одной породы
      // могут описывать разные высоты и уклоны. Замена унаследованного набора
      // выполняется отдельно при входе в функцию через terrain-material-reset.
      terrain.materials.push(nextRule);
    } else if (command.type === "terrain-size") {
      terrain.sizeRules.push({
        kind: command.kind, layer: command.layer, size: command.size,
        probability: command.probability
      });
    } else if (command.type === "terrain-build") {
      terrain.depth = command.depth;
    } else if (command.type === "atmosphere") {
      context.atmosphere = {
        skyColor: command.skyColor, fogEnabled: command.fogEnabled,
        fogDistance: command.fogDistance, ambientIntensity: command.ambientIntensity,
        sunColor: command.sunColor, sunIntensity: command.sunIntensity
      };
    } else if (command.type === "set") {
      const target = command.scope === "local" ? context.variables.local : context.variables.global;
      target[command.name] = command.value;
    }
    return context;
  }

  function evaluateProgramCondition(context, command) {
    const name = command.variable;
    const value = Object.prototype.hasOwnProperty.call(context.variables.local, name)
      ? context.variables.local[name]
      : context.variables.global[name];
    if (value === undefined) return false;
    const expected = command.value;
    switch (command.operator) {
      case "==": return value === expected;
      case "!=": return value !== expected;
      case ">": return Number(value) > Number(expected);
      case "<": return Number(value) < Number(expected);
      case ">=": return Number(value) >= Number(expected);
      case "<=": return Number(value) <= Number(expected);
      default: return false;
    }
  }

  function resolveProgramContexts(plan) {
    const result = {
      terrainByNode: new Map(),
      atmosphere: null,
      reachedNodeIds: new Set(),
      stoppedAtCycle: false
    };
    if (!Number.isInteger(plan.entryIndex) || plan.entryIndex < 0) return result;
    const pending = [{
      index: plan.entryIndex,
      context: createProgramContext(),
      path: new Set()
    }];
    let processed = 0;
    while (pending.length && processed++ < 10000) {
      const current = pending.pop();
      if (current.path.has(current.index)) {
        result.stoppedAtCycle = true;
        continue;
      }
      const command = plan.commands[current.index];
      if (!command) continue;
      const context = applyCommandToProgramContext(current.context, command);
      result.reachedNodeIds.add(command.nodeId);
      if (command.type === "terrain-build") {
        result.terrainByNode.set(command.nodeId, cloneProgramContext(context).terrain);
      }
      if (context.atmosphere) result.atmosphere = { ...context.atmosphere };
      const path = new Set(current.path);
      path.add(current.index);
      if (command.type === "branch") {
        const nextIndex = evaluateProgramCondition(context, command)
          ? command.trueIndex : command.falseIndex;
        if (Number.isInteger(nextIndex) && nextIndex >= 0) {
          pending.push({ index: nextIndex, context: cloneProgramContext(context), path });
        }
      } else if (Number.isInteger(command.nextIndex) && command.nextIndex >= 0) {
        pending.push({ index: command.nextIndex, context: cloneProgramContext(context), path });
      }
    }
    if (processed >= 10000) throw new Error("Предпросмотр остановлен: слишком много шагов в графе");
    if (result.stoppedAtCycle) {
      if (status) status.textContent = "В предпросмотре обнаружен цикл: повторный проход остановлен";
    }
    return result;
  }

  const previewNodeCache = new Map();
  let previewAtmosphereSignature = null;

  refreshWorldPreview = function refreshWorldPreviewFromConnectedGraph() {
    const runtime = window.worldRuntime;
    if (!runtime?.setAtmosphere) return;
    try {
      const plan = buildCommands();
      const programContexts = resolveProgramContexts(plan);
      const visualCommands = plan.commands.filter(command =>
        programContexts.reachedNodeIds.has(command.nodeId) &&
        (command.type === "block" || command.type === "cluster" || command.type === "island" || command.type === "terrain-build")
      );
      const activeIds = new Set(visualCommands.map(command => command.nodeId));

      // Удаляем только результаты нод, которые больше не подключены к старту.
      for (const [nodeId, cached] of previewNodeCache) {
        if (activeIds.has(nodeId)) continue;
        cached.object && runtime.removeObject?.(cached.object);
        previewNodeCache.delete(nodeId);
      }

      // Атмосфера — глобальное состояние мира, поэтому применяем только итоговую
      // (последнюю по графу) ноду и только когда её параметры действительно изменились.
      const activeAtmosphere = programContexts.atmosphere;
      const atmosphereSignature = activeAtmosphere
        ? JSON.stringify(activeAtmosphere)
        : "default";
      if (atmosphereSignature !== previewAtmosphereSignature) {
        if (activeAtmosphere) previewAtmosphereCommand(activeAtmosphere);
        else runtime.setAtmosphere({
          skyColor: "#000000", fogEnabled: false, ambientIntensity: 0,
          sunColor: "#ffffff", sunIntensity: 0
        });
        previewAtmosphereSignature = atmosphereSignature;
      }

      // Существующие объекты остаются в сцене. Пересоздаём только изменённую ноду.
      visualCommands.forEach(command => {
        const terrainConfig = command.type === "terrain-build"
          ? programContexts.terrainByNode.get(command.nodeId)
          : null;
        if (command.type === "terrain-build" && !terrainConfig) {
          throw new Error("Не удалось получить контекст для сборки поверхности");
        }
        const signature = JSON.stringify({
          type: command.type,
          blockKind: command.blockKind,
          radius: command.radius, height: command.height, roughness: command.roughness,
          waterLevel: command.waterLevel, depth: command.depth, seed: command.seed,
          terrainConfig,
          connections: plan.connectionSignature
        });
        const cached = previewNodeCache.get(command.nodeId);
        if (cached?.signature === signature && cached.object) return;

        // Сначала создаём новый результат и только после успеха удаляем старый.
        // Если генерация чанка завершится ошибкой, предыдущая поверхность останется видимой.
        const object = command.type === "block"
          ? runtime.createBlock?.(command.blockKind)
          : command.type === "island"
            ? runtime.createIsland?.(command)
            : command.type === "terrain-build"
              ? runtime.createTerrainChunk?.(terrainConfig)
              : runtime.createBlockCluster?.(command.blockKind);
        if (!object) {
          throw new Error(command.type === "terrain-build"
            ? "Генератор не вернул чанк. Предыдущая поверхность сохранена."
            : "Не удалось создать объект предпросмотра");
        }
        if (cached?.object) runtime.removeObject?.(cached.object);
        previewNodeCache.set(command.nodeId, { signature, object });
      });
    } catch (error) {
      if (status) status.textContent = error.message || "Не удалось обновить предпросмотр";
    }
  };

  function updateAtmosphereRangeDisplays(node) {
    node.querySelectorAll('input[type="range"][data-role^="atmosphere-"]').forEach(input => {
      const output = node.querySelector('[data-range-value="' + input.dataset.role + '"]');
      if (output) {
        const decimals = Number(input.step) < 1 ? 2 : 0;
        output.textContent = Number(input.value).toFixed(decimals);
      }
    });
  }

  function registerDynamicNode(node) {
    updateAtmosphereRangeDisplays(node);
    if (registeredNodes.has(node)) return;
    registeredNodes.add(node);
    port(node, "input")?.addEventListener("pointerdown", event => {
      const edge = edges.find(item => item.to === node.id);
      if (!edge) return;
      const source = nodes.find(item => item.id === edge.from);
      // При перетаскивании от входа запоминаем исходную цель. Если отпустить
      // указатель на том же входе, связь считается отключённой, а не создаётся заново.
      if (source) startWire(event, source, edge.fromPort || "output", node.id);
    });

    const header = node.querySelector(".program-node-header");
    header?.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.target.closest(".program-node-port")) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey) {
        if (selectedNodes.has(node)) selectedNodes.delete(node);
        else selectedNodes.add(node);
        renderNodeSelection();
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!selectedNodes.has(node)) {
        selectedNodes.clear();
        selectedNodes.add(node);
        renderNodeSelection();
      }
      const startPositions = new Map();
      selectedNodes.forEach(selected => {
        startPositions.set(selected, { left: selected.offsetLeft, top: selected.offsetTop });
        selected.classList.add("is-dragging");
      });
      dragState = {
        node,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startPositions
      };
      // Keep pointer capture on the stationary workspace. Capturing the
      // moving header can interrupt subsequent pointer events in some browsers.
      workspace.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    // Drag movement and completion are handled at document level below.
    // This avoids losing pointer events when a dynamically cloned node is moved
    // or the pointer leaves its header while pointer capture is being released.
    node.querySelectorAll("input, select, textarea").forEach(field => {
      field.addEventListener("input", () => {
        if (node.classList.contains("program-node-atmosphere")) {
          updateAtmosphereRangeDisplays(node);
          applyAtmosphereNode(node);
        }
        save();
      });
      field.addEventListener("change", () => {
        if (node.classList.contains("program-node-atmosphere")) applyAtmosphereNode(node);
        save();
      });
    });
  }

  // Delegate output-port handling so dynamically created function nodes
  // always start wire dragging through the same path.
  workspace.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const output = event.target.closest?.(".program-node-port-output");
    if (!output || !workspace.contains(output)) return;
    const node = output.closest(".program-node");
    if (!node) return;
    startWire(event, node, output.dataset.port || "output");
  }, true);

  nodes.forEach(registerDynamicNode);

  document.addEventListener("pointermove", event => {
    if (dragState && dragState.pointerId === event.pointerId) {
      const dx = (event.clientX - dragState.startX) / workspaceZoom;
      const dy = (event.clientY - dragState.startY) / workspaceZoom;
      dragState.startPositions.forEach((position, selected) => {
        const left = Math.max(0, Math.min(workspace.clientWidth - selected.offsetWidth, position.left + dx));
        const top = Math.max(0, Math.min(workspace.clientHeight - selected.offsetHeight, position.top + dy));
        selected.style.left = left + "px";
        selected.style.top = top + "px";
      });
      draw();
    }
    if (wireState && wireState.pointerId === event.pointerId) {
      const area = workspace.getBoundingClientRect();
      wireState.pointer = { x: (event.clientX - area.left) / workspaceZoom, y: (event.clientY - area.top) / workspaceZoom };
      draw();
    }
  });

  function finishNodeDrag(event) {
    if (!dragState || dragState.pointerId !== event.pointerId) return;
    dragState.startPositions.forEach((position, selected) => selected.classList.remove("is-dragging"));
    dragState = null;
    save();
    draw();
  }
  document.addEventListener("pointerup", finishNodeDrag);
  document.addEventListener("pointercancel", finishNodeDrag);

  function finishWire(event) {
    if (!wireState || wireState.pointerId !== event.pointerId) return;
    const targetPort = document.elementFromPoint(event.clientX, event.clientY)?.closest(".program-node-port-input");
    const targetNode = targetPort?.closest(".program-node");
    if (targetNode && targetNode.id !== wireState.from) {
      // Возврат на исходный вход не должен удалять соединение.
      if (targetNode.id === wireState.originalTargetId && wireState.originalEdge) {
        edges.push(wireState.originalEdge);
      } else if (targetNode.id !== wireState.originalTargetId) {
        // Заменяем только исходящее соединение текущей ноды.
        // Существующие входящие соединения целевой ноды сохраняем.
        edges = edges.filter(item => item.from !== wireState.from || (item.fromPort || "output") !== (wireState.fromPort || "output"));
        edges.push({ from: wireState.from, to: targetNode.id, fromPort: wireState.fromPort || "output" });
      }
    }
    wireState = null;
    save();
    draw();
  }
  document.addEventListener("pointerup", finishWire);
  document.addEventListener("pointercancel", event => {
    if (!wireState || wireState.pointerId !== event.pointerId) return;
    if (wireState.originalEdge) edges.push(wireState.originalEdge);
    wireState = null;
    save();
    draw();
  });

  workspace.querySelectorAll("input, select, textarea").forEach(field => {
    field.addEventListener("input", save);
    field.addEventListener("change", save);
  });

  if ("ResizeObserver" in window) {
    new ResizeObserver(() => draw()).observe(workspace);
  } else {
    window.addEventListener("resize", () => draw());
  }
  function centerViewportOnWorkspace() {
    if (!workspaceViewport || workspaceViewport.clientWidth <= 0 || workspaceViewport.clientHeight <= 0) return false;

    // Камера смотрит в геометрический центр рабочей области.
    const centerX = workspace.offsetWidth / 2;
    const centerY = workspace.offsetHeight / 2;
    const maxLeft = Math.max(0, workspace.scrollWidth - workspaceViewport.clientWidth);
    const maxTop = Math.max(0, workspace.scrollHeight - workspaceViewport.clientHeight);
    const left = Math.max(0, Math.min(maxLeft, centerX * workspaceZoom - workspaceViewport.clientWidth / 2));
    const top = Math.max(0, Math.min(maxTop, centerY * workspaceZoom - workspaceViewport.clientHeight / 2));

    workspaceViewport.scrollTo({ left: Math.round(left), top: Math.round(top), behavior: "instant" });
    renderMinimap();
    return true;
  }

  function centerViewportAfterLayout() {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      restoreCameraOrCenter();
      draw();
    }));
  }

  // При загрузке приложение может восстановить программатор программно,
  // поэтому ждём событие после снятия .hidden, а не только клик по меню.
  window.addEventListener("devroadmap:view-changed", event => {
    if (event.detail?.view === "programmer") centerViewportAfterLayout();
  });
  
  // Runtime загружается как ES-модуль и может завершить загрузку позже редактора.
  // Повторно строим предпросмотр, когда Three.js-сцена действительно готова.
  window.addEventListener("world-runtime-ready", () => refreshWorldPreview?.());
  if (window.worldRuntime) refreshWorldPreview?.();
  centerViewportAfterLayout();
})();