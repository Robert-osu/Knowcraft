(() => {
  "use strict";

  function create() {
    const progressRingImage = new Image();
    progressRingImage.src = "/static/worlds/2d/ui/progress-cyrcle.png";
    const profileImage = new Image();
    profileImage.src = "/static/worlds/2d/ui/profile/profile-full.png";
    let characterProgress = null;

    async function loadCharacterProgress() {
      try {
        const response = await fetch("/api/game/character");
        if (!response.ok) throw new Error("Не удалось загрузить опыт персонажа");
        characterProgress = await response.json();
      } catch (error) {
        console.error("[World HUD] Character progress load failed:", error);
      }
    }

    loadCharacterProgress();
    window.addEventListener("knowcraft:achievements-unlocked", loadCharacterProgress);
    window.addEventListener("knowcraft:character-progress-updated", event => {
      if (event.detail) characterProgress = event.detail;
    });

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

    function drawPlayerProfile(context, state) {
      if (!profileImage.complete || profileImage.naturalWidth <= 0) return;

      const player = state.player || {};
      const currentHp = Number(player.hp ?? player.health ?? player.currentHp);
      const maximumHp = Number(player.maxHp ?? player.maxHealth ?? player.max_hp);
      const hp = Number.isFinite(currentHp) && Number.isFinite(maximumHp) && maximumHp > 0
        ? Math.max(0, Math.min(1, currentHp / maximumHp))
        : 1;
      const currentEnergy = Number(player.energy ?? player.currentEnergy ?? player.stamina ?? player.currentStamina);
      const maximumEnergy = Number(player.maxEnergy ?? player.max_energy ?? player.maxStamina ?? player.max_stamina);
      const energy = Number.isFinite(currentEnergy) && Number.isFinite(maximumEnergy) && maximumEnergy > 0
        ? Math.max(0, Math.min(1, currentEnergy / maximumEnergy))
        : 1;
      const progress = characterProgress || state.character || {};
      const level = Math.max(1, Math.floor(Number(progress.level ?? player.level ?? state.level) || 1));
      const currentXp = Number(progress.current_xp ?? player.experience ?? player.xp ?? player.currentXp ?? state.experience ?? state.xp);
      const requiredXp = Number(progress.required_xp ?? player.experienceToNextLevel ?? player.xpToNextLevel ?? player.nextLevelXp ?? state.experienceToNextLevel ?? state.xpToNextLevel);
      const xp = Number.isFinite(currentXp) && Number.isFinite(requiredXp) && requiredXp > 0
        ? Math.max(0, Math.min(1, currentXp / requiredXp))
        : 0;
      const x = 10;
      const y = 10;
      const width = 330;
      const height = width * profileImage.naturalHeight / profileImage.naturalWidth;

      context.save();
      context.drawImage(profileImage, x, y, width, height);

      const barX = x + width * 0.53;
      const barWidth = width * 0.40;
      const barHeight = Math.max(5, height * 0.13);

      // HP: upper-right slot in the profile artwork.
      const hpY = y + height * 0.22;
      context.fillStyle = "rgba(255, 255, 255, .16)";
      context.beginPath();
      context.roundRect(barX, hpY, barWidth, barHeight, 99);
      context.fill();
      if (hp > 0) {
        const hpGradient = context.createLinearGradient(barX, hpY, barX + barWidth, hpY);
        hpGradient.addColorStop(0, "#b51f35");
        hpGradient.addColorStop(1, "#ff5268");
        context.fillStyle = hpGradient;
        context.beginPath();
        context.roundRect(barX, hpY, barWidth * hp, barHeight, 99);
        context.fill();
      }

      // Heart icon to the left of the HP bar.
      context.save();
      context.translate(barX - 11, hpY + barHeight / 2);
      context.fillStyle = "#ff5268";
      context.beginPath();
      context.moveTo(0, 6);
      context.bezierCurveTo(-2, 4, -7, 0, -7, -3);
      context.bezierCurveTo(-7, -7, -2, -8, 0, -4);
      context.bezierCurveTo(2, -8, 7, -7, 7, -3);
      context.bezierCurveTo(7, 0, 2, 4, 0, 6);
      context.fill();
      context.restore();

      // Level number: small lower-left window.
      context.fillStyle = "#eaf8ff";
      context.font = "700 19.5px Roboto, Arial, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(String(level), x + width * 0.07, y + height * 0.85);

      // Energy: directly below the HP bar.
      const energyY = y + height * 0.40;
      context.fillStyle = "rgba(255, 255, 255, .16)";
      context.beginPath();
      context.roundRect(barX, energyY, barWidth, barHeight, 99);
      context.fill();
      if (energy > 0) {
        const energyGradient = context.createLinearGradient(barX, energyY, barX + barWidth, energyY);
        energyGradient.addColorStop(0, "#a87918");
        energyGradient.addColorStop(1, "#f5d35e");
        context.fillStyle = energyGradient;
        context.beginPath();
        context.roundRect(barX, energyY, barWidth * energy, barHeight, 99);
        context.fill();
      }

      // Energy icon to the left of the energy bar.
      context.save();
      context.translate(barX - 11, energyY + barHeight / 2);
      context.fillStyle = "#f5d35e";
      context.beginPath();
      context.moveTo(1, -8);
      context.lineTo(-5, 1);
      context.lineTo(-1, 1);
      context.lineTo(-3, 8);
      context.lineTo(5, -2);
      context.lineTo(1, -2);
      context.closePath();
      context.fill();
      context.restore();

      // Character XP: shown as text instead of a progress bar.
      context.fillStyle = "#59e5ff";
      context.font = "700 17px Roboto, Arial, sans-serif";
      context.textAlign = "left";
      context.textBaseline = "middle";
      const xpLabel = `Опыт: ${Number.isFinite(currentXp) ? Math.max(0, Math.floor(currentXp)) : 0}/${Number.isFinite(requiredXp) && requiredXp > 0 ? Math.floor(requiredXp) : 10}`;
      context.fillText(xpLabel, barX - 26, y + height * 0.82 - 4);
      context.restore();
    }

    function render(context, width, height, state) {
      if (!context) return;
      context.clearRect(0, 0, width, height);

      drawPlayerProfile(context, state);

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

      drawMiningStatus(context, width, height, state);
    }

    return Object.freeze({ render });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldHud = Object.freeze({ create });
})();
