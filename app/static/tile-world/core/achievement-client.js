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

  window.addEventListener("knowcraft:game-event", event => {
    const detail = event.detail || {};
    if (typeof detail.event !== "string" || !detail.event) return;
    const amount = Math.max(1, Math.floor(Number(detail.amount) || 1));
    queue = queue.then(() => send({ event: detail.event, amount }))
      .catch(error => console.error("[Knowcraft achievements]", error));
  });

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.AchievementClient = Object.freeze({ emit });
})();
