(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const holder = options.holder;
    const canvas = options.canvas;
    const uiCanvas = options.uiCanvas;
    const originalNextSibling = options.originalNextSibling || null;
    const createViewport = options.createViewport;
    const resize = typeof options.resize === "function" ? options.resize : () => {};
    const isActive = typeof options.isActive === "function" ? options.isActive : () => true;
    const isStandalone = Boolean(options.isStandalone);
    const zoomStorageKey = options.zoomStorageKey || "";
    const onClose = typeof options.onClose === "function" ? options.onClose : () => {};
    const onZoomStateChange = typeof options.onZoomStateChange === "function" ? options.onZoomStateChange : () => {};
    const onActiveViewportChange = typeof options.onActiveViewportChange === "function" ? options.onActiveViewportChange : () => {};
    const onZoomViewportCreated = typeof options.onZoomViewportCreated === "function" ? options.onZoomViewportCreated : () => {};

    if (!holder || !canvas || !uiCanvas || typeof createViewport !== "function") {
      throw new TypeError("World viewport lifecycle requires holder, canvases and createViewport");
    }

    let overlay = null;
    let gameFrame = null;
    let zoomCanvas = null;
    let zoomViewport = null;
    let zoomed = false;
    let resizeObserver = null;
    let hostResizeObserver = null;
    let hostLayoutObserver = null;
    let activeViewport = holder;
    let skillsDialog = null;
    let skillProgress = null;
    let skillProgressFill = null;
    let skillProgressValue = null;
    let skillLevel = null;
    let skillXpValue = null;
    let skillEditor = null;
    let skillLevelInput = null;
    let skillXpInput = null;
    let skillEditorStatus = null;
    let skillEditButton = null;

    function setZoomed(value) {
      zoomed = Boolean(value);
      onZoomStateChange(zoomed);
    }

    function shouldRestoreExpandedView() {
      if (isStandalone) return true;
      try { return localStorage.getItem(zoomStorageKey) === "true"; }
      catch (_) { return false; }
    }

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

    function setSkillProgress(progress, level, currentXp, requiredXp) {
      if (!skillProgress || !skillProgressFill || !skillProgressValue) return;
      const value = Math.max(0, Math.min(100, Number(progress) || 0));
      skillProgress.setAttribute("aria-valuenow", String(value));
      skillProgressValue.textContent = `${Math.floor(value)}%`;
      if (level !== undefined && skillLevel) skillLevel.textContent = `Уровень ${Math.max(1, Math.floor(Number(level) || 1))}`;
      if (currentXp !== undefined && requiredXp !== undefined && skillXpValue) {
        skillXpValue.textContent = `${currentXp} / ${requiredXp} XP`;
      }
      skillProgressFill.style.width = `${value}%`;
    }

    async function loadSkillProgress() {
      if (!skillEditorStatus) return;
      skillEditorStatus.textContent = "Загрузка данных…";
      try {
        const response = await fetch("/api/game/skills/rock_destruction");
        if (!response.ok) throw new Error("Не удалось загрузить навык");
        const data = await response.json();
        setSkillProgress(data.progress_percent, data.level, data.current_xp, data.required_xp);
        skillLevelInput.value = String(data.level);
        skillXpInput.value = String(data.current_xp);
        skillEditorStatus.textContent = "";
      } catch (error) {
        skillEditorStatus.textContent = error.message || "Ошибка загрузки";
      }
    }

    async function saveSkillProgress() {
      const level = Number(skillLevelInput.value);
      const currentXp = Number(skillXpInput.value);
      if (!Number.isInteger(level) || level < 1 || !Number.isInteger(currentXp) || currentXp < 0) {
        skillEditorStatus.textContent = "Укажите целый положительный уровень и неотрицательный опыт.";
        return;
      }
      skillEditorStatus.textContent = "Сохранение…";
      try {
        const response = await fetch("/api/game/skills/rock_destruction", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ level, current_xp: currentXp })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "Не удалось сохранить навык");
        setSkillProgress(data.progress_percent, data.level, data.current_xp, data.required_xp);
        if (Number.isFinite(Number(data.power))) {
          window.dispatchEvent(new CustomEvent("knowcraft:robot-attributes-updated", {
            detail: { attributes: { power: Number(data.power) } }
          }));
        }
        skillEditorStatus.textContent = "Прогресс сохранён";
        skillEditor.hidden = true;
        skillEditButton.textContent = "Изменить";
      } catch (error) {
        skillEditorStatus.textContent = error.message || "Ошибка сохранения";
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

      const skillCard = document.createElement("article");
      skillCard.className = "island-skill-card";
      skillCard.setAttribute("aria-label", "Навык: Разрушение породы");

      const skillIcon = document.createElement("img");
      skillIcon.className = "island-skill-card-icon";
      skillIcon.src = "/static/worlds/2d/ui/skill-icons/skill-dig.png";
      skillIcon.alt = "Изображение навыка";

      const skillDetails = document.createElement("div");
      skillDetails.className = "island-skill-card-details";

      const skillName = document.createElement("h3");
      skillName.className = "island-skill-card-title";
      skillName.textContent = "Разрушение породы";

      const skillDescription = document.createElement("p");
      skillDescription.className = "island-skill-card-description";
      skillDescription.textContent = "Повышает мощность робота — силу воздействия на объекты и окружающий мир.";

      const skillProgressHeader = document.createElement("div");
      skillProgressHeader.className = "island-skill-card-progress-header";

      skillLevel = document.createElement("span");
      skillLevel.className = "island-skill-card-level";
      skillLevel.textContent = "Уровень 1";

      skillProgressValue = document.createElement("span");
      skillProgressValue.className = "island-skill-card-progress-value";
      skillProgressValue.textContent = "0%";

      skillProgressHeader.append(skillLevel, skillProgressValue);

      skillProgress = document.createElement("div");
      skillProgress.className = "island-skill-card-progress";
      skillProgress.setAttribute("role", "progressbar");
      skillProgress.setAttribute("aria-label", "Прогресс навыка");
      skillProgress.setAttribute("aria-valuemin", "0");
      skillProgress.setAttribute("aria-valuemax", "100");
      skillProgress.setAttribute("aria-valuenow", "0");

      skillProgressFill = document.createElement("div");
      skillProgressFill.className = "island-skill-card-progress-fill";
      skillProgressFill.style.width = "0%";
      skillProgress.append(skillProgressFill);

      skillXpValue = document.createElement("span");
      skillXpValue.className = "island-skill-card-xp";
      skillXpValue.textContent = "0 / 100 XP";

      skillEditButton = document.createElement("button");
      skillEditButton.className = "island-skill-card-edit";
      skillEditButton.type = "button";
      skillEditButton.textContent = "Изменить";
      skillEditButton.addEventListener("click", () => {
        skillEditor.hidden = !skillEditor.hidden;
        skillEditButton.textContent = skillEditor.hidden ? "Изменить" : "Отмена";
        if (!skillEditor.hidden) skillLevelInput.focus();
      });

      skillEditor = document.createElement("form");
      skillEditor.className = "island-skill-card-editor";
      skillEditor.hidden = true;
      const levelLabel = document.createElement("label");
      levelLabel.textContent = "Текущий уровень";
      skillLevelInput = document.createElement("input");
      skillLevelInput.type = "number";
      skillLevelInput.min = "1";
      skillLevelInput.step = "1";
      levelLabel.append(skillLevelInput);

      const xpLabel = document.createElement("label");
      xpLabel.textContent = "Накопленный опыт текущего уровня";
      skillXpInput = document.createElement("input");
      skillXpInput.type = "number";
      skillXpInput.min = "0";
      skillXpInput.step = "1";
      xpLabel.append(skillXpInput);

      const saveButton = document.createElement("button");
      saveButton.className = "island-skill-card-save";
      saveButton.type = "submit";
      saveButton.textContent = "Сохранить";
      skillEditorStatus = document.createElement("p");
      skillEditorStatus.className = "island-skill-card-editor-status";
      skillEditor.append(levelLabel, xpLabel, saveButton, skillEditorStatus);
      skillEditor.addEventListener("submit", event => {
        event.preventDefault();
        saveSkillProgress();
      });

      skillDetails.append(skillName, skillDescription, skillProgressHeader, skillProgress, skillXpValue, skillEditButton, skillEditor);
      skillCard.append(skillIcon, skillDetails);
      body.append(skillCard);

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

    function createOverlay() {
      overlay = document.createElement("div");
      overlay.className = "island-zoom-overlay";
      overlay.dataset.worldViewport = "topdown-2d";
      overlay.hidden = true;

      gameFrame = document.createElement("div");
      gameFrame.className = "island-game-frame";
      gameFrame.dataset.gameFrame = "topdown-2d";

      zoomCanvas = document.createElement("canvas");
      zoomCanvas.className = "island-viewport-canvas";
      zoomCanvas.setAttribute("aria-label", "Новый мир, увеличенный вид сверху");
      zoomViewport = createViewport(zoomCanvas);
      onZoomViewportCreated(zoomCanvas, zoomViewport);

      overlay.dataset.appModal = "";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Новый мир");

      const close = document.createElement("button");
      close.className = "island-zoom-close";
      close.type = "button";
      close.setAttribute("aria-label", isStandalone ? "Вернуться на сайт" : "Закрыть мир");
      if (isStandalone) close.textContent = "↩";

      const skillsButton = document.createElement("button");
      skillsButton.className = "island-skills-button";
      skillsButton.type = "button";
      skillsButton.setAttribute("aria-label", "Развитие навыков");
      const skillsIcon = document.createElement("img");
      skillsIcon.src = "/static/worlds/2d/ui/skills.png";
      skillsIcon.alt = "";
      skillsIcon.draggable = false;
      skillsButton.append(skillsIcon);

      gameFrame.append(zoomCanvas, zoomViewport.uiCanvas, skillsButton);
      createSkillsDialog();
      overlay.append(close, gameFrame);
      document.body.append(overlay);

      skillsButton.addEventListener("click", openSkillsDialog);
      close.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        closeZoom();
      });
      overlay.addEventListener("pointerdown", event => {
        if (event.target === overlay) closeZoom();
      });
      document.addEventListener("keydown", handleEscape);

      if ("ResizeObserver" in window) {
        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(overlay);
        resizeObserver.observe(gameFrame);
      }
    }

    function handleEscape(event) {
      if (event.key === "Escape" && skillsDialog && !skillsDialog.hidden) {
        event.preventDefault();
        closeSkillsDialog();
        return;
      }
      if (event.key === "Escape" && zoomed) {
        event.preventDefault();
        closeZoom();
      }
    }

    function openZoom() {
      if (!overlay) createOverlay();
      setZoomed(true);
      if (!isStandalone) {
        try { localStorage.setItem(zoomStorageKey, "true"); } catch (_) { /* Storage may be unavailable. */ }
      }
      overlay.hidden = false;
      overlay.setAttribute("aria-modal", "true");
      activeViewport = gameFrame;
      onActiveViewportChange(activeViewport);
      if (window.AppModalManager) window.AppModalManager.open(overlay);
      document.body.classList.add("island-zoom-open");

      resize();
      requestAnimationFrame(() => {
        if (!zoomed || !gameFrame?.isConnected) return;
        resize();
        requestAnimationFrame(() => {
          if (zoomed && gameFrame?.isConnected) resize();
        });
      });
      overlay.querySelector("button")?.focus();
    }

    function closeZoom() {
      if (isStandalone) {
        try { localStorage.removeItem(zoomStorageKey); } catch (_) { /* Storage may be unavailable. */ }
        window.location.replace("/");
        return;
      }
      if (!zoomed || !overlay) return;

      closeSkillsDialog();
      setZoomed(false);
      try { localStorage.removeItem(zoomStorageKey); } catch (_) { /* Storage may be unavailable. */ }
      overlay.hidden = true;
      overlay.classList.remove("is-open");
      overlay.removeAttribute("aria-modal");
      document.body.classList.remove("island-zoom-open");

      activeViewport = holder;
      onActiveViewportChange(activeViewport);

      try {
        if (window.AppModalManager) window.AppModalManager.close(overlay);
      } catch (error) {
        console.error("[2D world] Modal manager close failed:", error);
      }

      onClose();
      try {
        resize();
      } catch (error) {
        console.error("[2D world] Redraw after closing failed:", error);
      }
      holder.querySelector(".sidebar-island-expand")?.focus();
    }

    function handleExpandClick(event) {
      const button = event.target instanceof Element
        ? event.target.closest(".sidebar-island-expand")
        : null;
      if (!button || !isActive()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openZoom();
    }

    function setProgrammerHost(host) {
      if (zoomed) {
        if (host instanceof HTMLElement) closeZoom();
        else {
          resize();
          return;
        }
      }
      const nextViewport = host instanceof HTMLElement ? host : holder;
      if (hostResizeObserver && activeViewport) hostResizeObserver.unobserve(activeViewport);
      activeViewport = nextViewport;
      onActiveViewportChange(activeViewport);
      canvas.style.display = "block";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      if (nextViewport === holder) {
        holder.insertBefore(canvas, originalNextSibling);
        holder.insertBefore(uiCanvas, canvas.nextSibling);
      } else {
        nextViewport.append(canvas, uiCanvas);
      }
      if (hostResizeObserver) hostResizeObserver.observe(activeViewport);
      resize();
    }

    function restoreExpandedView() {
      if (!shouldRestoreExpandedView() || !isActive() || zoomed) return;
      requestAnimationFrame(() => {
        if (shouldRestoreExpandedView() && isActive() && !zoomed) openZoom();
      });
    }

    function handleWorldChange(event) {
      const active = isStandalone || event.detail?.worldId === "topdown-2d";
      canvas.hidden = !active;
      uiCanvas.hidden = !active;
      if (zoomed && !active) closeZoom();
      return { active, zoomed };
    }

    document.addEventListener("click", handleExpandClick, true);
    if ("ResizeObserver" in window) {
      hostResizeObserver = new ResizeObserver(resize);
      hostResizeObserver.observe(holder);
      hostLayoutObserver = new ResizeObserver(() => {
        if (!zoomed) resize();
      });
      hostLayoutObserver.observe(holder);
    }
    window.addEventListener("resize", resize, { passive: true });
    window.addEventListener("pageshow", restoreExpandedView);

    return {
      open: openZoom,
      close: closeZoom,
      isZoomed: () => zoomed,
      getGameFrame: () => gameFrame,
      getActiveViewport: () => activeViewport,
      setSkillProgress,
      setProgrammerHost,
      restoreExpandedView,
      handleWorldChange,
      destroy() {
        document.removeEventListener("click", handleExpandClick, true);
        document.removeEventListener("keydown", handleEscape);
        window.removeEventListener("resize", resize);
        window.removeEventListener("pageshow", restoreExpandedView);
        resizeObserver?.disconnect();
        hostResizeObserver?.disconnect();
        hostLayoutObserver?.disconnect();
        overlay?.remove();
      }
    };
  }

  namespace.WorldViewportLifecycle = Object.freeze({ create });
})();