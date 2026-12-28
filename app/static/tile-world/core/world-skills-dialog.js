(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const gameFrame = options.gameFrame;
    const gameEvents = options.gameEvents || namespace.GameEvents;
    if (!gameFrame || !gameEvents || typeof gameEvents.publish !== "function") {
      throw new TypeError("World skills dialog requires a game frame and domain event bus");
    }

    let skillsDialog = null;
    const skillCards = [];

    function closeSkillsDialog() {
      if (!skillsDialog || skillsDialog.hidden) return;
      if (window.AppModalManager) window.AppModalManager.close(skillsDialog);
      else {
        skillsDialog.classList.remove("is-open");
        skillsDialog.hidden = true;
      }
      skillsDialog.querySelector(".island-skills-dialog-close")?.blur();
    }

    function openSkillsDialog() {
      if (!skillsDialog) return;
      if (window.AppModalManager) window.AppModalManager.open(skillsDialog);
      else {
        skillsDialog.hidden = false;
        skillsDialog.classList.add("is-open");
        skillsDialog.setAttribute("aria-modal", "true");
      }
      loadSkillProgress();
      skillsDialog.querySelector(".island-skills-dialog-close")?.focus();
    }

    function setSkillProgress(card, data) {
      const progress = Math.max(0, Math.min(100, Number(data.progress_percent) || 0));
      card.progress.setAttribute("aria-valuenow", String(progress));
      card.progressValue.textContent = `${Math.floor(progress)}%`;
      card.level.textContent = `Уровень ${Math.max(1, Math.floor(Number(data.level) || 1))}`;
      card.xp.textContent = `${data.current_xp ?? 0} / ${data.required_xp ?? 0} XP`;
      card.progressFill.style.width = `${progress}%`;
      card.levelInput.value = String(data.level ?? 1);
      card.xpInput.value = String(data.current_xp ?? 0);
    }

    async function loadSkillProgress() {
      await Promise.all(skillCards.map(async card => {
        card.status.textContent = "Загрузка…";
        try {
          const response = await fetch(`/api/game/skills/${encodeURIComponent(card.id)}`);
          if (!response.ok) throw new Error("Не удалось загрузить навык");
          setSkillProgress(card, await response.json());
          card.status.textContent = "";
        } catch (error) {
          card.status.textContent = error.message || "Ошибка загрузки";
        }
      }));
    }

    async function saveSkillProgress(card) {
      const level = Number(card.levelInput.value);
      const currentXp = Number(card.xpInput.value);
      if (!Number.isInteger(level) || level < 1 || !Number.isInteger(currentXp) || currentXp < 0) {
        card.status.textContent = "Укажите целый положительный уровень и неотрицательный опыт.";
        return;
      }
      card.status.textContent = "Сохранение…";
      try {
        const response = await fetch(`/api/game/skills/${encodeURIComponent(card.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ level, current_xp: currentXp })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "Не удалось сохранить навык");
        setSkillProgress(card, data);
        if (card.id === "rock_destruction" && Number.isFinite(Number(data.power))) {
          gameEvents.publish("robot.attributes.updated", {
            attributes: { power: Number(data.power) }
          });
        }
        card.status.textContent = "Прогресс сохранён";
        card.editor.hidden = true;
        card.editButton.textContent = "Изменить";
      } catch (error) {
        card.status.textContent = error.message || "Ошибка сохранения";
      }
    }

    function createSkillsDialog() {
      skillsDialog = document.createElement("section");
      skillsDialog.className = "island-skills-dialog";
      skillsDialog.hidden = true;
      skillsDialog.dataset.appModal = "";
      skillsDialog.setAttribute("role", "dialog");
      skillsDialog.setAttribute("aria-modal", "true");
      skillsDialog.setAttribute("aria-label", "Развитие навыков");
      skillsDialog.tabIndex = -1;

      const panel = document.createElement("div");
      panel.className = "island-skills-dialog-panel";

      const heading = document.createElement("h2");
      heading.className = "island-skills-dialog-title";
      heading.textContent = "Развитие навыков";

      const close = document.createElement("button");
      close.className = "island-skills-dialog-close";
      close.type = "button";
      close.setAttribute("aria-label", "Закрыть окно навыков");
      close.addEventListener("click", closeSkillsDialog);

      const body = document.createElement("div");
      body.className = "island-skills-dialog-body";

      const definitions = [
        {
          id: "rock_destruction",
          name: "Разрушение породы",
          description: "Повышает мощность робота — силу воздействия на объекты и окружающий мир.",
          icon: "skill-dig.png"
        },
        {
          id: "movement",
          name: "Передвижение",
          description: "Повышает скорость перемещения робота по игровому миру.",
          icon: "skill-speed.png"
        },
        {
          id: "cargo",
          name: "Грузоподъёмность",
          description: "Увеличивает количество ресурсов, которое робот может переносить.",
          icon: "skill-cargo.png"
        },
        {
          id: "defence",
          name: "Защита",
          description: "Повышает устойчивость робота к получаемому урону.",
          icon: "skill-defence.png"
        },
        {
          id: "repair",
          name: "Ремонт",
          description: "Улучшает восстановление прочности и обслуживание робота.",
          icon: "skill-repair.png"
        },
        {
          id: "environmental_resistance",
          name: "Защита от окружающей среды",
          description: "Повышает устойчивость робота к неблагоприятным условиям мира.",
          icon: "skill-defence-env.png"
        }
      ];

      for (const definition of definitions) {
        const cardElement = document.createElement("article");
        cardElement.className = "island-skill-card";
        cardElement.setAttribute("aria-label", `Навык: ${definition.name}`);

        const icon = document.createElement("img");
        icon.className = "island-skill-card-icon";
        icon.src = `/static/worlds/2d/ui/skill-icons/${definition.icon}`;
        icon.alt = "";
        icon.draggable = false;

        const details = document.createElement("div");
        details.className = "island-skill-card-details";

        const title = document.createElement("h3");
        title.className = "island-skill-card-title";
        title.textContent = definition.name;

        const description = document.createElement("p");
        description.className = "island-skill-card-description";
        description.textContent = definition.description;

        const progressHeader = document.createElement("div");
        progressHeader.className = "island-skill-card-progress-header";

        const level = document.createElement("span");
        level.className = "island-skill-card-level";
        level.textContent = "Уровень 1";

        const progressValue = document.createElement("span");
        progressValue.className = "island-skill-card-progress-value";
        progressValue.textContent = "0%";
        progressHeader.append(level, progressValue);

        const progress = document.createElement("div");
        progress.className = "island-skill-card-progress";
        progress.setAttribute("role", "progressbar");
        progress.setAttribute("aria-label", `Прогресс навыка «${definition.name}»`);
        progress.setAttribute("aria-valuemin", "0");
        progress.setAttribute("aria-valuemax", "100");
        progress.setAttribute("aria-valuenow", "0");

        const progressFill = document.createElement("div");
        progressFill.className = "island-skill-card-progress-fill";
        progress.append(progressFill);

        const xp = document.createElement("span");
        xp.className = "island-skill-card-xp";
        xp.textContent = "0 / 100 XP";

        const editButton = document.createElement("button");
        editButton.className = "island-skill-card-edit";
        editButton.type = "button";
        editButton.textContent = "Изменить";

        const editor = document.createElement("form");
        editor.className = "island-skill-card-editor";
        editor.hidden = true;

        const levelLabel = document.createElement("label");
        levelLabel.textContent = "Текущий уровень";
        const levelInput = document.createElement("input");
        levelInput.type = "number";
        levelInput.min = "1";
        levelInput.step = "1";
        levelLabel.append(levelInput);

        const xpLabel = document.createElement("label");
        xpLabel.textContent = "Накопленный опыт текущего уровня";
        const xpInput = document.createElement("input");
        xpInput.type = "number";
        xpInput.min = "0";
        xpInput.step = "1";
        xpLabel.append(xpInput);

        const saveButton = document.createElement("button");
        saveButton.className = "island-skill-card-save";
        saveButton.type = "submit";
        saveButton.textContent = "Сохранить";

        const status = document.createElement("p");
        status.className = "island-skill-card-editor-status";
        editor.append(levelLabel, xpLabel, saveButton, status);

        const card = {
          ...definition,
          progress,
          progressFill,
          progressValue,
          level,
          xp,
          levelInput,
          xpInput,
          editor,
          editButton,
          status
        };
        skillCards.push(card);

        editButton.addEventListener("click", () => {
          editor.hidden = !editor.hidden;
          editButton.textContent = editor.hidden ? "Изменить" : "Отмена";
          if (!editor.hidden) levelInput.focus();
        });
        editor.addEventListener("submit", event => {
          event.preventDefault();
          saveSkillProgress(card);
        });

        details.append(title, description, progressHeader, progress, xp, editButton, editor);
        cardElement.append(icon, details);
        body.append(cardElement);
      }

      panel.append(heading, body, close);
      skillsDialog.append(panel);
      gameFrame.append(skillsDialog);

      skillsDialog.addEventListener("pointerdown", event => {
        if (event.target === skillsDialog) closeSkillsDialog();
      });
      skillsDialog.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeSkillsDialog();
        }
      });
    }

    createSkillsDialog();

    return Object.freeze({
      open: openSkillsDialog,
      close: closeSkillsDialog,
      isOpen: () => Boolean(skillsDialog && !skillsDialog.hidden),
      setProgress: setSkillProgress,
      destroy() {
        closeSkillsDialog();
        skillsDialog?.remove();
        skillsDialog = null;
        skillCards.length = 0;
      }
    });
  }

  namespace.WorldSkillsDialog = Object.freeze({ create });
})();
