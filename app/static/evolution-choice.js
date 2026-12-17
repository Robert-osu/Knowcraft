(() => {
  "use strict";

  const REGISTRY_URL = "/static/worlds/2d/evolution/index.json";
  const PLAYER_SPRITE_STORAGE_KEY = "knowcraft:initial-evolution-sprite:v1";

  // Reusable heading copy: title and supporting text form one two-line heading.
  const EVOLUTION_CHOICE_HEADING = {
    title: "Выберите направление эволюции",
    description: "Ваш робот обладает уникальным потенциалом. Кем он станет?",
  };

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

  function createScreen(registry, branches, forms, gameViewport) {
    const root = element("section", "evolution-choice-screen");
    root.id = "evolution-choice-screen";
    root.setAttribute("data-app-modal", "");
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "evolution-choice-title");
    root.setAttribute("aria-describedby", "evolution-choice-description");
    root.tabIndex = -1;

    const backdrop = element("div", "evolution-choice-backdrop");
    const content = element("div", "evolution-choice-content");

    const header = element("header", "evolution-choice-header");
    const headerArtwork = element("img", "evolution-choice-header-art");
    headerArtwork.src = "/static/worlds/2d/ui/header.png";
    headerArtwork.alt = "";
    headerArtwork.draggable = false;
    headerArtwork.setAttribute("aria-hidden", "true");

    const heading = element("div", "evolution-choice-heading");
    const title = element("h1", "", EVOLUTION_CHOICE_HEADING.title);
    title.id = "evolution-choice-title";
    const description = element("p", "evolution-choice-description",
      EVOLUTION_CHOICE_HEADING.description);
    description.id = "evolution-choice-description";
    heading.append(title, description);
    header.append(headerArtwork, heading);

    const optionsGrid = element("div", "evolution-choice-options");
    const optionCards = [];
    const confirm = element("button", "evolution-choice-confirm");
    confirm.type = "button";
    confirm.disabled = true;
    const buttonArtwork = element("img", "evolution-choice-button-art");
    buttonArtwork.src = "/static/worlds/2d/ui/button.png";
    buttonArtwork.alt = "";
    buttonArtwork.draggable = false;
    const confirmLabel = element("span", "evolution-choice-confirm-label", "Сделайте выбор");
    confirm.append(buttonArtwork, confirmLabel);

    let selectedId = null;
    const options = Array.isArray(registry.initial_choice?.options)
      ? registry.initial_choice.options
      : [];

    options.forEach((branchId, index) => {
      const branch = branches[index];
      if (!branch) return;

      const card = element("button", "evolution-choice-card");
      card.type = "button";
      card.dataset.optionId = branch.id;
      const form = branch.form_id ? forms[branch.form_id] : null;
      const isAvailable = branch.status !== "placeholder" && !!form;
      const cardArtwork = element("img", "evolution-choice-card-art");
      cardArtwork.src = "/static/worlds/2d/ui/choice" + (index + 1) + ".png";
      cardArtwork.alt = "";
      cardArtwork.draggable = false;
      cardArtwork.setAttribute("aria-hidden", "true");
      card.append(cardArtwork);

      const cardContent = element("span", "evolution-choice-card-content");
      const state = element("span", "evolution-choice-status", isAvailable ? "ДОСТУПНА" : "СКОРО");
      const name = element("span", "evolution-choice-card-title",
        form?.name || branch.name || "Новая форма");
      const copyText = form?.description || branch.description || "Описание этой формы пока не добавлено.";
      const copy = element("span", "evolution-choice-card-copy");
      if (index === 1) copy.classList.add("is-second-card");
      const highlightedTerms = index === 0
        ? ["высокой скорости", "автономности"]
        : index === 1
          ? ["силе", "защите", "преобразованию"]
          : [];
      let remainingText = copyText;
      while (remainingText.length) {
        const lowerText = remainingText.toLowerCase();
        const matches = highlightedTerms
          .map(term => ({ term, position: lowerText.indexOf(term.toLowerCase()) }))
          .filter(match => match.position >= 0)
          .sort((a, b) => a.position - b.position);
        const breakPosition = index === 1 ? lowerText.indexOf("и преобразованию") : -1;
        if (breakPosition >= 0 && (!matches.length || breakPosition <= matches[0].position)) {
          if (breakPosition > 0) {
            copy.append(document.createTextNode(remainingText.slice(0, breakPosition)));
          }
          copy.append(document.createElement("br"));
          remainingText = remainingText.slice(breakPosition);
          // Prevent repeatedly matching the same line break phrase.
          if (remainingText.toLowerCase().startsWith("и преобразованию")) {
            const conjunction = remainingText.slice(0, 2);
            copy.append(document.createTextNode(conjunction));
            remainingText = remainingText.slice(2);
          }
          continue;
        }
        if (!matches.length) {
          copy.append(document.createTextNode(remainingText));
          break;
        }
        const match = matches[0];
        if (match.position > 0) {
          copy.append(document.createTextNode(remainingText.slice(0, match.position)));
        }
        copy.append(element("span", "evolution-choice-highlight",
          remainingText.slice(match.position, match.position + match.term.length)));
        remainingText = remainingText.slice(match.position + match.term.length);
      }
      cardContent.append(state, name, copy);
      card.append(cardContent);

      if (!isAvailable) {
        card.classList.add("is-unavailable");
        card.disabled = true;
        card.setAttribute("aria-label", "Альтернативная форма. Пока проектируется.");
      } else {
        card.setAttribute("aria-pressed", "false");
        card.setAttribute("aria-label", (form.name || branch.name) + ". " + (form.description || ""));
        card.addEventListener("click", () => {
          selectedId = branch.id;
          optionCards.forEach(item => {
            const active = item === card;
            item.classList.toggle("is-selected", active);
            item.setAttribute("aria-pressed", String(active));
          });
          confirm.disabled = false;
          confirmLabel.textContent = "Подтвердить выбор";
        });
      }

      optionCards.push(card);
      optionsGrid.append(card);
    });

    confirm.addEventListener("click", () => {
      if (!selectedId) return;
      const selectedBranch = branches.find(branch => branch?.id === selectedId);
      const selectedForm = selectedBranch?.form_id ? forms[selectedBranch.form_id] : null;
      const sprite = selectedForm?.implementation?.sprite;
      if (!sprite) return;
      try {
        localStorage.setItem(PLAYER_SPRITE_STORAGE_KEY, sprite);
      } catch (error) {
        console.warn("[EvolutionChoice] Не удалось сохранить выбранную форму:", error);
      }
      window.dispatchEvent(new CustomEvent("knowcraft:player-sprite-change", {
        detail: { sprite }
      }));
      root.classList.add("is-closing");
      window.setTimeout(() => {
        if (window.AppModalManager) window.AppModalManager.close(root);
        else root.hidden = true;
        root.remove();
        document.body.classList.remove("evolution-choice-open");
      }, 220);
    });

    content.append(header, optionsGrid, confirm);
    backdrop.append(content);
    root.append(backdrop);
    gameViewport.append(root);
    document.body.classList.add("evolution-choice-open");
    if (window.AppModalManager) window.AppModalManager.open(root);
    else root.hidden = false;
    root.focus();
    return root;
  }

  function nextFrame() {
    return new Promise(resolve => requestAnimationFrame(() => resolve()));
  }

  async function getGameViewport() {
    let viewport = document.querySelector('[data-game-frame="topdown-2d"]');
    if (!viewport || viewport.hidden) {
      document.querySelector(".sidebar-island-expand")?.click();
      await nextFrame();
      await nextFrame();
      viewport = document.querySelector('[data-world-viewport="topdown-2d"]');
    }
    if (!viewport || viewport.hidden) {
      throw new Error("Не удалось открыть игровую область 2D-мира.");
    }
    return viewport;
  }

  async function initialize() {
    try {
      const registry = await loadJson(REGISTRY_URL);
      const options = registry.initial_choice?.options || [];
      if (!options.length) return;

      const branches = await Promise.all(options.map(async id => {
        const entry = registry.initial_branches?.find(item => item.id === id);
        if (!entry) return null;
        return loadJson("/static/worlds/2d/evolution/" + entry.file);
      }));

      const formIds = [...new Set(branches.filter(Boolean).map(branch => branch.form_id).filter(Boolean))];
      const forms = {};
      await Promise.all(formIds.map(async id => {
        const entry = registry.forms?.find(item => item.id === id);
        if (entry) forms[id] = await loadJson("/static/worlds/2d/evolution/" + entry.file);
      }));

      let savedSprite = null;
      try {
        savedSprite = localStorage.getItem(PLAYER_SPRITE_STORAGE_KEY);
      } catch (_) { /* Storage may be unavailable. */ }
      if (savedSprite) return;

      const gameViewport = await getGameViewport();
      createScreen(registry, branches, forms, gameViewport);
    } catch (error) {
      console.error("[EvolutionChoice] Не удалось открыть экран выбора:", error);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
  } else {
    initialize();
  }
})();
