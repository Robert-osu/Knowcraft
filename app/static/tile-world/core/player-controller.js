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
        const nextFacingAngle = Math.atan2(-facingX, facingY);
        const facingChanged = Math.abs(Math.atan2(
          Math.sin(nextFacingAngle - state.player.facingAngle),
          Math.cos(nextFacingAngle - state.player.facingAngle)
        )) > 0.001;
        state.player.facingAngle = nextFacingAngle;
        try { localStorage.setItem(directionStorageKey, String(state.player.facingAngle)); }
        catch (_) { /* Storage may be unavailable. */ }
        // A blocked direction may produce no positional movement and therefore
        // no world-frame redraw. Repaint immediately so facing responds on the
        // first key press even when rocks prevent the robot from moving.
        if (facingChanged) onResize();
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

        if (navigation) {
          const tileX = Math.floor(startX / tileSize);
          const tileY = Math.floor(startY / tileSize);
          const centerX = tileX * tileSize + tileSize / 2;
          const centerY = tileY * tileSize + tileSize / 2;
          const dirX = Math.sign(dx);
          const dirY = Math.sign(dy);
          const walkable = (x, y) => navigation.isTileWalkable(x, y);
          const blockedX = dirX !== 0 && !walkable(tileX + dirX, tileY);
          const blockedY = dirY !== 0 && !walkable(tileX, tileY + dirY);
          const blockedLeft = !walkable(tileX - 1, tileY);
          const blockedRight = !walkable(tileX + 1, tileY);
          const blockedAbove = !walkable(tileX, tileY - 1);
          const blockedBelow = !walkable(tileX, tileY + 1);
          const offsetToward = (position, center, side) =>
            side < 0 ? position < center - 0.75 : position > center + 0.75;

          // Preserve the original center-to-obstacle clearance. A blocked
          // neighboring tile constrains the normal component at the center
          // of the current free tile, while the tangent component remains free.
          const sideBlocksX = dirY !== 0 && (
            (blockedLeft && offsetToward(startX, centerX, -1)) ||
            (blockedRight && offsetToward(startX, centerX, 1)) ||
            (!walkable(tileX - 1, tileY + dirY) && offsetToward(startX, centerX, -1)) ||
            (!walkable(tileX + 1, tileY + dirY) && offsetToward(startX, centerX, 1))
          );
          const sideBlocksY = dirX !== 0 && (
            (blockedAbove && offsetToward(startY, centerY, -1)) ||
            (blockedBelow && offsetToward(startY, centerY, 1)) ||
            (!walkable(tileX + dirX, tileY - 1) && offsetToward(startY, centerY, -1)) ||
            (!walkable(tileX + dirX, tileY + 1) && offsetToward(startY, centerY, 1))
          );

          // Clamp only the component moving toward the obstacle. Do not
          // assign the coordinate to the tile center: that would teleport
          // the robot sideways and create the visible magnetic snap.
          if (blockedX || sideBlocksY) {
            if (dirX > 0) nextX = Math.min(nextX, centerX);
            else if (dirX < 0) nextX = Math.max(nextX, centerX);
          }
          if (blockedY || sideBlocksX) {
            if (dirY > 0) nextY = Math.min(nextY, centerY);
            else if (dirY < 0) nextY = Math.max(nextY, centerY);
          }
        }

        const sampleStep = Math.max(1, tileSize / 8);
        const sampleCount = Math.max(1, Math.ceil(Math.hypot(nextX - startX, nextY - startY) / sampleStep));
        let safeX = startX;
        let safeY = startY;
        let collided = false;

        for (let sample = 1; sample <= sampleCount; sample += 1) {
          const progress = sample / sampleCount;
          const candidateX = startX + (nextX - startX) * progress;
          const candidateY = startY + (nextY - startY) * progress;
          const currentTileX = Math.floor(safeX / tileSize);
          const currentTileY = Math.floor(safeY / tileSize);
          const candidateTileX = Math.floor(candidateX / tileSize);
          const candidateTileY = Math.floor(candidateY / tileSize);

          if (!navigation || (candidateTileX === currentTileX && candidateTileY === currentTileY) ||
              navigation.isTileWalkable(candidateTileX, candidateTileY)) {
            safeX = candidateX;
            safeY = candidateY;
            continue;
          }

          collided = true;
          const canX = candidateTileX === currentTileX ||
            navigation.isTileWalkable(candidateTileX, currentTileY);
          const canY = candidateTileY === currentTileY ||
            navigation.isTileWalkable(currentTileX, candidateTileY);

          // Project the remaining step onto a free axis. Keep the other
          // coordinate exactly where it is; never snap it to a tile center.
          const canAdvanceX = canX && Math.abs(candidateX - safeX) > 0.0001;
          const canAdvanceY = canY && Math.abs(candidateY - safeY) > 0.0001;
          if (canAdvanceX && (!canAdvanceY || Math.abs(dx) >= Math.abs(dy))) {
            safeX = candidateX;
          } else if (canAdvanceY) {
            safeY = candidateY;
          }
        }

        state.player.x = safeX;
        state.player.y = safeY;
        const actualDx = safeX - startX;
        const actualDy = safeY - startY;
        const actualDistance = Math.hypot(actualDx, actualDy);
        moved = actualDistance > 0.0001;

        if (moved) {
          // Collision sliding can turn a diagonal input into purely horizontal
          // or vertical travel. Drive facing and movement effects from the
          // displacement that was actually accepted by collision resolution.
          const actualDirectionX = actualDx / actualDistance;
          const actualDirectionY = actualDy / actualDistance;
          state.lastMoveDx = actualDirectionX;
          state.lastMoveDy = actualDirectionY;
          if (hasMovementInput) {
            state.player.facingAngle = Math.atan2(-actualDirectionX, actualDirectionY);
          }
          state.movementPhase += delta * 11;
          state.trailClock += delta;
          while (state.trailClock >= 0.055) {
            emitTrail(actualDirectionX, actualDirectionY);
            state.trailClock -= 0.055;
          }
        }

        if (collided) {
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
