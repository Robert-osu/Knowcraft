(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const gameFrame = options.gameFrame;
    const skillsModule = options.skillsModule;
    const achievementsModule = options.achievementsModule;
    if (!gameFrame || !skillsModule || !achievementsModule) {
      throw new TypeError("World game action buttons require gameFrame and dialog modules");
    }

        const actionButtons = document.createElement("div");
        actionButtons.className = "island-game-action-buttons";
        const skillsButton = document.createElement("button");
        skillsButton.className = "island-skills-button";
        skillsButton.type = "button";
        skillsButton.setAttribute("aria-label", "Развитие навыков");
        const skillsIcon = document.createElement("img");
        skillsIcon.src = "/static/worlds/2d/ui/skills.png";
        skillsIcon.alt = "";
        skillsIcon.draggable = false;
        skillsButton.append(skillsIcon);
    
        const achievementsButton = document.createElement("button");
        achievementsButton.className = "island-achievements-button";
        achievementsButton.type = "button";
        achievementsButton.setAttribute("aria-label", "Достижения");
        const emptyButtonImage = document.createElement("img");
        emptyButtonImage.src = "/static/worlds/2d/ui/button-empty.png";
        emptyButtonImage.alt = "";
        emptyButtonImage.draggable = false;
        const achievementIcon = document.createElement("span");
        achievementIcon.className = "island-achievements-button-icon";
        achievementIcon.setAttribute("aria-hidden", "true");
        achievementIcon.textContent = "★";
        achievementsButton.append(emptyButtonImage, achievementIcon);
    
        actionButtons.append(achievementsButton, skillsButton);
        gameFrame.append(zoomCanvas, zoomViewport.uiCanvas, actionButtons);
        assistantModule?.moveTo(gameFrame);
        skillsModule = namespace.WorldSkillsDialog.create({ gameFrame, gameEvents: namespace.GameEvents });
        achievementsModule = namespace.WorldAchievementsDialog.create({ gameFrame });
    

    gameFrame.append(actionButtons);
    skillsButton.addEventListener("click", skillsModule.open);
    achievementsButton.addEventListener("click", achievementsModule.open);

    return {
      destroy() {
        skillsButton.removeEventListener("click", skillsModule.open);
        achievementsButton.removeEventListener("click", achievementsModule.open);
        actionButtons.remove();
      }
    };
  }

  namespace.WorldGameActionButtons = Object.freeze({ create });
})();
