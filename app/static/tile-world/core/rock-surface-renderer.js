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

      const sideGeometryCache = new WeakMap();

      function imageSize(texture) {
        return {
          width: texture?.naturalWidth || texture?.width || 0,
          height: texture?.naturalHeight || texture?.height || 0
        };
      }

      function pickTexture(textures, x, y, salt) {
        if (!Array.isArray(textures) || !textures.length) return null;
        const index = Math.min(textures.length - 1,
          Math.floor(stableEdgeNoise(x, y, salt) * textures.length));
        return textures[index] || null;
      }

      function prepareSideGeometry(cluster, elevationAt) {
        const cached = sideGeometryCache.get(cluster);
        if (cached) return cached;

        const rowsByKey = new Map();
        for (const cell of cluster) {
          const lowerElevation = elevationAt(cell.x, cell.y + 1, cell.layerName);
          const depth = cell.elevation - lowerElevation;
          if (depth <= 0) continue;
          const key = cell.y + ":" + depth;
          let row = rowsByKey.get(key);
          if (!row) {
            row = { y: cell.y, depth, cells: [] };
            rowsByKey.set(key, row);
          }
          row.cells.push(cell);
        }

        const rows = [];
        for (const row of rowsByKey.values()) {
          row.cells.sort((a, b) => a.x - b.x);
          const runs = [];
          let run = null;
          for (const cell of row.cells) {
            if (!run || cell.x !== run.last.x + 1) {
              run = { cells: [], first: cell, last: cell, depth: row.depth, cracks: [] };
              runs.push(run);
            }
            run.cells.push(cell);
            run.last = cell;
          }
          for (const currentRun of runs) {
            for (let i = 1; i < currentRun.cells.length; i += 1) {
              const cell = currentRun.cells[i];
              if (stableEdgeNoise(cell.x, cell.y, 53) >= 0.42) {
                currentRun.cracks.push({
                  cell,
                  noise: stableEdgeNoise(cell.x, cell.y, 71)
                });
              }
            }
          }
          rows.push({
            y: row.y,
            depth: row.depth,
            runs
          });
        }

        sideGeometryCache.set(cluster, rows);
        return rows;
      }

      function drawRockSideFaces(context, frontContext, splitDepth, cluster, definition, source, tileWidth, tileHeight,
        zoom, worldX, worldY, offsetX, offsetY, elevationAt, transformFor,
        viewportWidth = Infinity, viewportHeight = Infinity) {
        const rows = prepareSideGeometry(cluster, elevationAt);
        if (!rows.length) return;

        for (const row of rows) {
          const rowDepth = (row.y * tileHeight / zoom + tileHeight / zoom * 0.43) * zoom;
          const rowContext = frontContext && splitDepth !== null && rowDepth > splitDepth
            ? frontContext
            : context;

          for (const run of row.runs) {
            const first = run.first;
            const last = run.last;
            const left = (first.x * tileWidth / zoom - worldX) * zoom + offsetX;
            const right = ((last.x + 1) * tileWidth / zoom - worldX) * zoom + offsetX;
            if (right < 0 || left > viewportWidth) continue;
            const groundY = (first.y * tileHeight / zoom - worldY) * zoom + offsetY;
            const top = groundY + tileHeight - first.elevation * zoom;
            const faceHeight = run.depth * zoom;
            if (top + faceHeight < 0 || top > viewportHeight) continue;
            const transform = transformFor(first.x, first.y) || {};
            const turns = Number.isInteger(transform.quarterTurns) ? transform.quarterTurns % 4 : 0;

            rowContext.save();
            rowContext.beginPath();
            rowContext.moveTo(left, top);
            rowContext.lineTo(right, top);
            const lastNoise = stableEdgeNoise(last.x + 1, first.y, 31);
            rowContext.lineTo(right, top + faceHeight * (0.72 + lastNoise * 0.12));
            for (let i = run.cells.length - 1; i >= 0; i -= 1) {
              const cell = run.cells[i];
              const cellLeft = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
              const cellRight = ((cell.x + 1) * tileWidth / zoom - worldX) * zoom + offsetX;
              const middleNoise = stableEdgeNoise(cell.x, cell.y, 31);
              rowContext.lineTo((cellLeft + cellRight) / 2,
                top + faceHeight * (0.76 + middleNoise * 0.16));
              if (i > 0) {
                rowContext.lineTo(cellLeft,
                  top + faceHeight * (0.72 + middleNoise * 0.12));
              }
            }
            rowContext.lineTo(left,
              top + faceHeight * (0.72 + stableEdgeNoise(first.x, first.y, 17) * 0.12));
            rowContext.closePath();
            rowContext.clip();

            const sideTexture = pickTexture(definition.rockSurfaceTextures?.side, first.x, first.y, 97);
            if (sideTexture) {
              // Keep side artwork at the same native world scale as the top
              // platform: repeat the full image instead of stretching it to
              // the width/height of each cliff run.
              const sideSize = imageSize(sideTexture);
              const patternWidth = sideSize.width || source.width;
              const patternHeight = sideSize.height || source.height;
              const firstWorldX = Math.floor((worldX + (left - offsetX) / zoom) / patternWidth) * patternWidth;
              const firstWorldY = Math.floor((worldY + (top - offsetY) / zoom) / patternHeight) * patternHeight;
              const lastWorldX = worldX + (right - offsetX) / zoom;
              const lastWorldY = worldY + (top + faceHeight - offsetY) / zoom;
              for (let y = firstWorldY; y < lastWorldY; y += patternHeight) {
                for (let x = firstWorldX; x < lastWorldX; x += patternWidth) {
                  const screenX = (x - worldX) * zoom + offsetX;
                  const screenY = (y - worldY) * zoom + offsetY;
                  rowContext.drawImage(sideTexture,
                    screenX, screenY, patternWidth * zoom, patternHeight * zoom);
                }
              }
            } else {
              rowContext.translate((left + right) / 2, top + faceHeight / 2);
              rowContext.scale((right - left) / source.width, faceHeight / source.height);
              if (turns) rowContext.rotate(turns * Math.PI / 2);
              rowContext.scale(transform.flipX ? -1 : 1, 1);
              const cropHeight = Math.max(1, Math.floor(source.height * 0.38));
              rowContext.drawImage(definition.texture,
                source.x, source.y + source.height - cropHeight, source.width, cropHeight,
                -source.width / 2, -source.height / 2, source.width, source.height);
            }
            rowContext.restore();

            rowContext.save();
            rowContext.beginPath();
            rowContext.moveTo(left, top);
            rowContext.lineTo(right, top);
            rowContext.lineTo(right, top + faceHeight * (0.72 + lastNoise * 0.12));
            for (let i = run.cells.length - 1; i >= 0; i -= 1) {
              const cell = run.cells[i];
              const cellLeft = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
              const cellRight = ((cell.x + 1) * tileWidth / zoom - worldX) * zoom + offsetX;
              const middleNoise = stableEdgeNoise(cell.x, cell.y, 31);
              rowContext.lineTo((cellLeft + cellRight) / 2,
                top + faceHeight * (0.76 + middleNoise * 0.16));
              if (i > 0) rowContext.lineTo(cellLeft,
                top + faceHeight * (0.72 + middleNoise * 0.12));
            }
            rowContext.lineTo(left,
              top + faceHeight * (0.72 + stableEdgeNoise(first.x, first.y, 17) * 0.12));
            rowContext.closePath();
            rowContext.clip();
            const shade = rowContext.createLinearGradient(0, top, 0, top + faceHeight);
            shade.addColorStop(0, "rgba(15, 13, 12, 0.10)");
            shade.addColorStop(0.58, "rgba(15, 13, 12, 0.22)");
            shade.addColorStop(1, "rgba(8, 7, 6, 0.52)");
            rowContext.fillStyle = shade;
            rowContext.fillRect(left, top, right - left, faceHeight);
            rowContext.restore();

            rowContext.strokeStyle = "rgba(12, 10, 9, 0.48)";
            rowContext.lineWidth = Math.max(1, tileWidth * 0.045);
            rowContext.beginPath();
            rowContext.moveTo(left, top + 1);
            rowContext.lineTo(right, top + 1);
            rowContext.stroke();
            rowContext.strokeStyle = "rgba(231, 218, 187, 0.28)";
            rowContext.lineWidth = Math.max(0.7, tileWidth * 0.018);
            rowContext.beginPath();
            rowContext.moveTo(left, top - 0.5);
            rowContext.lineTo(right, top - 0.5);
            rowContext.stroke();

            rowContext.strokeStyle = "rgba(12, 10, 9, 0.16)";
            rowContext.lineWidth = Math.max(0.6, tileWidth * 0.012);
            for (const crack of run.cracks) {
              const x = (crack.cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
              const y1 = top + faceHeight * 0.28;
              const y2 = top + faceHeight * (0.58 + crack.noise * 0.18);
              rowContext.beginPath();
              rowContext.moveTo(x, y1);
              rowContext.lineTo(x + tileWidth * 0.025, y2);
              rowContext.stroke();
            }
          }
        }
      }

      function drawRockTop(context, cluster, definition, source, tileWidth, tileHeight,
        zoom, worldX, worldY, offsetX, offsetY) {
        const elevation = cluster[0].elevation;
        const firstCell = cluster[0];
        const topTexture = pickTexture(definition.rockSurfaceTextures?.top,
          firstCell.x, firstCell.y, 131) || definition.texture;
        const topSize = imageSize(topTexture);
        const topSource = topTexture === definition.texture
          ? source
          : { x: 0, y: 0, width: topSize.width, height: topSize.height };
        const rectangles = cluster.map(cell => {
          const x = (cell.x * tileWidth / zoom - worldX) * zoom + offsetX;
          const groundY = (cell.y * tileHeight / zoom - worldY) * zoom + offsetY;
          return { x, y: groundY - elevation * zoom };
        });
  
        const bounds = rectangles.reduce((result, rect) => ({
          left: Math.min(result.left, rect.x),
          top: Math.min(result.top, rect.y),
          right: Math.max(result.right, rect.x + tileWidth),
          bottom: Math.max(result.bottom, rect.y + tileHeight)
        }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
  
        context.save();
        context.beginPath();
        rectangles.forEach(rect => context.rect(rect.x, rect.y, tileWidth, tileHeight));
        context.clip();
  
        // Tile the source at a fixed world-space scale and origin. Neither the
        // cluster bounds nor its elevation can change the texture's size/phase.
        const patternWidth = topSource.width;
        const patternHeight = topSource.height;
        const firstWorldX = Math.floor((worldX + (bounds.left - offsetX) / zoom) / patternWidth) * patternWidth;
        const firstWorldY = Math.floor((worldY + (bounds.top - offsetY) / zoom) / patternHeight) * patternHeight;
        const lastWorldX = worldX + (bounds.right - offsetX) / zoom;
        const lastWorldY = worldY + (bounds.bottom - offsetY) / zoom;
        for (let y = firstWorldY; y < lastWorldY; y += patternHeight) {
          for (let x = firstWorldX; x < lastWorldX; x += patternWidth) {
            const screenX = (x - worldX) * zoom + offsetX;
            const screenY = (y - worldY) * zoom + offsetY;
            context.drawImage(topTexture, topSource.x, topSource.y, topSource.width, topSource.height,
              screenX, screenY, patternWidth * zoom, patternHeight * zoom);
          }
        }
        context.restore();
      }

    return Object.freeze({ drawRockSideFaces, drawRockTop });
  }

  return Object.freeze({ createRenderer });
});
