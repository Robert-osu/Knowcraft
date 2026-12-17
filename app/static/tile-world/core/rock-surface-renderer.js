((root, factory) => {
  const api = factory(root);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.RockSurfaceRenderer = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function createRenderer() {
      function stableEdgeNoise(x, y, salt) {
        let hash = Math.imul(x ^ 0x9e3779b9, 0x85ebca6b);
        hash ^= Math.imul(y ^ (salt || 0xc2b2ae35), 0x27d4eb2f);
        hash ^= hash >>> 15;
        hash = Math.imul(hash, 0x2c1b3c6d);
        hash ^= hash >>> 12;
        return (hash >>> 0) / 4294967295;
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
            const faceHeight = (first.elevation - elevationAt(first.x, first.y + 1, first.layerName)) * zoom;
            const transform = transformFor(first.x, first.y) || {};
            const turns = Number.isInteger(transform.quarterTurns) ? transform.quarterTurns % 4 : 0;
  
            // A stable, low-amplitude contour breaks the perfectly rectangular
            // cliff silhouette without introducing frame-to-frame flicker.
            const contour = [{ x: left, y: top + faceHeight * (0.72 + stableEdgeNoise(first.x, first.y, 17) * 0.12) }];
            for (const cell of run) {
              const cellLeft = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
              const cellRight = ((cell.x + 1) * tileWidth / zoom - worldX) * zoom + offsetX;
              const n1 = stableEdgeNoise(cell.x, cell.y, 31);
              const n2 = stableEdgeNoise(cell.x + 1, cell.y, 31);
              contour.push({ x: (cellLeft + cellRight) / 2, y: top + faceHeight * (0.76 + n1 * 0.16) });
              contour.push({ x: cellRight, y: top + faceHeight * (0.72 + n2 * 0.12) });
            }
  
            context.save();
            context.beginPath();
            context.moveTo(left, top);
            context.lineTo(right, top);
            context.lineTo(contour[contour.length - 1].x, contour[contour.length - 1].y);
            for (let i = contour.length - 2; i >= 0; i -= 1) {
              context.lineTo(contour[i].x, contour[i].y);
            }
            context.closePath();
            context.clip();
  
            context.translate((left + right) / 2, top + faceHeight / 2);
            context.scale((right - left) / source.width, faceHeight / source.height);
            if (turns) context.rotate(turns * Math.PI / 2);
            context.scale(transform.flipX ? -1 : 1, 1);
            const cropHeight = Math.max(1, Math.floor(source.height * 0.38));
            context.drawImage(definition.texture,
              source.x, source.y + source.height - cropHeight, source.width, cropHeight,
              -source.width / 2, -source.height / 2, source.width, source.height);
            context.restore();
  
            // Darken toward the foot of the cliff; the gradient gives the face
            // depth while retaining detail from the original rock texture.
            context.save();
            context.beginPath();
            context.moveTo(left, top);
            context.lineTo(right, top);
            context.lineTo(contour[contour.length - 1].x, contour[contour.length - 1].y);
            for (let i = contour.length - 2; i >= 0; i -= 1) context.lineTo(contour[i].x, contour[i].y);
            context.closePath();
            context.clip();
            const shade = context.createLinearGradient(0, top, 0, top + faceHeight);
            shade.addColorStop(0, "rgba(15, 13, 12, 0.10)");
            shade.addColorStop(0.58, "rgba(15, 13, 12, 0.22)");
            shade.addColorStop(1, "rgba(8, 7, 6, 0.52)");
            context.fillStyle = shade;
            context.fillRect(left, top, right - left, faceHeight);
            context.restore();
  
            // Thin ledge shadow and a restrained highlight separate the upper
            // plane from the vertical face.
            context.strokeStyle = "rgba(12, 10, 9, 0.48)";
            context.lineWidth = Math.max(1, tileWidth * 0.045);
            context.beginPath();
            context.moveTo(left, top + 1);
            context.lineTo(right, top + 1);
            context.stroke();
            context.strokeStyle = "rgba(231, 218, 187, 0.28)";
            context.lineWidth = Math.max(0.7, tileWidth * 0.018);
            context.beginPath();
            context.moveTo(left, top - 0.5);
            context.lineTo(right, top - 0.5);
            context.stroke();
  
            // Small, deterministic cracks at cell joins add scale without
            // drawing seams between neighboring top surfaces.
            context.strokeStyle = "rgba(12, 10, 9, 0.16)";
            context.lineWidth = Math.max(0.6, tileWidth * 0.012);
            for (let i = 1; i < run.length; i += 1) {
              const cell = run[i];
              if (stableEdgeNoise(cell.x, cell.y, 53) < 0.42) continue;
              const x = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
              const y1 = top + faceHeight * 0.28;
              const y2 = top + faceHeight * (0.58 + stableEdgeNoise(cell.x, cell.y, 71) * 0.18);
              context.beginPath();
              context.moveTo(x, y1);
              context.lineTo(x + tileWidth * 0.025, y2);
              context.stroke();
            }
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
        zoom, worldX, worldY, offsetX, offsetY) {
        const elevation = cluster[0].elevation;
        const elevationOffset = elevation * zoom;
        const tileStepX = tileWidth;
        const tileStepY = tileHeight;
        const mapTileWidth = tileWidth / zoom;
        const mapTileHeight = tileHeight / zoom;
        const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };

        // Build the clipping path and its bounds in one pass. Avoid allocating
        // a rectangle object for every rock cell on every rendered frame.
        context.save();
        context.beginPath();
        for (const cell of cluster) {
          const x = (cell.x * mapTileWidth - worldX) * zoom + offsetX;
          const y = (cell.y * mapTileHeight - worldY) * zoom + offsetY - elevationOffset;
          context.rect(x, y, tileStepX, tileStepY);
          if (x < bounds.left) bounds.left = x;
          if (y < bounds.top) bounds.top = y;
          if (x + tileStepX > bounds.right) bounds.right = x + tileStepX;
          if (y + tileStepY > bounds.bottom) bounds.bottom = y + tileStepY;
        }
        context.clip();
  
        // Tile the source at a fixed world-space scale and origin. Neither the
        // cluster bounds nor its elevation can change the texture's size/phase.
        const patternWidth = source.width;
        const patternHeight = source.height;
        const firstWorldX = Math.floor((worldX + (bounds.left - offsetX) / zoom) / patternWidth) * patternWidth;
        const firstWorldY = Math.floor((worldY + (bounds.top - offsetY) / zoom) / patternHeight) * patternHeight;
        const lastWorldX = worldX + (bounds.right - offsetX) / zoom;
        const lastWorldY = worldY + (bounds.bottom - offsetY) / zoom;
        for (let y = firstWorldY; y < lastWorldY; y += patternHeight) {
          for (let x = firstWorldX; x < lastWorldX; x += patternWidth) {
            const screenX = (x - worldX) * zoom + offsetX;
            const screenY = (y - worldY) * zoom + offsetY;
            context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
              screenX, screenY, patternWidth * zoom, patternHeight * zoom);
          }
        }
        context.restore();
      }

    return Object.freeze({ drawRockSideFaces, drawRockTop });
  }

  return Object.freeze({ createRenderer });
});
