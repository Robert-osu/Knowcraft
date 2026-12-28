(() => {
  "use strict";

  const endpoint = "/api/game/achievements/events";
  const observationEndpoint = "/api/knowledge-graph/game-observations";
  let queue = Promise.resolve();
  let observationQueue = Promise.resolve();

  async function send(detail) {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(detail)
    });
    if (!response.ok) throw new Error("Не удалось обработать игровое событие достижий");
    const result = await response.json();
    if (result.unlocked?.length) {
      window.dispatchEvent(new CustomEvent("knowcraft:achievements-unlocked", {
        detail: { achievements: result.unlocked }
      }));
    }
    return result;
  }

  async function sendObservation(data) {
    const response = await fetch(observationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event_id: data.eventId,
        world_session_id: data.worldSessionId,
        tile_x: data.tileX,
        tile_y: data.tileY,
        resource_id: data.resourceId,
        hit_points_remaining: data.hitPointsRemaining,
        max_hit_points: data.maxHitPoints,
        damage_dealt: data.damageDealt,
        depleted: data.depleted,
        observed_at: data.observedAt
      })
    });
    if (!response.ok) throw new Error("Не удалось сохранить наблюдение игрового мира");
    return response.json();
  }

  const gameEvents = window.KnowcraftTileWorld?.GameEvents;
  if (!gameEvents) throw new Error("GameEvents must be loaded before AchievementClient");

  gameEvents.on("mining.hit.observed", detail => {
    // Keep the achievement API's established event key while using the
    // typed mining event as the single source of truth.
    queue = queue.then(() => send({ event: "rock_hit", amount: detail.amount }))
      .catch(error => console.error("[Knowcraft achievements]", error));
    observationQueue = observationQueue.then(() => sendObservation(detail.data))
      .catch(error => console.error("[Knowcraft game observations]", error));
  });

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.AchievementClient = Object.freeze({});
})();
