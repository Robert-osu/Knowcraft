(() => {
  "use strict";

  function create({ canvas, markerAssets }) {
    const CELL_SIZE = 64;

    function drawCenterMarker(context, left, top, centerCell) {
      context.strokeStyle = "#00eaff";
      context.lineWidth = 2;
      context.strokeRect(
        (centerCell.x - left) * CELL_SIZE + 1,
        (centerCell.y - top) * CELL_SIZE + 1,
        CELL_SIZE - 2,
        CELL_SIZE - 2
      );
    }

    function drawMapGuides(context, left, top, width, height, cellsPerChunk) {
      const pixelWidth = width * CELL_SIZE;
      const pixelHeight = height * CELL_SIZE;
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

      const firstChunkX = Math.ceil(left / cellsPerChunk) * cellsPerChunk;
      const firstChunkY = Math.ceil(top / cellsPerChunk) * cellsPerChunk;
      context.beginPath();
      context.strokeStyle = "rgba(89, 229, 255, 0.30)";
      context.lineWidth = 2;
      for (let worldX = firstChunkX; worldX <= left + width; worldX += cellsPerChunk) {
        const px = Math.round((worldX - left) * CELL_SIZE) + 0.5;
        context.moveTo(px, 0);
        context.lineTo(px, pixelHeight);
      }
      for (let worldY = firstChunkY; worldY <= top + height; worldY += cellsPerChunk) {
        const py = Math.round((worldY - top) * CELL_SIZE) + 0.5;
        context.moveTo(0, py);
        context.lineTo(pixelWidth, py);
      }
      context.stroke();
      context.restore();
    }

    function getDensityColor(density) {
      const value = Math.max(0, Math.min(1, Number(density) || 0));
      const red = [239, 68, 68];
      const yellow = [250, 204, 21];
      const green = [34, 197, 94];
      const from = value <= 0.5 ? red : yellow;
      const to = value <= 0.5 ? yellow : green;
      const start = value <= 0.5 ? 0.1 : 0.5;
      const end = value <= 0.5 ? 0.5 : 1;
      const ratio = value <= 0.1 ? 0 : Math.max(0, Math.min(1, (value - start) / (end - start)));
      const channels = from.map((channel, index) =>
        Math.round(channel + (to[index] - channel) * ratio));
      return "rgb(" + channels.join(",") + ")";
    }

    function drawDensityTile(context, x, y, density) {
      const color = getDensityColor(density);
      context.save();
      context.fillStyle = color;
      context.globalAlpha = 0.68;
      context.fillRect(x + 3, y + 3, CELL_SIZE - 6, CELL_SIZE - 6);
      context.globalAlpha = 0.95;
      context.strokeStyle = color;
      context.lineWidth = 2;
      context.strokeRect(x + 3, y + 3, CELL_SIZE - 6, CELL_SIZE - 6);
      context.restore();
    }

    function drawUnknownTile(context, x, y) {
      context.save();
      const inset = 2;
      const size = CELL_SIZE - inset * 2;
      context.fillStyle = "rgba(55, 65, 81, 0.72)";
      context.fillRect(x + inset, y + inset, size, size);
      context.beginPath();
      context.rect(x + inset, y + inset, size, size);
      context.clip();
      context.strokeStyle = "rgba(203, 213, 225, 0.34)";
      context.lineWidth = 2;
      for (let offset = -CELL_SIZE; offset < CELL_SIZE * 2; offset += 10) {
        context.beginPath();
        context.moveTo(x + offset, y + CELL_SIZE);
        context.lineTo(x + offset + CELL_SIZE, y);
        context.stroke();
      }
      context.setLineDash([4, 3]);
      context.strokeStyle = "rgba(226, 232, 240, 0.78)";
      context.lineWidth = 1.5;
      context.strokeRect(x + inset + 0.75, y + inset + 0.75, size - 1.5, size - 1.5);
      context.restore();
    }

    function render(prepared, revision, isCurrent, selectedCell = null) {
      const { left, top, width, height, centerCell, cellSpan, cells } = prepared;
      canvas.width = width * CELL_SIZE;
      canvas.height = height * CELL_SIZE;
      const context = canvas.getContext("2d");
      context.clearRect(0, 0, canvas.width, canvas.height);

      Promise.all([
        markerAssets.getMarkerImage("crystal", 1),
        markerAssets.getMarkerImage("rock", 1)
      ]).then(([crystalImage, rockImage]) => {
        if (!isCurrent(revision)) return;
        context.imageSmoothingEnabled = false;
        for (const cell of cells) {
          const x = (cell.x - left) * CELL_SIZE;
          const y = (cell.y - top) * CELL_SIZE;
          if (cell.type === "unknown") {
            drawUnknownTile(context, x, y);
            continue;
          }
          if (cell.type === "mixed") {
            drawDensityTile(context, x, y, cell.density);
            continue;
          }
          const image = cell.type === "crystal" ? crystalImage
            : cell.type === "rock" ? rockImage : null;
          if (image) context.drawImage(image, x, y, CELL_SIZE, CELL_SIZE);
        }

        drawMapGuides(context, left, top, width, height, 16 / cellSpan);
        drawCenterMarker(context, left, top, centerCell);
        if (selectedCell && selectedCell.x >= left && selectedCell.x <= prepared.right &&
            selectedCell.y >= top && selectedCell.y <= prepared.bottom) {
          context.save();
          context.strokeStyle = "#ffffff";
          context.lineWidth = 3;
          context.strokeRect(
            (selectedCell.x - left) * CELL_SIZE + 2,
            (selectedCell.y - top) * CELL_SIZE + 2,
            CELL_SIZE - 4,
            CELL_SIZE - 4
          );
          context.restore();
        }
      });
    }

    return Object.freeze({ render });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.TerminalMapRenderer = Object.freeze({ create });
})();
