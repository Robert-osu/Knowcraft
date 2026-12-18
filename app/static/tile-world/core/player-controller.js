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
        state.movementPhase += delta * 11;
        const configuredSpeed = Number(getMoveSpeed());
        const moveSpeed = Number.isFinite(configuredSpeed) && configuredSpeed > 0 ? configuredSpeed : 150;
        const travel = collisionReturning
          ? Math.min(moveSpeed * delta * 1.35, settleDistance)
          : state.settling
            ? Math.min(moveSpeed * delta, settleDistance)
            : moveSpeed * delta;
        const nextX = state.player.x + dx * travel;
        const nextY = state.player.y + dy * travel;

        if (collisionReturning) {
          state.player.x = nextX;
          state.player.y = nextY;
          if (travel >= settleDistance - 0.001) {
            state.player.x = state.collisionReturn.x;
            state.player.y = state.collisionReturn.y;
            state.collisionReturn = null;
          }
        } else {
          const nextTileX = Math.floor(nextX / tileSize);
          const nextTileY = Math.floor(nextY / tileSize);
          const currentTileX = Math.floor(state.player.x / tileSize);
          const currentTileY = Math.floor(state.player.y / tileSize);
          const entersAnotherTile = nextTileX !== currentTileX || nextTileY !== currentTileY;
          if (entersAnotherTile && state.tileWorld?.navigation &&
              !state.tileWorld.navigation.isTileWalkable(nextTileX, nextTileY)) {
            const tileCenterX = currentTileX * tileSize + tileSize / 2;
            const tileCenterY = currentTileY * tileSize + tileSize / 2;
            state.collisionBlockedDirection = { x: dx, y: dy };
            state.collisionReturn = { x: tileCenterX, y: tileCenterY };
            state.settling = false;
          } else {
            state.player.x = nextX;
            state.player.y = nextY;
            if (hasMovementInput) state.player.facingAngle = Math.atan2(-dx, dy);
          }
        }
        try { localStorage.setItem(directionStorageKey, String(state.player.facingAngle)); }
        catch (_) { /* Storage may be unavailable. */ }
        state.trailClock += delta;
        while (state.trailClock >= 0.055) {
          emitTrail(dx, dy);
          state.trailClock -= 0.055;
        }
        if (!collisionReturning && state.settling && travel >= settleDistance) {
          state.player.x = state.settleTargetX;
          state.player.y = state.settleTargetY;
          state.settling = false;
        }
        moved = true;
      }
      return { moved, dx, dy };
    }

    return { movementKey, prepareTileSnap, handleKeyDown, handleKeyUp, advance };
  }

  namespace.PlayerController = Object.freeze({ create });
})();
