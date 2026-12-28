(() => {
  "use strict";

  function create() {
    const progressRingImage = new Image();
    progressRingImage.src = "/static/worlds/2d/ui/progress-cyrcle.png";
    function drawMiningProgressRing(context, centerX, centerY, progress) {
      const imageSize = 50;
      const outerRadius = 24.5;
      const innerRadius = 17.5;
      const startAngle = -Math.PI / 2;
      const endAngle = startAngle + Math.PI * 2 * Math.max(0, Math.min(1, progress));

      context.save();
      context.lineWidth = outerRadius - innerRadius;
      context.strokeStyle = "rgba(90, 210, 255, 0.14)";
      context.beginPath();
      context.arc(centerX, centerY, (outerRadius + innerRadius) / 2, 0, Math.PI * 2);
      context.stroke();

      if (progressRingImage.complete && progressRingImage.naturalWidth > 0 && progress > 0) {
        context.beginPath();
        context.arc(centerX, centerY, outerRadius, startAngle, endAngle, false);
        context.arc(centerX, centerY, innerRadius, endAngle, startAngle, true);
        context.closePath();
        context.clip();
        context.drawImage(
          progressRingImage,
          centerX - imageSize / 2,
          centerY - imageSize / 2,
          imageSize,
          imageSize
        );
      }
      context.restore();
    }

    function drawTerritoryScan(context, width, height, state) {
      if (!state.territoryScanActive) return;
      const x = width / 2, y = Math.max(42, height * 0.16);
      context.save();
      context.fillStyle = "rgba(15, 20, 24, 0.88)";
      context.beginPath();
      context.arc(x, y, 25, 0, Math.PI * 2);
      context.fill();
      drawMiningProgressRing(context, x, y, state.territoryScanProgress);
      context.fillStyle = "#59e5ff";
      context.font = "600 17px Roboto, Arial, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText("T", x, y);
      context.font = "600 9px Roboto, Arial, sans-serif";
      context.fillText("СКАНИРОВАНИЕ ТЕРРИТОРИИ", x, y + 37);
      context.restore();
    }

    function drawInteractionPrompt(context, width, height, state) {
      if (!state.interactionPrompt) return;
      const text = state.interactionPrompt.prompt;
      const centerX = width / 2;
      const centerY = height / 2 - 54;
      context.save();
      context.font = "600 13px Roboto, Arial, sans-serif";
      const textWidth = context.measureText(text).width;
      const panelWidth = textWidth + 28;
      const panelHeight = 30;
      const x = centerX - panelWidth / 2;
      const y = centerY - panelHeight / 2;
      context.fillStyle = "rgba(0, 12, 24, 0.9)";
      context.strokeStyle = "rgba(89, 229, 255, 0.9)";
      context.lineWidth = 1.25;
      context.beginPath();
      context.roundRect(x, y, panelWidth, panelHeight, 7);
      context.fill();
      context.stroke();
      context.fillStyle = "#d9faff";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.shadowColor = "rgba(89, 229, 255, 0.45)";
      context.shadowBlur = 5;
      context.fillText(text, centerX, centerY);
      context.restore();
    }

    function drawMiningStatus(context, width, height, state) {
      if (state.miningMode === "off") return;
      const centerX = width / 2;
      const centerY = Math.max(42, height * 0.16);
      const radius = 17;
      const now = Date.now();
      const transitioning = state.miningMode === "preparing" || state.miningMode === "disabling";
      const transitionRemaining = Math.max(0, state.miningTransitionEndsAt - now);
      const strikeRemaining = Math.max(0, state.nextMiningAt - now);
      const progress = transitioning
        ? Math.max(0, Math.min(1, 1 - transitionRemaining / (state.miningTransitionDuration * 1000)))
        : state.miningMode === "active"
          ? Math.max(0, Math.min(1, 1 - strikeRemaining / (state.miningInterval * 1000)))
          : 1;
      const labels = {
        preparing: "ПОДГОТОВКА",
        active: `УДАР ЧЕРЕЗ ${(strikeRemaining / 1000).toFixed(1)} С`,
        disabling: "ОТКЛЮЧЕНИЕ"
      };
      const glyphs = { preparing: "◷", active: "⛏", disabling: "⏻" };

      context.save();
      context.fillStyle = "rgba(15, 20, 24, 0.88)";
      context.beginPath();
      context.arc(centerX, centerY, 25, 0, Math.PI * 2);
      context.fill();
      drawMiningProgressRing(context, centerX, centerY, progress);
      context.save();
      context.translate(centerX, centerY);
      context.strokeStyle = "#59e5ff";
      context.fillStyle = "#59e5ff";
      context.lineWidth = 1.7;
      context.lineCap = "round";
      context.lineJoin = "round";
      context.shadowColor = "rgba(89, 229, 255, 0.7)";
      context.shadowBlur = 5;

      if (state.miningMode === "preparing") {
        context.beginPath();
        context.arc(0, 0, 6.5, 0, Math.PI * 2);
        context.stroke();
        context.beginPath();
        context.moveTo(0, 0);
        context.lineTo(0, -3.8);
        context.moveTo(0, 0);
        context.lineTo(3.2, 1.8);
        context.stroke();
      } else if (state.miningMode === "active") {
        context.font = "20px Roboto, Arial, sans-serif";
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(glyphs.active, 0, 1);
      } else {
        context.beginPath();
        context.arc(0, 1, 6.2, Math.PI * 0.78, Math.PI * 2.22);
        context.moveTo(0, -8);
        context.lineTo(0, 1);
        context.stroke();
      }
      context.restore();

      context.save();
      context.fillStyle = "#9cefff";
      context.shadowColor = "rgba(89, 229, 255, 0.55)";
      context.shadowBlur = 5;
      context.font = "600 9px Roboto, Arial, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(labels[state.miningMode], centerX, centerY + 37);
      context.restore();
    }

    function getProfilerCopyBounds(context, height, state) {
      if (!state?.profilerEnabled || !context || !state.player || !state.tileSize) return null;
      const tileX = Math.floor(state.player.x / state.tileSize);
      const tileY = Math.floor(state.player.y / state.tileSize);
      const coordinateText = `${tileX}:${tileY}`;
      context.save();
      context.font = "600 12px Roboto, Arial, sans-serif";
      const textWidth = context.measureText(coordinateText).width;
      context.restore();

      // Place the copy control immediately to the right of the coordinate chip
      // in the lower-left corner, with a small gap.
      const x = 10 + textWidth + 18 + 6;
      const y = height - 30;
      return { x, y, width: 28, height: 20 };
    }

    function hitTestProfilerCopy(context, width, height, state, x, y) {
      const bounds = getProfilerCopyBounds(context, height, state);
      return Boolean(bounds && x >= bounds.x && x <= bounds.x + bounds.width &&
        y >= bounds.y && y <= bounds.y + bounds.height);
    }

    function drawProfilerCopy(context, width, height, state) {
      const bounds = getProfilerCopyBounds(context, height, state);
      if (!bounds) return;
      const { x, y, width: buttonWidth, height: buttonHeight } = bounds;
      context.save();
      const pressed = Boolean(state.profilerCopyPressed);
      const hovered = Boolean(state.profilerCopyHovered);
      context.fillStyle = pressed
        ? "rgba(0, 234, 255, 0.34)"
        : hovered
          ? "rgba(0, 234, 255, 0.22)"
          : "rgba(0, 18, 32, 0.96)";
      context.strokeStyle = hovered || pressed ? "#b8f8ff" : "#59e5ff";
      context.lineWidth = hovered || pressed ? 2 : 1.5;
      context.beginPath();
      context.roundRect(x, y, buttonWidth, buttonHeight, 5);
      context.fill();
      context.stroke();
      context.strokeStyle = "#d4fbff";
      context.lineWidth = 1.6;
      context.lineJoin = "round";
      context.beginPath();
      context.rect(x + 8, y + 5, 8, 10);
      context.moveTo(x + 11, y + 3);
      context.lineTo(x + 19, y + 3);
      context.lineTo(x + 19, y + 13);
      context.stroke();
      context.restore();
    }

    function render(context, width, height, state) {
      if (!context) return;
      context.clearRect(0, 0, width, height);

      const tileX = Math.floor(state.player.x / state.tileSize);
      const tileY = Math.floor(state.player.y / state.tileSize);
      const coordinateText = `${tileX}:${tileY}`;
      context.save();
      context.font = "600 12px Roboto, Arial, sans-serif";
      context.textBaseline = "middle";
      const textWidth = context.measureText(coordinateText).width;
      const panelX = 10;
      const panelY = height - 30;
      context.fillStyle = "rgba(15, 20, 24, 0.72)";
      context.beginPath();
      context.roundRect(panelX, panelY, textWidth + 18, 20, 6);
      context.fill();
      context.fillStyle = "#e8f7fa";
      context.fillText(coordinateText, panelX + 9, panelY + 10);
      context.restore();

      drawProfilerCopy(context, width, height, state);
      drawInteractionPrompt(context, width, height, state);
      drawMiningStatus(context, width, height, state);
      drawTerritoryScan(context, width, height, state);
    }

    return Object.freeze({ render, hitTestProfilerCopy });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldHud = Object.freeze({ create });
})();
