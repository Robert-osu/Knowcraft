"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.CurrentIslandWorldAdapter = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  const CAPABILITIES = Object.freeze(["movement.basic", "rotation.basic"]);

  function create(options = {}) {
    const worldId = options.id || "current-island";
    const label = options.label || "Текущий остров";
    let connected = false;
    const subscriptions = new Set();

    function robot() {
      return typeof window !== "undefined" ? window.DevRoadmapRobot || null : null;
    }

    function getInfo() {
      return {
        id: worldId,
        type: "current-island",
        name: label,
        connected,
        capabilities: [...CAPABILITIES]
      };
    }

    function subscribe(listener) {
      if (typeof window === "undefined" || typeof listener !== "function") return () => {};
      const handler = event => listener({ ...(event.detail || {}), worldId });
      window.addEventListener("devroadmap:program-loop-state", handler);
      let active = true;
      const unsubscribe = () => {
        if (!active) return;
        active = false;
        window.removeEventListener("devroadmap:program-loop-state", handler);
        subscriptions.delete(unsubscribe);
      };
      subscriptions.add(unsubscribe);
      return unsubscribe;
    }

    return Object.freeze({
      id: worldId,
      exclusive: true,
      getInfo,
      getCapabilities: () => [...CAPABILITIES],
      async connect() {
        if (!robot()) throw new Error("Робот острова ещё не загружен");
        connected = true;
        return getInfo();
      },
      async disconnect() {
        const instance = robot();
        try {
          if (connected && instance?.stopProgramLoop) instance.stopProgramLoop();
        } finally {
          connected = false;
          [...subscriptions].forEach(unsubscribe => unsubscribe());
        }
      },
      async run(plan) {
        if (!connected) throw new Error("World is not connected: " + worldId);
        const instance = robot();
        if (!instance?.runProgram) throw new Error("Остров не поддерживает одиночный запуск программы");
        const accepted = Boolean(instance.runProgram(plan.commands));
        return { worldId, accepted, mode: "once" };
      },
      async startLoop(plan) {
        if (!connected) throw new Error("World is not connected: " + worldId);
        const instance = robot();
        if (!instance?.startProgramLoop) throw new Error("Остров не поддерживает циклический запуск программы");
        const accepted = Boolean(instance.startProgramLoop(plan.commands));
        return { worldId, accepted, mode: "loop" };
      },
      async stop() {
        if (!connected) return { worldId, stopped: false };
        const instance = robot();
        if (!instance?.stopProgramLoop) return { worldId, stopped: false };
        const stopped = Boolean(instance.stopProgramLoop());
        return { worldId, stopped };
      },
      subscribe
    });
  }

  return Object.freeze({ create, CAPABILITIES });
});
