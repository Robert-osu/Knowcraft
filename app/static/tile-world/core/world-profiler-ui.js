(() => {
  "use strict";

  function create(options = {}) {
    const hud = options.hud;
    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const tileSize = Math.max(1, Number(options.tileSize) || 32);
    const renderUI = typeof options.renderUI === "function" ? options.renderUI : () => {};
    const resizeUI = typeof options.resizeUI === "function" ? options.resizeUI : () => {};
    if (!hud || typeof hud.hitTestProfilerCopy !== "function") {
      throw new Error("Profiler UI requires the World HUD renderer");
    }

    const canvases = new Set();
    let copyHovered = false;
    let copyPressed = false;

    function hitTest(target, clientX, clientY) {
      if (!window.KnowcraftWorldProfiler?.enabled) return false;
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) return false;
      return hud.hitTestProfilerCopy(
        target.getContext("2d"),
        rect.width,
        rect.height,
        { player: getPlayer(), tileSize, profilerEnabled: true },
        clientX - rect.left,
        clientY - rect.top
      );
    }

    function syncCanvasInput() {
      const enabled = Boolean(window.KnowcraftWorldProfiler?.enabled);
      for (const target of canvases) {
        // Keep detached viewport canvases registered: they may be attached later.
        if (target) target.style.pointerEvents = enabled ? "auto" : "none";
      }
    }

    function bindCanvas(target) {
      if (!target || canvases.has(target)) return;
      canvases.add(target);
      target.addEventListener("pointermove", event => {
        const hovered = hitTest(target, event.clientX, event.clientY);
        if (hovered !== copyHovered) {
          copyHovered = hovered;
          target.style.cursor = hovered ? "pointer" : "";
          renderUI();
        }
      });
      target.addEventListener("pointerleave", () => {
        if (copyHovered || copyPressed) {
          copyHovered = false;
          copyPressed = false;
          target.style.cursor = "";
          renderUI();
        }
      });
      target.addEventListener("pointerdown", event => {
        if (!hitTest(target, event.clientX, event.clientY)) return;
        copyPressed = true;
        renderUI();
      });
      target.addEventListener("pointerup", () => {
        if (!copyPressed) return;
        copyPressed = false;
        renderUI();
      });
      target.addEventListener("click", event => {
        const profiler = window.KnowcraftWorldProfiler;
        if (!profiler?.enabled || !hitTest(target, event.clientX, event.clientY)) return;
        event.preventDefault();
        event.stopPropagation();
        Promise.resolve(profiler.copyReport?.()).then(copied => {
          if (!copied) {
            console.warn("[WorldProfiler] Не удалось скопировать отчёт в буфер обмена.");
          } else {
            console.info("[WorldProfiler] Отчёт скопирован в буфер обмена.");
          }
        }).catch(error => {
          console.warn("[WorldProfiler] Ошибка копирования отчёта:", error);
        });
      });
      syncCanvasInput();
    }

    window.addEventListener("knowcraft:world-profiler-state-change", () => {
      syncCanvasInput();
      resizeUI();
    });

    return Object.freeze({
      bindCanvas,
      syncCanvasInput,
      getInteractionState: () => ({ hovered: copyHovered, pressed: copyPressed })
    });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldProfilerUI = Object.freeze({ create });
})();
