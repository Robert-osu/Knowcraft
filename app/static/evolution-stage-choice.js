(() => {
  "use strict";

  const INDEX_URL = "/static/worlds/2d/evolution/choices/index.json";
  const ASSET_ROOT = "/static/worlds/2d/ui/";

  if (!document.querySelector('link[data-evolution-stage-choice-style]')) {
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = "/static/evolution-stage-choice.css?v=evolution-stage-choice-1";
    style.dataset.evolutionStageChoiceStyle = "";
    document.head.append(style);
  }

  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  async function loadJson(url) {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error("Не удалось загрузить " + url);
    return response.json();
  }

  async function getViewport() {
    let viewport = document.querySelector('[data-game-frame="topdown-2d"]');
    if (!viewport || viewport.hidden) {
      document.querySelector(".sidebar-island-expand")?.click();
      await new Promise(resolve => requestAnimationFrame(() => resolve()));
      await new Promise(resolve => requestAnimationFrame(() => resolve()));
      viewport = document.querySelector('[data-world-viewport="topdown-2d"]');
    }
    if (!viewport || viewport.hidden) {
      throw new Error("Не удалось открыть игровую область 2D-мира.");
    }
    return viewport;
  }

  async function open(stageId) {
    const existing = document.getElementById("evolution-stage-choice-screen");
    if (existing) {
      if (window.AppModalManager) window.AppModalManager.close(existing);
      existing.remove();
    }

    const index = await loadJson(INDEX_URL);
    const entry = index.stages?.find(item => item.id === stageId);
    if (!entry) throw new Error("Неизвестный этап эволюции: " + stageId);
    const stage = await loadJson("/static/worlds/2d/evolution/choices/" + entry.file);
    const viewport = await getViewport();
    if (!viewport) throw new Error("Не найдена игровая область 2D-мира.");

    const root = element("section", "evolution-stage-choice-screen");
    root.id = "evolution-stage-choice-screen";
    root.setAttribute("data-app-modal", "");
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", stage.title || "Выбор эволюции");
    root.tabIndex = -1;

    const backdrop = element("div", "evolution-stage-choice-backdrop");
    const content = element("div", "evolution-stage-choice-content");

    const header = element("header", "evolution-stage-choice-header");
    const headerArt = element("img", "evolution-stage-choice-header-art");
    headerArt.src = ASSET_ROOT + "header.png";
    headerArt.alt = "";
    headerArt.draggable = false;
    const heading = element("div", "evolution-stage-choice-heading");
    const title = element("h1", "", stage.title || "Выберите эволюцию");
    const description = element("p", "", stage.description || "");
    heading.append(title, description);
    header.append(headerArt, heading);

    const grid = element("div", "evolution-stage-choice-options");
    let selectedId = null;
    const cards = [];

    (stage.options || []).forEach((option, index) => {
      const card = element("button", "evolution-stage-choice-card");
      card.type = "button";
      card.dataset.optionId = option.id;

      const frame = element("img", "evolution-stage-choice-card-art");
      frame.src = ASSET_ROOT + "choice.png";
      frame.alt = "";
      frame.draggable = false;
      card.append(frame);

      const characterArea = element("span", "evolution-stage-choice-character");
      if (option.image) {
        const character = element("img", "evolution-stage-choice-character-image");
        character.src = option.image;
        character.alt = option.image_alt || option.name || "";
        character.draggable = false;
        const imageScale = Number(option.image_scale);
        const imageOffsetY = Number(option.image_offset_y);
        const imageTransforms = [];
        if (Number.isFinite(imageOffsetY)) {
          imageTransforms.push("translateY(" + imageOffsetY + "px)");
        }
        if (Number.isFinite(imageScale) && imageScale > 0 && imageScale <= 1) {
          imageTransforms.push("scale(" + imageScale + ")");
        }
        if (imageTransforms.length) character.style.transform = imageTransforms.join(" ");
        character.onerror = () => {
          character.remove();
          characterArea.classList.add("is-image-missing");
        };
        characterArea.append(character);
      } else {
        characterArea.classList.add("is-image-missing");
        characterArea.setAttribute("aria-hidden", "true");
      }

      const copy = element("span", "evolution-stage-choice-card-content");
      const status = element("span", "evolution-stage-choice-status", option.status || "ДОСТУПНА");
      const name = element("span", "evolution-stage-choice-card-title", option.name || "Новая форма");
      const text = element("span", "evolution-stage-choice-card-copy", option.description || "");
      copy.append(status, name, text);
      card.append(characterArea, copy);
      card.setAttribute("aria-pressed", "false");
      card.setAttribute("aria-label", [option.name, option.description].filter(Boolean).join(". "));

      card.addEventListener("click", () => {
        selectedId = option.id;
        cards.forEach(item => {
          const active = item === card;
          item.classList.toggle("is-selected", active);
          item.setAttribute("aria-pressed", String(active));
        });
        confirm.disabled = false;
        confirmLabel.textContent = stage.confirm_label || "Подтвердить выбор";
      });

      cards.push(card);
      grid.append(card);
    });

    const confirm = element("button", "evolution-stage-choice-confirm");
    confirm.type = "button";
    confirm.disabled = true;
    const buttonArt = element("img", "evolution-stage-choice-button-art");
    buttonArt.src = ASSET_ROOT + "button.png";
    buttonArt.alt = "";
    buttonArt.draggable = false;
    const confirmLabel = element("span", "evolution-stage-choice-confirm-label", "Сделайте выбор");
    confirm.append(buttonArt, confirmLabel);

    confirm.addEventListener("click", () => {
      const option = stage.options?.find(item => item.id === selectedId);
      if (!option) return;
      if (option.player_sprite) {
        const spriteSize = Number(option.player_sprite_size) || 32;
        window.KnowcraftSelectedPlayerSprite = option.player_sprite;
        window.KnowcraftSelectedPlayerSpriteSize = spriteSize;
        window.dispatchEvent(new CustomEvent("knowcraft:player-sprite-change", {
          detail: { sprite: option.player_sprite, spriteSize }
        }));
      }
      window.dispatchEvent(new CustomEvent("knowcraft:evolution-choice-selected", {
        detail: {
          stageId: stage.id,
          optionId: option.id,
          evolutionId: option.target_evolution_id || null
        }
      }));
      root.classList.add("is-closing");
      window.setTimeout(() => {
        if (window.AppModalManager) window.AppModalManager.close(root);
        root.remove();
        document.body.classList.remove("evolution-stage-choice-open");
      }, 220);
    });

    content.append(header, grid, confirm);
    backdrop.append(content);
    root.append(backdrop);
    viewport.append(root);
    document.body.classList.add("evolution-stage-choice-open");
    if (window.AppModalManager) window.AppModalManager.open(root);
    root.focus();
    return root;
  }

  window.KnowcraftEvolutionChoice = Object.freeze({ open });

  window.addEventListener("knowcraft:evolution-choice-open", event => {
    const stageId = event.detail?.stageId;
    if (stageId) open(stageId).catch(error =>
      console.error("[EvolutionStageChoice] Не удалось открыть выбор:", error));
  });
})();