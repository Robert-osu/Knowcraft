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

    function drawTile(context, definition, screenX, screenY, tileWidth, tileHeight, transform, deferredOverlays) {
      const source = definition.getSourceRect
        ? definition.getSourceRect()
        : { x: definition.sourceX || 0, y: definition.sourceY || 0, width: definition.width, height: definition.height };
      const variation = transform || {};
      const turns = Number.isInteger(variation.quarterTurns) ? variation.quarterTurns % 4 : 0;
      if (definition.appearance?.style === "raised-tapered") {
        const neighbors = variation && variation.connectedNeighbors;
        if (neighbors && (neighbors.north || neighbors.east || neighbors.south || neighbors.west)) {
          drawConnectedRock(context, definition, source, screenX, screenY, tileWidth, tileHeight, variation, neighbors, deferredOverlays);
        } else {
          drawRaisedRock(context, definition, source, screenX, screenY, tileWidth, tileHeight, variation);
        }
        return;
      }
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

    function drawRaisedRock(context, definition, source, screenX, screenY, tileWidth, tileHeight, variation) {
      const appearance = definition.appearance || {};
      const lift = Math.max(0, Math.min(tileHeight * 0.9, (Number(appearance.lift) || 6) + tileHeight * 0.5));
      const topScale = Math.max(0.45, Math.min(1, Number(appearance.topScale) || 0.72));
      const baseScale = Math.max(topScale, Math.min(1, Number(appearance.baseScale) || 0.94));
      const turns = Number.isInteger(variation?.quarterTurns) ? variation.quarterTurns % 4 : 0;
      const left = screenX + tileWidth / 2;
      const bottom = screenY + tileHeight * 0.43;
      const top = screenY - lift;
      const halfTop = tileWidth * topScale / 2;
      const halfBase = tileWidth * baseScale / 2;

      context.save();
      // Ground shadow anchors the raised rock to the tile.
      context.fillStyle = "rgba(0, 0, 0, 0.34)";
      context.beginPath();
      context.ellipse(left, bottom + 1, halfBase * 0.94, tileHeight * 0.17, 0, 0, Math.PI * 2);
      context.fill();

      // Dark lower rim gives the outcrop visible thickness.
      context.fillStyle = "rgba(20, 18, 16, 0.62)";
      context.beginPath();
      context.moveTo(left - halfBase, bottom - tileHeight * 0.12);
      context.lineTo(left + halfBase, bottom - tileHeight * 0.12);
      context.lineTo(left + halfBase * 0.82, bottom + tileHeight * 0.04);
      context.lineTo(left - halfBase * 0.82, bottom + tileHeight * 0.04);
      context.closePath();
      context.fill();

      // Clip the source texture to a narrower crown and a broad lower base.
      context.save();
      context.beginPath();
      context.moveTo(left - halfBase, bottom - tileHeight * 0.12);
      context.lineTo(left - halfTop, top + tileHeight * 0.06);
      context.lineTo(left + halfTop, top + tileHeight * 0.06);
      context.lineTo(left + halfBase, bottom - tileHeight * 0.12);
      context.closePath();
      context.clip();
      // Rotate/flip the square source image first, then stretch it vertically.
      // This keeps the rock's height axis independent from texture orientation.
      context.translate(left, screenY + tileHeight / 2 - lift / 2);
      context.scale(tileWidth / source.width, (tileHeight + lift) / source.height);
      if (turns) context.rotate(turns * Math.PI / 2);
      context.scale(variation?.flipX ? -1 : 1, 1);
      context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
        -source.width / 2, -source.height / 2, source.width, source.height);
      context.restore();

      // Subtle highlight along the upper edge makes the crown read as elevated.
      context.strokeStyle = "rgba(225, 218, 198, 0.28)";
      context.lineWidth = Math.max(0.7, tileWidth * 0.025);
      context.beginPath();
      context.moveTo(left - halfTop, top + tileHeight * 0.06);
      context.lineTo(left + halfTop, top + tileHeight * 0.06);
      context.stroke();
      context.restore();
    }

    function drawConnectedRock(context, definition, source, screenX, screenY, tileWidth, tileHeight, variation, neighbors, deferredOverlays) {
      // Each cell contributes one piece of a shared silhouette. Edges facing
      // another rock reach the tile boundary; only exposed edges are tapered.
      const appearance = definition.appearance || {};
      const lift = Math.max(0, Math.min(tileHeight * 0.9, (Number(appearance.lift) || 6) + tileHeight * 0.5));
      const insetX = tileWidth * 0.16;
      const insetTop = tileHeight * 0.17;
      const insetBottom = tileHeight * 0.08;
      const left = screenX;
      const right = screenX + tileWidth;
      const top = screenY - lift;
      const bottom = screenY + tileHeight;
      const points = [
        { x: left + (neighbors.west ? 0 : insetX), y: top + (neighbors.north ? 0 : insetTop) },
        { x: right - (neighbors.east ? 0 : insetX), y: top + (neighbors.north ? 0 : insetTop) },
        { x: right - (neighbors.east ? 0 : insetX), y: bottom - (neighbors.south ? 0 : insetBottom) },
        { x: left + (neighbors.west ? 0 : insetX), y: bottom - (neighbors.south ? 0 : insetBottom) }
      ];

      context.save();
      // A single soft shadow under the connected mass anchors it to the ground.
      context.fillStyle = "rgba(0, 0, 0, 0.28)";
      context.beginPath();
      context.moveTo(points[0].x, points[0].y + 2);
      for (let i = 1; i < points.length; i += 1) context.lineTo(points[i].x, points[i].y + 2);
      context.closePath();
      context.fill();

      // The lower ledge is a separate silhouette beneath the textured face.
      const baseLeft = { x: points[3].x, y: points[3].y - tileHeight * 0.12 };
      const baseRight = { x: points[2].x, y: points[2].y - tileHeight * 0.12 };

      context.save();
      context.beginPath();
      context.moveTo(points[0].x, points[0].y);
      context.lineTo(points[1].x, points[1].y);
      context.lineTo(baseRight.x, baseRight.y);
      context.lineTo(baseLeft.x, baseLeft.y);
      context.closePath();
      context.clip();

      const turns = Number.isInteger(variation?.quarterTurns) ? variation.quarterTurns % 4 : 0;
      // Orient the square source texture before applying the vertical stretch.
      context.translate(screenX + tileWidth / 2, screenY + tileHeight / 2 - lift / 2);
      context.scale(tileWidth / source.width, (tileHeight + lift) / source.height);
      if (turns) context.rotate(turns * Math.PI / 2);
      context.scale(variation?.flipX ? -1 : 1, 1);
      context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
        -source.width / 2, -source.height / 2, source.width, source.height);
      context.restore();

      // Queue the lower ledge until every rock texture has been drawn.
      // Otherwise a later neighboring cell can paint over this protrusion.
      if (!neighbors.south) {
        const drawLowerLedge = () => {
          const lipDepth = tileHeight * 0.16;
          const center = (baseLeft.x + baseRight.x) / 2;
          const halfWidth = (baseRight.x - baseLeft.x) / 2;
          context.save();
          context.fillStyle = "rgba(20, 18, 16, 0.62)";
          context.beginPath();
          context.moveTo(baseLeft.x, baseLeft.y);
          context.lineTo(baseRight.x, baseRight.y);
          context.lineTo(center + halfWidth * 0.82, baseRight.y + lipDepth);
          context.lineTo(center - halfWidth * 0.82, baseLeft.y + lipDepth);
          context.closePath();
          context.fill();

          context.strokeStyle = "rgba(20, 18, 16, 0.52)";
          context.lineCap = "round";
          context.lineWidth = Math.max(1, tileWidth * 0.035);
          context.beginPath();
          context.moveTo(points[2].x, points[2].y);
          context.lineTo(points[3].x, points[3].y);
          context.stroke();
          context.restore();
        };
        if (Array.isArray(deferredOverlays)) deferredOverlays.push(drawLowerLedge);
        else drawLowerLedge();
      }

      // Highlight only the exposed upper perimeter.
      if (!neighbors.north) {
        context.strokeStyle = "rgba(225, 218, 198, 0.30)";
        context.lineCap = "round";
        context.lineWidth = Math.max(1, tileWidth * 0.035);
        context.beginPath();
        context.moveTo(points[0].x, points[0].y);
        context.lineTo(points[1].x, points[1].y);
        context.stroke();
      }
      if (!neighbors.north) {
        context.strokeStyle = "rgba(225, 218, 198, 0.30)";
        context.beginPath();
        context.moveTo(points[0].x, points[0].y);
        context.lineTo(points[1].x, points[1].y);
        context.stroke();
      }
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
      const deferredRockOverlays = [];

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
            if (definition.appearance?.style === "raised-tapered") {
              const isRock = (nx, ny) => map.getTile(nx, ny, layerName)?.tileId === cell.tileId;
              const neighbors = {
                north: isRock(x, y - 1),
                east: isRock(x + 1, y),
                south: isRock(x, y + 1),
                west: isRock(x - 1, y)
              };
              drawTile(context, definition, screenX, screenY, tileWidth, tileHeight,
                { ...(transform || {}), connectedNeighbors: neighbors }, deferredRockOverlays);
            } else {
              drawTile(context, definition, screenX, screenY, tileWidth, tileHeight, transform, deferredRockOverlays);
            }
          });
        }
      }
      // Draw all lower ledges last so no neighboring rock texture can cover them.
      deferredRockOverlays.forEach(drawOverlay => drawOverlay());
      context.restore();
      return { startX, startY, endX, endY };
    }
    return Object.freeze({ render });
  }
  return Object.freeze({ createRenderer });
});
