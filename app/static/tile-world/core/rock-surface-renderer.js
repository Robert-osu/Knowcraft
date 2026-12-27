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
      const topGeometryCache = new WeakMap();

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

      function prepareSideGeometry(cluster, elevationAt, baseTileWidth, baseTileHeight) {
        const cached = sideGeometryCache.get(cluster);
        if (cached && cached.baseTileWidth === baseTileWidth &&
            cached.baseTileHeight === baseTileHeight) return cached.rows;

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
            if (typeof Path2D !== "undefined") {
              const first = currentRun.first;
              const last = currentRun.last;
              const left = first.x * baseTileWidth;
              const right = (last.x + 1) * baseTileWidth;
              const top = first.y * baseTileHeight + baseTileHeight - first.elevation;
              const faceHeight = currentRun.depth;
              const lastNoise = stableEdgeNoise(last.x + 1, first.y, 31);
              const path = new Path2D();
              path.moveTo(left, top);
              path.lineTo(right, top);
              path.lineTo(right, top + faceHeight * (0.72 + lastNoise * 0.12));
              for (let i = currentRun.cells.length - 1; i >= 0; i -= 1) {
                const cell = currentRun.cells[i];
                const cellLeft = cell.x * baseTileWidth;
                const middleNoise = stableEdgeNoise(cell.x, cell.y, 31);
                path.lineTo(cellLeft + baseTileWidth / 2,
                  top + faceHeight * (0.76 + middleNoise * 0.16));
                if (i > 0) {
                  path.lineTo(cellLeft,
                    top + faceHeight * (0.72 + middleNoise * 0.12));
                }
              }
              path.lineTo(left,
                top + faceHeight * (0.72 + stableEdgeNoise(first.x, first.y, 17) * 0.12));
              path.closePath();
              currentRun.path = path;
              currentRun.bounds = { left, right, top, bottom: top + faceHeight };
              currentRun.lastNoise = lastNoise;
            }
          }
          rows.push({ y: row.y, depth: row.depth, runs });
        }

        sideGeometryCache.set(cluster, { baseTileWidth, baseTileHeight, rows });
        return rows;
      }

      function prepareTopGeometry(cluster, baseTileWidth, baseTileHeight) {
        const cached = topGeometryCache.get(cluster);
        if (cached && cached.baseTileWidth === baseTileWidth &&
            cached.baseTileHeight === baseTileHeight) return cached;
        const elevation = cluster[0]?.elevation || 0;
        const path = typeof Path2D !== "undefined" ? new Path2D() : null;
        const rectangles = [];
        const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
        for (const cell of cluster) {
          const left = cell.x * baseTileWidth;
          const top = cell.y * baseTileHeight - elevation;
          rectangles.push({ left, top });
          if (path) path.rect(left, top, baseTileWidth, baseTileHeight);
          bounds.left = Math.min(bounds.left, left);
          bounds.top = Math.min(bounds.top, top);
          bounds.right = Math.max(bounds.right, left + baseTileWidth);
          bounds.bottom = Math.max(bounds.bottom, top + baseTileHeight);
        }
        const geometry = { baseTileWidth, baseTileHeight, elevation, path, rectangles, bounds };
        topGeometryCache.set(cluster, geometry);
        return geometry;
      }
      function drawRockSideFaces(context, frontContext, splitDepth, cluster, definition, source, tileWidth, tileHeight,
        zoom, worldX, worldY, offsetX, offsetY, elevationAt, transformFor,
        viewportWidth = Infinity, viewportHeight = Infinity) {
        const baseTileWidth = tileWidth / zoom;
        const baseTileHeight = tileHeight / zoom;
        const rows = prepareSideGeometry(cluster, elevationAt, baseTileWidth, baseTileHeight);
        if (!rows.length) return;

        for (const row of rows) {
          const rowDepth = (row.y * baseTileHeight + baseTileHeight * 0.43) * zoom;
          const rowContext = frontContext && splitDepth !== null && rowDepth > splitDepth
            ? frontContext
            : context;

          for (const run of row.runs) {
            const first = run.first;
            const last = run.last;
            const baseLeft = first.x * baseTileWidth;
            const baseRight = (last.x + 1) * baseTileWidth;
            const baseTop = first.y * baseTileHeight + baseTileHeight - first.elevation;
            const baseFaceHeight = run.depth;
            const left = (baseLeft - worldX) * zoom + offsetX;
            const right = (baseRight - worldX) * zoom + offsetX;
            const top = (baseTop - worldY) * zoom + offsetY;
            const faceHeight = baseFaceHeight * zoom;
            if (right < 0 || left > viewportWidth) continue;
            if (top + faceHeight < 0 || top > viewportHeight) continue;
            const transform = transformFor(first.x, first.y) || {};
            const turns = Number.isInteger(transform.quarterTurns) ? transform.quarterTurns % 4 : 0;

            rowContext.save();
            rowContext.translate(offsetX - worldX * zoom, offsetY - worldY * zoom);
            rowContext.scale(zoom, zoom);
            if (run.path) {
              rowContext.clip(run.path);
            } else {
              rowContext.beginPath();
              rowContext.moveTo(baseLeft, baseTop);
              rowContext.lineTo(baseRight, baseTop);
              const lastNoise = stableEdgeNoise(last.x + 1, first.y, 31);
              rowContext.lineTo(baseRight, baseTop + baseFaceHeight * (0.72 + lastNoise * 0.12));
              for (let i = run.cells.length - 1; i >= 0; i -= 1) {
                const cell = run.cells[i];
                const cellLeft = cell.x * baseTileWidth;
                const middleNoise = stableEdgeNoise(cell.x, cell.y, 31);
                rowContext.lineTo(cellLeft + baseTileWidth / 2,
                  baseTop + baseFaceHeight * (0.76 + middleNoise * 0.16));
                if (i > 0) rowContext.lineTo(cellLeft,
                  baseTop + baseFaceHeight * (0.72 + middleNoise * 0.12));
              }
              rowContext.lineTo(baseLeft,
                baseTop + baseFaceHeight * (0.72 + stableEdgeNoise(first.x, first.y, 17) * 0.12));
              rowContext.closePath();
              rowContext.clip();
            }

            const sideTexture = pickTexture(definition.rockSurfaceTextures?.side, first.x, first.y, 97);
            if (sideTexture) {
              const sideSize = imageSize(sideTexture);
              const patternWidth = sideSize.width || source.width;
              const patternHeight = sideSize.height || source.height;
              const firstWorldX = Math.floor(baseLeft / patternWidth) * patternWidth;
              const firstWorldY = Math.floor(baseTop / patternHeight) * patternHeight;
              const lastWorldX = baseRight;
              const lastWorldY = baseTop + baseFaceHeight;
              for (let y = firstWorldY; y < lastWorldY; y += patternHeight) {
                for (let x = firstWorldX; x < lastWorldX; x += patternWidth) {
                  rowContext.drawImage(sideTexture, x, y, patternWidth, patternHeight);
                }
              }
            } else {
              rowContext.translate((baseLeft + baseRight) / 2, baseTop + baseFaceHeight / 2);
              rowContext.scale((baseRight - baseLeft) / source.width, baseFaceHeight / source.height);
              if (turns) rowContext.rotate(turns * Math.PI / 2);
              rowContext.scale(transform.flipX ? -1 : 1, 1);
              const cropHeight = Math.max(1, Math.floor(source.height * 0.38));
              rowContext.drawImage(definition.texture,
                source.x, source.y + source.height - cropHeight, source.width, cropHeight,
                -source.width / 2, -source.height / 2, source.width, source.height);
            }
            rowContext.restore();

            rowContext.save();
            rowContext.translate(offsetX - worldX * zoom, offsetY - worldY * zoom);
            rowContext.scale(zoom, zoom);
            if (run.path) rowContext.clip(run.path);
            else {
              rowContext.beginPath();
              rowContext.rect(baseLeft, baseTop, baseRight - baseLeft, baseFaceHeight);
              rowContext.clip();
            }
            const shade = rowContext.createLinearGradient(0, baseTop, 0, baseTop + baseFaceHeight);
            shade.addColorStop(0, "rgba(15, 13, 12, 0.10)");
            shade.addColorStop(0.58, "rgba(15, 13, 12, 0.22)");
            shade.addColorStop(1, "rgba(8, 7, 6, 0.52)");
            rowContext.fillStyle = shade;
            rowContext.fillRect(baseLeft, baseTop, baseRight - baseLeft, baseFaceHeight);
            rowContext.restore();

            rowContext.save();
            rowContext.translate(offsetX - worldX * zoom, offsetY - worldY * zoom);
            rowContext.scale(zoom, zoom);
            rowContext.strokeStyle = "rgba(12, 10, 9, 0.48)";
            rowContext.lineWidth = Math.max(1 / zoom, baseTileWidth * 0.045);
            rowContext.beginPath();
            rowContext.moveTo(baseLeft, baseTop + 1 / zoom);
            rowContext.lineTo(baseRight, baseTop + 1 / zoom);
            rowContext.stroke();
            rowContext.strokeStyle = "rgba(231, 218, 187, 0.28)";
            rowContext.lineWidth = Math.max(0.7 / zoom, baseTileWidth * 0.018);
            rowContext.beginPath();
            rowContext.moveTo(baseLeft, baseTop - 0.5 / zoom);
            rowContext.lineTo(baseRight, baseTop - 0.5 / zoom);
            rowContext.stroke();
            rowContext.strokeStyle = "rgba(12, 10, 9, 0.16)";
            rowContext.lineWidth = Math.max(0.6 / zoom, baseTileWidth * 0.012);
            for (const crack of run.cracks) {
              const x = crack.cell.x * baseTileWidth;
              const y1 = baseTop + baseFaceHeight * 0.28;
              const y2 = baseTop + baseFaceHeight * (0.58 + crack.noise * 0.18);
              rowContext.beginPath();
              rowContext.moveTo(x, y1);
              rowContext.lineTo(x + baseTileWidth * 0.025, y2);
              rowContext.stroke();
            }
            rowContext.restore();
          }
        }
      }
      function drawRockTop(context, cluster, definition, source, tileWidth, tileHeight,
        zoom, worldX, worldY, offsetX, offsetY) {
        const firstCell = cluster[0];
        const topTexture = pickTexture(definition.rockSurfaceTextures?.top,
          firstCell.x, firstCell.y, 131) || definition.texture;
        const topSize = imageSize(topTexture);
        const topSource = topTexture === definition.texture
          ? source
          : { x: 0, y: 0, width: topSize.width, height: topSize.height };
        const baseTileWidth = tileWidth / zoom;
        const baseTileHeight = tileHeight / zoom;
        const geometry = prepareTopGeometry(cluster, baseTileWidth, baseTileHeight);
        const bounds = geometry.bounds;

        context.save();
        context.translate(offsetX - worldX * zoom, offsetY - worldY * zoom);
        context.scale(zoom, zoom);
        if (geometry.path) {
          context.clip(geometry.path);
        } else {
          context.beginPath();
          for (const rect of geometry.rectangles) {
            context.rect(rect.left, rect.top, baseTileWidth, baseTileHeight);
          }
          context.clip();
        }

        const patternWidth = topSource.width;
        const patternHeight = topSource.height;
        const firstWorldX = Math.floor(bounds.left / patternWidth) * patternWidth;
        const firstWorldY = Math.floor(bounds.top / patternHeight) * patternHeight;
        for (let y = firstWorldY; y < bounds.right && y < bounds.bottom; y += patternHeight) {
          for (let x = firstWorldX; x < bounds.right; x += patternWidth) {
            context.drawImage(topTexture, topSource.x, topSource.y, topSource.width, topSource.height,
              x, y, patternWidth, patternHeight);
          }
        }
        context.restore();
      }

    return Object.freeze({ drawRockSideFaces, drawRockTop });
  }

  return Object.freeze({ createRenderer });
});
