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

      // Each movement sample blooms into a small dust puff. The two outer
      // lobes expand perpendicular to travel, so the cloud parts to both
      // sides instead of drawing persistent lines behind the robot.
      context.save();
      context.globalCompositeOperation = "source-over";
      for (const particle of trailParticles) {
        const progress = Math.max(0, Math.min(1, particle.age / 0.48));
        const fade = Math.pow(1 - progress, 1.35);
        if (fade <= 0.01) continue;

        const sideX = -particle.dy;
        const sideY = particle.dx;
        const rearX = -particle.dx;
        const rearY = -particle.dy;
        const x = particle.x - worldLeft + rearX * progress * 3;
        const y = particle.y - worldTop + rearY * progress * 3;
        const spread = 3 + progress * 11;
        const puffWidth = 2.8 + progress * 4.2;
        const puffHeight = 2.1 + progress * 2.8;

        // A faint central wake joins the side clouds without becoming a line.
        context.globalAlpha = fade * 0.12;
        context.fillStyle = "#c9d7dc";
        context.beginPath();
        context.ellipse(x, y, puffWidth * 0.8, puffHeight * 0.72, 0, 0, Math.PI * 2);
        context.fill();

        for (const side of [-1, 1]) {
          const sideOffset = spread * side;
          const lobeX = x + sideX * sideOffset;
          const lobeY = y + sideY * sideOffset;

          context.globalAlpha = fade * 0.2;
          context.fillStyle = "#aebdc4";
          context.beginPath();
          context.ellipse(
            lobeX, lobeY,
            puffWidth, puffHeight,
            Math.atan2(sideY, sideX),
            0, Math.PI * 2
          );
          context.fill();

          // A smaller, brighter core gives the cloud a soft layered edge.
          context.globalAlpha = fade * 0.13;
          context.fillStyle = "#e1eaed";
          context.beginPath();
          context.ellipse(
            lobeX - rearX * 1.2, lobeY - rearY * 1.2,
            puffWidth * 0.55, puffHeight * 0.62,
            Math.atan2(sideY, sideX),
            0, Math.PI * 2
          );
          context.fill();
        }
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
