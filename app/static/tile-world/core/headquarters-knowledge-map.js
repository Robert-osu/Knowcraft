(() => {
  "use strict";
  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  function create(options = {}) {
    const sessionId = String(options.sessionId || "").trim();
    if (!sessionId) throw new TypeError("Headquarters knowledge map requires a world session id");
    const areas = new Map();
    const resources = new Map();
    return Object.freeze({
      sessionId, areas, resources,
      hasFreshSurvey(now = Date.now(), maxAgeMs = 600000) {
        for (const area of areas.values()) if (now - area.observedAt <= maxAgeMs) return true;
        return false;
      },
      clear() { areas.clear(); resources.clear(); }
    });
  }
  namespace.HeadquartersKnowledgeMap = Object.freeze({ create });
})();
