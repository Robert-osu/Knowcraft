(() => {
  "use strict";

  const endpoint = "/api/game/achievements/events";
  let queue = Promise.resolve();

  function emit(event, amount = 1) {
    const detail = { event, amount };
    window.dispatchEvent(new CustomEvent("knowcraft:game-event", { detail }));
  }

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

  const gameEvents = window.KnowcraftTileWorld?.GameEvents;
  if (!gameEvents) throw new Error("GameEvents must be loaded before AchievementClient");

  gameEvents.on("rock_hit", detail => {
    queue = queue.then(() => send({ event: detail.event, amount: detail.amount }))
      .catch(error => console.error("[Knowcraft achievements]", error));
  });

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.AchievementClient = Object.freeze({ emit });
})();
