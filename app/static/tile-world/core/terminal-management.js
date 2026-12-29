(() => {
  "use strict";

  function create() {
    const dialog = document.createElement("section");
    dialog.className = "knowcraft-terminal";
    dialog.hidden = true;
    dialog.dataset.appModal = "";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Карта разведки Штаба");
    dialog.tabIndex = -1;

    const style = document.createElement("style");
    style.textContent = `
      .knowcraft-terminal { position:fixed; inset:0; z-index:2147483000; display:grid; place-items:center; padding:18px; background:rgba(0,8,20,.86); }
      .knowcraft-terminal[hidden] { display:none; }
      .knowcraft-terminal-panel { position:relative; box-sizing:border-box; width:min(1120px,calc(100vw - 36px),calc((100vh - 36px) * 1.6869)); aspect-ratio:1503 / 891; overflow:hidden; color:#e8faff; background:#020b18; border:0; box-shadow:none; }
      .knowcraft-terminal-panel-background, .knowcraft-terminal-panel-border { position:absolute; inset:0; width:100%; height:100%; object-fit:fill; pointer-events:none; user-select:none; -webkit-user-drag:none; }
      .knowcraft-terminal-panel-background { z-index:0; }
      .knowcraft-terminal-panel-content { position:relative; z-index:1; box-sizing:border-box; width:100%; height:100%; display:flex; flex-direction:column; padding:6.5% 7.5% 5.5%; }
      .knowcraft-terminal-panel-border { z-index:2; }
      .knowcraft-terminal-eyebrow { margin:0 0 6px; color:#59e5ff; font:700 10px/1.4 system-ui,sans-serif; letter-spacing:.18em; text-transform:uppercase; }
      .knowcraft-terminal-title { margin:0; color:#f1fcff; font:700 clamp(22px,4vw,30px)/1.2 system-ui,sans-serif; }
      .knowcraft-terminal-subtitle { margin:8px 0 18px; color:#9ab7c5; font:13px/1.5 system-ui,sans-serif; }
      .knowcraft-terminal-map-frame { position:relative; box-sizing:border-box; flex:1 1 auto; width:100%; min-height:120px; min-width:0; display:grid; place-items:center; overflow:hidden; background:transparent; border:0; }
      .knowcraft-terminal-map { position:relative; z-index:1; display:block; max-width:100%; max-height:100%; width:auto; height:auto; image-rendering:pixelated; cursor:grab; user-select:none; -webkit-user-drag:none; }
      .knowcraft-terminal-map-frame { cursor:grab; touch-action:none; }
      .knowcraft-terminal-map-frame.is-dragging, .knowcraft-terminal-map-frame.is-dragging .knowcraft-terminal-map { cursor:grabbing; }
             .knowcraft-terminal-legend { position:relative; flex:0 0 auto; display:flex; flex-wrap:wrap; gap:10px 18px; margin:12px 0 0; color:#b9d9e3; font:12px/1.4 system-ui,sans-serif; }
      .knowcraft-terminal-legend-item { display:inline-flex; align-items:center; gap:7px; }
      .knowcraft-terminal-swatch { width:12px; height:12px; display:inline-block; border:1px solid rgba(255,255,255,.25); }
       .knowcraft-terminal-meta { position:relative; flex:0 0 auto; margin:6px 0 0; color:#7897a6; font:11px/1.4 system-ui,sans-serif; }
       .knowcraft-terminal-actions { position:relative; flex:0 0 auto; display:flex; justify-content:flex-end; margin:8px 0 0; }
      .knowcraft-terminal-button { min-height:38px; padding:0 18px; color:#b9d9e3; background:transparent; border:1px solid #315267; font:650 12px/1 system-ui,sans-serif; cursor:pointer; }
      .knowcraft-terminal-button:hover { border-color:#59e5ff; color:#e8faff; }
      @media(max-width:600px) { .knowcraft-terminal { padding:8px; } .knowcraft-terminal-panel { width:100%; height:calc(100vh - 16px); aspect-ratio:auto; } .knowcraft-terminal-panel-content { padding:16% 8% 12%; } .knowcraft-terminal-legend { gap:8px 12px; } }
    `;

    const panel = document.createElement("div");
    panel.className = "knowcraft-terminal-panel";
    const eyebrow = document.createElement("p");
    eyebrow.className = "knowcraft-terminal-eyebrow";
    eyebrow.textContent = "Knowcraft · Headquarters intelligence";
    const title = document.createElement("h2");
    title.className = "knowcraft-terminal-title";
    title.textContent = "Карта разведки";
    const subtitle = document.createElement("p");
    subtitle.className = "knowcraft-terminal-subtitle";
    subtitle.textContent = "Только сведения, полученные Штабом от разведывательных ботов. Центр карты — первая разведанная зона.";
    const frame = document.createElement("div");
    frame.className = "knowcraft-terminal-map-frame";
    const canvas = document.createElement("canvas");
    canvas.className = "knowcraft-terminal-map";
    canvas.hidden = true;
    frame.append(canvas);

    const legend = document.createElement("div");
    legend.className = "knowcraft-terminal-legend";
    const legendItems = [
      ["#000000", "Пустота"],
      ["#80502e", "Земля"],
      ["#ffffff", "Здания"],
      ["#f0cf32", "Скалы"],
      ["#f05bbd", "Кристаллы"]
    ];
    for (const [color, label] of legendItems) {
      const item = document.createElement("span");
      item.className = "knowcraft-terminal-legend-item";
      const swatch = document.createElement("span");
      swatch.className = "knowcraft-terminal-swatch";
      swatch.style.background = color;
      const text = document.createElement("span");
      text.textContent = label;
      item.append(swatch, text);
      legend.append(item);
    }
    const meta = document.createElement("p");
    meta.className = "knowcraft-terminal-meta";
    const actions = document.createElement("div");
    actions.className = "knowcraft-terminal-actions";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "knowcraft-terminal-button";
    close.textContent = "Закрыть";
    actions.append(close);
    const panelBackground = document.createElement("img");
    panelBackground.className = "knowcraft-terminal-panel-background";
    panelBackground.src = "/static/worlds/2d/ui/map/bg.png";
    panelBackground.alt = "";
    panelBackground.draggable = false;
    const panelBorder = document.createElement("img");
    panelBorder.className = "knowcraft-terminal-panel-border";
    panelBorder.src = "/static/worlds/2d/ui/map/border.png";
    panelBorder.alt = "";
    panelBorder.draggable = false;
    const content = document.createElement("div");
    content.className = "knowcraft-terminal-panel-content";
    content.append(eyebrow, title, subtitle, frame, legend, meta, actions);
    panel.append(panelBackground, content, panelBorder);
    dialog.append(style, panel);
    document.body.append(dialog);

    let activeBaseId = null;
    const CELL_SIZE = 12;
    const COLORS = ["#000000", "#80502e", "#ffffff", "#f0cf32", "#f05bbd"];
    let mapOffsetX = 0;
    let mapOffsetY = 0;
    let dragState = null;

    function applyMapOffset() {
      canvas.style.transform = "translate3d(" + mapOffsetX + "px," + mapOffsetY + "px,0)";
    }

    frame.addEventListener("pointerdown", event => {
      if (event.button !== 0 || canvas.hidden || dragState) return;
      event.preventDefault();
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: mapOffsetX,
        offsetY: mapOffsetY
      };
      frame.classList.add("is-dragging");
      frame.setPointerCapture(event.pointerId);
    });

    frame.addEventListener("pointermove", event => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      mapOffsetX = dragState.offsetX + event.clientX - dragState.startX;
      mapOffsetY = dragState.offsetY + event.clientY - dragState.startY;
      applyMapOffset();
    });

    function finishMapDrag(event) {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      dragState = null;
      frame.classList.remove("is-dragging");
      if (frame.hasPointerCapture(event.pointerId)) frame.releasePointerCapture(event.pointerId);
    }

    frame.addEventListener("pointerup", finishMapDrag);
    frame.addEventListener("pointercancel", finishMapDrag);
    frame.addEventListener("lostpointercapture", event => {
      if (dragState && event.pointerId === dragState.pointerId) {
        dragState = null;
        frame.classList.remove("is-dragging");
      }
    });

    function renderMap() {
      const status = window.KnowcraftHeadquartersMap?.getStatus(activeBaseId);
      const areas = (status?.scannedAreas || []).filter(area =>
        area.mapSnapshot && Array.isArray(area.mapSnapshot.cells));
      if (!areas.length) {
        canvas.hidden = true;
        meta.textContent = "Разведанных квадратов: 0";
        return;
      }

      const firstMap = areas[0].mapSnapshot;
      const center = areas[0].scanCell || {
        x: firstMap.origin.x + Math.floor(firstMap.width / 2),
        y: firstMap.origin.y + Math.floor(firstMap.height / 2)
      };
      const minX = Math.min(...areas.map(area => area.mapSnapshot.origin.x));
      const minY = Math.min(...areas.map(area => area.mapSnapshot.origin.y));
      const maxX = Math.max(...areas.map(area => area.mapSnapshot.origin.x + area.mapSnapshot.width - 1));
      const maxY = Math.max(...areas.map(area => area.mapSnapshot.origin.y + area.mapSnapshot.height - 1));
      const maxSpan = 513;
      const spanX = Math.min(maxSpan, Math.max(1, 2 * Math.max(center.x - minX, maxX - center.x) + 1));
      const spanY = Math.min(maxSpan, Math.max(1, 2 * Math.max(center.y - minY, maxY - center.y) + 1));
      const left = center.x - Math.floor(spanX / 2);
      const top = center.y - Math.floor(spanY / 2);
      const right = left + spanX - 1;
      const bottom = top + spanY - 1;

      const width = right - left + 1;
      const height = bottom - top + 1;
      canvas.width = width * CELL_SIZE;
      canvas.height = height * CELL_SIZE;
      const context = canvas.getContext("2d");
      context.clearRect(0, 0, canvas.width, canvas.height);

      for (const area of areas) {
        const map = area.mapSnapshot;
        for (let row = 0; row < map.height; row += 1) {
          const cells = map.cells[row] || [];
          for (let column = 0; column < map.width; column += 1) {
            const worldX = map.origin.x + column;
            const worldY = map.origin.y + row;
            if (worldX < left || worldX > right || worldY < top || worldY > bottom) continue;
            const code = Number(cells[column]) || 0;
            context.fillStyle = COLORS[code] || COLORS[0];
            context.fillRect((worldX - left) * CELL_SIZE, (worldY - top) * CELL_SIZE, CELL_SIZE, CELL_SIZE);
          }
        }
      }

      if (center.x >= left && center.x <= right && center.y >= top && center.y <= bottom) {
        context.strokeStyle = "#00eaff";
        context.lineWidth = 2;
        context.strokeRect((center.x - left) * CELL_SIZE + 1, (center.y - top) * CELL_SIZE + 1, CELL_SIZE - 2, CELL_SIZE - 2);
      }
      canvas.hidden = false;
      meta.textContent = "Разведанных квадратов: " + areas.length +
        " · Размер карты: " + width + " × " + height + " клеток" +
        " · Центр: первая разведка";
    }

    function closeDialog() {
      if (window.AppModalManager) window.AppModalManager.close(dialog);
      else {
        dialog.hidden = true;
        dialog.classList.remove("is-open");
      }
      activeBaseId = null;
    }

    function openDialog(baseId) {
      activeBaseId = String(baseId || "starting_base");
      mapOffsetX = 0;
      mapOffsetY = 0;
      applyMapOffset();
      renderMap();
      if (window.AppModalManager) window.AppModalManager.open(dialog);
      else {
        dialog.hidden = false;
        dialog.classList.add("is-open");
      }
      close.focus();
    }

    close.addEventListener("click", closeDialog);
    dialog.addEventListener("pointerdown", event => {
      if (event.target === dialog) closeDialog();
    });
    dialog.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDialog();
      }
    });
    const refreshForBase = event => {
      if (!activeBaseId || event.detail?.baseId !== activeBaseId) return;
      Promise.resolve().then(renderMap);
    };
    window.addEventListener("knowcraft:base-coordination-changed", refreshForBase);
    window.addEventListener("knowcraft:headquarters-work-changed", refreshForBase);
    window.addEventListener("knowcraft:building-interact", event => {
      if (event.detail?.buildingId === "terminal") openDialog(event.detail.groupId);
    });

    return Object.freeze({ open: openDialog, close: closeDialog, refresh: renderMap });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  const api = Object.freeze({ create });
  window.KnowcraftTileWorld.TerminalManagement = api;
  api.create();
})();
