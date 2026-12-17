(() => {
  "use strict";

  const STORAGE_KEY = "knowcraft-initial-form-choice";
  const REGISTRY_URL = "/static/worlds/2d/evolution/index.json";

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

  function readSavedChoice(options) {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return options.some(option => option.id === saved) ? saved : null;
    } catch (_) {
      return null;
    }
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
    const eyebrow = element("div", "evolution-choice-eyebrow", "KNOWCRAFT · НОВОЕ ПРОХОЖДЕНИЕ");
    const title = element("h1", "", "Выбери свою начальную форму");
    title.id = "evolution-choice-title";
    const description = element("p", "evolution-choice-description",
      "Это решение определит, с какой конструкции начнётся твой путь эволюции.");
    description.id = "evolution-choice-description";

    const optionsGrid = element("div", "evolution-choice-options");
    const optionCards = [];
    const confirm = element("button", "evolution-choice-confirm", "Продолжить");
    confirm.type = "button";
    confirm.disabled = true;

    const footer = element("div", "evolution-choice-footer");
    footer.append(
      element("span", "evolution-choice-step", "ПЕРВЫЙ ШАГ"),
      element("span", "evolution-choice-footnote",
        "Выбор будет сохраняться в этом браузере до появления полноценной системы сохранений.")
    );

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

      if (!isAvailable) {
        card.classList.add("is-unavailable");
        card.disabled = true;
        card.setAttribute("aria-label", "Альтернативная форма. Пока проектируется.");
        const silhouette = element("div", "evolution-choice-placeholder");
        silhouette.append(element("span", "", "＋"));
        const name = element("h2", "", "Новая форма");
        const state = element("span", "evolution-choice-status", "СКОРО");
        const copy = element("p", "evolution-choice-card-copy",
          "Альтернативная конструкция появится здесь после проектирования.");
        card.append(silhouette, name, state, copy);
      } else {
        card.setAttribute("aria-pressed", "false");
        const preview = element("div", "evolution-choice-preview");
        const image = element("img", "evolution-choice-character");
        image.src = form.implementation?.sprite || "/static/worlds/2d/characters/explorer.svg";
        image.alt = form.name || branch.name || "Начальный персонаж";
        image.draggable = false;
        preview.append(image);
        const tag = element("span", "evolution-choice-status", "ДОСТУПНА");
        const name = element("h2", "", form.name || branch.name || "Начальная форма");
        const copy = element("p", "evolution-choice-card-copy",
          form.description || branch.description || "Текущая конструкция персонажа.");
        const detail = element("span", "evolution-choice-card-detail", "Существующий персонаж 2D-мира");
        card.append(preview, tag, name, copy, detail);
        card.addEventListener("click", () => {
          selectedId = branch.id;
          optionCards.forEach(item => {
            const active = item === card;
            item.classList.toggle("is-selected", active);
            item.setAttribute("aria-pressed", String(active));
          });
          confirm.disabled = false;
          confirm.textContent = "Продолжить с этой формой";
        });
      }
      optionCards.push(card);
      optionsGrid.append(card);
    });

    confirm.addEventListener("click", () => {
      if (!selectedId) return;
      try { localStorage.setItem(STORAGE_KEY, selectedId); } catch (_) {}
      root.classList.add("is-closing");
      window.setTimeout(() => {
        if (window.AppModalManager) window.AppModalManager.close(root);
        else root.hidden = true;
        root.remove();
        document.body.classList.remove("evolution-choice-open");
      }, 220);
    });

    content.append(eyebrow, title, description, optionsGrid, confirm, footer);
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
    let viewport = document.querySelector('[data-world-viewport="topdown-2d"]');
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
      if (!options.length || readSavedChoice(options.map(id => ({ id })))) return;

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
