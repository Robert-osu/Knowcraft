(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const state = options.state;
    const isScanHeld = typeof options.isScanHeld === "function"
      ? options.isScanHeld : () => false;
    if (!state) throw new TypeError("World movement intent requires mutable world state");

    function resolve() {
      let dx = 0;
      let dy = 0;
      if (state.pressedKeys.has("a")) dx -= 1;
      if (state.pressedKeys.has("d")) dx += 1;
      if (state.pressedKeys.has("w")) dy -= 1;
      if (state.pressedKeys.has("s")) dy += 1;

      let settleDistance = 0;
      const collisionReturning = Boolean(state.collisionReturn);
      const hasMovementInput = Boolean(dx || dy);
      if (collisionReturning) {
        dx = state.collisionReturn.x - state.player.x;
        dy = state.collisionReturn.y - state.player.y;
        settleDistance = Math.hypot(dx, dy);
      } else if (dx || dy) {
        const inputLength = Math.hypot(dx, dy);
        const inputX = dx / inputLength;
        const inputY = dy / inputLength;
        if (state.collisionBlockedDirection &&
            inputX * state.collisionBlockedDirection.x + inputY * state.collisionBlockedDirection.y > 0.98) {
          dx = 0;
          dy = 0;
        } else {
          state.collisionBlockedDirection = null;
        }
      } else {
        state.collisionBlockedDirection = null;
      }

      if (!collisionReturning && (dx || dy)) {
        state.settling = false;
        const inputLength = Math.hypot(dx, dy);
        state.lastMoveDx = dx / inputLength;
        state.lastMoveDy = dy / inputLength;
      } else if (!collisionReturning && !isScanHeld() && state.settling) {
        // Keep the snap target fixed: move forward into the next tile,
        // while correcting only the sideways offset toward its center.
        dx = state.settleTargetX - state.player.x;
        dy = state.settleTargetY - state.player.y;
        settleDistance = Math.hypot(dx, dy);
        if (settleDistance <= 0.75) {
          state.player.x = state.settleTargetX;
          state.player.y = state.settleTargetY;
          state.settling = false;
          dx = 0;
          dy = 0;
        }
      }

      return { dx, dy, collisionReturning, hasMovementInput, settleDistance };
    }

    return Object.freeze({ resolve });
  }

  namespace.WorldMovementIntent = Object.freeze({ create });
})();
