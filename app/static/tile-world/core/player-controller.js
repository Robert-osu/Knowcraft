(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const state = options.state;
    const tileSize = Number(options.tileSize) || 32;
    const getMoveSpeed = typeof options.getMoveSpeed === "function"
      ? options.getMoveSpeed : () => options.moveSpeed ?? 150;
    const directionStorageKey = options.directionStorageKey || "";
    const onMovementLoop = typeof options.onMovementLoop === "function" ? options.onMovementLoop : () => {};
    const onResize = typeof options.onResize === "function" ? options.onResize : () => {};
    const emitTrail = typeof options.emitTrail === "function" ? options.emitTrail : () => {};
    if (!state) throw new TypeError("Player controller requires a mutable state object");

    function movementKey(event) {
      const codeMap = { KeyW: "w", KeyA: "a", KeyS: "s", KeyD: "d" };
      if (codeMap[event.code]) return codeMap[event.code];
      const key = String(event.key || "").toLowerCase();
      return ["w", "a", "s", "d"].includes(key) ? key : "";
    }

    function prepareTileSnap() {
      const centerFor = (position, direction) => {
        const tilePosition = (position - tileSize / 2) / tileSize;
        if (direction > 0.001) return (Math.floor(tilePosition) + 1) * tileSize + tileSize / 2;
        if (direction < -0.001) return (Math.ceil(tilePosition) - 1) * tileSize + tileSize / 2;
        return Math.round(tilePosition) * tileSize + tileSize / 2;
      };
      state.settleTargetX = centerFor(state.player.x, state.lastMoveDx);
      state.settleTargetY = centerFor(state.player.y, state.lastMoveDy);
      if (state.tileWorld?.navigation && !state.tileWorld.navigation.isTileWalkable(
        Math.floor(state.settleTargetX / tileSize), Math.floor(state.settleTargetY / tileSize)
      )) {
        state.settleTargetX = Math.floor(state.player.x / tileSize) * tileSize + tileSize / 2;
        state.settleTargetY = Math.floor(state.player.y / tileSize) * tileSize + tileSize / 2;
      }
      state.settling = Math.hypot(state.settleTargetX - state.player.x, state.settleTargetY - state.player.y) > 0.75;
      if (!state.settling) {
        state.player.x = state.settleTargetX;
        state.player.y = state.settleTargetY;
      }
    }

    function prepareActionAlignment() {
      const centerX = Math.floor(state.player.x / tileSize) * tileSize + tileSize / 2;
      const centerY = Math.floor(state.player.y / tileSize) * tileSize + tileSize / 2;
      const navigation = state.tileWorld?.navigation;
      if (navigation && !navigation.isTileWalkable(
        Math.floor(centerX / tileSize), Math.floor(centerY / tileSize)
      )) return false;

      // Action alignment is always within the current tile. It never changes
      // facing: the robot may look north, south, east or west while centering.
      state.settleTargetX = centerX;
      state.settleTargetY = centerY;
      state.settling = Math.hypot(centerX - state.player.x, centerY - state.player.y) > 0.75;
      if (!state.settling) {
        state.player.x = centerX;
        state.player.y = centerY;
      }
      return state.settling;
    }

    function handleKeyDown(event) {
      const key = movementKey(event);
      if (!key) return false;
      state.pressedKeys.add(key);
      let facingX = 0;
      let facingY = 0;
      if (state.pressedKeys.has("a")) facingX -= 1;
      if (state.pressedKeys.has("d")) facingX += 1;
      if (state.pressedKeys.has("w")) facingY -= 1;
      if (state.pressedKeys.has("s")) facingY += 1;
      if (facingX || facingY) {
        const facingLength = Math.hypot(facingX, facingY);
        state.lastMoveDx = facingX / facingLength;
        state.lastMoveDy = facingY / facingLength;
        state.player.facingAngle = Math.atan2(-facingX, facingY);
        try { localStorage.setItem(directionStorageKey, String(state.player.facingAngle)); }
        catch (_) { /* Storage may be unavailable. */ }
      }
      onMovementLoop();
      return true;
    }

    function handleKeyUp(event) {
      const key = movementKey(event);
      if (!key) return false;
      state.pressedKeys.delete(key);
      if (!state.pressedKeys.size) {
        // Releasing movement after an obstacle block must still complete the
        // normal center-of-tile correction. The block only prevents further
        // movement into the obstacle; it must not cancel the return to center.
        state.collisionBlockedDirection = null;
        prepareTileSnap();
        onMovementLoop();
      }
      return true;
    }

    function advance({ dx, dy, delta, collisionReturning, hasMovementInput, settleDistance }) {
      let moved = false;
      if (dx || dy) {
        const length = Math.hypot(dx, dy);
        dx /= length;
        dy /= length;
        const configuredSpeed = Number(getMoveSpeed());
        const moveSpeed = Number.isFinite(configuredSpeed) && configuredSpeed > 0 ? configuredSpeed : 150;
        const travel = state.settling
          ? Math.min(moveSpeed * delta, settleDistance)
          : moveSpeed * delta;
        const startX = state.player.x;
        const startY = state.player.y;
        const targetX = startX + dx * travel;
        const targetY = startY + dy * travel;
        const navigation = state.tileWorld?.navigation;
        const isPositionWalkable = (x, y, fromX, fromY) => {
          if (!navigation) return true;
          const tileX = Math.floor(x / tileSize);
          const tileY = Math.floor(y / tileSize);
          const fromTileX = Math.floor(fromX / tileSize);
          const fromTileY = Math.floor(fromY / tileSize);
          if (tileX === fromTileX && tileY === fromTileY) return true;
          return navigation.isTileWalkable(tileX, tileY);
        };

        // Sweep the movement in short increments. If the direct diagonal
        // step hits an obstacle, try each component independently. This
        // projects motion onto the free tangent instead of snapping the
        // robot to a tile center or cancelling the whole direction.
        const sampleStep = Math.max(1, tileSize / 8);
        const sampleCount = Math.max(1, Math.ceil(travel / sampleStep));
        let safeX = startX;
        let safeY = startY;
        let blocked = false;
        for (let sample = 1; sample <= sampleCount; sample += 1) {
          const progress = sample / sampleCount;
          const candidateX = startX + (targetX - startX) * progress;
          const candidateY = startY + (targetY - startY) * progress;
          if (isPositionWalkable(candidateX, candidateY, safeX, safeY)) {
            safeX = candidateX;
            safeY = candidateY;
            continue;
          }

          blocked = true;
          const canMoveX = Math.abs(candidateX - safeX) > 0.0001 &&
            isPositionWalkable(candidateX, safeY, safeX, safeY);
          const canMoveY = Math.abs(candidateY - safeY) > 0.0001 &&
            isPositionWalkable(safeX, candidateY, safeX, safeY);

          if (canMoveX && canMoveY) {
            // At a blocked corner, preserve the larger component first.
            if (Math.abs(dx) >= Math.abs(dy)) safeX = candidateX;
            else safeY = candidateY;
          } else if (canMoveX) {
            safeX = candidateX;
          } else if (canMoveY) {
            safeY = candidateY;
          }
          // If neither component is free, remain at the last safe point.
        }

        state.player.x = safeX;
        state.player.y = safeY;
        const movedX = safeX - startX;
        const movedY = safeY - startY;
        moved = Math.hypot(movedX, movedY) > 0.0001;

        if (moved) {
          if (hasMovementInput) state.player.facingAngle = Math.atan2(-dx, dy);
          state.movementPhase += delta * 11;
          state.trailClock += delta;
          while (state.trailClock >= 0.055) {
            emitTrail(dx, dy);
            state.trailClock -= 0.055;
          }
        }

        // A collision constrains only the blocked component. Keep the
        // original input active so the free component continues to slide.
        if (blocked) {
          state.collisionBlockedDirection = null;
          state.settling = false;
        } else if (state.settling && travel >= settleDistance) {
          state.player.x = state.settleTargetX;
          state.player.y = state.settleTargetY;
          state.settling = false;
        }
        try { localStorage.setItem(directionStorageKey, String(state.player.facingAngle)); }
        catch (_) { /* Storage may be unavailable. */ }
      }
      return { moved, dx, dy };
    }

    return { movementKey, prepareTileSnap, prepareActionAlignment, handleKeyDown, handleKeyUp, advance };
  }

  namespace.PlayerController = Object.freeze({ create });
})();
