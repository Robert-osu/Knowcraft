(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  const actionTrace = window.KnowcraftGameActionTrace || (window.KnowcraftGameActionTrace = {
    events: [],
    record(event) {
      this.events.push({ timestamp: new Date().toISOString(), ...event });
      if (this.events.length > 300) this.events.splice(0, this.events.length - 300);
    },
    getRecent(limit = 80) { return this.events.slice(-Math.max(1, limit)); },
    getForRequest(requestId, limit = 150) {
      return this.events.filter(event => event.requestId === requestId).slice(-Math.max(1, limit));
    }
  });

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
    let currentTraceContext = {};

    function trace(stage, details = {}) {
      const entry = { source: "agent-movement", stage, ...currentTraceContext, ...details };
      actionTrace.record(entry);
      console.info("[KnowcraftAgentMovement]", entry);
    }

    function assertActive(signal, expectedRevision) {
      if (signal?.aborted || getControlRevision() !== expectedRevision) {
        const error = new Error("Agent movement was interrupted");
        error.name = "AbortError";
        throw error;
      }
    }

    function waitForPosition(targetX, targetY, signal, expectedRevision) {
      let elapsedActiveMs = 0;
      let previousFrameTime = null;

      return new Promise((resolve, reject) => {
        let frameId = 0;
        let timerId = 0;
        let settled = false;

        const cancelTick = () => {
          if (frameId) cancelAnimationFrame(frameId);
          if (timerId) window.clearTimeout(timerId);
          frameId = 0;
          timerId = 0;
        };
        const scheduleTick = () => {
          if (settled || frameId || timerId) return;
          if (document.hidden) {
            timerId = window.setTimeout(() => {
              timerId = 0;
              tick(performance.now());
            }, 100);
          } else {
            frameId = requestAnimationFrame(tick);
          }
        };
        const cleanup = () => {
          cancelTick();
          signal?.removeEventListener("abort", onAbort);
          document.removeEventListener("visibilitychange", handleVisibilityChange);
        };
        const handleVisibilityChange = () => {
          cancelTick();
          scheduleTick();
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
        const tick = timestamp => {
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
          if (previousFrameTime !== null) {
            // Count only bounded frame time: a suspended background tab must
            // not consume the movement timeout while the simulation is idle.
            elapsedActiveMs += Math.max(0, Math.min(timestamp - previousFrameTime, 50));
          }
          previousFrameTime = timestamp;
          if (elapsedActiveMs >= 8000) {
            fail(new Error("Agent movement timed out before reaching the next tile"));
            return;
          }
          scheduleTick();
        };

        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        document.addEventListener("visibilitychange", handleVisibilityChange);
        scheduleTick();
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
      currentTraceContext = {
        taskId: context.taskId ?? null,
        ...(context.traceContext && typeof context.traceContext === "object" ? context.traceContext : {})
      };
      trace("movement-start", { destination: { x: args.x, y: args.y } });
      if (!Number.isInteger(args.x) || !Number.isInteger(args.y)) {
        throw new TypeError("move_to requires integer tile coordinates x and y");
      }
      assertActive(signal, expectedRevision);

      let completed = 0;
      let segments = 0;
      let lastPositionKey = "";
      let stoppingTile = null;
      let blockedReplans = 0;
      const maxSegments = 512;
      const tileSize = Number(getTileSize()) || 32;
      const safeStopMovement = () => {
        if (!signal?.aborted && getControlRevision() === expectedRevision) stopMovement();
      };

      function getBoundaryCandidates(map, goal, start) {
        const candidates = [];
        for (let y = 0; y < map.height; y += 1) {
          for (let x = 0; x < map.width; x += 1) {
            if (x !== 0 && y !== 0 && x !== map.width - 1 && y !== map.height - 1) continue;
            if (map.cells[y]?.[x] !== 0) continue;
            const point = { x: map.origin.x + x, y: map.origin.y + y };
            const distance = Math.abs(goal.x - point.x) + Math.abs(goal.y - point.y);
            const currentDistance = Math.abs(goal.x - start.x) + Math.abs(goal.y - start.y);
            if (distance >= currentDistance) continue;
            candidates.push({ point, distance, progress: currentDistance - distance });
          }
        }
        candidates.sort((a, b) => a.distance - b.distance || b.progress - a.progress);
        return candidates;
      }

      async function followRoute(route, start) {
        let currentPlayer = getPlayer();
        const initialCenterX = start.x * tileSize + tileSize / 2;
        const initialCenterY = start.y * tileSize + tileSize / 2;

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

        for (let index = 1; index < route.path.length; index += 1) {
          assertActive(signal, expectedRevision);
          const previous = route.path[index - 1];
          const step = route.path[index];
          const dx = step.x - previous.x;
          const dy = step.y - previous.y;
          if (Math.abs(dx) + Math.abs(dy) !== 1) {
            throw new Error("Path contains a non-adjacent step");
          }
          if (!isWalkable(step.x, step.y)) {
            const error = new Error("The next tile became blocked; route needs recalculation");
            error.code = "ROUTE_BLOCKED";
            throw error;
          }
          trace("movement-step-start", { from: previous, to: step, stepIndex: completed + 1 });
          setDirection(dx, dy);
          startMovementLoop();
          await waitForTileCenter(step.x, step.y, signal, expectedRevision);
          safeStopMovement();
          completed += 1;
          trace("movement-step-complete", { position: step, stepIndex: completed });
        }
      }

      try {
        while (segments < maxSegments) {
          assertActive(signal, expectedRevision);
          const state = getState();
          if (!state?.ready) throw new Error("World state is not ready");
          const start = { x: state.player.tileX, y: state.player.tileY };
          if ((start.x === args.x && start.y === args.y)
            || (stoppingTile && start.x === stoppingTile.x && start.y === stoppingTile.y)) {
            trace("movement-destination-reached", {
              destination: { x: args.x, y: args.y },
              stoppingAt: stoppingTile || { x: args.x, y: args.y },
              steps: completed,
              segments
            });
            return {
              reached: true,
              destination: { x: args.x, y: args.y },
              stoppingAt: stoppingTile || { x: args.x, y: args.y },
              steps: completed,
              segments,
              pathCost: completed
            };
          }

          const positionKey = start.x + "," + start.y;
          if (positionKey === lastPositionKey) {
            throw new Error("Navigation made no progress; stopping to avoid a movement loop");
          }
          lastPositionKey = positionKey;

          const map = state.worldMap;
          let route = findPath(map, start, { x: args.x, y: args.y });
          if (!route.found && route.reason === "goal-blocked") {
            const adjacentGoals = [
              { x: args.x, y: args.y - 1 },
              { x: args.x + 1, y: args.y },
              { x: args.x, y: args.y + 1 },
              { x: args.x - 1, y: args.y }
            ];
            const reachable = [];
            for (const candidate of adjacentGoals) {
              const localX = candidate.x - map.origin.x;
              const localY = candidate.y - map.origin.y;
              if (localX < 0 || localY < 0 || localX >= map.width || localY >= map.height) continue;
              if (map.cells[localY]?.[localX] !== 0) continue;
              const candidateRoute = findPath(map, start, candidate);
              if (candidateRoute.found) reachable.push({ point: candidate, route: candidateRoute });
            }
            reachable.sort((a, b) => a.route.cost - b.route.cost);
            if (reachable.length) {
              stoppingTile = reachable[0].point;
              route = reachable[0].route;
            }
          }
          if (!route.found && route.reason === "outside-map-window") {
            const candidates = getBoundaryCandidates(map, { x: args.x, y: args.y }, start);
            for (const candidate of candidates) {
              const candidateRoute = findPath(map, start, candidate.point);
              if (candidateRoute.found && candidateRoute.path.length > 1) {
                route = candidateRoute;
                break;
              }
            }
          }
          if (!route.found) {
            throw new Error("Cannot continue toward destination: " + (route.reason || "no-route"));
          }
          if (route.path.length <= 1) {
            if (stoppingTile && start.x === stoppingTile.x && start.y === stoppingTile.y) {
              trace("movement-destination-reached", {
                destination: { x: args.x, y: args.y },
                stoppingAt: stoppingTile,
                steps: completed,
                segments
              });
              return {
                reached: true,
                destination: { x: args.x, y: args.y },
                stoppingAt: stoppingTile,
                steps: completed,
                segments,
                pathCost: completed
              };
            }
            throw new Error("Navigation could not find a farther reachable waypoint");
          }

          try {
            await followRoute(route, start);
          } catch (error) {
            if (error?.code !== "ROUTE_BLOCKED" || ++blockedReplans > 3) throw error;
            safeStopMovement();
            // Refresh the map and route from the current position on the next pass.
            // A blocked first step may leave the player on the same tile.
            trace("route-replanned", {
              reason: error?.message || String(error),
              position: getState()?.player ? { x: getState().player.tileX, y: getState().player.tileY } : null,
              replan: blockedReplans
            });
            lastPositionKey = "";
            stoppingTile = null;
            segments += 1;
            continue;
          }
          safeStopMovement();
          segments += 1;
        }
        throw new Error("Destination is too far; navigation reached its safety limit");
      } catch (error) {
        trace("movement-error", {
          name: error?.name || "Error",
          message: error?.message || String(error),
          completedSteps: completed,
          segments
        });
        throw error;
      } finally {
        safeStopMovement();
      }
    }

    return Object.freeze({ moveTo });
  }

  namespace.AgentMovement = Object.freeze({ create });
})();
