(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  const listeners = new Map();

  function on(eventName, handler) {
    if (typeof eventName !== "string" || !eventName || typeof handler !== "function") {
      throw new TypeError("A game event name and handler are required");
    }
    const handlers = listeners.get(eventName) || new Set();
    handlers.add(handler);
    listeners.set(eventName, handlers);
    return () => {
      handlers.delete(handler);
      if (!handlers.size) listeners.delete(eventName);
    };
  }

  function emit(eventName, amount = 1, data = {}) {
    if (typeof eventName !== "string" || !eventName) return;
    const event = Object.freeze({
      event: eventName,
      amount: Math.max(1, Math.floor(Number(amount) || 1)),
      data: data && typeof data === "object" ? data : {}
    });
    for (const handler of [...(listeners.get(eventName) || [])]) {
      try { handler(event); }
      catch (error) { console.error("[Knowcraft game events]", error); }
    }
    window.dispatchEvent(new CustomEvent("knowcraft:game-event", { detail: event }));
  }

  namespace.GameEvents = Object.freeze({ on, emit });
})();
