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
  if (!workspace || !visiblePath || !previewPath || !startNode || !moveNode || !turnNode || !emptyNode) return;

  function cloneNode(source, suffix, left) {
    const clone = source.cloneNode(true);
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

  function openQuickNodeMenu(clientX, clientY) {
    closeQuickNodeMenu();
    const viewportRect = workspaceViewport.getBoundingClientRect();
    // Convert screen coordinates through the viewport scroll offset. Using
    // workspace.getBoundingClientRect() here double-counts the pan offset,
    // which sends the radial menu toward the far edge after panning.
    const point = {
      x: Math.max(0, Math.min(workspace.offsetWidth,
        (workspaceViewport.scrollLeft + clientX - viewportRect.left) / workspaceZoom)),
      y: Math.max(0, Math.min(workspace.offsetHeight,
        (workspaceViewport.scrollTop + clientY - viewportRect.top) / workspaceZoom))
    };
    quickMenuPosition = point;
    const menu = document.createElement("div");
    menu.className = "programmer-pie-menu";
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", "Добавить ноду");

    const registry = window.RobotProgrammerCore?.NodeRegistry;
    if (!registry) {
      console.error("NodeRegistry не загружен");
      return;
    }
    const options = registry.getPaletteEntries().map(definition => ({
      kind: definition.type,
      icon: definition.icon,
      label: definition.label,
      className: "is-" + definition.type
    }));
    quickMenuOptions = options;

    const diameter = 320;
    const radius = options.length === 1 ? 0 : 132;
    const sectorAngle = (Math.PI * 2) / options.length;
    options.forEach((option, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "programmer-pie-option " + option.className;
      button.dataset.nodeKind = option.kind;
      button.innerHTML = '<span class="programmer-pie-icon">' + option.icon + '</span><span>' + option.label + '</span>';
      button.setAttribute("aria-label", "Добавить ноду " + option.label.toLowerCase());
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
    quickMenuActiveIndex = -2;
    updateQuickNodeMenuSelection(clientX, clientY);
  }

  function addQuickNode(kind) {
    if (!quickMenu || !quickMenuPosition) return;
    const point = { ...quickMenuPosition };
    closeQuickNodeMenu();
    const registry = window.RobotProgrammerCore?.NodeRegistry;
    if (!registry?.has(kind)) return;
    const source = kind === "move" ? moveNode : kind === "turn" ? turnNode : kind === "empty" ? emptyNode : null;
    if (!source) return;
    const sequence = ++quickNodeSequence;
    const node = cloneNode(source, "quick-" + sequence, 0);
    node.style.left = Math.max(0, Math.min(workspace.offsetWidth - node.offsetWidth, point.x - node.offsetWidth / 2)) + "px";
    node.style.top = Math.max(0, Math.min(workspace.offsetHeight - node.offsetHeight, point.y - node.offsetHeight / 2)) + "px";
    nodes.push(node);
    nodeById.set(node.id, node);
    registerDynamicNode(node);
    selectedNodes.clear();
    selectedNodes.add(node);
    renderNodeSelection();
    draw();
    save();
  }

  document.addEventListener("pointermove", event => {
    lastWorkspacePointer = { x: event.clientX, y: event.clientY };
    updateQuickNodeMenuSelection(event.clientX, event.clientY);
  }, { passive: true });

  document.addEventListener("keydown", event => {
    if (event.code !== "Space") return;
    const target = event.target;
    const editable = target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input, textarea, select"));
    if (editable) return;

    // Always suppress the browser's Space scrolling, including repeated
    // keydown events while the key is held after opening the radial menu.
    event.preventDefault();
    event.stopPropagation();

    if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;

    const pointerInsideViewport = workspaceViewport && lastWorkspacePointer && (() => {
      const rect = workspaceViewport.getBoundingClientRect();
      return lastWorkspacePointer.x >= rect.left && lastWorkspacePointer.x <= rect.right &&
        lastWorkspacePointer.y >= rect.top && lastWorkspacePointer.y <= rect.bottom;
    })();

    if (quickMenu || !pointerInsideViewport) return;
    openQuickNodeMenu(lastWorkspacePointer.x, lastWorkspacePointer.y);
  }, true);

  // Выбор фиксируется только при отпускании пробела: пока клавиша зажата,
  // курсор свободно перемещается между пунктами кругового меню.
  document.addEventListener("keyup", event => {
    if (event.code !== "Space") return;
    const target = event.target;
    const editable = target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input, textarea, select"));
    if (editable) return;
    event.preventDefault();
    event.stopPropagation();
    if (!quickMenu) return;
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
  const storageKey = "devroadmap.robot-programmer.v1";
  let programStorage = null;
  try {
    programStorage = window.RobotProgrammerCore?.ProgramStorage?.createStorageAdapter();
  } catch (error) {
    console.warn("Не удалось инициализировать хранилище программ:", error);
  }
  let dragState = null;
  let wireState = null;
  let edges = [{ from: startNode.id, to: moveNode.id }];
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

  function copySelectedNodes() {
    const copied = Array.from(selectedNodes).filter(node => node !== startNode);
    if (!copied.length) return false;

    const left = Math.min(...copied.map(node => node.offsetLeft));
    const top = Math.min(...copied.map(node => node.offsetTop));
    const copiedIds = new Set(copied.map(node => node.id));
    const payload = {
      version: 1,
      nodes: copied.map(node => ({
        type: node.classList.contains("program-node-turn") ? "turn" : node.classList.contains("program-node-empty") ? "empty" : "move",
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
      const template = saved.type === "turn" ? turnNode : saved.type === "move" ? moveNode : saved.type === "empty" ? emptyNode : null;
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
    save();
    if (status) status.textContent = created.filter(Boolean).length === 1
      ? "Нода вставлена"
      : "Вставлено нод: " + created.filter(Boolean).length;
    return true;
  }

  // Give the actual workspace keyboard focus when the user interacts with it.
  // This works identically in the normal and expanded editor layouts.
  workspace.tabIndex = 0;
  workspace.addEventListener("pointerdown", event => {
    if (isEditableTarget(event.target)) return;
    workspace.focus({ preventScroll: true });
  }, true);

  function isEditableTarget(target) {
    return target instanceof HTMLElement &&
      (target.isContentEditable || target.matches("input, textarea, select, button"));
  }

  function isProgrammerWorkspaceFocused(event) {
    const target = event.target;
    return workspace.contains(target) || document.activeElement === workspace;
  }

  document.addEventListener("pointerdown", event => {
    if (!workspace.contains(event.target) && document.activeElement === workspace) {
      workspace.blur();
    }
  }, true);

  document.addEventListener("keydown", event => {
    // Clipboard shortcuts belong only to the editor workspace, never to the
    // surrounding programmer controls, other tabs, or the rest of the page.
    if (!isProgrammerWorkspaceFocused(event)) return;
    if (event.isComposing || isEditableTarget(event.target)) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

    // Use physical key codes so Ctrl+C / Ctrl+V work with any keyboard layout.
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
    return node.querySelector(".program-node-port-" + type);
  }

  let workspaceZoom = 1;
  const minZoom = 0.4;
  const maxZoom = 1.5;

  function workspacePointFromClient(clientX, clientY) {
    const area = workspace.getBoundingClientRect();
    return {
      x: (clientX - area.left) / workspaceZoom,
      y: (clientY - area.top) / workspaceZoom
    };
  }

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
    // Resolve each port once per frame. Every edge leaving the same node then
    // shares the exact same SVG anchor instead of independently rounding its
    // screen-to-workspace coordinates.
    const portPoints = new Map();
    const getPortPoint = (node, type) => {
      const element = port(node, type);
      if (!element) return null;
      if (!portPoints.has(element)) portPoints.set(element, pointFor(element));
      return portPoints.get(element);
    };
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
      const sourcePort = from && port(from, "output");
      const targetPort = to && port(to, "input");
      const sourcePoint = from && getPortPoint(from, "output");
      const targetPoint = to && getPortPoint(to, "input");
      path.setAttribute("d", sourcePoint && targetPoint
        ? curve(sourcePoint, targetPoint, from, to, sourcePort, targetPort)
        : "");
    });
    if (hitPath) hitPath.setAttribute("d", edges[0] ? edgePaths[0].getAttribute("d") : "");

    renderMinimap();
    if (wireState) {
      const from = nodes.find(node => node.id === wireState.from);
      if (!from) return;
      const cursor = pointer || wireState.pointer;
      const sourcePort = port(from, "output");
      previewPath.setAttribute("d", curve(getPortPoint(from, "output"), cursor, from, null, sourcePort, null));
    } else {
      previewPath.setAttribute("d", "");
    }
  }

  function snapshot() {
    return {
      version: 5,
      nodes: nodes.map(node => ({
          id: node.id,
          // offsetLeft/Top are stable workspace coordinates, even while the
          // programmer view is hidden or the workspace is zoomed.
          x: node.offsetLeft,
          y: node.offsetTop,
          parameters: Object.fromEntries(Array.from(node.querySelectorAll("input, select, textarea"))
            .filter(field => field.id)
            .map(field => [field.id, field.value]))
        })),
      connections: edges.map(edge => ({ from: edge.from, to: edge.to }))
    };
  }

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(snapshot()));
      if (programStorage) {
        const program = buildProgramGraph();
        programStorage.save("default", program);
      }
    } catch (error) {
      console.warn("Не удалось сохранить программу робота:", error);
    }
  }

  function applyProgram(data) {
    if (!data || ![1, 2, 3, 4, 5].includes(data.version) || !Array.isArray(data.nodes)) {
      throw new Error("Некорректный формат программы");
    }

    // The HTML contains starter action nodes on every page load. Once a
    // program has been saved, its node list is authoritative: remove any
    // starter/dynamic nodes that the user deleted before restoring positions.
    const savedNodeIds = new Set(
      data.nodes.filter(saved => saved && typeof saved.id === "string").map(saved => saved.id)
    );
    for (let index = nodes.length - 1; index >= 0; index--) {
      const node = nodes[index];
      if (node === startNode || savedNodeIds.has(node.id)) continue;
      nodeById.delete(node.id);
      node.remove();
      nodes.splice(index, 1);
    }

    data.nodes.forEach(saved => {
      if (!saved || typeof saved.id !== "string" || nodeById.has(saved.id)) return;
      const template = saved.id.startsWith(moveNode.id + "-quick-") ? moveNode :
        saved.id.startsWith(turnNode.id + "-quick-") ? turnNode :
        saved.id.startsWith(emptyNode.id + "-quick-") ? emptyNode : null;
      if (!template) return;
      const suffix = saved.id.slice(template.id.length + 1);
      const dynamicNode = cloneNode(template, suffix, 0);
      nodes.push(dynamicNode);
      nodeById.set(dynamicNode.id, dynamicNode);
      registerDynamicNode(dynamicNode);
      const sequence = Number.parseInt(suffix.replace("quick-", ""), 10);
      if (Number.isFinite(sequence)) quickNodeSequence = Math.max(quickNodeSequence, sequence);
    });

    // Older snapshots could be written while the editor was display:none.
    // In that case getBoundingClientRect() returned zero dimensions and every
    // node was persisted at (0, 0). Detect and recover that collapsed layout.
    const legacyLayoutCollapsed = data.version <= 4 && data.nodes.length > 1 &&
      data.nodes.every(saved => Number.isFinite(saved.x) && Number.isFinite(saved.y) &&
        Math.abs(saved.x) < 0.001 && Math.abs(saved.y) < 0.001);

    data.nodes.forEach(saved => {
      const node = nodes.find(item => item.id === saved.id);
      if (!node) return;

      if (legacyLayoutCollapsed) {
        const dynamicIndex = nodes.indexOf(node) - 7;
        if (dynamicIndex >= 0) {
          node.style.left = (260 + (dynamicIndex % 5) * 240) + "px";
          node.style.top = (210 + Math.floor(dynamicIndex / 5) * 190) + "px";
        }
      } else if (Number.isFinite(saved.x)) {
        if (data.version >= 5) {
          node.style.left = Math.max(0, saved.x) + "px";
        } else {
          const x = Math.max(0, Math.min(1, saved.x));
          node.style.left = (x * 100) + "%";
        }
      }
      if (!legacyLayoutCollapsed && Number.isFinite(saved.y)) {
        if (data.version >= 5) {
          node.style.top = Math.max(0, saved.y) + "px";
        } else {
          const y = Math.max(0, Math.min(1, saved.y));
          node.style.top = (y * 100) + "%";
        }
      }

      if (saved.parameters && typeof saved.parameters === "object") {
        Object.entries(saved.parameters).forEach(([id, value]) => {
          const field = node.querySelector("#" + CSS.escape(id));
          if (field && (typeof value === "string" || typeof value === "number")) {
            field.value = String(value);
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
        to: idMap[edge.to] || edge.to
      })).filter(edge =>
        edge && nodeById.has(edge.from) && nodeById.has(edge.to) && edge.from !== edge.to
      );
      // У каждой ноды может быть только один следующий шаг,
      // но к одной ноде могут вести несколько входящих соединений.
      edges = valid.filter((edge, index) =>
        valid.findIndex(item => item.from === edge.from) === index
      );
    }
  }

  function applyCanonicalProgram(program) {
    const sequenceByType = { move: 0, turn: 0, empty: 0 };
    const idMap = new Map();
    const legacyNodes = program.nodes.map(node => {
      let domId;
      if (node.type === "start") {
        domId = startNode.id;
      } else {
        const template = node.type === "move" ? moveNode :
          node.type === "turn" ? turnNode :
          node.type === "empty" ? emptyNode : null;
        if (!template) throw new Error("Неизвестный тип ноды: " + node.type);
        const prefix = template.id + "-";
        if (node.id.startsWith(prefix)) {
          domId = node.id;
        } else {
          sequenceByType[node.type] += 1;
          domId = prefix + "quick-import-" + sequenceByType[node.type];
        }
      }
      idMap.set(node.id, domId);
      const parameters = {};
      if (node.type === "move") parameters[domId + "-count"] = String(node.params.count);
      if (node.type === "turn") parameters[domId + "-direction"] = String(node.params.direction);
      return {
        id: domId,
        x: node.position.x,
        y: node.position.y,
        parameters
      };
    });
    const connections = program.edges.map(edge => ({
      from: idMap.get(edge.from),
      to: idMap.get(edge.to)
    })).filter(edge => edge.from && edge.to);
    applyProgram({ version: 5, nodes: legacyNodes, connections });
  }

  function restore() {
    try {
      if (programStorage) {
        const canonical = programStorage.load("default");
        if (canonical?.program) {
          applyCanonicalProgram(canonical.program);
          if (canonical.warnings.length && status) {
            status.textContent = "Программа восстановлена с предупреждениями: " + canonical.warnings.length;
          }
          return;
        }
      }
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        applyProgram(JSON.parse(raw));
        if (programStorage) {
          try { programStorage.save("default", buildProgramGraph()); } catch (_) {}
        }
      }
    } catch (error) {
      console.warn("Не удалось восстановить программу робота:", error);
      if (status) status.textContent = "Не удалось прочитать сохранённую программу";
    }
  }

  function exportJson() {
    save();
    let serialized;
    try {
      serialized = window.RobotProgrammerCore.ProgramSchema.serialize(buildProgramGraph());
    } catch (error) {
      if (status) status.textContent = "Нельзя экспортировать программу: " + error.message;
      return;
    }
    const blob = new Blob([serialized], { type: "application/json" });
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
        const normalized = window.RobotProgrammerCore.ProgramSchema.normalize(data);
        applyCanonicalProgram(normalized.program);
        save();
        draw();
        if (status) status.textContent = normalized.warnings.length
          ? "Программа загружена с предупреждениями: " + normalized.warnings.length
          : "Программа загружена из JSON";
      } catch (error) {
        console.warn("Не удалось импортировать программу:", error);
        if (status) status.textContent = "Ошибка JSON: программа не изменена";
      }
    };
    reader.readAsText(file);
  }

  restore();

  // Ноды не двигаем автоматически: центрируем только обзор редактора.
  draw();

  const fullscreenButton = document.getElementById("programmer-fullscreen");
  const workspaceShell = workspace.closest(".programmer-workspace-shell");
  workspaceViewport = document.getElementById("programmer-viewport");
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
    // A right-drag belongs to the editor, not whichever control had focus
    // before the user started panning.
    workspace.focus({ preventScroll: true });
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
  const islandPane = document.getElementById("programmer-island-canvas-host");
  const islandSplitter = document.getElementById("programmer-island-splitter");
  const splitStorageKey = "devroadmap:programmer-split:v1";
  let splitRatio = 0.55;
  try {
    const savedRatio = Number(localStorage.getItem(splitStorageKey));
    if (Number.isFinite(savedRatio) && savedRatio >= 0.30 && savedRatio <= 0.75) splitRatio = savedRatio;
  } catch (_) {}

  function applySplitRatio() {
    if (!workspaceShell) return;
    workspaceShell.style.setProperty("--programmer-editor-width", (splitRatio * 100) + "%");
    islandSplitter?.setAttribute("aria-valuenow", String(Math.round(splitRatio * 100)));
  }
  applySplitRatio();

  function updateSplitFromPointer(event) {
    if (!workspaceShell) return;
    const rect = workspaceShell.getBoundingClientRect();
    const minRatio = Math.max(320 / rect.width, 0.30);
    const maxRatio = Math.min(1 - 288 / rect.width, 0.75);
    splitRatio = Math.max(minRatio, Math.min(maxRatio, (event.clientX - rect.left) / rect.width));
    applySplitRatio();
  }
  islandSplitter?.addEventListener("pointerdown", event => {
    if (document.fullscreenElement !== workspaceShell || event.button !== 0) return;
    islandSplitter.setPointerCapture(event.pointerId);
    updateSplitFromPointer(event);
    event.preventDefault();
  });
  islandSplitter?.addEventListener("pointermove", event => {
    if (islandSplitter.hasPointerCapture(event.pointerId)) updateSplitFromPointer(event);
  });
  const finishSplitDrag = event => {
    if (!islandSplitter?.hasPointerCapture(event.pointerId)) return;
    islandSplitter.releasePointerCapture(event.pointerId);
    try { localStorage.setItem(splitStorageKey, String(splitRatio)); } catch (_) {}
  };
  islandSplitter?.addEventListener("pointerup", finishSplitDrag);
  islandSplitter?.addEventListener("pointercancel", finishSplitDrag);
  islandSplitter?.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    splitRatio = Math.max(0.30, Math.min(0.75, splitRatio + (event.key === "ArrowRight" ? 0.02 : -0.02)));
    applySplitRatio();
    try { localStorage.setItem(splitStorageKey, String(splitRatio)); } catch (_) {}
    event.preventDefault();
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
    if (window.DevRoadmapIsland?.setProgrammerHost) {
      window.DevRoadmapIsland.setProgrammerHost(active ? islandPane : null);
    }
    applySplitRatio();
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

  function buildProgramGraph() {
    const core = window.RobotProgrammerCore;
    if (!core?.ProgramModel || !core?.NodeRegistry || !core?.GraphValidator || !core?.CommandCompiler) {
      throw new Error("Архитектурные модули программатора не загружены");
    }
    const program = core.ProgramModel.createProgram({ startNodeId: startNode.id });
    program.nodes = nodes.map(node => {
      const type = node === startNode ? "start" :
        node.classList.contains("program-node-turn") ? "turn" :
        node.classList.contains("program-node-empty") ? "empty" :
        node.classList.contains("program-node-action") ? "move" : "unknown";
      const params = type === "move"
        ? { count: node.querySelector('input[type="number"]')?.value ?? 1 }
        : type === "turn"
          ? { direction: node.querySelector("select")?.value || "right" }
          : {};
      return {
        id: node.id,
        type,
        position: { x: node.offsetLeft, y: node.offsetTop },
        params
      };
    });
    program.edges = edges.map((edge, index) => ({
      id: "editor-edge-" + index,
      from: edge.from,
      to: edge.to
    }));
    program.requiredCapabilities = core.NodeRegistry.requiredCapabilities(program.nodes);
    return program;
  }

  function buildCommands() {
    const program = buildProgramGraph();
    return window.RobotProgrammerCore.CommandCompiler.compile(program).commands;
  }

  const playButton = document.getElementById("programmer-play");
  const worldSelect = document.getElementById("programmer-world-select");
  let programLoopRunning = false;
  let activeWorldId = worldSelect?.value || "current-island";
  let worldStateUnsubscribe = null;

  const worldRegistry = window.RobotProgrammerCore.WorldRegistry.createRegistry();
  worldRegistry.register(
    "current-island",
    config => window.RobotProgrammerCore.CurrentIslandWorldAdapter.create(config),
    { label: "Текущий остров", exclusive: true }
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
    } else if (status && running) {
      status.textContent = "Программа выполняется по кругу…";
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
    const info = await worldSessions.connect(type, config);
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
      const disconnected = await worldSessions.disconnect(worldId);
      refreshWorldOptions();
      watchActiveWorld();
      return disconnected;
    },
    list: () => worldSessions.list()
  });

  worldSelect?.addEventListener("change", () => {
    const nextId = worldSelect.value;
    try {
      worldSessions.setActive(nextId);
      activeWorldId = nextId;
      watchActiveWorld();
      programLoopRunning = Boolean(executionController.getState(activeWorldId).running);
      renderLoopState({ worldId: activeWorldId, running: programLoopRunning });
    } catch (error) {
      if (status) status.textContent = error.message;
      refreshWorldOptions();
    }
  });

  function buildProgramGraph() {
    const core = window.RobotProgrammerCore;
    if (!core?.ProgramModel || !core?.NodeRegistry || !core?.GraphValidator || !core?.CommandCompiler) {
      throw new Error("Архитектурные модули программатора не загружены");
    }
    const program = core.ProgramModel.createProgram({ startNodeId: startNode.id });
    program.nodes = nodes.map(node => {
      const type = node === startNode ? "start" :
        node.classList.contains("program-node-turn") ? "turn" :
        node.classList.contains("program-node-empty") ? "empty" :
        node.classList.contains("program-node-action") ? "move" : "unknown";
      const params = type === "move"
        ? { count: node.querySelector('input[type="number"]')?.value ?? 1 }
        : type === "turn"
          ? { direction: node.querySelector("select")?.value || "right" }
          : {};
      return {
        id: node.id,
        type,
        position: { x: node.offsetLeft, y: node.offsetTop },
        params
      };
    });
    program.edges = edges.map((edge, index) => ({
      id: "editor-edge-" + index,
      from: edge.from,
      to: edge.to
    }));
    program.requiredCapabilities = core.NodeRegistry.requiredCapabilities(program.nodes);
    return program;
  }

  function getProgramGraph() {
    if (!edges.some(edge => edge.from === startNode.id)) {
      if (status) status.textContent = "Сначала соедини ноды";
      return null;
    }
    try {
      const program = buildProgramGraph();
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

  playButton?.addEventListener("click", async () => {
    if (programLoopRunning) {
      try {
        await executionController.stop(activeWorldId);
      } catch (error) {
        if (status) status.textContent = error.message;
      }
      return;
    }
    const program = getProgramGraph();
    if (!program) return;
    try {
      await ensureActiveWorld();
      const result = await executionController.startLoop(program, activeWorldId);
      programLoopRunning = true;
      renderLoopState({ worldId: activeWorldId, running: true });
      if (!result.accepted && status) status.textContent = "Мир отклонил программу";
      save();
    } catch (error) {
      programLoopRunning = false;
      renderLoopState({ worldId: activeWorldId, running: false });
      if (status) status.textContent = error.message;
    }
  });

  // One-shot execution uses the same world-aware controller as loop execution.
  const runSinglePass = async () => {
    const program = getProgramGraph();
    if (!program) return;
    try {
      await ensureActiveWorld();
      const result = await executionController.runOnce(program, activeWorldId);
      if (status) status.textContent = result.accepted ? "Программа выполняется…" : "Мир отклонил программу";
      save();
    } catch (error) {
      if (status) status.textContent = error.message;
    }
  };
  document.getElementById("programmer-run-once")?.addEventListener("click", runSinglePass);
  document.getElementById("programmer-run-step")?.addEventListener("click", runSinglePass);

  function startWire(event, sourceNode, reconnect, previousTo) {
    if (event.button !== 0) return;
    const area = workspace.getBoundingClientRect();
    // Как только начинаем тянуть усик из ноды, сразу убираем её прежний выход.
    // Поэтому у источника никогда не отображается два исходящих соединения.
    edges = edges.filter(item => item.from !== sourceNode.id);
    wireState = {
      from: sourceNode.id,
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

  function registerDynamicNode(node) {
    if (registeredNodes.has(node)) return;
    registeredNodes.add(node);
    port(node, "output")?.addEventListener("pointerdown", event => startWire(event, node, false, null));
    port(node, "input")?.addEventListener("pointerdown", event => {
      const edge = edges.find(item => item.to === node.id);
      if (!edge) return;
      const source = nodes.find(item => item.id === edge.from);
      if (source) startWire(event, source, true, node.id);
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
        startPointer: workspacePointFromClient(event.clientX, event.clientY),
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
      field.addEventListener("input", save);
      field.addEventListener("change", save);
    });
  }

  nodes.forEach(registerDynamicNode);

  document.addEventListener("pointermove", event => {
    if (dragState && dragState.pointerId === event.pointerId) {
      const currentPointer = workspacePointFromClient(event.clientX, event.clientY);
      const dx = currentPointer.x - dragState.startPointer.x;
      const dy = currentPointer.y - dragState.startPointer.y;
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
      // Заменяем только исходящее соединение текущей ноды.
      // Существующие входящие соединения целевой ноды сохраняем.
      edges = edges.filter(item => item.from !== wireState.from);
      edges.push({ from: wireState.from, to: targetNode.id });
    }
    wireState = null;
    save();
    draw();
  }
  document.addEventListener("pointerup", finishWire);
  document.addEventListener("pointercancel", event => {
    if (!wireState || wireState.pointerId !== event.pointerId) return;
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

    // Центрируем обзор по группе нод, а не по пустой середине большого холста.
    // Сами ноды и их сохранённые координаты при этом не меняются.
    const bounds = nodes.reduce((area, node) => ({
      left: Math.min(area.left, node.offsetLeft),
      top: Math.min(area.top, node.offsetTop),
      right: Math.max(area.right, node.offsetLeft + node.offsetWidth),
      bottom: Math.max(area.bottom, node.offsetTop + node.offsetHeight)
    }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });

    if (!Number.isFinite(bounds.left)) return false;
    const centerX = (bounds.left + bounds.right) / 2;
    const centerY = (bounds.top + bounds.bottom) / 2;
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
  document.querySelector('.nav-item[data-view="programmer"]')?.addEventListener("click", centerViewportAfterLayout);
  centerViewportAfterLayout();
})();