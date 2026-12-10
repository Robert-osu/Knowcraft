(() => {
  const workspace = document.getElementById("world-workspace");
  const viewport = document.getElementById("world-viewport");
  const emptyState = document.getElementById("world-empty-state");
  const inspectorEmpty = document.getElementById("world-inspector-empty");
  const inspectorContent = document.getElementById("world-inspector-content");
  const titleInput = document.getElementById("world-node-title");
  const typeLabel = document.getElementById("world-node-type");
  const saveState = document.getElementById("world-save-state");
  const countLabel = document.getElementById("world-node-count");
  const storageKey = "devroadmap.world-programmer.v1";
  const definitions = {
    start:{title:"Старт",description:"Точка входа сценария",symbol:"▶",style:"start"},
    event:{title:"Событие",description:"Запускает сценарий при наступлении события",symbol:"⚡",style:"event"},
    condition:{title:"Условие",description:"Проверяет состояние мира или объекта",symbol:"⑂",style:"condition"},
    wait:{title:"Ожидание",description:"Приостанавливает выполнение сценария",symbol:"◷",style:"wait"},
    object:{title:"Выбрать объект",description:"Определяет объект, к которому применяются команды",symbol:"◇",style:"object"},
    action:{title:"Действие",description:"Изменяет выбранный объект или параметры мира",symbol:"✳",style:"action"},
    variable:{title:"Переменная",description:"Сохраняет значение для дальнейшей логики",symbol:"x=",style:"variable"}
  };
  let nodes = [];
  let selectedId = null;
  let nextId = 1;
  let zoom = 1;
  let drag = null;

  function save() {
    try {
      localStorage.setItem(storageKey, JSON.stringify({version:1,nodes,nextId}));
      saveState.textContent = "Сохранено";
    } catch (_) {
      saveState.textContent = "Не удалось сохранить";
    }
  }
  function updateInspector() {
    const node = nodes.find(item => item.id === selectedId);
    inspectorEmpty.hidden = Boolean(node);
    inspectorContent.hidden = !node;
    if (!node) return;
    titleInput.value = node.title;
    typeLabel.textContent = definitions[node.type].description;
  }
  function updateStatus() {
    const count = nodes.length;
    countLabel.textContent = count + (count === 1 ? " нода" : count > 1 && count < 5 ? " ноды" : " нод");
    emptyState.hidden = count > 0;
    workspace.querySelectorAll(".world-editor-node").forEach(el => el.classList.toggle("is-selected",el.dataset.nodeId === selectedId));
    updateInspector();
  }
  function renderNode(node) {
    const def = definitions[node.type];
    const el = document.createElement("article");
    el.className = "world-editor-node";
    el.dataset.nodeId = node.id;
    el.style.left = node.x + "px";
    el.style.top = node.y + "px";
    el.innerHTML = '<header><i class="node-symbol node-symbol-' + def.style + '">' + def.symbol + '</i><span></span></header><div class="world-editor-node-body"><strong></strong><span></span></div>';
    el.querySelector("header span").textContent = node.title;
    el.querySelector(".world-editor-node-body strong").textContent = def.title;
    el.querySelector(".world-editor-node-body span").textContent = def.description;
    el.addEventListener("pointerdown",event => {
      if (event.button !== 0) return;
      event.stopPropagation();
      selectedId = node.id;
      updateStatus();
      const rect = workspace.getBoundingClientRect();
      drag = {id:node.id,startX:event.clientX,startY:event.clientY,originX:node.x,originY:node.y};
      el.setPointerCapture(event.pointerId);
    });
    el.addEventListener("pointermove",event => {
      if (!drag || drag.id !== node.id) return;
      const current = nodes.find(item => item.id === node.id);
      if (!current) return;
      current.x = Math.max(8,drag.originX + (event.clientX-drag.startX)/zoom);
      current.y = Math.max(8,drag.originY + (event.clientY-drag.startY)/zoom);
      el.style.left = current.x + "px";
      el.style.top = current.y + "px";
    });
    el.addEventListener("pointerup",() => { if(drag?.id === node.id){drag=null;save();} });
    el.addEventListener("pointercancel",() => { drag=null; });
    workspace.appendChild(el);
  }
  function render() {
    workspace.querySelectorAll(".world-editor-node").forEach(el => el.remove());
    nodes.forEach(renderNode);
    updateStatus();
  }
  function addNode(type) {
    const def = definitions[type];
    if (!def) return;
    const id = "world-node-" + nextId++;
    const offset = (nodes.length % 8) * 24;
    const node = {id,type,title:def.title,x:Math.max(30,viewport.scrollLeft+viewport.clientWidth/2-105+offset),y:Math.max(30,viewport.scrollTop+viewport.clientHeight/2-40+offset)};
    nodes.push(node);
    selectedId = id;
    render();
    save();
  }
  function setZoom(value) {
    zoom = Math.max(.5,Math.min(1.5,value));
    workspace.style.transform = "scale(" + zoom + ")";
    document.getElementById("world-zoom-value").textContent = Math.round(zoom*100) + "%";
  }
  document.querySelectorAll("[data-node-type]").forEach(button => button.addEventListener("click",() => addNode(button.dataset.nodeType)));
  workspace.addEventListener("pointerdown",event => {
    if (event.target !== workspace && event.target !== emptyState) return;
    selectedId = null;
    updateStatus();
  });
  titleInput.addEventListener("input",() => {
    const node = nodes.find(item => item.id === selectedId);
    if (!node) return;
    node.title = titleInput.value;
    const el = workspace.querySelector('[data-node-id="' + node.id + '"] header span');
    if (el) el.textContent = node.title;
    save();
  });
  function deleteSelected() {
    if (!selectedId) return;
    nodes = nodes.filter(item => item.id !== selectedId);
    selectedId = null;
    render();
    save();
  }
  document.getElementById("world-delete-selected").addEventListener("click",deleteSelected);
  document.addEventListener("keydown",event => {
    if ((event.key === "Delete" || event.key === "Backspace") && selectedId && !event.target.matches("input,textarea,select")) {
      event.preventDefault();
      deleteSelected();
    }
  });
  document.getElementById("world-clear").addEventListener("click",() => {
    if (!nodes.length || !confirm("Удалить все ноды с рабочего поля?")) return;
    nodes = [];
    selectedId = null;
    render();
    save();
  });
  document.getElementById("world-zoom-in").addEventListener("click",() => setZoom(zoom+.1));
  document.getElementById("world-zoom-out").addEventListener("click",() => setZoom(zoom-.1));
  document.getElementById("world-zoom-reset").addEventListener("click",() => setZoom(1));
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (stored?.version === 1 && Array.isArray(stored.nodes)) {
      nodes = stored.nodes.filter(node => definitions[node.type] && typeof node.id === "string" && Number.isFinite(node.x) && Number.isFinite(node.y));
      nextId = Math.max(1,Number(stored.nextId)||1);
    }
  } catch (_) {}
  render();
  setZoom(1);
})();
