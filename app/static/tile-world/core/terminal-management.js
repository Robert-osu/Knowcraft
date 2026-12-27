(() => {
  "use strict";

  const STORAGE_KEY = "knowcraft:base-development-plan:v1";
  const PROJECTS = [
    {
      id: "warehouse",
      name: "Склад",
      category: "Логистика",
      description: "Хранение добытых ресурсов и материалов базы.",
      icon: "▤"
    },
    {
      id: "workshop",
      name: "Мастерская",
      category: "Производство",
      description: "Обслуживание роботов и изготовление оборудования.",
      icon: "⚙"
    },
    {
      id: "power_station",
      name: "Энергоблок",
      category: "Энергетика",
      description: "Обеспечение базы энергией для новых сооружений.",
      icon: "ϟ"
    }
  ];

  function readPlan() {
    try {
      const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return {
        firstProjectId: PROJECTS.some(project => project.id === value.firstProjectId)
          ? value.firstProjectId : null,
        updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null
      };
    } catch (_) {
      return { firstProjectId: null, updatedAt: null };
    }
  }

  function create() {
    const dialog = document.createElement("section");
    dialog.className = "knowcraft-terminal";
    dialog.hidden = true;
    dialog.dataset.appModal = "";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Центр управления базой");
    dialog.tabIndex = -1;

    const style = document.createElement("style");
    style.textContent = `
      .knowcraft-terminal { position: fixed; inset: 0; z-index: 2147483000; display: grid; place-items: center; padding: 22px; background: rgba(0, 8, 20, .82); }
      .knowcraft-terminal[hidden] { display: none; }
      .knowcraft-terminal-panel { position: relative; isolation: isolate; width: min(760px, 100%); max-height: min(680px, 100%); overflow: auto; padding: 30px; color: #e8faff; background: transparent; border: 0; clip-path: polygon(0 18px,18px 0,100% 0,100% calc(100% - 18px),calc(100% - 18px) 100%,0 100%); box-shadow: 0 0 32px rgba(0,234,255,.12); }\n      .knowcraft-terminal-panel::before,.knowcraft-terminal-panel::after { content: \"\"; position: absolute; pointer-events: none; }\n      .knowcraft-terminal-panel::before { z-index: 0; inset: 0; background: rgba(89,229,255,.72); clip-path: polygon(0 18px,18px 0,100% 0,100% calc(100% - 18px),calc(100% - 18px) 100%,0 100%); }\n      .knowcraft-terminal-panel::after { z-index: 0; inset: 1px; background: linear-gradient(145deg, #071a2b, #020b18 72%); clip-path: polygon(0 17px,17px 0,100% 0,100% calc(100% - 17px),calc(100% - 17px) 100%,0 100%); }\n      .knowcraft-terminal-panel > * { position: relative; z-index: 1; }
      .knowcraft-terminal-eyebrow { margin: 0 0 8px; color: #59e5ff; font: 700 11px/1.4 system-ui,sans-serif; letter-spacing: .18em; text-transform: uppercase; }
      .knowcraft-terminal-title { margin: 0; color: #f1fcff; font: 700 clamp(22px,4vw,30px)/1.2 system-ui,sans-serif; }
      .knowcraft-terminal-subtitle { margin: 9px 0 25px; color: #9ab7c5; font: 14px/1.55 system-ui,sans-serif; }
      .knowcraft-terminal-section-title { margin: 0 0 12px; color: #c9f7ff; font: 650 15px/1.4 system-ui,sans-serif; }
      .knowcraft-terminal-projects { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 12px; }
      .knowcraft-terminal-project { min-width: 0; padding: 17px 14px; text-align: left; color: #dff8ff; background: rgba(5,25,42,.88); border: 1px solid #24485c; border-radius: 3px; cursor: pointer; transition: border-color .15s,background .15s; }
      .knowcraft-terminal-project:hover,.knowcraft-terminal-project[aria-pressed="true"] { border-color: #59e5ff; background: rgba(0,83,105,.24); }
      .knowcraft-terminal-project[aria-pressed="true"] { box-shadow: inset 0 0 0 1px rgba(89,229,255,.24); }
      .knowcraft-terminal-project-icon { display: block; margin-bottom: 13px; color: #59e5ff; font-size: 25px; }
      .knowcraft-terminal-project-name { display: block; margin-bottom: 5px; font: 700 15px/1.3 system-ui,sans-serif; }
      .knowcraft-terminal-project-category { display: block; margin-bottom: 9px; color: #59cfe2; font: 700 10px/1.4 system-ui,sans-serif; letter-spacing: .1em; text-transform: uppercase; }
      .knowcraft-terminal-project-description { display: block; color: #9ab7c5; font: 12px/1.5 system-ui,sans-serif; }
      .knowcraft-terminal-plan { margin-top: 22px; padding: 16px 18px; border-left: 2px solid #59e5ff; background: rgba(0,234,255,.055); }
      .knowcraft-terminal-plan-label { display: block; margin-bottom: 5px; color: #80b9c8; font: 700 10px/1.4 system-ui,sans-serif; letter-spacing: .12em; text-transform: uppercase; }
      .knowcraft-terminal-plan-value { color: #e8faff; font: 650 15px/1.4 system-ui,sans-serif; }
      .knowcraft-terminal-note { margin: 14px 0 0; color: #7897a6; font: 12px/1.5 system-ui,sans-serif; }
      .knowcraft-terminal-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 24px; }
      .knowcraft-terminal-button { min-height: 40px; padding: 0 18px; color: #b9d9e3; background: transparent; border: 1px solid #315267; border-radius: 3px; font: 650 12px/1 system-ui,sans-serif; cursor: pointer; }
      .knowcraft-terminal-button-primary { color: #00131d; background: #59e5ff; border-color: #59e5ff; }
      .knowcraft-terminal-button:disabled { opacity: .4; cursor: not-allowed; }
      .knowcraft-terminal-status { min-height: 18px; margin: 10px 0 0; color: #75e5c4; font: 12px/1.5 system-ui,sans-serif; }
      @media(max-width:600px) { .knowcraft-terminal { padding: 10px; } .knowcraft-terminal-panel { padding: 22px 16px; } .knowcraft-terminal-projects { grid-template-columns: 1fr; } .knowcraft-terminal-project { display: grid; grid-template-columns: 34px 1fr; column-gap: 10px; } .knowcraft-terminal-project-icon { grid-row: span 3; margin: 0; } }
    `;

    const panel = document.createElement("div");
    panel.className = "knowcraft-terminal-panel";
    const eyebrow = document.createElement("p");
    eyebrow.className = "knowcraft-terminal-eyebrow";
    eyebrow.textContent = "Knowcraft · Base operations";
    const title = document.createElement("h2");
    title.className = "knowcraft-terminal-title";
    title.textContent = "Центр управления базой";
    const subtitle = document.createElement("p");
    subtitle.className = "knowcraft-terminal-subtitle";
    subtitle.textContent = "Планируйте развитие базы и определяйте порядок строительства новых объектов.";

    const sectionTitle = document.createElement("h3");
    sectionTitle.className = "knowcraft-terminal-section-title";
    sectionTitle.textContent = "Какое здание построить первым?";
    const projects = document.createElement("div");
    projects.className = "knowcraft-terminal-projects";

    const plan = document.createElement("div");
    plan.className = "knowcraft-terminal-plan";
    const planLabel = document.createElement("span");
    planLabel.className = "knowcraft-terminal-plan-label";
    planLabel.textContent = "Первый приоритет строительства";
    const planValue = document.createElement("span");
    planValue.className = "knowcraft-terminal-plan-value";
    planValue.textContent = "Не выбран";
    plan.append(planLabel, planValue);

    const note = document.createElement("p");
    note.className = "knowcraft-terminal-note";
    note.textContent = "Выбор сохранится в плане развития базы. Фактическое размещение и строительство подключим следующим этапом.";
    const actions = document.createElement("div");
    actions.className = "knowcraft-terminal-actions";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "knowcraft-terminal-button";
    close.textContent = "Закрыть";
    const save = document.createElement("button");
    save.type = "button";
    save.className = "knowcraft-terminal-button knowcraft-terminal-button-primary";
    save.textContent = "Сохранить приоритет";
    save.disabled = true;
    const status = document.createElement("p");
    status.className = "knowcraft-terminal-status";
    status.setAttribute("aria-live", "polite");
    actions.append(close, save);
    panel.append(eyebrow, title, subtitle, sectionTitle, projects, plan, note, actions, status);
    dialog.append(style, panel);
    document.body.append(dialog);

    let selectedProjectId = null;
    const projectButtons = new Map();

    function renderPlan() {
      const project = PROJECTS.find(item => item.id === selectedProjectId);
      planValue.textContent = project ? project.name : "Не выбран";
      save.disabled = !project;
      projectButtons.forEach((button, id) => button.setAttribute("aria-pressed", String(id === selectedProjectId)));
    }

    for (const project of PROJECTS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "knowcraft-terminal-project";
      button.setAttribute("aria-pressed", "false");
      const icon = document.createElement("span");
      icon.className = "knowcraft-terminal-project-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = project.icon;
      const name = document.createElement("span");
      name.className = "knowcraft-terminal-project-name";
      name.textContent = project.name;
      const category = document.createElement("span");
      category.className = "knowcraft-terminal-project-category";
      category.textContent = project.category;
      const description = document.createElement("span");
      description.className = "knowcraft-terminal-project-description";
      description.textContent = project.description;
      button.append(icon, name, category, description);
      button.addEventListener("click", () => {
        selectedProjectId = project.id;
        status.textContent = "";
        renderPlan();
      });
      projects.append(button);
      projectButtons.set(project.id, button);
    }

    function closeDialog() {
      if (window.AppModalManager) window.AppModalManager.close(dialog);
      else {
        dialog.hidden = true;
        dialog.classList.remove("is-open");
      }
    }

    function openDialog() {
      const saved = readPlan();
      selectedProjectId = saved.firstProjectId;
      status.textContent = "";
      renderPlan();
      if (window.AppModalManager) window.AppModalManager.open(dialog);
      else {
        dialog.hidden = false;
        dialog.classList.add("is-open");
      }
      close.focus();
    }

    close.addEventListener("click", closeDialog);
    save.addEventListener("click", () => {
      const project = PROJECTS.find(item => item.id === selectedProjectId);
      if (!project) return;
      const payload = { firstProjectId: project.id, updatedAt: new Date().toISOString() };
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
        status.textContent = "Приоритет строительства сохранён.";
        window.dispatchEvent(new CustomEvent("knowcraft:base-development-plan-updated", {
          detail: { ...payload, firstProject: project }
        }));
      } catch (_) {
        status.textContent = "Не удалось сохранить план на этом устройстве.";
      }
    });

    dialog.addEventListener("pointerdown", event => {
      if (event.target === dialog) closeDialog();
    });
    dialog.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDialog();
      }
    });

    window.addEventListener("knowcraft:building-interact", event => {
      if (event.detail?.buildingId === "terminal") openDialog();
    });

    return Object.freeze({ open: openDialog, close: closeDialog, getPlan: readPlan });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  const api = Object.freeze({ create });
  window.KnowcraftTileWorld.TerminalManagement = api;
  api.create();
})();
