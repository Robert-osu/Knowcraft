(() => {
  "use strict";

  function create() {
    const flashlightOverlayCache = new Map();

    function drawFlashlight(context, width, height) {
      if (!context) return;
      // Cache the static vignette per backing-store size instead of creating
      // a radial gradient on every world frame.
      const pixelRatio = Math.max(1, Number(context.getTransform?.().a) || 1);
      const pixelWidth = Math.max(1, Math.round(width * pixelRatio));
      const pixelHeight = Math.max(1, Math.round(height * pixelRatio));
      const cacheKey = pixelWidth + "x" + pixelHeight;
      let overlay = flashlightOverlayCache.get(cacheKey);
      if (!overlay) {
        const overlayCanvas = document.createElement("canvas");
        overlayCanvas.width = pixelWidth;
        overlayCanvas.height = pixelHeight;
        const overlayContext = overlayCanvas.getContext("2d", { alpha: true });
        if (!overlayContext) return;
        const centerX = width * pixelRatio / 2;
        const centerY = height * pixelRatio / 2;
        const innerRadius = Math.min(width, height) * pixelRatio * 0.19;
        const outerRadius = Math.max(width, height) * pixelRatio * 0.76;
        const vignette = overlayContext.createRadialGradient(
          centerX, centerY, innerRadius,
          centerX, centerY, outerRadius
        );
        vignette.addColorStop(0, "rgba(4, 7, 15, 0.02)");
        vignette.addColorStop(0.38, "rgba(4, 7, 15, 0.16)");
        vignette.addColorStop(0.72, "rgba(4, 7, 15, 0.48)");
        vignette.addColorStop(1, "rgba(4, 7, 15, 0.72)");
        overlayContext.fillStyle = vignette;
        overlayContext.fillRect(0, 0, pixelWidth, pixelHeight);
        overlay = overlayCanvas;
        flashlightOverlayCache.set(cacheKey, overlay);
        while (flashlightOverlayCache.size > 4) {
          flashlightOverlayCache.delete(flashlightOverlayCache.keys().next().value);
        }
      }
      context.save();
      context.globalCompositeOperation = "source-over";
      context.drawImage(overlay, 0, 0, width, height);
      context.restore();
    }

    function drawTrail(context, width, height, player, trailParticles) {
      if (!context || !trailParticles.length) return;
      const worldLeft = player.x - width / 2;
      const worldTop = player.y - height / 2;
      const latest = trailParticles[trailParticles.length - 1];
      const sideX = -latest.dy;
      const sideY = latest.dx;
      const rearX = player.x - latest.dx * 15 - worldLeft;
      const rearY = player.y - latest.dy * 15 - worldTop;

      // Draw two continuous, wide trails from the robot's rear edges,
      // following the recorded path of its previous movement.
      context.save();
      context.strokeStyle = "#8cefff";
      context.lineWidth = 2.2;
      context.lineCap = "round";
      context.lineJoin = "round";
      context.shadowColor = "#43dfff";
      context.shadowBlur = 6;

      for (const side of [-1, 1]) {
        context.beginPath();
        context.moveTo(rearX + sideX * side * 7, rearY + sideY * side * 7);
        for (let i = trailParticles.length - 1; i >= 0; i -= 1) {
          const particle = trailParticles[i];
          const spreadX = -particle.dy;
          const spreadY = particle.dx;
          const x = particle.x - worldLeft + spreadX * side * 7;
          const y = particle.y - worldTop + spreadY * side * 7;
          context.lineTo(x, y);
        }
        context.globalAlpha = 0.58;
        context.stroke();
      }
      context.restore();
    }

    function drawScan(context, width, height, player, scanRipples, scanLifetime, aboveObstacles) {
      if (!context) return;
      const worldLeft = player.x - width / 2;
      const worldTop = player.y - height / 2;
      for (const ripple of scanRipples) {
        const travelsOverObstacle = ripple.directionY < -0.25 || Math.abs(ripple.directionX) > 0.25;
        if (travelsOverObstacle !== aboveObstacles) continue;
        const progress = Math.min(ripple.age / scanLifetime, 1);
        const radius = 3.5 + progress * 18;
        const alpha = (1 - progress) * 0.58;
        const lineWidth = 1.8 * (1 - progress) + 0.35;
        const travel = 31 * progress;
        const x = ripple.startX + ripple.directionX * travel - worldLeft;
        const y = ripple.startY + ripple.directionY * travel - worldTop;

        context.save();
        context.globalAlpha = alpha;
        context.strokeStyle = "#8cefff";
        context.lineWidth = lineWidth;
        context.shadowColor = "#43dfff";
        context.shadowBlur = 7 * (1 - progress);
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.stroke();

        context.globalAlpha = alpha * 0.42;
        context.shadowBlur = 0;
        context.lineWidth = Math.max(0.45, lineWidth * 0.55);
        context.beginPath();
        context.arc(x, y, radius * 0.72, 0, Math.PI * 2);
        context.stroke();
        context.restore();
      }
    }

    return Object.freeze({ drawFlashlight, drawTrail, drawScan });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldEffectsRenderer = Object.freeze({ create });
})();
