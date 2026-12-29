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
          const image = cell.type === "crystal" ? crystalImage
            : cell.type === "rock" ? rockImage : null;
          if (!image) continue;
          const x = (cell.x - left) * CELL_SIZE;
          const y = (cell.y - top) * CELL_SIZE;
          context.drawImage(image, x, y, CELL_SIZE, CELL_SIZE);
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
