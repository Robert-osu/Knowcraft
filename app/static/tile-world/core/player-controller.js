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
        let nextX = startX + dx * travel;
        let nextY = startY + dy * travel;
        const navigation = state.tileWorld?.navigation;

        // When the next tile in the movement direction is blocked, the
        // character may approach the current tile's center, but must never
        // pass it. Apply this before sweeping so no part of the frame can
        // carry the player beyond the center.
        if (navigation) {
          const currentTileX = Math.floor(startX / tileSize);
          const currentTileY = Math.floor(startY / tileSize);
          const centerX = currentTileX * tileSize + tileSize / 2;
          const centerY = currentTileY * tileSize + tileSize / 2;
          const directionX = Math.sign(dx);
          const directionY = Math.sign(dy);
          const blockedX = directionX !== 0 && !navigation.isTileWalkable(
            currentTileX + directionX, currentTileY
          );
          const blockedY = directionY !== 0 && !navigation.isTileWalkable(
            currentTileX, currentTileY + directionY
          );
          const blockedDiagonal = directionX !== 0 && directionY !== 0
            && !navigation.isTileWalkable(currentTileX + directionX, currentTileY + directionY);
          // A side obstacle constrains movement along the lane only when
          // the player is already offset toward that obstacle. Being in the
          // center of a free tile must not block vertical/horizontal travel
          // merely because a neighboring tile is occupied.
          const blockedLeft = !navigation.isTileWalkable(currentTileX - 1, currentTileY);
          const blockedRight = !navigation.isTileWalkable(currentTileX + 1, currentTileY);
          const blockedAbove = !navigation.isTileWalkable(currentTileX, currentTileY - 1);
          const blockedBelow = !navigation.isTileWalkable(currentTileX, currentTileY + 1);
          const isOffsetTowardSide = (position, center, side) =>
            side < 0 ? position < center - 0.75 : position > center + 0.75;
          const blockedSideX = directionY !== 0 && (
            (blockedLeft && isOffsetTowardSide(startX, centerX, -1)) ||
            (blockedRight && isOffsetTowardSide(startX, centerX, 1)) ||
            // Check the row we're about to enter as well. Otherwise the
            // player can cross the tile seam first and only be constrained
            // on the following frame, allowing movement along the obstacle's
            // edge for one tile transition.
            (!navigation.isTileWalkable(currentTileX - 1, currentTileY + directionY) &&
              isOffsetTowardSide(startX, centerX, -1)) ||
            (!navigation.isTileWalkable(currentTileX + 1, currentTileY + directionY) &&
              isOffsetTowardSide(startX, centerX, 1))
          );
          const blockedSideY = directionX !== 0 && (
            (blockedAbove && isOffsetTowardSide(startY, centerY, -1)) ||
            (blockedBelow && isOffsetTowardSide(startY, centerY, 1)) ||
            (!navigation.isTileWalkable(currentTileX + directionX, currentTileY - 1) &&
              isOffsetTowardSide(startY, centerY, -1)) ||
            (!navigation.isTileWalkable(currentTileX + directionX, currentTileY + 1) &&
              isOffsetTowardSide(startY, centerY, 1))
          );

          if (blockedX || blockedDiagonal) {
            if (directionX > 0) nextX = Math.min(nextX, centerX);
            else if (directionX < 0) nextX = Math.max(nextX, centerX);
          }
          if (blockedY || blockedDiagonal || blockedSideX) {
            if (directionY > 0) nextY = Math.min(nextY, centerY);
            else if (directionY < 0) nextY = Math.max(nextY, centerY);
          }
          if (blockedSideY) {
            if (directionX > 0) nextX = Math.min(nextX, centerX);
            else if (directionX < 0) nextX = Math.max(nextX, centerX);
          }
        }

        const effectiveTravel = Math.hypot(nextX - startX, nextY - startY);
        const sampleStep = Math.max(1, tileSize / 8);
        const sampleCount = Math.max(1, Math.ceil(effectiveTravel / sampleStep));
        let safeX = startX;
        let safeY = startY;
        let blocked = false;

        // Sweep the whole movement segment. Checking only the final tile can
        // miss a blocked side tile during diagonal movement or a long frame.
        for (let sample = 1; sample <= sampleCount; sample += 1) {
          const progress = sample / sampleCount;
          const sampleX = startX + (nextX - startX) * progress;
          const sampleY = startY + (nextY - startY) * progress;
          const tileX = Math.floor(sampleX / tileSize);
          const tileY = Math.floor(sampleY / tileSize);
          const previousTileX = Math.floor(safeX / tileSize);
          const previousTileY = Math.floor(safeY / tileSize);
          const entersAnotherTile = tileX !== previousTileX || tileY !== previousTileY;
          if (entersAnotherTile && navigation && !navigation.isTileWalkable(tileX, tileY)) {
            blocked = true;
            break;
          }
          safeX = sampleX;
          safeY = sampleY;
        }

        if (blocked) {
          const safeTileX = Math.floor(safeX / tileSize);
          const safeTileY = Math.floor(safeY / tileSize);
          state.player.x = safeTileX * tileSize + tileSize / 2;
          state.player.y = safeTileY * tileSize + tileSize / 2;
          state.collisionBlockedDirection = { x: dx, y: dy };
          state.settling = false;
        } else {
          state.player.x = nextX;
          state.player.y = nextY;
          const reachedDirectionalCenter = effectiveTravel < travel - 0.001;
          if (reachedDirectionalCenter) {
            state.collisionBlockedDirection = { x: dx, y: dy };
            state.settling = false;
          }
          if (hasMovementInput) state.player.facingAngle = Math.atan2(-dx, dy);
          state.movementPhase += delta * 11;
          state.trailClock += delta;
          while (state.trailClock >= 0.055) {
            emitTrail(dx, dy);
            state.trailClock -= 0.055;
          }
          if (state.settling && travel >= settleDistance) {
            state.player.x = state.settleTargetX;
            state.player.y = state.settleTargetY;
            state.settling = false;
          }
          moved = true;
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
