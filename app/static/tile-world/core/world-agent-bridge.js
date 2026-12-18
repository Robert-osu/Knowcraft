(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const runtimeApi = namespace.AgentRuntime;
    if (!runtimeApi) throw new Error("Agent runtime must load before the world agent bridge");

    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const getTileWorld = typeof options.getTileWorld === "function" ? options.getTileWorld : () => null;
    const getMiningMode = typeof options.getMiningMode === "function" ? options.getMiningMode : () => "off";
    const isScanning = typeof options.isScanning === "function" ? options.isScanning : () => false;
    const stopWorldActions = typeof options.stopWorldActions === "function" ? options.stopWorldActions : () => {};

    let controlRevision = 0;

    const runtime = runtimeApi.create({
      maxQueueSize: 8,
      onStatusChange: status => {
        window.dispatchEvent(new CustomEvent("knowcraft:agent-status", { detail: status }));
      }
    });

    runtime.registerAction("stop", async () => {
      await stopWorldActions();
      return { stopped: true };
    });

    const executeMoveTo = typeof options.executeMoveTo === "function" ? options.executeMoveTo : null;
    if (executeMoveTo) {
      runtime.registerAction("move_to", (args, context) => {
        if (args.__controlRevision !== controlRevision) {
          const error = new Error("Agent movement request is stale");
          error.name = "AbortError";
          throw error;
        }
        const cleanArgs = { ...args };
        delete cleanArgs.__controlRevision;
        return executeMoveTo(cleanArgs, { ...context, controlRevision: args.__controlRevision });
      });
    }

    const executeMine = typeof options.executeMine === "function" ? options.executeMine : null;
    if (executeMine) {
      runtime.registerAction("mine", (args, context) => {
        if (args.__controlRevision !== controlRevision) {
          const error = new Error("Agent mining request is stale");
          error.name = "AbortError";
          throw error;
        }
        const cleanArgs = { ...args };
        delete cleanArgs.__controlRevision;
        return executeMine(cleanArgs, { ...context, controlRevision: args.__controlRevision });
      });
    }

    const playerContextApi = namespace.AgentPlayerContext;
    if (!playerContextApi) throw new Error("Agent player context must load before the world agent bridge");
    const playerContext = playerContextApi.create({
      getPlayer,
      getTileWorld,
      getMiningMode,
      isScanning,
      getAttributes: options.getAttributes,
      getTileId: options.getTileId,
      mapRadius: options.mapRadius
    });

    function getState() {
      return {
        ...playerContext.getSnapshot(),
        controlRevision
      };
    }

    function submitTask(action, args) {
      return runtime.submit(action, { ...args, __controlRevision: controlRevision });
    }

    function cancel() {
      controlRevision += 1;
      runtime.cancel();
      const revision = controlRevision;
      let shutdown;
      try {
        shutdown = stopWorldActions();
      } catch (error) {
        return Promise.reject(error);
      }
      return Promise.all([
        runtime.waitForIdle(),
        Promise.resolve(shutdown)
      ]).then(() => revision);
    }

    function interruptForPlayerInput(detail = {}) {
      const shutdown = cancel();
      window.dispatchEvent(new CustomEvent("knowcraft:agent-interrupted", {
        detail: { reason: "player_input", input: detail, controlRevision }
      }));
      return shutdown;
    }

    return Object.freeze({
      getState,
      submitTask,
      cancel,
      interruptForPlayerInput,
      getControlRevision: () => controlRevision,
      getStatus: runtime.getStatus,
      getActions: runtime.getActions,
      destroy: runtime.destroy
    });
  }

  namespace.WorldAgentBridge = Object.freeze({ create });
})();