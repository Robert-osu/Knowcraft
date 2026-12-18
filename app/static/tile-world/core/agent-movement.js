(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const getState = typeof options.getState === "function" ? options.getState : () => null;
    const getControlRevision = typeof options.getControlRevision === "function"
      ? options.getControlRevision : () => 0;
    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const getTileSize = typeof options.getTileSize === "function" ? options.getTileSize : () => 32;
    const findPath = typeof options.findPath === "function" ? options.findPath : () => ({ found: false });
    const setDirection = typeof options.setDirection === "function" ? options.setDirection : () => {};
    const stopMovement = typeof options.stopMovement === "function" ? options.stopMovement : () => {};
    const startMovementLoop = typeof options.startMovementLoop === "function" ? options.startMovementLoop : () => {};
    const isWalkable = typeof options.isWalkable === "function" ? options.isWalkable : () => false;

    function assertActive(signal, expectedRevision) {
      if (signal?.aborted || getControlRevision() !== expectedRevision) {
        const error = new Error("Agent movement was interrupted");
        error.name = "AbortError";
        throw error;
      }
    }

    function waitForPosition(targetX, targetY, signal, expectedRevision) {
      const startedAt = Date.now();

      return new Promise((resolve, reject) => {
        let frameId = 0;
        let settled = false;

        const cleanup = () => {
          if (frameId) cancelAnimationFrame(frameId);
          signal?.removeEventListener("abort", onAbort);
        };
        const fail = error => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        };
        const onAbort = () => {
          const error = new Error("Agent movement was interrupted");
          error.name = "AbortError";
          fail(error);
        };
        const tick = () => {
          if (settled) return;
          try {
            assertActive(signal, expectedRevision);
          } catch (error) {
            fail(error);
            return;
          }

          const player = getPlayer();
          if (!player || !Number.isFinite(player.x) || !Number.isFinite(player.y)) {
            fail(new Error("Player state became unavailable during agent movement"));
            return;
          }
          if (Math.hypot(player.x - targetX, player.y - targetY) <= 4) {
            // Movement advances in frame-sized increments; snap the final few pixels
            // to the requested center so the next route step starts from a stable tile.
            player.x = targetX;
            player.y = targetY;
            settled = true;
            cleanup();
            resolve();
            return;
          }
          if (Date.now() - startedAt > 8000) {
            fail(new Error("Agent movement timed out before reaching the next tile"));
            return;
          }
          frameId = requestAnimationFrame(tick);
        };

        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        frameId = requestAnimationFrame(tick);
      });
    }

    function waitForTileCenter(tileX, tileY, signal, expectedRevision) {
      const tileSize = Number(getTileSize()) || 32;
      return waitForPosition(
        tileX * tileSize + tileSize / 2,
        tileY * tileSize + tileSize / 2,
        signal,
        expectedRevision
      );
    }

    async function moveTo(args = {}, context = {}) {
      const signal = context.signal;
      const expectedRevision = context.controlRevision;
      if (!Number.isInteger(args.x) || !Number.isInteger(args.y)) {
        throw new TypeError("move_to requires integer tile coordinates x and y");
      }
      assertActive(signal, expectedRevision);

      const state = getState();
      if (!state?.ready) throw new Error("World state is not ready");
      const start = { x: state.player.tileX, y: state.player.tileY };
      const route = findPath(state.worldMap, start, { x: args.x, y: args.y });
      if (!route.found) throw new Error("Cannot reach destination: " + (route.reason || "no-route"));

      let completed = 0;
      const safeStopMovement = () => {
        if (!signal?.aborted && getControlRevision() === expectedRevision) stopMovement();
      };
      try {
        const tileSize = Number(getTileSize()) || 32;
        const initialCenterX = start.x * tileSize + tileSize / 2;
        const initialCenterY = start.y * tileSize + tileSize / 2;
        let currentPlayer = getPlayer();

        if (Math.abs(currentPlayer.x - initialCenterX) > 1.25) {
          setDirection(Math.sign(initialCenterX - currentPlayer.x), 0);
          startMovementLoop();
          await waitForPosition(initialCenterX, currentPlayer.y, signal, expectedRevision);
          safeStopMovement();
        }
        currentPlayer = getPlayer();
        if (Math.abs(currentPlayer.y - initialCenterY) > 1.25) {
          setDirection(0, Math.sign(initialCenterY - currentPlayer.y));
          startMovementLoop();
          await waitForPosition(currentPlayer.x, initialCenterY, signal, expectedRevision);
          safeStopMovement();
        }

        for (const step of route.path.slice(1)) {
          assertActive(signal, expectedRevision);
          const previous = route.path[completed];
          const dx = step.x - previous.x;
          const dy = step.y - previous.y;
          if (Math.abs(dx) + Math.abs(dy) !== 1) {
            throw new Error("Path contains a non-adjacent step");
          }
          if (!isWalkable(step.x, step.y)) {
            throw new Error("The next tile became blocked; route needs recalculation");
          }

          setDirection(dx, dy);
          startMovementLoop();
          await waitForTileCenter(step.x, step.y, signal, expectedRevision);
          safeStopMovement();
          completed += 1;
        }
        assertActive(signal, expectedRevision);
        return {
          reached: true,
          destination: { x: args.x, y: args.y },
          steps: completed,
          pathCost: route.cost
        };
      } finally {
        safeStopMovement();
      }
    }

    return Object.freeze({ moveTo });
  }

  namespace.AgentMovement = Object.freeze({ create });
})();
