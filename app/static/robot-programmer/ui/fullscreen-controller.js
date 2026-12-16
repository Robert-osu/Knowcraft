"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.FullscreenController = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function create(options = {}) {
    const {
      button, shell, islandPane, splitter,
      documentRef = typeof document !== "undefined" ? document : null,
      storage = typeof window !== "undefined" ? window.localStorage : null,
      storageKey = "knowcraft:programmer-split:v1",
      setHost = () => false,
      onLayout = () => {},
      onError = () => {}
    } = options;

    let splitRatio = 0.55;
    let splitterPointerId = null;
    let destroyed = false;
    try {
      const saved = Number(storage.getItem(storageKey));
      if (Number.isFinite(saved) && saved >= 0.30 && saved <= 0.75) splitRatio = saved;
    } catch (_) {}

    function applySplitRatio() {
      if (!shell) return;
      shell.style.setProperty("--programmer-editor-width", (splitRatio * 100) + "%");
      splitter?.setAttribute("aria-valuenow", String(Math.round(splitRatio * 100)));
    }

    function updateSplitFromPointer(event) {
      if (!shell) return;
      const rect = shell.getBoundingClientRect();
      if (rect.width <= 0) return;
      const minRatio = Math.min(0.75, Math.max(320 / rect.width, 0.30));
      const maxRatio = Math.max(minRatio, Math.min(1 - 288 / rect.width, 0.75));
      splitRatio = Math.max(minRatio, Math.min(maxRatio, (event.clientX - rect.left) / rect.width));
      applySplitRatio();
    }

    function saveSplitRatio() {
      try { storage.setItem(storageKey, String(splitRatio)); } catch (_) {}
    }

    function onSplitterPointerDown(event) {
      if (documentRef.fullscreenElement !== shell || event.button !== 0) return;
      splitter.setPointerCapture(event.pointerId);
      splitterPointerId = event.pointerId;
      updateSplitFromPointer(event);
      event.preventDefault();
    }

    function onSplitterPointerMove(event) {
      if (splitter?.hasPointerCapture(event.pointerId)) updateSplitFromPointer(event);
    }

    function onSplitterPointerEnd(event) {
      if (!splitter?.hasPointerCapture(event.pointerId)) return;
      splitter.releasePointerCapture(event.pointerId);
      splitterPointerId = null;
      saveSplitRatio();
    }

    function onSplitterKeyDown(event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      splitRatio = Math.max(0.30, Math.min(0.75,
        splitRatio + (event.key === "ArrowRight" ? 0.02 : -0.02)));
      applySplitRatio();
      saveSplitRatio();
      event.preventDefault();
    }

    async function onButtonClick() {
      if (destroyed) return;
      try {
        if (documentRef.fullscreenElement === shell) {
          await documentRef.exitFullscreen();
        } else if (!documentRef.fullscreenElement && shell?.requestFullscreen) {
          await shell.requestFullscreen();
        }
      } catch (error) {
        onError(error);
      }
    }

    function sync() {
      if (destroyed) return;
      const active = documentRef.fullscreenElement === shell;
      if (button) {
        button.innerHTML = active
          ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>'
          : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
        button.setAttribute("aria-label", active ? "Выйти из полноэкранного режима" : "На весь экран");
        button.title = active ? "Выйти из полноэкранного режима" : "На весь экран";
        button.setAttribute("aria-pressed", String(active));
      }
      setHost(active ? islandPane : null);
      applySplitRatio();
      onLayout();
    }

    button?.addEventListener("click", onButtonClick);
    documentRef.addEventListener("fullscreenchange", sync);
    splitter?.addEventListener("pointerdown", onSplitterPointerDown);
    splitter?.addEventListener("pointermove", onSplitterPointerMove);
    splitter?.addEventListener("pointerup", onSplitterPointerEnd);
    splitter?.addEventListener("pointercancel", onSplitterPointerEnd);
    splitter?.addEventListener("keydown", onSplitterKeyDown);
    applySplitRatio();
    sync();

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (splitterPointerId !== null && splitter?.hasPointerCapture?.(splitterPointerId)) {
        try { splitter.releasePointerCapture(splitterPointerId); } catch (_) {}
      }
      splitterPointerId = null;
      button?.removeEventListener("click", onButtonClick);
      documentRef.removeEventListener("fullscreenchange", sync);
      splitter?.removeEventListener("pointerdown", onSplitterPointerDown);
      splitter?.removeEventListener("pointermove", onSplitterPointerMove);
      splitter?.removeEventListener("pointerup", onSplitterPointerEnd);
      splitter?.removeEventListener("pointercancel", onSplitterPointerEnd);
      splitter?.removeEventListener("keydown", onSplitterKeyDown);
      setHost(null);
      if (documentRef.fullscreenElement === shell && typeof documentRef.exitFullscreen === "function") {
        try {
          const exit = documentRef.exitFullscreen();
          exit?.catch?.(onError);
        } catch (error) {
          onError(error);
        }
      }
    }

    return Object.freeze({
      sync,
      destroy,
      getSplitRatio: () => splitRatio,
      setSplitRatio(value) {
        if (!Number.isFinite(value)) return splitRatio;
        splitRatio = Math.max(0.30, Math.min(0.75, value));
        applySplitRatio();
        saveSplitRatio();
        return splitRatio;
      }
    });
  }

  return Object.freeze({ create });
});
