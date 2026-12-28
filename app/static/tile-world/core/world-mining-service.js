(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const miningAction = options.miningAction;
    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const getTileWorld = typeof options.getTileWorld === "function" ? options.getTileWorld : () => null;
    const tileIdFor = typeof options.tileIdFor === "function" ? options.tileIdFor : () => "earth";
    const durabilityState = options.durabilityState;
    const effects = Array.isArray(options.effects) ? options.effects : [];
    const onObstacleChanged = typeof options.onObstacleChanged === "function" ? options.onObstacleChanged : () => {};
    const invalidateGroundChunk = typeof options.invalidateGroundChunk === "function" ? options.invalidateGroundChunk : () => {};
    const getDamagePerHit = typeof options.getDamagePerHit === "function" ? options.getDamagePerHit : () => 1;
    const getTraceContext = typeof options.getTraceContext === "function" ? options.getTraceContext : () => ({});
    const getAgentMiner = typeof options.getAgentMiner === "function" ? options.getAgentMiner : () => null;
    const recordActionTrace = typeof options.recordActionTrace === "function" ? options.recordActionTrace : () => {};
    const setPower = typeof options.setPower === "function" ? options.setPower : () => {};
    const gameEvents = namespace.GameEvents;

    if (!miningAction || typeof miningAction.strike !== "function" || !durabilityState) {
      throw new TypeError("World mining service requires mining action and durability state");
    }

    function startMining(onComplete, actor = null, onDiagnostic = null, actorContext = null) {
      const miningActor = actor || getPlayer();
      const traceContext = getTraceContext() || {};
      gameEvents?.publish?.("mining.strike.requested", {
        worldSessionId: options.worldSessionId || window.KnowcraftWorldSessionId || null,
        traceContext
      });
      const hitMineable = miningAction.strike({
        player: miningActor,
        tileWorld: getTileWorld(),
        tileIdFor,
        durabilityState,
        effects,
        onObstacleChanged,
        invalidateGroundChunk,
        damagePerHit: getDamagePerHit(miningActor),
        onComplete,
        onDiagnostic: diagnostic => {
          const traceContext = getTraceContext() || {};
          recordActionTrace({
            source: "mining-action",
            ...traceContext,
            ...diagnostic,
            timestamp: new Date().toISOString()
          });
          if (diagnostic.stage === "strike-resolved") {
            gameEvents?.publish?.("mining.strike.resolved", { diagnostic, traceContext });
            if (miningActor === getPlayer()) getAgentMiner()?.notifyStrikeResolved(diagnostic, traceContext);
          }
          onDiagnostic?.(diagnostic);
        },
        onObservation: observation => {
          // Bot mining is world simulation, not a player achievement action.
          if (miningActor !== getPlayer()) return;
          const enrichedObservation = {
            ...observation,
            worldSessionId: options.worldSessionId || window.KnowcraftWorldSessionId || null,
            eventId: globalThis.crypto?.randomUUID?.()
              || ("event-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2)),
            observedAt: new Date().toISOString()
          };
          gameEvents?.publish?.("mining.hit.observed", enrichedObservation);
          if (enrichedObservation.depleted) {
            gameEvents?.publish?.("mining.resource.depleted", enrichedObservation);
          }
        }
      });
      if (typeof onComplete === "function" &&
          !effects.some(effect => effect.onComplete === onComplete)) {
        // A strike without a valid facing direction creates no effect to complete.
        // Release the controller callback instead of leaving the mining cycle pending.
        onComplete();
      }
      if (hitMineable) {
        const isPlayer = miningActor === getPlayer();
        const baseId = String(actorContext?.baseId || "");
        const actorId = String(actorContext?.actorId || "");
        const awardUrl = isPlayer
          ? "/api/game/skills/rock_destruction/award"
          : (baseId && actorId
            ? `/api/game/bases/${encodeURIComponent(baseId)}/actors/${encodeURIComponent(actorId)}/skills/rock_destruction/award`
            : null);
        if (awardUrl) {
          fetch(awardUrl, { method: "POST" })
            .then(response => {
              if (!response.ok) throw new Error("Не удалось начислить опыт навыка");
              return response.json();
            })
            .then(data => {
              if (isPlayer) {
                setPower(data.power);
              } else if (Number.isFinite(Number(data.power))) {
                miningActor.attributes = {
                  ...(miningActor.attributes || {}),
                  power: Number(data.power)
                };
              }
            })
            .catch(error => console.error("[2D world] Skill XP award failed:", error));
        }
      }
    }

    return Object.freeze({ startMining });
  }

  namespace.WorldMiningService = Object.freeze({ create });
})();