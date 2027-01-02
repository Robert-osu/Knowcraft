(() => {
  "use strict";

  const root = window.KnowcraftGameRuntime || (window.KnowcraftGameRuntime = {});

  function create(options = {}) {
    if (typeof options.sessionId !== "string" || !options.sessionId.trim()) {
      throw new TypeError("ClientWorldRuntime requires sessionId");
    }
    if (!root.WorldActivityManager) throw new Error("WorldActivityManager must load before ClientWorldRuntime");

    const driver = options.driver || null;
    if (driver && (typeof driver.start !== "function" ||
        typeof driver.stop !== "function" || typeof driver.destroy !== "function")) {
      throw new TypeError("ClientWorldRuntime driver must implement start, stop and destroy");
    }

    const activity = root.WorldActivityManager.create({
      initialMode: options.initialMode || root.Shared.MODES.SUSPENDED
    });
    const lifecycles = new Map();
    const initialized = [];
    const disposers = new Map();
    let initializationPromise = null;
    let destroyPromise = null;
    let destroyed = false;
    let disposersClosed = false;
    let initializedSuccessfully = false;
    let activeLifecycle = null;

    const unsubscribe = activity.subscribe(change => {
      if (!driver) return;
      if (change.mode === root.Shared.MODES.ACTIVE) driver.start(change.reason);
      else driver.stop();
    });

    function registerLifecycle(lifecycle) {
      if (destroyed) throw new Error("ClientWorldRuntime is destroyed");
      if (initializationPromise) throw new Error("Cannot register lifecycle after initialization has started");
      if (!lifecycle || typeof lifecycle.id !== "string" || !lifecycle.id.trim() ||
          typeof lifecycle.initialize !== "function") {
        throw new TypeError("Runtime lifecycle requires id and initialize()");
      }
      if (lifecycles.has(lifecycle.id)) throw new Error("Duplicate runtime lifecycle: " + lifecycle.id);
      lifecycles.set(lifecycle.id, lifecycle);
      return () => {
        if (initializationPromise || destroyed) return false;
        return lifecycles.delete(lifecycle.id);
      };
    }

    function registerDisposer(id, dispose) {
      const key = String(id || "").trim();
      if (destroyed || disposersClosed) throw new Error("ClientWorldRuntime is disposing or destroyed");
      if (!key || typeof dispose !== "function") {
        throw new TypeError("Runtime disposer requires an id and dispose function");
      }
      if (disposers.has(key)) throw new Error("Duplicate runtime disposer: " + key);
      disposers.set(key, dispose);
      return () => {
        if (disposersClosed || destroyed) return false;
        return disposers.delete(key);
      };
    }

    async function runDisposers() {
      if (disposersClosed) return;
      disposersClosed = true;
      const entries = [...disposers.entries()].reverse();
      disposers.clear();
      for (const [id, dispose] of entries) {
        try { await dispose(); } catch (error) {
          console.error("[ClientWorldRuntime] Resource disposal failed:", id, error);
        }
      }
    }

    async function initialize() {
      if (destroyed) throw new Error("ClientWorldRuntime is destroyed");
      if (initializationPromise) return initializationPromise;
      initializationPromise = (async () => {
        try {
          for (const lifecycle of lifecycles.values()) {
            // Include the active stage before awaiting it so partial initialization
            // is also rolled back if its initialize() rejects.
            activeLifecycle = lifecycle;
            initialized.push(lifecycle);
            await lifecycle.initialize();
            activeLifecycle = null;
          }
          if (destroyed) throw new Error("ClientWorldRuntime was destroyed during initialization");
          activity.setMode(root.Shared.MODES.ACTIVE, "world-initialized");
          initializedSuccessfully = true;
          return true;
        } catch (error) {
          activeLifecycle = null;
          for (const lifecycle of initialized.splice(0).reverse()) {
            try { await lifecycle.destroy?.(); } catch (cleanupError) {
              console.error("[ClientWorldRuntime] Lifecycle rollback failed:", lifecycle.id, cleanupError);
            }
          }
          await runDisposers();
          throw error;
        }
      })();
      return initializationPromise;
    }

    function destroy() {
      if (destroyPromise) return destroyPromise;
      destroyed = true;
      try { activeLifecycle?.cancel?.(); } catch (error) {
        console.error("[ClientWorldRuntime] Active lifecycle cancellation failed:", activeLifecycle?.id, error);
      }
      destroyPromise = (async () => {
        if (initializationPromise) {
          try { await initializationPromise; } catch (_) { /* Initialization already rolled back. */ }
        }
        if (activity.getMode() !== root.Shared.MODES.SUSPENDED) {
          activity.setMode(root.Shared.MODES.SUSPENDED, "runtime-destroy");
        } else {
          driver?.stop();
        }
        await runDisposers();
        for (const lifecycle of initialized.splice(0).reverse()) {
          try { await lifecycle.destroy?.(); } catch (error) {
            console.error("[ClientWorldRuntime] Lifecycle destroy failed:", lifecycle.id, error);
          }
        }
        initializedSuccessfully = false;
        unsubscribe();
        driver?.destroy();
        activity.destroy();
        lifecycles.clear();
      })();
      return destroyPromise;
    }

    return Object.freeze({
      sessionId: options.sessionId,
      activity,
      registerLifecycle,
      registerDisposer,
      initialize,
      start(reason = "runtime-start") {
        if (destroyed) throw new Error("ClientWorldRuntime is destroyed");
        if (activity.getMode() === root.Shared.MODES.ACTIVE) driver?.start(reason);
        else activity.setMode(root.Shared.MODES.ACTIVE, reason);
      },
      resetClock() {
        if (destroyed) throw new Error("ClientWorldRuntime is destroyed");
        driver?.resetClock?.();
      },
      setMode: (mode, reason) => activity.setMode(mode, reason),
      getDiagnostics: () => ({
        sessionId: options.sessionId,
        mode: activity.getMode(),
        initialized: initializedSuccessfully,
        lifecycleIds: [...lifecycles.keys()],
        disposerIds: [...disposers.keys()],
        driverAttached: Boolean(driver)
      }),
      destroy
    });
  }

  root.ClientWorldRuntime = Object.freeze({ create });
})();
