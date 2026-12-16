((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileRenderer = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  function createRenderer(options) {
    const config = options || {};
    const background = config.background || "#78945f";
    const imageSmoothing = config.imageSmoothing !== false;

    function drawTile(context, definition, screenX, screenY, tileWidth, tileHeight, transform) {
      const source = definition.getSourceRect
        ? definition.getSourceRect()
        : { x: definition.sourceX || 0, y: definition.sourceY || 0, width: definition.width, height: definition.height };
      const variation = transform || {};
      const turns = Number.isInteger(variation.quarterTurns) ? variation.quarterTurns % 4 : 0;
      context.save();
      context.translate(screenX + tileWidth / 2, screenY + tileHeight / 2);
      if (turns) context.rotate(turns * Math.PI / 2);
      context.scale(variation.flipX ? -1 : 1, 1);
      const repeat = Number.isInteger(definition.repeat) ? Math.max(1, Math.min(4, definition.repeat)) : 1;
      const patchWidth = tileWidth / repeat;
      const patchHeight = tileHeight / repeat;
      for (let row = 0; row < repeat; row += 1) {
        for (let column = 0; column < repeat; column += 1) {
          context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
            -tileWidth / 2 + column * patchWidth,
            -tileHeight / 2 + row * patchHeight,
            patchWidth, patchHeight);
        }
      }
      context.restore();
    }

    function getElevation(definition) {
      const value = Number(definition?.appearance?.elevation);
      return Number.isFinite(value) && value > 0 ? value : 0;
    }

    function drawRockSideFaces(context, cluster, definition, source, tileWidth, tileHeight,
      zoom, worldX, worldY, offsetX, offsetY, elevationAt, transformFor) {
      const edges = [];
      for (const cell of cluster) {
        const lowerElevation = elevationAt(cell.x, cell.y + 1, cell.layerName);
        const depth = cell.elevation - lowerElevation;
        if (depth > 0) edges.push({ cell, depth });
      }
      if (!edges.length) return;

      const rows = new Map();
      for (const edge of edges) {
        const key = edge.cell.y + ":" + edge.depth;
        if (!rows.has(key)) rows.set(key, []);
        rows.get(key).push(edge.cell);
      }
      for (const row of rows.values()) {
        row.sort((a, b) => a.x - b.x);
        let run = [];
        const paintRun = () => {
          if (!run.length) return;
          const first = run[0];
          const last = run[run.length - 1];
          const left = (first.x * tileWidth / zoom - worldX) * zoom + offsetX;
          const right = ((last.x + 1) * tileWidth / zoom - worldX) * zoom + offsetX;
          const groundY = (first.y * tileHeight / zoom - worldY) * zoom + offsetY;
          const top = groundY + tileHeight - first.elevation * zoom;
          const depth = first.elevation - elevationAt(first.x, first.y + 1, first.layerName);
          const faceHeight = depth * zoom;
          const transform = transformFor(first.x, first.y) || {};
          const turns = Number.isInteger(transform.quarterTurns) ? transform.quarterTurns % 4 : 0;

          context.save();
          context.beginPath();
          context.rect(left, top, right - left, faceHeight);
          context.clip();
          context.translate((left + right) / 2, top + faceHeight / 2);
          context.scale((right - left) / source.width, faceHeight / source.height);
          if (turns) context.rotate(turns * Math.PI / 2);
          context.scale(transform.flipX ? -1 : 1, 1);
          const cropHeight = Math.max(1, Math.floor(source.height * 0.3));
          context.drawImage(definition.texture,
            source.x, source.y + source.height - cropHeight, source.width, cropHeight,
            -source.width / 2, -source.height / 2, source.width, source.height);
          context.restore();

          context.fillStyle = "rgba(18, 16, 14, 0.22)";
          context.fillRect(left, top, right - left, faceHeight);
          context.strokeStyle = "rgba(12, 11, 10, 0.58)";
          context.lineWidth = Math.max(1, tileWidth * 0.025);
          context.beginPath();
          context.moveTo(left, top + faceHeight);
          context.lineTo(right, top + faceHeight);
          context.stroke();
          run = [];
        };

        for (const cell of row) {
          const previous = run[run.length - 1];
          if (previous && (cell.x !== previous.x + 1 ||
              cell.elevation - elevationAt(cell.x, cell.y + 1, cell.layerName) !==
              previous.elevation - elevationAt(previous.x, previous.y + 1, previous.layerName))) {
            paintRun();
          }
          run.push(cell);
        }
        paintRun();
      }
    }

    function drawRockTop(context, cluster, definition, source, tileWidth, tileHeight,
      zoom, worldX, worldY, offsetX, offsetY, transformFor) {
      const elevation = cluster[0].elevation;
      const rectangles = cluster.map(cell => {
        const x = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
        const y = (cell.y * tileHeight / zoom - worldY) * zoom + offsetY - elevation * zoom;
        return { x, y };
      });
      const bounds = rectangles.reduce((result, rect) => ({
        left: Math.min(result.left, rect.x),
        top: Math.min(result.top, rect.y),
        right: Math.max(result.right, rect.x + tileWidth),
        bottom: Math.max(result.bottom, rect.y + tileHeight)
      }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
      const transform = transformFor(cluster[0].x, cluster[0].y) || {};
      const turns = Number.isInteger(transform.quarterTurns) ? transform.quarterTurns % 4 : 0;

      context.save();
      context.beginPath();
      rectangles.forEach(rect => context.rect(rect.x, rect.y, tileWidth, tileHeight));
      context.clip();
      context.translate((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2);
      context.scale((bounds.right - bounds.left) / source.width, (bounds.bottom - bounds.top) / source.height);
      if (turns) context.rotate(turns * Math.PI / 2);
      context.scale(transform.flipX ? -1 : 1, 1);
      context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
        -source.width / 2, -source.height / 2, source.width, source.height);
      context.restore();
    }

    function render(context, map, registry, viewport) {
      if (!context || !map || !registry) throw new TypeError("Canvas context, tile map and registry are required");
      const view = viewport || {};
      const zoom = Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1;
      const tileWidth = map.tileWidth * zoom;
      const tileHeight = map.tileHeight * zoom;
      const width = Math.max(0, Number(view.width) || 0);
      const height = Math.max(0, Number(view.height) || 0);
      const worldX = Number(view.worldX) || 0;
      const worldY = Number(view.worldY) || 0;
      const offsetX = Number(view.offsetX) || 0;
      const offsetY = Number(view.offsetY) || 0;
      const variationProvider = view.variationProvider || null;

      function transformFor(x, y) {
        return variationProvider && typeof variationProvider.getTransform === "function"
          ? variationProvider.getTransform(x, y, map.tileWidth, map.tileHeight)
          : null;
      }

      context.save();
      if (view.clearBackground !== false) {
        context.fillStyle = view.background || background;
        context.fillRect(0, 0, width, height);
      }
      context.imageSmoothingEnabled = imageSmoothing;
      if (imageSmoothing && "imageSmoothingQuality" in context) context.imageSmoothingQuality = "high";
      const startX = map.width === null ? Math.floor(worldX / map.tileWidth) : Math.max(0, Math.floor(worldX / map.tileWidth));
      const startY = map.height === null ? Math.floor(worldY / map.tileHeight) : Math.max(0, Math.floor(worldY / map.tileHeight));
      const endX = map.width === null ? Math.ceil((worldX + width / zoom) / map.tileWidth)
        : Math.min(map.width, Math.ceil((worldX + width / zoom) / map.tileWidth));
      const endY = map.height === null ? Math.ceil((worldY + height / zoom) / map.tileHeight)
        : Math.min(map.height, Math.ceil((worldY + height / zoom) / map.tileHeight));
      const layerNames = map.getLayers();
      const defaultTileId = view.defaultTileId || null;
      const defaultTile = defaultTileId ? registry.get(defaultTileId) : null;
      const rockCells = [];
      for (let y = startY; y < endY; y += 1) {
        for (let x = startX; x < endX; x += 1) {
          const screenX = (x * map.tileWidth - worldX) * zoom + offsetX;
          const screenY = (y * map.tileHeight - worldY) * zoom + offsetY;
          const transform = transformFor(x, y);
          if (defaultTile && !map.getTile(x, y, "ground")) {
            drawTile(context, defaultTile, screenX, screenY, tileWidth, tileHeight, transform, deferredRockOverlays);
          }
          layerNames.forEach(layerName => {
            const cell = map.getTile(x, y, layerName);
            if (!cell) return;
            const definition = registry.get(cell.tileId);
            if (!definition) return;
            if (typeof view.tileFilter === "function" && !view.tileFilter(definition, cell, x, y, layerName)) return;
            if (getElevation(definition) > 0) {
              rockCells.push({ x, y, cell, definition, layerName, elevation: getElevation(definition) });
              return;
            }
            drawTile(context, definition, screenX, screenY, tileWidth, tileHeight, transform);
          });
        }
      }

      const elevationAt = (x, y, layerName) => {
        const neighbor = map.getTile(x, y, layerName);
        if (!neighbor) return 0;
        return getElevation(registry.get(neighbor.tileId));
      };
      const pending = new Map(rockCells.map(item => [item.x + "," + item.y + "," + item.layerName, item]));
      const clusters = [];
      while (pending.size) {
        const first = pending.values().next().value;
        pending.delete(first.x + "," + first.y + "," + first.layerName);
        const cluster = [first];
        const queue = [first];
        while (queue.length) {
          const current = queue.pop();
          for (const [nx, ny] of [[current.x + 1, current.y], [current.x - 1, current.y], [current.x, current.y + 1], [current.x, current.y - 1]]) {
            const key = nx + "," + ny + "," + current.layerName;
            const neighbor = pending.get(key);
            if (neighbor && neighbor.cell.tileId === first.cell.tileId &&
                neighbor.elevation === first.elevation) {
              pending.delete(key);
              cluster.push(neighbor);
              queue.push(neighbor);
            }
          }
        }
        clusters.push({ cells: cluster, definition: first.definition });
      }

      // Elevation is real geometry: exposed south edges become vertical faces
      // between the raised top and the lower neighboring surface. Faces are
      // painted first; continuous top textures are painted afterward.
      for (const cluster of clusters) {
        const source = cluster.definition.getSourceRect
          ? cluster.definition.getSourceRect()
          : { x: cluster.definition.sourceX || 0, y: cluster.definition.sourceY || 0,
              width: cluster.definition.width, height: cluster.definition.height };
        drawRockSideFaces(context, cluster.cells, cluster.definition, source,
          tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, elevationAt, transformFor);
      }
      for (const cluster of clusters) {
        const source = cluster.definition.getSourceRect
          ? cluster.definition.getSourceRect()
          : { x: cluster.definition.sourceX || 0, y: cluster.definition.sourceY || 0,
              width: cluster.definition.width, height: cluster.definition.height };
        drawRockTop(context, cluster.cells, cluster.definition, source,
          tileWidth, tileHeight, zoom, worldX, worldY, offsetX, offsetY, transformFor);
      }
      context.restore();
      return { startX, startY, endX, endY };
    }
    return Object.freeze({ render });
  }
  return Object.freeze({ createRenderer });
});
