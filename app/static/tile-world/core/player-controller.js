(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const state = options.state;
    const getActor = () => state?.actor || state?.player || null;
    const tileSize = Number(options.tileSize) || 32;
    const getMoveSpeed = typeof options.getMoveSpeed === "function"
      ? options.getMoveSpeed : () => options.moveSpeed ?? 150;
    const directionStorageKey = options.directionStorageKey || "";
    const isServerAuthoritative = typeof options.isServerAuthoritative === "function"
      ? options.isServerAuthoritative : () => false;
    const onMovementLoop = typeof options.onMovementLoop === "function" ? options.onMovementLoop : () => {};
    const onResize = typeof options.onResize === "function" ? options.onResize : () => {};
    const emitTrail = typeof options.emitTrail === "function" ? options.emitTrail : () => {};
    if (!state || !getActor()) throw new TypeError("Character controller requires a mutable actor state object");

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

    // Single-step collision resolution: test the destination once per axis.
    // No swept samples or iterative searches in the frame loop.
    function moveAxis(position, amount, fixed, axis) {
      if (Math.abs(amount) < 0.0001) return position;
      const target = position + amount;
      const clear = axis === "x"
        ? isPositionWalkable(target, fixed)
        : isPositionWalkable(fixed, target);
      return clear ? target : position;
    }

    function movementKey(event) {
      const codeMap = { KeyW: "w", KeyA: "a", KeyS: "s", KeyD: "d" };
      if (codeMap[event.code]) return codeMap[event.code];
      const key = String(event.key || "").toLowerCase();
      return ["w", "a", "s", "d"].includes(key) ? key : "";
    }

    function prepareActionAlignment() {
      if (isServerAuthoritative()) return false;
      const centerX = Math.floor(getActor().x / tileSize) * tileSize + tileSize / 2;
      const centerY = Math.floor(getActor().y / tileSize) * tileSize + tileSize / 2;
      const navigation = state.tileWorld?.navigation;
      if (navigation && !isPositionWalkable(centerX, centerY)) return false;

      // Action alignment is always within the current tile. It never changes
      // facing: the robot may look north, south, east or west while centering.
      state.settleTargetX = centerX;
      state.settleTargetY = centerY;
      state.settling = Math.hypot(centerX - getActor().x, centerY - getActor().y) > 0.75;
      if (!state.settling) {
        getActor().x = centerX;
        getActor().y = centerY;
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
        // Facing is updated once per world frame, including blocked movement.
      }
      onMovementLoop("player-keydown");
      return true;
    }

    function prepareReleaseAlignment() {
      const centerFor = (position, direction) => {
        const tilePosition = (position - tileSize / 2) / tileSize;
        if (direction > 0.001) return (Math.floor(tilePosition) + 1) * tileSize + tileSize / 2;
        if (direction < -0.001) return (Math.ceil(tilePosition) - 1) * tileSize + tileSize / 2;
        return Math.round(tilePosition) * tileSize + tileSize / 2;
      };

      let targetX = centerFor(getActor().x, state.lastMoveDx);
      let targetY = centerFor(getActor().y, state.lastMoveDy);
      const targetTileX = Math.floor(targetX / tileSize);
      const targetTileY = Math.floor(targetY / tileSize);
      const navigation = state.tileWorld?.navigation;
      if (navigation && !isPositionWalkable(targetX, targetY)) {
        targetX = getActor().x;
        targetY = getActor().y;
      }

      state.settleTargetX = targetX;
      state.settleTargetY = targetY;
      state.settling = Math.hypot(targetX - getActor().x, targetY - getActor().y) > 0.75;
      if (!state.settling) {
        getActor().x = targetX;
        getActor().y = targetY;
      }
    }

    function handleKeyUp(event) {
      const key = movementKey(event);
      if (!key) return false;
      state.pressedKeys.delete(key);
      if (isServerAuthoritative()) return true;
      if (!state.pressedKeys.size) {
        state.collisionBlockedDirection = null;
        // A tap is a complete movement command: finish at the center of the
        // next tile in the last input direction, even if keyup arrives before
        // the first animation frame. No obstacle geometry is expanded here.
        prepareReleaseAlignment();
        onMovementLoop("player-keyup");
      }
      return true;
    }

    function advance({ dx, dy, delta, collisionReturning, hasMovementInput, settleDistance }) {
      if (isServerAuthoritative()) {
        return { moved: false, facingChanged: false, dx, dy, authoritative: true };
      }
      let moved = false;
      let facingChanged = false;
      if (dx || dy) {
        const length = Math.hypot(dx, dy);
        dx /= length;
        dy /= length;
        if (hasMovementInput) {
          const angle = Math.atan2(-dx, dy);
          facingChanged = getActor().facingAngle !== angle;
          getActor().facingAngle = angle;
        }
        const configuredSpeed = Number(getMoveSpeed());
        const moveSpeed = Number.isFinite(configuredSpeed) && configuredSpeed > 0 ? configuredSpeed : 150;
        let travel = state.settling
          ? Math.min(moveSpeed * delta, settleDistance)
          : moveSpeed * delta;
        const target = state.agentMovementTarget;
        if (target && hasMovementInput) {
          const remainingX = target.x - getActor().x;
          const remainingY = target.y - getActor().y;
          const remaining = Math.hypot(remainingX, remainingY);
          const directionDot = remaining > 0.001
            ? (dx * remainingX + dy * remainingY) / remaining : 1;
          if (directionDot > 0.999) travel = Math.min(travel, remaining);
        }
        const startX = getActor().x;
        const startY = getActor().y;
        const requestedX = dx * travel;
        const requestedY = dy * travel;

        // Try the full diagonal destination first. If blocked, independently
        // test each axis and keep whichever component can advance.
        let nextX = startX + requestedX;
        let nextY = startY + requestedY;
        if (!isPositionWalkable(nextX, nextY)) {
          const canX = isPositionWalkable(nextX, startY);
          const canY = isPositionWalkable(startX, nextY);
          if (canX && canY) {
            if (Math.abs(requestedX) >= Math.abs(requestedY)) {
              nextY = startY;
            } else {
              nextX = startX;
            }
          } else if (canX) {
            nextY = startY;
          } else if (canY) {
            nextX = startX;
          } else {
            nextX = startX;
            nextY = startY;
          }
        }

        const movementTarget = state.agentMovementTarget;
        if (movementTarget && hasMovementInput) {
          const remainingX = movementTarget.x - startX;
          const remainingY = movementTarget.y - startY;
          const remaining = Math.hypot(remainingX, remainingY);
          const requestedLength = Math.hypot(requestedX, requestedY);
          const requestedEndX = startX + requestedX;
          const requestedEndY = startY + requestedY;
          const reachedRequestedEnd = Math.hypot(
            nextX - requestedEndX, nextY - requestedEndY
          ) <= 0.05;
          if (remaining <= requestedLength + 0.001 && reachedRequestedEnd &&
              (dx * remainingX + dy * remainingY) > 0) {
            nextX = movementTarget.x;
            nextY = movementTarget.y;
          }
        }
        getActor().x = nextX;
        getActor().y = nextY;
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
          // Keep the requested facing even when collision permits only one
          // movement axis. Sliding must not rotate the body away from input.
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
          getActor().x = state.settleTargetX;
          getActor().y = state.settleTargetY;
          state.settling = false;
        }
        if (directionStorageKey) {
          try { localStorage.setItem(directionStorageKey, String(getActor().facingAngle)); }
          catch (_) { /* Storage may be unavailable. */ }
        }
      }
      return { moved, facingChanged, dx, dy };
    }

    return { movementKey, prepareActionAlignment, handleKeyDown, handleKeyUp, advance };
  }

  namespace.PlayerController = Object.freeze({ create });
})();
