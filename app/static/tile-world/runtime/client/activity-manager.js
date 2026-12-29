(() => {
  "use strict";
  const root = window.KnowcraftGameRuntime || (window.KnowcraftGameRuntime = {});
  const MODES = root.Shared.MODES;
  const ALLOWED = new Set(Object.values(MODES));

  function create(options = {}) {
    let mode = ALLOWED.has(options.initialMode) ? options.initialMode : MODES.ACTIVE;
    const listeners = new Set();
    let destroyed = false;

    return {
      getMode: () => mode,
      setMode(nextMode, reason = "unspecified") {
        if (destroyed) throw new Error("WorldActivityManager is destroyed");
        if (!ALLOWED.has(nextMode)) throw new TypeError("Unknown world activity mode: " + nextMode);
        if (mode === nextMode) return false;
        const previousMode = mode;
        mode = nextMode;
        const change = Object.freeze({ previousMode, mode, reason: String(reason), changedAt: Date.now() });
        for (const listener of [...listeners]) listener(change);
        return true;
      },
      subscribe(listener) {
        if (destroyed || typeof listener !== "function") return () => {};
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      destroy() {
        destroyed = true;
        listeners.clear();
      }
    };
  }

  root.WorldActivityManager = Object.freeze({ create });
  root.ClientActivityManager = root.WorldActivityManager;
})();