(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const gameFrame = options.gameFrame;
    if (!gameFrame) throw new TypeError("World achievements dialog requires gameFrame");

    let achievementsDialog = null;

        function closeAchievementsDialog() {
          if (!achievementsDialog || achievementsDialog.hidden) return;
          if (window.AppModalManager) window.AppModalManager.close(achievementsDialog);
          else {
            achievementsDialog.classList.remove("is-open");
            achievementsDialog.hidden = true;
          }
          achievementsDialog.querySelector(".island-skills-dialog-close")?.blur();
        }
    
        function openAchievementsDialog() {
          if (!achievementsDialog) return;
          if (window.AppModalManager) window.AppModalManager.open(achievementsDialog);
          else {
            achievementsDialog.hidden = false;
            achievementsDialog.classList.add("is-open");
            achievementsDialog.setAttribute("aria-modal", "true");
          }
          loadAchievements();
          achievementsDialog.querySelector(".island-skills-dialog-close")?.focus();
        }
    
        async function loadAchievements() {
          const body = achievementsDialog?.querySelector(".island-skills-dialog-body");
          if (!body) return;
          body.replaceChildren();
          const loading = document.createElement("p");
          loading.className = "island-achievements-message";
          loading.textContent = "Загрузка достижений…";
          body.append(loading);
          try {
            const response = await fetch("/api/game/achievements");
            if (!response.ok) throw new Error("Не удалось загрузить достижения");
            const result = await response.json();
            if (result.character) {
              window.dispatchEvent(new CustomEvent("knowcraft:character-progress-updated", {
                detail: result.character
              }));
            }
            const achievements = Array.isArray(result.achievements) ? result.achievements : [];
            body.replaceChildren();
            if (!achievements.length) {
              const empty = document.createElement("p");
              empty.className = "island-achievements-message";
              empty.textContent = "Пока нет доступных достижений.";
              body.append(empty);
              return;
            }
            for (const achievement of achievements) {
              if (achievement.hidden && !achievement.unlocked) continue;
              const card = document.createElement("article");
              card.className = "island-achievement-card";
              if (achievement.unlocked) card.classList.add("is-unlocked");
              const details = document.createElement("div");
              details.className = "island-achievement-details";
              const title = document.createElement("h3");
              title.className = "island-achievement-title";
              title.textContent = achievement.name || "Достижение";
              const description = document.createElement("p");
              description.className = "island-achievement-description";
              description.textContent = achievement.description || "";
              const reward = document.createElement("p");
              reward.className = "island-achievement-reward";
              const rewardXp = Number(achievement.reward_xp) || 0;
              reward.textContent = rewardXp > 0
                ? (achievement.reward_awarded ? "Награда: +" + rewardXp + " XP · начислено" : "Награда: +" + rewardXp + " XP · ожидает")
                : "";
    
              const footer = document.createElement("div");
              footer.className = "island-achievement-footer";
              const status = document.createElement("span");
              status.className = "island-achievement-status";
              status.textContent = achievement.unlocked ? "✓ Выполнено" : "○ Не выполнено";
              const progress = document.createElement("span");
              progress.className = "island-achievement-progress";
              const current = Math.max(0, Number(achievement.progress) || 0);
              const target = Math.max(1, Number(achievement.progress_target) || 1);
              progress.textContent = current + " / " + target;
              footer.append(status, progress);
              details.append(title, description);
              if (reward.textContent) details.append(reward);
              details.append(footer);
              card.append(details);
              body.append(card);
            }
          } catch (error) {
            body.replaceChildren();
            const message = document.createElement("p");
            message.className = "island-achievements-message";
            message.textContent = error.message || "Ошибка загрузки достижений";
            body.append(message);
          }
        }
    
    
        function createAchievementsDialog() {
          achievementsDialog = document.createElement("section");
          achievementsDialog.className = "island-skills-dialog island-achievements-dialog";
          achievementsDialog.hidden = true;
          achievementsDialog.dataset.appModal = "";
          achievementsDialog.setAttribute("role", "dialog");
          achievementsDialog.setAttribute("aria-modal", "true");
          achievementsDialog.setAttribute("aria-label", "Достижения");
          achievementsDialog.tabIndex = -1;
    
          const panel = document.createElement("div");
          panel.className = "island-skills-dialog-panel";
          const heading = document.createElement("h2");
          heading.className = "island-skills-dialog-title";
          heading.textContent = "Достижения";
          const close = document.createElement("button");
          close.className = "island-skills-dialog-close";
          close.type = "button";
          close.setAttribute("aria-label", "Закрыть окно достижений");
          close.addEventListener("click", closeAchievementsDialog);
          const body = document.createElement("div");
          body.className = "island-skills-dialog-body";
          panel.append(heading, body, close);
          achievementsDialog.append(panel);
          gameFrame.append(achievementsDialog);
          achievementsDialog.addEventListener("pointerdown", event => {
            if (event.target === achievementsDialog) closeAchievementsDialog();
          });
          achievementsDialog.addEventListener("keydown", event => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeAchievementsDialog();
            }
          });
        }

    createAchievementsDialog();

    return {
      open: openAchievementsDialog,
      close: closeAchievementsDialog,
      isOpen: () => Boolean(achievementsDialog && !achievementsDialog.hidden),
      destroy() {
        closeAchievementsDialog();
        achievementsDialog?.remove();
        achievementsDialog = null;
      }
    };
  }

  namespace.WorldAchievementsDialog = Object.freeze({ create });
})();
