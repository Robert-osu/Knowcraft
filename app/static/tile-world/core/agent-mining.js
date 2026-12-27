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
    const getState = options.getState || (() => null);
    const getControlRevision = options.getControlRevision || (() => 0);
    const findNearestResource = options.findNearestResource || (() => ({ found: false }));
    const moveTo = options.moveTo || (() => Promise.reject(new Error("Movement is unavailable")));
    const getPlayer = options.getPlayer || (() => null);
    const getTileIdAt = options.getTileIdAt || (() => null);
    const getResourceAtAnchor = options.getResourceAtAnchor || (target => {
      const tileId = getTileIdAt(target.x, target.y);
      return tileId ? { tileId, layerName: null, cell: null, revision: null } : null;
    });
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

    function waitUntilResourceRemoved(target, expectedResource, signal, revision) {
      // Measure the timeout in active simulation time. requestAnimationFrame is
      // suspended in background tabs; wall-clock time must not expire mining
      // while the world simulation itself is not advancing.
      let elapsedActiveMs = 0;
      let previousFrameTime = null;
      return new Promise((resolve, reject) => {
        let frameId = 0;
        let timerId = 0;
        let settled = false;
        let pollCount = 0;
        let lastDiagnosticAt = 0;
        let lastDiagnosticSignature = null;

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

          const currentResource = getResourceAtAnchor(target);
          pollCount += 1;
          const sameCell = expectedResource.cell
            ? currentResource?.cell === expectedResource.cell
            : currentResource?.cell == null;
          const sameResource = currentResource?.tileId === expectedResource.tileId
            && currentResource?.layerName === expectedResource.layerName
            && sameCell;
          const diagnostic = {
            target,
            pollCount,
            sameResource,
            sameCell,
            expected: {
              tileId: expectedResource.tileId,
              layerName: expectedResource.layerName,
              revision: expectedResource.revision ?? null,
              hasCellObject: Boolean(expectedResource.cell)
            },
            actual: currentResource ? {
              tileId: currentResource.tileId,
              layerName: currentResource.layerName,
              revision: currentResource.revision ?? null,
              hasCellObject: Boolean(currentResource.cell),
              resourcesTileId: currentResource.resourcesTileId ?? null,
              groundTileId: currentResource.groundTileId ?? null,
              generatedTileId: currentResource.generatedTileId ?? null,
              selectedSource: currentResource.selectedSource ?? null
            } : null,
            documentHidden: Boolean(document.hidden),
            miningMode: getState()?.activity?.mining ?? null
          };
          const signature = JSON.stringify(diagnostic);
          const now = performance.now();
          if (signature !== lastDiagnosticSignature || now - lastDiagnosticAt >= 1000) {
            trace("resource-check", diagnostic);
            lastDiagnosticSignature = signature;
            lastDiagnosticAt = now;
          }
          if (!sameResource) {
            trace("resource-identity-changed", {
              target,
              expected: { tileId: expectedResource.tileId, layerName: expectedResource.layerName, revision: expectedResource.revision ?? null },
              actual: currentResource ? { tileId: currentResource.tileId, layerName: currentResource.layerName, revision: currentResource.revision ?? null } : null
            });
            finish(null, { destroyed: true, target, expected: expectedResource, actual: currentResource });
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
              expectedId: expectedResource.tileId,
              actualResource: (() => {
                const current = getResourceAtAnchor(target);
                return current ? { tileId: current.tileId, layerName: current.layerName, revision: current.revision ?? null } : null;
              })(),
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
      const resourceIdentity = getResourceAtAnchor(found.target);
      const beforeId = resourceIdentity?.tileId || null;
      trace("target-found", {
        target: found.target, hitCell, approach: found.approach, path: found.path, cost: found.cost,
        tileId: beforeId, resourceLayer: resourceIdentity?.layerName || null,
        mapRevision: resourceIdentity?.revision ?? null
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
      const resourceBeforeStrike = getResourceAtAnchor(found.target);
      const identityStillMatches = resourceBeforeStrike?.tileId === resourceIdentity.tileId
        && resourceBeforeStrike?.layerName === resourceIdentity.layerName
        && (resourceIdentity.cell ? resourceBeforeStrike?.cell === resourceIdentity.cell : resourceBeforeStrike?.cell == null);
      if (!identityStillMatches) {
        trace("resource-changed-before-mining", {
          target: found.target,
          expected: { tileId: resourceIdentity.tileId, layerName: resourceIdentity.layerName },
          actual: resourceBeforeStrike ? { tileId: resourceBeforeStrike.tileId, layerName: resourceBeforeStrike.layerName } : null
        });
        throw new Error("The selected resource changed before mining began");
      }

      player.facingAngle = Math.atan2(-dx, dy);
      trace("adjacency-verified", {
        playerTile: { x: state.player.tileX, y: state.player.tileY },
        target: found.target, hitCell, resourceLayer: resourceIdentity.layerName || null,
        resourceRevision: resourceIdentity.revision ?? null, hit, dx, dy
      });
      assertActive(signal, revision);
      trace("mining-start-call");
      setMiningActive({
        requestId: context.requestId ?? null,
        taskId: context.taskId ?? null,
        target: found.target,
        hitCell,
        expectedTileId: resourceIdentity.tileId,
        expectedLayer: resourceIdentity.layerName
      });
      trace("mining-start-returned", {
        miningMode: getState()?.activity?.mining ?? null
      });

      try {
        trace("waiting-resource-removal", { target: found.target });
        const result = await waitUntilResourceRemoved(found.target, resourceIdentity, signal, revision);
        assertActive(signal, revision);
        trace("resource-removed", {
          target: found.target, hitCell, layerName: resourceIdentity.layerName || null,
          mapRevision: result.actual?.revision ?? null
        });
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
