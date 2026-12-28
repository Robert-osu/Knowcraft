(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  const actionTrace = window.KnowcraftGameActionTrace || (window.KnowcraftGameActionTrace = {
    events: [],
    record(event) {
      this.events.push({ timestamp: new Date().toISOString(), ...event });
      if (this.events.length > 700) this.events.splice(0, this.events.length - 700);
    },
    getRecent(limit = 80) { return this.events.slice(-Math.max(1, limit)); },
    getForRequest(requestId, limit = 650) {
      return this.events.filter(event => event.requestId === requestId).slice(-Math.max(1, limit));
    }
  });

  function create(options = {}) {
    const getState = typeof options.getState === "function" ? options.getState : () => null;
    const getControlRevision = typeof options.getControlRevision === "function"
      ? options.getControlRevision : () => 0;
    const getActor = typeof options.getActor === "function"
      ? options.getActor
      : (typeof options.getPlayer === "function" ? options.getPlayer : () => null);
    const getTileSize = typeof options.getTileSize === "function" ? options.getTileSize : () => 32;
    const findPath = typeof options.findPath === "function" ? options.findPath : () => ({ found: false });
    const setDirection = typeof options.setDirection === "function" ? options.setDirection : () => {};
    const stopMovement = typeof options.stopMovement === "function" ? options.stopMovement : () => {};
    const startMovementLoop = typeof options.startMovementLoop === "function" ? options.startMovementLoop : () => {};
    const subscribeFrame = typeof options.subscribeFrame === "function" ? options.subscribeFrame : null;
    const setMovementTarget = typeof options.setMovementTarget === "function" ? options.setMovementTarget : () => {};
    const isWalkable = typeof options.isWalkable === "function" ? options.isWalkable : () => false;
    const blindNavigation = options.blindNavigation === true;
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
      let startedAt = performance.now();
      let lastDistance = Infinity;
      let lastProgressAt = startedAt;
      let unsubscribe = null;
      let timeoutId = 0;
      let simulationTimeoutId = 0;
      return new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          unsubscribe?.();
          unsubscribe = null;
          if (timeoutId) window.clearTimeout(timeoutId);
          if (simulationTimeoutId) window.clearTimeout(simulationTimeoutId);
          timeoutId = 0;
          simulationTimeoutId = 0;
          document.removeEventListener("visibilitychange", onVisibilityChange);
          signal?.removeEventListener("abort", onAbort);
        };
        const finish = error => {
          if (settled) return;
          settled = true;
          cleanup();
          if (error) reject(error);
          else resolve();
        };
        const onAbort = () => {
          const error = new Error("Agent movement was interrupted");
          error.name = "AbortError";
          finish(error);
        };
        const armSimulationTimeout = () => {
          if (simulationTimeoutId) window.clearTimeout(simulationTimeoutId);
          simulationTimeoutId = 0;
          // Hidden tabs throttle rendering and timers. A paused tab must not
          // consume the movement watchdog budget.
          if (settled || document.hidden) return;
          simulationTimeoutId = window.setTimeout(() => {
            if (settled || document.hidden) return;
            trace("movement-simulation-timeout", {
              target: { x: targetX, y: targetY },
              position: (() => { const p = getActor(); return p ? { x: p.x, y: p.y } : null; })(),
              elapsedMs: Math.round(performance.now() - startedAt),
              documentHidden: document.hidden
            });
            finish(new Error("Agent movement timed out waiting for world simulation"));
          }, 20000);
        };
        const onVisibilityChange = () => {
          if (document.hidden) {
            if (simulationTimeoutId) window.clearTimeout(simulationTimeoutId);
            simulationTimeoutId = 0;
            return;
          }
          // Start a fresh visible-time budget after returning to the game.
          startedAt = performance.now();
          lastProgressAt = startedAt;
          lastDistance = Infinity;
          armSimulationTimeout();
          checkPosition(startedAt);
        };
        const checkPosition = timestamp => {
          if (settled || document.hidden) return;
          try { assertActive(signal, expectedRevision); }
          catch (error) { finish(error); return; }
          const actor = getActor();
          if (!actor || !Number.isFinite(actor.x) || !Number.isFinite(actor.y)) {
            finish(new Error("Actor state became unavailable during agent movement"));
            return;
          }
          const distance = Math.hypot(actor.x - targetX, actor.y - targetY);
          if (distance <= 0.75) {
            actor.x = targetX;
            actor.y = targetY;
            finish();
            return;
          }
          if (distance < lastDistance - 0.25) lastProgressAt = timestamp;
          lastDistance = distance;
          if (timestamp - startedAt >= 15000) {
            trace("movement-step-timeout", {
              target: { x: targetX, y: targetY },
              position: { x: actor.x, y: actor.y },
              distance: Number(distance.toFixed(2)),
              noProgressMs: Math.round(timestamp - lastProgressAt),
              elapsedMs: Math.round(timestamp - startedAt),
              documentHidden: document.hidden
            });
            finish(new Error("Agent movement timed out before reaching the next tile"));
          }
        };
        if (signal?.aborted) { onAbort(); return; }
        signal?.addEventListener("abort", onAbort, { once: true });
        document.addEventListener("visibilitychange", onVisibilityChange);
        if (subscribeFrame) {
          unsubscribe = subscribeFrame(timestamp => checkPosition(timestamp));
        } else {
          const poll = () => {
            if (settled) return;
            checkPosition(performance.now());
            if (!settled) timeoutId = window.setTimeout(poll, 100);
          };
          poll();
        }
        armSimulationTimeout();
        checkPosition(performance.now());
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
      let suppliedRoute = context.route || null;
      let suppliedRouteEnd = null;
      // Decode headquarters routes before using the shared movement executor.
      if (suppliedRoute && suppliedRoute.codec) {
        if (!namespace.PathCodec) throw new Error("Path codec is not loaded");
        suppliedRoute = { path: namespace.PathCodec.decodePath(suppliedRoute) };
      }
      // Radio payloads may contain a compact codec record or the legacy path.
      if (suppliedRoute && suppliedRoute.codec !== undefined) {
        if (!namespace.PathCodec) throw new Error("Path codec is not loaded");
        suppliedRoute = { path: namespace.PathCodec.decodePath(suppliedRoute) };
      }
      if (suppliedRoute !== null && (!Array.isArray(suppliedRoute.path) || suppliedRoute.path.length < 1 ||
          suppliedRoute.path.some(point => !Number.isInteger(point?.x) || !Number.isInteger(point?.y)))) {
        throw new TypeError("Transferred route must contain at least one integer tile coordinate");
      }
      if (suppliedRoute !== null) {
        const endpoint = suppliedRoute.path[suppliedRoute.reverse === true ? 0 : suppliedRoute.path.length - 1];
        suppliedRouteEnd = { x: endpoint.x, y: endpoint.y };
      }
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
            const code = map.cells[y]?.[x];
            if (map.encoding === "display" ? (code !== 0 && code !== 1) : code !== 0) continue;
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
        let currentActor = getActor();
        const initialCenterX = start.x * tileSize + tileSize / 2;
        const initialCenterY = start.y * tileSize + tileSize / 2;

        if (Math.abs(currentActor.x - initialCenterX) > 1.25) {
          setMovementTarget(initialCenterX, currentActor.y);
          setDirection(Math.sign(initialCenterX - currentActor.x), 0);
          startMovementLoop();
          try { await waitForPosition(initialCenterX, currentActor.y, signal, expectedRevision); }
          finally { setMovementTarget(null); }
          safeStopMovement();
        }
        currentActor = getActor();
        if (Math.abs(currentActor.y - initialCenterY) > 1.25) {
          setMovementTarget(currentActor.x, initialCenterY);
          setDirection(0, Math.sign(initialCenterY - currentActor.y));
          startMovementLoop();
          try { await waitForPosition(currentActor.x, initialCenterY, signal, expectedRevision); }
          finally { setMovementTarget(null); }
          safeStopMovement();
        }

        for (let offset = 1; offset < route.path.length; offset += 1) {
          assertActive(signal, expectedRevision);
          const index = route.reverse === true ? route.path.length - 1 - offset : offset;
          const previous = route.path[route.reverse === true ? index + 1 : index - 1];
          const step = route.path[index];
          const dx = step.x - previous.x;
          const dy = step.y - previous.y;
          if (Math.abs(dx) + Math.abs(dy) !== 1) {
            throw new Error("Path contains a non-adjacent step");
          }
          if (!blindNavigation && !isWalkable(step.x, step.y)) {
            const error = new Error("The next tile became blocked; route needs recalculation");
            error.code = "ROUTE_BLOCKED";
            error.blockedTile = { x: step.x, y: step.y };
            error.routeStepIndex = index;
            throw error;
          }
          const targetX = step.x * tileSize + tileSize / 2;
          const targetY = step.y * tileSize + tileSize / 2;
          setMovementTarget(targetX, targetY);
          setDirection(dx, dy);
          startMovementLoop();
          const stepStartedAt = performance.now();
          try {
            await waitForTileCenter(step.x, step.y, signal, expectedRevision);
            window.KnowcraftWorldProfiler?.record("bot.movement-step-wait", performance.now() - stepStartedAt, {
              stepIndex: completed + 1, targetX: step.x, targetY: step.y, result: "reached"
            });
          } catch (error) {
            window.KnowcraftWorldProfiler?.record("bot.movement-step-wait", performance.now() - stepStartedAt, {
              stepIndex: completed + 1, targetX: step.x, targetY: step.y, result: error?.name || "error"
            });
            if (blindNavigation && error?.name !== "AbortError") {
              error.code = "ROUTE_BLOCKED";
              error.blockedTile = { x: step.x, y: step.y };
              error.routeStepIndex = index;
            }
            throw error;
          } finally { setMovementTarget(null); }
          safeStopMovement();
          completed += 1;
          if (typeof context.onRouteStep === "function") context.onRouteStep({ x: step.x, y: step.y });
          trace("movement-step-complete", { position: step, stepIndex: completed });
        }
      }

      try {
        while (segments < maxSegments) {
          assertActive(signal, expectedRevision);
          const state = getState();
          if (!state?.ready) throw new Error("World state is not ready");
          const start = { x: (state.actor || state.player).tileX, y: (state.actor || state.player).tileY };
          let routeAlignmentStart = start;
          if (blindNavigation && suppliedRouteEnd &&
              start.x === suppliedRouteEnd.x && start.y === suppliedRouteEnd.y) {
            trace("transferred-route-completed", {
              destination: { x: args.x, y: args.y },
              routeEnd: suppliedRouteEnd,
              steps: completed
            });
            return {
              reached: true,
              destination: { x: args.x, y: args.y },
              stoppingAt: { ...suppliedRouteEnd },
              routeCompleted: true,
              steps: completed,
              segments,
              pathCost: completed
            };
          }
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
          let route;
          if (segments === 0 && suppliedRoute) {
            const routeStart = suppliedRoute.path[suppliedRoute.reverse === true ? suppliedRoute.path.length - 1 : 0];
            if (routeStart.x !== start.x || routeStart.y !== start.y) {
              const gap = Math.abs(routeStart.x - start.x) + Math.abs(routeStart.y - start.y);
              if (suppliedRoute.reverse !== true || gap !== 1) {
                throw new Error("Transferred route does not start at the bot current tile");
              }
              // The bot may have entered the next tile before a movement
              // timeout. Re-center on the last confirmed waypoint before reversing.
              routeAlignmentStart = { x: routeStart.x, y: routeStart.y };
              trace("return-route-recovering-partial-step", {
                actualTile: start,
                lastConfirmedWaypoint: routeAlignmentStart
              });
            }
            route = { found: true, path: suppliedRoute.path, reverse: suppliedRoute.reverse === true, cost: suppliedRoute.cost ?? null };
            suppliedRoute = null;
            if (typeof context.onRouteStart === "function") context.onRouteStart({ x: start.x, y: start.y });
            trace("transferred-route-accepted", { steps: route.path.length - 1, endpoint: route.path[route.reverse ? 0 : route.path.length - 1] });
          } else {
            if (!map) {
              throw new Error("Bot has no territory scan snapshot; headquarters must provide a route or assign a scan");
            }
            const profiler = window.KnowcraftWorldProfiler;
          const routeStartedAt = performance.now();
          route = findPath(map, start, { x: args.x, y: args.y });
          profiler?.record("bot.route-calculation", performance.now() - routeStartedAt, {
            found: Boolean(route?.found), pathLength: Array.isArray(route?.path) ? route.path.length : 0
          });
          }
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
              const goalCode = map.cells[localY]?.[localX];
              if (map.encoding === "display" ? (goalCode !== 0 && goalCode !== 1) : goalCode !== 0) continue;
              const candidateRoute = findPath(map, start, candidate);
              if (candidateRoute.found) reachable.push({ point: candidate, route: candidateRoute });
            }
            reachable.sort((a, b) => a.route.cost - b.route.cost);
            if (reachable.length) {
              stoppingTile = reachable[0].point;
              route = reachable[0].route;
            }
          }
          if (!blindNavigation && !route.found && route.reason === "outside-map-window") {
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
            if (route.reverse === true &&
                (routeAlignmentStart.x !== start.x || routeAlignmentStart.y !== start.y)) {
              await followRoute(route, routeAlignmentStart);
              segments += 1;
              continue;
            }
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

          if (typeof context.onRouteStart === "function" && !route.reverse) {
            context.onRouteStart({ x: start.x, y: start.y });
          }
          try {
            await followRoute(route, routeAlignmentStart);
          } catch (error) {
            safeStopMovement();
            if (error?.code === "ROUTE_BLOCKED") {
              const stateAfterBlock = getState();
              const actorAfterBlock = stateAfterBlock?.actor || stateAfterBlock?.player || null;
              trace("route-blocked", {
                blockedTile: error.blockedTile || null,
                position: actorAfterBlock ? { x: actorAfterBlock.tileX, y: actorAfterBlock.tileY } : null,
                routeStepIndex: error.routeStepIndex ?? null
              });
            }
            throw error;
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
        setMovementTarget(null);
        safeStopMovement();
      }
    }

    return Object.freeze({ moveTo });
  }

  namespace.AgentMovement = Object.freeze({ create });
})();
