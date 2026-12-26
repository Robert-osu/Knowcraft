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
    const startMovementLoop = typeof config.startMovementLoop === "function" ? config.startMovementLoop : () => {};
    const resize = typeof config.resize === "function" ? config.resize : () => {};
    if (!state) throw new TypeError("Mining state is required");
    const stopWaiters = new Set();
    const strikeDurationMs = Math.max(0, Number(config.strikeDurationMs) || 720);
    let lastStrikeAt = -Infinity;
    let pendingStopAt = 0;

    function strike(now) {
      lastStrikeAt = now;
      startMining();
    }

    function resolveStopWaiters() {
      for (const resolve of stopWaiters) resolve();
      stopWaiters.clear();
    }

    function stopImmediately() {
      pendingStopAt = 0;
      lastStrikeAt = -Infinity;
      state.mode = "off";
      state.transitionEndsAt = 0;
      state.transitionDuration = transitionDuration;
      state.nextMiningAt = 0;
      resolveStopWaiters();
      resize();
    }

    function requestStop() {
      const now = Date.now();
      const end = lastStrikeAt + strikeDurationMs;
      if (end > now) {
        pendingStopAt = end;
        state.nextMiningAt = Number.POSITIVE_INFINITY;
        startMovementLoop();
      } else {
        setMode("disabling");
      }
    }

    function stopAndWait() {
      if (state.mode === "off") return Promise.resolve();
      if (state.mode === "disabling") {
        return new Promise(resolve => stopWaiters.add(resolve));
      }

      if (state.mode === "active") {
        if (!pendingStopAt) requestStop();
        return new Promise(resolve => stopWaiters.add(resolve));
      }
      const now = Date.now();
      let duration = transitionDuration;
      if (state.mode === "preparing") {
        const elapsed = Math.max(0, Math.min(
          transitionDuration,
          (now - (state.transitionEndsAt - transitionDuration * 1000)) / 1000
        ));
        duration = elapsed;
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
      if (nextMode !== "off") freezeMovement();
      state.mode = nextMode;
      const now = Date.now();
      if (nextMode === "preparing" || nextMode === "disabling") {
        state.transitionDuration = transitionDuration;
        state.transitionEndsAt = now + transitionDuration * 1000;
      } else if (nextMode === "active") {
        state.transitionEndsAt = 0;
        strike(now);
        state.nextMiningAt = now + interval * 1000;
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
        const preparedSeconds = Math.max(0, Math.min(
          transitionDuration,
          (Date.now() - (state.transitionEndsAt - transitionDuration * 1000)) / 1000
        ));
        if (preparedSeconds === 0) {
          stopImmediately();
        } else {
          freezeMovement();
          state.mode = "disabling";
          state.transitionDuration = preparedSeconds;
          state.transitionEndsAt = Date.now() + preparedSeconds * 1000;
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
      if (state.mode === "active" && pendingStopAt) {
        if (timestamp >= pendingStopAt) {
          pendingStopAt = 0;
          setMode("disabling");
        }
        return;
      }
      if ((state.mode === "preparing" || state.mode === "disabling") &&
          timestamp >= state.transitionEndsAt) {
        if (state.mode === "preparing") {
          state.mode = "active";
          state.transitionEndsAt = 0;
          strike(timestamp);
          state.nextMiningAt = timestamp + interval * 1000;
        } else {
          stopImmediately();
        }
      } else if (state.mode === "active" && timestamp >= state.nextMiningAt) {
        strike(timestamp);
        state.nextMiningAt = timestamp + interval * 1000;
      }
    }
    return Object.freeze({ setMode, toggleMode, stopImmediately, stopAndWait, update });
  }
  return Object.freeze({ create });
});
