(() => {
  "use strict";
  const root = window.KnowcraftGameRuntime || (window.KnowcraftGameRuntime = {});
  function create(options = {}) {
    if (typeof options.worldId !== "string" || !options.worldId.trim()) throw new TypeError("ClientWorldRuntime requires worldId");
    const activity = root.ClientActivityManager.create({ initialMode: options.initialMode });
    const systems = new Map();
    const registry = {
      register(system) {
        if (!system || typeof system.id !== "string" || !system.id.trim()) throw new TypeError("Render system requires id");
        if (systems.has(system.id)) throw new Error("Duplicate render system: " + system.id);
        systems.set(system.id, system);
        return () => systems.delete(system.id);
      },
      update(context) {
        for (const system of systems.values()) {
          if (typeof system.update === "function") system.update(context);
        }
      },
      getIds: () => [...systems.keys()],
      clear: () => systems.clear()
    };
    const renderer = root.RenderScheduler.create({ registry, getMode: activity.getMode });
    const unsubscribe = activity.subscribe(change => {
      if (change.mode === root.Shared.MODES.ACTIVE) renderer.start();
      else renderer.stop();
      for (const system of systems.values()) system.onModeChanged?.(change);
    });
    if (activity.getMode() === root.Shared.MODES.ACTIVE && options.autoStart === true) renderer.start();

    return {
      worldId: options.worldId,
      activity,
      renderSystems: registry,
      setMode: (mode, reason) => activity.setMode(mode, reason),
      getDiagnostics: () => ({
        worldId: options.worldId,
        mode: activity.getMode(),
        rendererRunning: renderer.isRunning(),
        renderSystems: registry.getIds()
      }),
      destroy() {
        renderer.destroy();
        unsubscribe();
        registry.clear();
        activity.destroy();
      }
    };
  }
  root.ClientWorldRuntime = Object.freeze({ create });
})();