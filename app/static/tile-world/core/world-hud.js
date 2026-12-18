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
      context.strokeStyle = "rgba(255, 209, 90, 0.16)";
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
        context.globalCompositeOperation = "source-atop";
        context.fillStyle = "#ffd15a";
        context.fillRect(
          centerX - imageSize / 2,
          centerY - imageSize / 2,
          imageSize,
          imageSize
        );
      }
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
      context.fillStyle = "#ffd15a";
      if (state.miningMode === "preparing") {
        // Draw the preparation clock geometrically so its center does not depend
        // on the font's glyph metrics (the ◷ character is visually offset).
        context.save();
        context.translate(centerX, centerY);
        context.strokeStyle = "#ffd15a";
        context.lineWidth = 1.8;
        context.lineCap = "round";
        context.beginPath();
        context.arc(0, 0, 6.5, 0, Math.PI * 2);
        context.stroke();
        context.beginPath();
        context.moveTo(0, 0);
        context.lineTo(0, -3.8);
        context.moveTo(0, 0);
        context.lineTo(3.2, 1.8);
        context.stroke();
        context.restore();
      } else {
        context.font = "600 18px system-ui, sans-serif";
        context.textAlign = "center";
        context.textBaseline = "alphabetic";
        const glyph = glyphs[state.miningMode];
        const glyphMetrics = context.measureText(glyph);
        const glyphX = centerX - ((glyphMetrics.actualBoundingBoxLeft || 0) - (glyphMetrics.actualBoundingBoxRight || 0)) / 2;
        const glyphY = centerY + ((glyphMetrics.actualBoundingBoxAscent || 0) - (glyphMetrics.actualBoundingBoxDescent || 0)) / 2;
        context.fillText(glyph, glyphX, glyphY);
      }
      context.fillStyle = "#fff0c2";
      context.font = "600 10px system-ui, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(labels[state.miningMode], centerX, centerY + 37);
      context.restore();
    }

    function render(context, width, height, state) {
      if (!context) return;
      context.clearRect(0, 0, width, height);

      // Keep the useful FPS monitor while omitting the internal OBS diagnostics.
      const fpsMetrics = [
        {
          text: `ИГРА: ${Math.round(state.currentFps || 0)} FPS`,
          color: state.currentFps >= 50 ? "#65e6a1" : state.currentFps >= 30 ? "#ffd166" : "#ff6b6b"
        },
        {
          text: `МИР: ${Math.round(state.renderFps || 0)} FPS`,
          color: state.renderFps >= 50 ? "#65e6a1" : state.renderFps >= 30 ? "#ffd166" : "#ff6b6b"
        },
        {
          text: `КАДР: ${(Number(state.renderTimeMs) || 0).toFixed(1)} мс`,
          color: !state.renderSampleHasFrames ? "#aab7c4" : state.renderTimeMs <= 8 ? "#65e6a1" : state.renderTimeMs <= 16.7 ? "#ffd166" : "#ff6b6b"
        }
      ];
      context.save();
      context.font = "600 11px system-ui, sans-serif";
      context.textAlign = "left";
      context.textBaseline = "middle";
      const metricGap = 12;
      const metricsWidth = fpsMetrics.reduce((total, metric) =>
        total + context.measureText(metric.text).width, 0) + metricGap * (fpsMetrics.length - 1);
      context.fillStyle = "rgba(8, 15, 22, 0.88)";
      context.beginPath();
      context.roundRect(7, 7, metricsWidth + 16, 23, 6);
      context.fill();
      let metricX = 15;
      for (const metric of fpsMetrics) {
        context.fillStyle = metric.color;
        context.fillText(metric.text, metricX, 18.5);
        metricX += context.measureText(metric.text).width + metricGap;
      }
      context.restore();

      const tileX = Math.floor(state.player.x / state.tileSize);
      const tileY = Math.floor(state.player.y / state.tileSize);
      const coordinateText = `${tileX}:${tileY}`;
      context.save();
      context.font = "600 12px system-ui, sans-serif";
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

      drawMiningStatus(context, width, height, state);
    }

    return Object.freeze({ render });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldHud = Object.freeze({ create });
})();
