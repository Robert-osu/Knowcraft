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
    const getState = options.getState || (() => null);
    const getControlRevision = options.getControlRevision || (() => 0);
    const findNearestResource = options.findNearestResource || (() => ({ found: false }));
    const moveTo = options.moveTo || (() => Promise.reject(new Error("Movement is unavailable")));
    const getPlayer = options.getPlayer || (() => null);
    const getTileIdAt = options.getTileIdAt || (() => null);
    const setMiningActive = options.setMiningActive || (() => {});
    const stopMining = options.stopMining || (() => {});
    const timeoutMs = Math.max(10000, Number(options.timeoutMs) || 180000);
    let diagnosticSequence = 0;
    let currentTraceContext = {};

    function trace(stage, details = {}) {
      const entry = {
        sequence: ++diagnosticSequence,
        stage,
        ...currentTraceContext,
        timestamp: new Date().toISOString(),
        ...details
      };
      actionTrace.record({ source: "agent-mining", ...entry });
      console.info("[KnowcraftAgentMining]", entry);
    }

    function assertActive(signal, revision) {
      if (signal?.aborted || getControlRevision() !== revision) {
        const error = new Error("Agent mining was interrupted");
        error.name = "AbortError";
        throw error;
      }
    }

    function waitUntilResourceRemoved(target, expectedId, signal, revision) {
      // Measure the timeout in active simulation time. requestAnimationFrame is
      // suspended in background tabs; wall-clock time must not expire mining
      // while the world simulation itself is not advancing.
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
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (error) reject(error);
          else resolve(value);
        };
        const onAbort = () => {
          const error = new Error("Agent mining was interrupted");
          error.name = "AbortError";
          finish(error);
        };
        const tick = timestamp => {
          if (settled) return;
          try {
            assertActive(signal, revision);
          } catch (error) {
            finish(error);
            return;
          }

          if (getTileIdAt(target.x, target.y) !== expectedId) {
            finish(null, { destroyed: true, target });
            return;
          }
          if (previousFrameTime !== null) {
            // Match the world's own frame-delta cap so background/throttled
            // frames cannot consume the mining timeout without simulation work.
            elapsedActiveMs += Math.max(0, Math.min(timestamp - previousFrameTime, 50));
          }
          previousFrameTime = timestamp;
          if (elapsedActiveMs >= timeoutMs) {
            trace("resource-removal-timeout", {
              target,
              expectedId,
              actualId: getTileIdAt(target.x, target.y),
              elapsedActiveMs,
              timeoutMs
            });
            finish(new Error("Mining timed out; the resource is still present"));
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

    async function mineNearest(args = {}, context = {}) {
      const signal = context.signal;
      const revision = context.controlRevision;
      currentTraceContext = {
        taskId: context.taskId ?? null,
        ...(context.traceContext && typeof context.traceContext === "object" ? context.traceContext : {})
      };
      trace("task-start", { revision, types: args.types || null });
      assertActive(signal, revision);

      const types = Array.isArray(args.types) && args.types.length
        ? args.types.filter(type => type === "crystal" || type === "rock")
        : ["crystal", "rock"];
      if (!types.length) throw new TypeError("mine requires at least one supported resource type");

      let state = getState();
      if (!state?.ready) throw new Error("World state is not ready");
      const found = findNearestResource(state.worldMap, {
        x: state.player.tileX,
        y: state.player.tileY
      }, types);

      if (!found.found) {
        throw new Error("No reachable resource found: " + (found.reason || "unknown"));
      }

      const expectedId = found.target.type === "crystal" ? "crystal-cluster" : "stone-cliff";
      const hitCell = found.hit || found.target;
      const beforeId = getTileIdAt(hitCell.x, hitCell.y);
      trace("target-found", {
        target: found.target,
        approach: found.approach,
        path: found.path,
        cost: found.cost,
        tileId: beforeId
      });
      if (beforeId !== expectedId) throw new Error("The selected resource is no longer there");

      trace("move-start", { approach: found.approach, cost: found.cost });
      await moveTo({ x: found.approach.x, y: found.approach.y }, {
        signal,
        controlRevision: revision,
        taskId: context.taskId ?? null,
        traceContext: context.traceContext || null
      });
      trace("move-complete");
      assertActive(signal, revision);

      state = getState();
      const player = getPlayer();
      if (!state?.ready || !player) throw new Error("Player state is unavailable after movement");
      // The resource anchor may be above or beside its mineable base.
      // Face the collision cell selected by the target finder, not the artwork origin.
      const hit = found.hit || found.target;
      const dx = hit.x - state.player.tileX;
      const dy = hit.y - state.player.tileY;
      if (Math.abs(dx) + Math.abs(dy) !== 1) {
        throw new Error("The robot did not reach a valid mining position");
      }
      if (getTileIdAt(hitCell.x, hitCell.y) !== expectedId) {
        throw new Error("The selected resource changed before mining began");
      }

      player.facingAngle = Math.atan2(-dx, dy);
      trace("adjacency-verified", {
        playerTile: { x: state.player.tileX, y: state.player.tileY },
        target: found.target,
        hit,
        dx,
        dy
      });
      assertActive(signal, revision);
      trace("mining-start-call");
      setMiningActive();
      trace("mining-start-returned", {
        miningMode: getState()?.activity?.mining ?? null
      });

      try {
        trace("waiting-resource-removal", { target: found.target });
        const result = await waitUntilResourceRemoved(
          hitCell,
          expectedId,
          signal,
          revision
        );
        assertActive(signal, revision);
        trace("resource-removed", { target: found.target });
        return {
          mined: true,
          resource: found.target.type,
          tile: { x: found.target.x, y: found.target.y },
          approach: found.approach,
          movementSteps: found.cost,
          ...result
        };
      } catch (error) {
        trace("task-error", {
          name: error?.name || "Error",
          message: error?.message || String(error)
        });
        throw error;
      } finally {
        if (!signal?.aborted && getControlRevision() === revision) {
          trace("stop-mining-call");
          await stopMining();
          trace("stop-mining-returned");
        }
      }
    }

    return Object.freeze({ mineNearest });
  }

  namespace.AgentMining = Object.freeze({ create });
})();
