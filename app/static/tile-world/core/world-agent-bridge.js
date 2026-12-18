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

    runtime.registerAction("stop", () => {
      stopWorldActions();
      return { stopped: true };
    });

    function getState() {
      const player = getPlayer();
      const tileWorld = getTileWorld();
      if (!player || !tileWorld) return { ready: false };

      const tileSize = Number(tileWorld.map?.tileWidth) || 32;
      const tileX = Math.floor(player.x / tileSize);
      const tileY = Math.floor(player.y / tileSize);
      return {
        ready: true,
        controlRevision,
        player: {
          x: Math.round(player.x * 100) / 100,
          y: Math.round(player.y * 100) / 100,
          tileX,
          tileY,
          facingAngle: player.facingAngle
        },
        world: {
          tileSize,
          canNavigate: Boolean(tileWorld.navigation?.isTileWalkable)
        },
        activity: {
          mining: getMiningMode(),
          scanning: Boolean(isScanning())
        }
      };
    }

    function submitTask(action, args) {
      return runtime.submit(action, args);
    }

    function cancel() {
      controlRevision += 1;
      runtime.cancel();
      stopWorldActions();
      return controlRevision;
    }

    function interruptForPlayerInput(detail = {}) {
      const revision = cancel();
      window.dispatchEvent(new CustomEvent("knowcraft:agent-interrupted", {
        detail: { reason: "player_input", input: detail, controlRevision: revision }
      }));
      return revision;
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