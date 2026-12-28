(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const state = options.state;
    const playerController = options.playerController;
    const miningController = options.miningController;
    const scanController = options.scanController;
    const gameEvents = options.gameEvents || namespace.GameEvents;
    const startMovementLoop = typeof options.startMovementLoop === "function"
      ? options.startMovementLoop : () => {};
    const resize = typeof options.resize === "function" ? options.resize : () => {};

    if (!state || !playerController || !miningController || !scanController) {
      throw new TypeError("World player action coordinator requires world state and action controllers");
    }

    let pendingCenteredAction = null;
    let scanRequested = false;

    function cancelPendingActions() {
      pendingCenteredAction = null;
      scanRequested = false;
    }

    // Domain input events are dispatched synchronously by GameEvents. This
    // keeps pending centered actions from running after the player's intent.
    const unsubscribePlayerInput = gameEvents?.on?.("player.input.received", cancelPendingActions)
      || (() => {});

    function runAfterCentering(action) {
      if (typeof action !== "function") return;
      state.pressedKeys.clear();
      state.collisionReturn = null;
      state.collisionBlockedDirection = null;
      state.settling = false;
      const needsAlignment = playerController.prepareActionAlignment();
      if (!needsAlignment) {
        pendingCenteredAction = null;
        action();
        resize();
        return;
      }
      pendingCenteredAction = action;
      startMovementLoop();
    }

    function requestMiningToggle() {
      if (state.miningMode !== "off") {
        miningController.toggleMode();
        return;
      }
      runAfterCentering(() => {
        if (state.miningMode === "off") miningController.toggleMode();
      });
    }

    function requestScanStart() {
      scanRequested = true;
      runAfterCentering(() => {
        if (scanRequested && state.miningMode === "off") scanController.start();
      });
    }

    function requestScanEnd() {
      scanRequested = false;
      scanController.stop();
    }

    function runPendingAfterMovement() {
      if (!pendingCenteredAction || state.settling || state.collisionReturn) return false;
      const action = pendingCenteredAction;
      pendingCenteredAction = null;
      action();
      return true;
    }

    return Object.freeze({
      runAfterCentering,
      requestMiningToggle,
      requestScanStart,
      requestScanEnd,
      runPendingAfterMovement,
      cancelPendingActions,
      destroy: unsubscribePlayerInput
    });
  }

  namespace.WorldPlayerActionCoordinator = Object.freeze({ create });
})();
