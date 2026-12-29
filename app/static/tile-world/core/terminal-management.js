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

    const { dialog, frame, canvas } = window.KnowcraftTileWorld.TerminalMapView.create(); document.createElement("div");
    panel.className = "knowcraft-terminal-panel";
    const frame = document.createElement("div");
    frame.className = "knowcraft-terminal-map-frame";
    const canvas = document.createElement("canvas");
    canvas.className = "knowcraft-terminal-map";
    canvas.hidden = true;
    frame.append(canvas);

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
    content.append(frame);
    panel.append(panelBackground, content, panelBorder);
    dialog.append(style, panel);
    document.body.append(dialog);

    let activeBaseId = null;
    const CELL_SIZE = 64;
    const COLORS = ["#000000", "#80502e", "#ffffff", "#f0cf32", "#f05bbd"];
    let mapOffsetX = 0;
    let mapOffsetY = 0;
    let dragState = null;
    const mapComposer = window.KnowcraftTileWorld?.TerminalMapComposer?.create();
    let latestComposition = [];
    let renderRevision = 0;
    const markerImagePromises = new Map();
    const MARKER_BASE_PATH = "/static/worlds/2d/ui/map/markers/";

    function makeMarkerBackgroundTransparent(image) {
      const width = image.naturalWidth || image.width;
      const height = image.naturalHeight || image.height;
      const work = document.createElement("canvas");
      work.width = width;
      work.height = height;
      const workContext = work.getContext("2d", { willReadFrequently: true });
      workContext.drawImage(image, 0, 0);
      const frame = workContext.getImageData(0, 0, width, height);
      const pixels = frame.data;
      const corners = [
        0,
        (width - 1) * 4,
        ((height - 1) * width) * 4,
        ((height * width) - 1) * 4
      ];
      const background = [0, 0, 0];
      for (const offset of corners) {
        for (let channel = 0; channel < 3; channel += 1) background[channel] += pixels[offset + channel] / corners.length;
      }
      const visited = new Uint8Array(width * height);
      const queue = new Int32Array(width * height);
      let head = 0;
      let tail = 0;
      for (const offset of corners) {
        const index = offset / 4;
        if (!visited[index]) {
          visited[index] = 1;
          queue[tail++] = index;
        }
      }
      while (head < tail) {
        const index = queue[head++];
        const offset = index * 4;
        const dr = pixels[offset] - background[0];
        const dg = pixels[offset + 1] - background[1];
        const db = pixels[offset + 2] - background[2];
        const distance = Math.sqrt(dr * dr + dg * dg + db * db);
        if (distance > 92 || pixels[offset + 3] === 0) continue;
        pixels[offset + 3] = Math.round(pixels[offset + 3] * Math.max(0, Math.min(1, (distance - 42) / 50)));
        const x = index % width;
        const y = Math.floor(index / width);
        const neighbors = [
          x > 0 ? index - 1 : -1,
          x + 1 < width ? index + 1 : -1,
          y > 0 ? index - width : -1,
          y + 1 < height ? index + width : -1
        ];
        for (const next of neighbors) {
          if (next < 0 || visited[next]) continue;
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
      workContext.putImageData(frame, 0, 0);
      return work;
    }

    function getMarkerImage(resourceType, size) {
      const prefix = resourceType === "crystal" ? "crystal"
        : resourceType === "rock" ? "stone"
        : null;
      if (!prefix || !Number.isInteger(size) || size < 1 || size > 5) {
        return Promise.resolve(null);
      }
      const key = prefix + "-" + size;
      if (markerImagePromises.has(key)) return markerImagePromises.get(key);

      const promise = new Promise(resolve => {
        const image = new Image();
        image.onload = () => resolve(resourceType === "rock" ? makeMarkerBackgroundTransparent(image) : image);
        image.onerror = () => {
          console.warn("[Knowcraft terminal] Не удалось загрузить маркер карты: " + key);
          resolve(null);
        };
        image.src = MARKER_BASE_PATH + key + ".png?v=map-markers-1";
      });
      markerImagePromises.set(key, promise);
      return promise;
    }

    function drawCenterMarker(context, left, top, center) {
      context.strokeStyle = "#00eaff";
      context.lineWidth = 2;
      context.strokeRect(
        (center.x - left) * CELL_SIZE + 1,
        (center.y - top) * CELL_SIZE + 1,
        CELL_SIZE - 2,
        CELL_SIZE - 2
      );
    }

    function drawMapGuides(context, left, top, width, height) {
      const pixelWidth = width * CELL_SIZE;
      const pixelHeight = height * CELL_SIZE;

      // Tile boundaries stay almost invisible: enough to read individual cells
      // without bringing back the old colored tile overlay.
      context.save();
      context.beginPath();
      context.strokeStyle = "rgba(89, 229, 255, 0.075)";
      context.lineWidth = 1;
      for (let x = 0; x <= width; x += 1) {
        const px = Math.round(x * CELL_SIZE) + 0.5;
        context.moveTo(px, 0);
        context.lineTo(px, pixelHeight);
      }
      for (let y = 0; y <= height; y += 1) {
        const py = Math.round(y * CELL_SIZE) + 0.5;
        context.moveTo(0, py);
        context.lineTo(pixelWidth, py);
      }
      context.stroke();

      // Chunk borders are more visible and use the world-aligned 16x16 grid.
      const firstChunkX = Math.ceil(left / 16) * 16;
      const firstChunkY = Math.ceil(top / 16) * 16;
      context.beginPath();
      context.strokeStyle = "rgba(89, 229, 255, 0.30)";
      context.lineWidth = 2;
      for (let worldX = firstChunkX; worldX <= left + width; worldX += 16) {
        const px = Math.round((worldX - left) * CELL_SIZE) + 0.5;
        context.moveTo(px, 0);
        context.lineTo(px, pixelHeight);
      }
      for (let worldY = firstChunkY; worldY <= top + height; worldY += 16) {
        const py = Math.round((worldY - top) * CELL_SIZE) + 0.5;
        context.moveTo(0, py);
        context.lineTo(pixelWidth, py);
      }
      context.stroke();
      context.restore();
    }

    function drawCompositionMarkers(revision, context, left, top, width, height, center) {
      const draws = [];
      for (const chunk of latestComposition) {
        for (const placement of chunk.placements || []) {
          draws.push({
            placement,
            imagePromise: getMarkerImage(placement.resourceType, placement.size),
            worldX: chunk.origin.x + placement.x,
            worldY: chunk.origin.y + placement.y
          });
        }
      }

      Promise.all(draws.map(item => item.imagePromise)).then(images => {
        if (revision !== renderRevision) return;
        context.imageSmoothingEnabled = false;
        for (let index = 0; index < draws.length; index += 1) {
          const image = images[index];
          if (!image) continue;
          const item = draws[index];
          const placement = item.placement;
          const x = (item.worldX - left) * CELL_SIZE;
          const y = (item.worldY - top) * CELL_SIZE;
          const size = placement.size * CELL_SIZE;
          context.drawImage(image, x, y, size, size);
        }
        drawMapGuides(context, left, top, width, height);
        drawCenterMarker(context, left, top, center);
      });
    }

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
      const currentRenderRevision = ++renderRevision;
      latestComposition = [];
      const status = window.KnowcraftHeadquartersMap?.getStatus(activeBaseId);
      const areas = (status?.scannedAreas || []).filter(area =>
        area.mapSnapshot && Array.isArray(area.mapSnapshot.cells));
      if (!areas.length) {
        canvas.hidden = true;
        return;
      }

      const firstMap = areas[0].mapSnapshot;
      // Use the building's canonical integer center tile. A survey cell is not
      // a substitute: it describes where a bot/player scanned, not the building.
      const headquartersCenter = status?.headquarters?.centerPoint;
      const center = Number.isInteger(headquartersCenter?.x) &&
        Number.isInteger(headquartersCenter?.y)
        ? headquartersCenter
        : {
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

      const chunkGrids = new Map();
      for (const area of areas) {
        const map = area.mapSnapshot;
        for (let row = 0; row < map.height; row += 1) {
          const cells = map.cells[row] || [];
          for (let column = 0; column < map.width; column += 1) {
            const worldX = map.origin.x + column;
            const worldY = map.origin.y + row;
            if (worldX < left || worldX > right || worldY < top || worldY > bottom) continue;
            const code = Number(cells[column]) || 0;

            const chunkX = Math.floor(worldX / 16);
            const chunkY = Math.floor(worldY / 16);
            const chunkId = chunkX + "," + chunkY;
            let chunk = chunkGrids.get(chunkId);
            if (!chunk) {
              chunk = Array.from({ length: 16 }, () => Array(16).fill(5));
              chunkGrids.set(chunkId, chunk);
            }
            const localX = ((worldX % 16) + 16) % 16;
            const localY = ((worldY % 16) + 16) % 16;
            chunk[localY][localX] = code;
          }
        }
      }

      latestComposition = [];
      if (mapComposer) {
        for (const [chunkId, cells] of chunkGrids) {
          latestComposition.push({
            chunkId,
            origin: {
              x: Number(chunkId.split(",")[0]) * 16,
              y: Number(chunkId.split(",")[1]) * 16
            },
            ...mapComposer.composeChunk({ chunkId, cells })
          });
        }
      }

      if (center.x >= left && center.x <= right && center.y >= top && center.y <= bottom) {
        drawCompositionMarkers(currentRenderRevision, context, left, top, width, height, center);
      }
      canvas.hidden = false;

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
      dialog.focus();
    }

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

    return Object.freeze({ open: openDialog, close: closeDialog, refresh: renderMap, getComposition: () => latestComposition });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  const api = Object.freeze({ create });
  window.KnowcraftTileWorld.TerminalManagement = api;
  window.KnowcraftTileWorld.TerminalManagementInstance = api.create();
})();
