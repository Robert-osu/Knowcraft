((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.WorldMiningController = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  function create(options) {
    const config = options || {};
    const state = config.state;
    const transitionDuration = Number(config.transitionDuration) || 3;
    const interval = Number(config.interval) || 3;
    const freezeMovement = typeof config.freezeMovement === "function" ? config.freezeMovement : () => {};
    const startMining = typeof config.startMining === "function" ? config.startMining : () => {};
    const canStrike = typeof config.canStrike === "function" ? config.canStrike : () => true;
    const onTargetUnavailable = typeof config.onTargetUnavailable === "function" ? config.onTargetUnavailable : () => {};
    const startMovementLoop = typeof config.startMovementLoop === "function" ? config.startMovementLoop : () => {};
    const resize = typeof config.resize === "function" ? config.resize : () => {};
    if (!state) throw new TypeError("Mining state is required");
    const stopWaiters = new Set();
    let finishCurrentStrike = null;
    let stopRequestedAfterStrike = false;
    // Survives cancellation: a new command must not bypass tool cooldown.
    let cooldownUntil = 0;

    function strike(now) {
      // Check the target immediately before every scheduled hit. A resource may
      // have been depleted by the player or another bot since the previous hit.
      if (!canStrike()) {
        setMode("disabling");
        onTargetUnavailable();
        return;
      }

      let completed = false;
      const finish = () => {
        if (completed || finishCurrentStrike !== finish) return;
        completed = true;
        finishCurrentStrike = null;
        if (stopRequestedAfterStrike && state.mode === "active") {
          stopRequestedAfterStrike = false;
          setMode("disabling");
        }
      };
      finishCurrentStrike = finish;
      startMining(finish);
    }

    function resolveStopWaiters() {
      for (const resolve of stopWaiters) resolve();
      stopWaiters.clear();
    }

    function stopImmediately() {
      if (state.mode === "active") {
        cooldownUntil = Math.max(cooldownUntil, Date.now() + transitionDuration * 1000);
      }
      stopRequestedAfterStrike = false;
      finishCurrentStrike = null;
      state.mode = "off";
      state.transitionEndsAt = 0;
      state.transitionDuration = transitionDuration;
      state.nextMiningAt = 0;
      resolveStopWaiters();
      resize();
    }

    function requestStop() {
      if (finishCurrentStrike) {
        stopRequestedAfterStrike = true;
        state.nextMiningAt = Number.POSITIVE_INFINITY;
        startMovementLoop();
      } else {
        setMode("disabling");
      }
    }

    // Preparation always lasts transitionDuration; cooldown runs independently.
    function getPreparedSeconds(now) {
      const preparationStart = state.transitionEndsAt - state.transitionDuration * 1000;
      return Math.max(0, Math.min(transitionDuration, (now - preparationStart) / 1000));
    }

    function stopAndWait() {
      if (state.mode === "off") return Promise.resolve();
      if (state.mode === "disabling") {
        return new Promise(resolve => stopWaiters.add(resolve));
      }

      if (state.mode === "active") {
        if (!stopRequestedAfterStrike) requestStop();
        return new Promise(resolve => stopWaiters.add(resolve));
      }
      const now = Date.now();
      let duration = transitionDuration;
      if (state.mode === "preparing") {
        duration = getPreparedSeconds(now);
      }

      if (duration <= 0) {
        stopImmediately();
        return Promise.resolve();
      }

      freezeMovement();
      state.mode = "disabling";
      state.transitionDuration = duration;
      state.transitionEndsAt = now + duration * 1000;
      state.nextMiningAt = Number.POSITIVE_INFINITY;
      const stopped = new Promise(resolve => stopWaiters.add(resolve));
      startMovementLoop();
      resize();
      return stopped;
    }

    function setMode(nextMode) {
      if (nextMode === "preparing" && state.mode !== "off") return;
      if (nextMode !== "off") freezeMovement();
      if (nextMode !== "active") stopRequestedAfterStrike = false;
      state.mode = nextMode;
      const now = Date.now();
      if (nextMode === "preparing") {
        state.transitionDuration = transitionDuration;
        state.transitionEndsAt = now + transitionDuration * 1000;
      } else if (nextMode === "disabling") {
        cooldownUntil = Math.max(cooldownUntil, now + transitionDuration * 1000);
        state.transitionDuration = transitionDuration;
        state.transitionEndsAt = now + transitionDuration * 1000;
      } else if (nextMode === "active") {
        state.transitionEndsAt = 0;
        if (now >= cooldownUntil) {
          strike(now);
          state.nextMiningAt = now + interval * 1000;
        } else {
          state.nextMiningAt = cooldownUntil;
        }
      } else {
        state.transitionEndsAt = 0;
        state.nextMiningAt = 0;
      }
      startMovementLoop();
      resize();
    }

    function toggleMode() {
      if (state.mode === "off") {
        setMode("preparing");
      } else if (state.mode === "preparing") {
        const elapsedPreparation = getPreparedSeconds(Date.now());
        if (elapsedPreparation === 0) {
          stopImmediately();
        } else {
          freezeMovement();
          state.mode = "disabling";
          state.transitionDuration = elapsedPreparation;
          state.transitionEndsAt = Date.now() + elapsedPreparation * 1000;
          state.nextMiningAt = Number.POSITIVE_INFINITY;
          startMovementLoop();
          resize();
        }
      } else if (state.mode === "active") {
        requestStop();
      } else if (state.mode === "disabling") {
        // Once shutdown has begun, a toggle cannot restart mining mid-transition.
        return;
      } else {
        setMode("preparing");
      }
    }

    function update(now) {
      const timestamp = Number.isFinite(now) ? now : Date.now();
      if ((state.mode === "preparing" || state.mode === "disabling") &&
          timestamp >= state.transitionEndsAt) {
        if (state.mode === "preparing") {
          state.mode = "active";
          state.transitionEndsAt = 0;
          if (timestamp >= cooldownUntil) {
            strike(timestamp);
            state.nextMiningAt = timestamp + interval * 1000;
          } else {
            state.nextMiningAt = cooldownUntil;
          }
        } else {
          stopImmediately();
        }
      } else if (state.mode === "active" && !stopRequestedAfterStrike &&
          timestamp >= state.nextMiningAt) {
        strike(timestamp);
        state.nextMiningAt = timestamp + interval * 1000;
      }
    }
    return Object.freeze({ setMode, toggleMode, stopImmediately, stopAndWait, update });
  }
  return Object.freeze({ create });
});