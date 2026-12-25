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

    function isPositionWalkable(x, y) {
      const navigation = state.tileWorld?.navigation;
      if (!navigation) return true;
      if (typeof navigation.isPositionWalkable === "function") {
        return navigation.isPositionWalkable(x, y);
      }
      return navigation.isTileWalkable(
        Math.floor(x / tileSize), Math.floor(y / tileSize)
      );
    }

    // Move along one axis only. If the requested endpoint is blocked,
    // binary-search the last free point so the robot stops at the physical
    // obstacle boundary without tunnelling through it.
    function moveAxis(position, amount, fixed, axis) {
      if (Math.abs(amount) < 0.0001) return position;
      const isClear = value => axis === "x"
        ? isPositionWalkable(value, fixed)
        : isPositionWalkable(fixed, value);
      if (!isClear(position)) return position;
      const target = position + amount;
      if (isClear(target)) return target;

      let free = 0;
      let blocked = 1;
      for (let iteration = 0; iteration < 8; iteration += 1) {
        const middle = (free + blocked) / 2;
        if (isClear(position + amount * middle)) free = middle;
        else blocked = middle;
      }
      return position + amount * free;
    }

    function movementKey(event) {
      const codeMap = { KeyW: "w", KeyA: "a", KeyS: "s", KeyD: "d" };
      if (codeMap[event.code]) return codeMap[event.code];
      const key = String(event.key || "").toLowerCase();
      return ["w", "a", "s", "d"].includes(key) ? key : "";
    }

    function prepareActionAlignment() {
      const centerX = Math.floor(state.player.x / tileSize) * tileSize + tileSize / 2;
      const centerY = Math.floor(state.player.y / tileSize) * tileSize + tileSize / 2;
      const navigation = state.tileWorld?.navigation;
      if (navigation && !isPositionWalkable(centerX, centerY)) return false;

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

    function prepareReleaseAlignment() {
      const centerFor = (position, direction) => {
        const tilePosition = (position - tileSize / 2) / tileSize;
        if (direction > 0.001) return (Math.floor(tilePosition) + 1) * tileSize + tileSize / 2;
        if (direction < -0.001) return (Math.ceil(tilePosition) - 1) * tileSize + tileSize / 2;
        return Math.round(tilePosition) * tileSize + tileSize / 2;
      };

      let targetX = centerFor(state.player.x, state.lastMoveDx);
      let targetY = centerFor(state.player.y, state.lastMoveDy);
      const targetTileX = Math.floor(targetX / tileSize);
      const targetTileY = Math.floor(targetY / tileSize);
      const navigation = state.tileWorld?.navigation;
      if (navigation && !navigation.isTileWalkable(targetTileX, targetTileY)) {
        targetX = Math.floor(state.player.x / tileSize) * tileSize + tileSize / 2;
        targetY = Math.floor(state.player.y / tileSize) * tileSize + tileSize / 2;
      }

      state.settleTargetX = targetX;
      state.settleTargetY = targetY;
      state.settling = Math.hypot(targetX - state.player.x, targetY - state.player.y) > 0.75;
      if (!state.settling) {
        state.player.x = targetX;
        state.player.y = targetY;
      }
    }

    function handleKeyUp(event) {
      const key = movementKey(event);
      if (!key) return false;
      state.pressedKeys.delete(key);
      if (!state.pressedKeys.size) {
        state.collisionBlockedDirection = null;
        // A tap is a complete movement command: finish at the center of the
        // next tile in the last input direction, even if keyup arrives before
        // the first animation frame. No obstacle geometry is expanded here.
        prepareReleaseAlignment();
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
        const requestedX = dx * travel;
        const requestedY = dy * travel;

        // In open space, preserve the exact diagonal vector instead of
        // resolving it as two axis movements. Substeps keep collision checks
        // swept and prevent large frame deltas from crossing blocked tiles.
        const maxSubstep = Math.max(2, tileSize / 4);
        const substeps = Math.max(1, Math.ceil(travel / maxSubstep));
        const stepX = requestedX / substeps;
        const stepY = requestedY / substeps;
        let nextX = startX;
        let nextY = startY;

        for (let step = 0; step < substeps; step += 1) {
          const targetX = nextX + stepX;
          const targetY = nextY + stepY;
          if (isPositionWalkable(targetX, targetY)) {
            nextX = targetX;
            nextY = targetY;
            continue;
          }

          // At an obstacle, evaluate both slide orders and keep the one that
          // makes the most progress. This avoids a permanent X-first bias on
          // diagonal input while keeping the original obstacle footprint.
          const xFirstX = moveAxis(nextX, stepX, nextY, "x");
          const xFirstY = moveAxis(nextY, stepY, xFirstX, "y");
          const yFirstY = moveAxis(nextY, stepY, nextX, "y");
          const yFirstX = moveAxis(nextX, stepX, yFirstY, "x");
          const xFirstDistance = (xFirstX - nextX) ** 2 + (xFirstY - nextY) ** 2;
          const yFirstDistance = (yFirstX - nextX) ** 2 + (yFirstY - nextY) ** 2;
          if (yFirstDistance > xFirstDistance + 0.0001) {
            nextX = yFirstX;
            nextY = yFirstY;
          } else {
            nextX = xFirstX;
            nextY = xFirstY;
          }
        }

        state.player.x = nextX;
        state.player.y = nextY;
        const actualDx = nextX - startX;
        const actualDy = nextY - startY;
        const actualDistance = Math.hypot(actualDx, actualDy);
        moved = actualDistance > 0.0001;
        const collided = Math.abs(actualDx - requestedX) > 0.05 ||
          Math.abs(actualDy - requestedY) > 0.05;

        if (moved) {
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

    return { movementKey, prepareActionAlignment, handleKeyDown, handleKeyUp, advance };
  }

  namespace.PlayerController = Object.freeze({ create });
})();
