(() => {
  "use strict";

  function create({ canvas, markerAssets }) {
    const CELL_SIZE = 64;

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

    function render(prepared, revision, isCurrent) {
      const { left, top, width, height, center, composition } = prepared;
      canvas.width = width * CELL_SIZE;
      canvas.height = height * CELL_SIZE;
      const context = canvas.getContext("2d");
      context.clearRect(0, 0, canvas.width, canvas.height);

      const draws = [];
      for (const chunk of composition) {
        for (const placement of chunk.placements || []) {
          draws.push({
            placement,
            imagePromise: markerAssets.getMarkerImage(placement.resourceType, placement.size),
            worldX: chunk.origin.x + placement.x,
            worldY: chunk.origin.y + placement.y
          });
        }
      }

      Promise.all(draws.map(item => item.imagePromise)).then(images => {
        if (!isCurrent(revision)) return;
        context.imageSmoothingEnabled = false;
        for (let index = 0; index < draws.length; index += 1) {
          const image = images[index];
          if (!image) continue;
          const item = draws[index];
          const x = (item.worldX - left) * CELL_SIZE;
          const y = (item.worldY - top) * CELL_SIZE;
          const size = item.placement.size * CELL_SIZE;
          context.drawImage(image, x, y, size, size);
        }
        drawMapGuides(context, left, top, width, height);
        drawCenterMarker(context, left, top, center);
      });
    }

    return Object.freeze({ render });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.TerminalMapRenderer = Object.freeze({ create });
})();
