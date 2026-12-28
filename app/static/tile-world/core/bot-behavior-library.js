(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  const behaviors = Object.freeze({
    reconnaissance: Object.freeze({
      id: "reconnaissance",
      version: 3,
      action: "scout_area",
      steps: Object.freeze([
        "scan_at_current_position",
        "return_to_headquarters",
        "report_result"
      ])
    }),
    area_reconnaissance: Object.freeze({
      id: "area_reconnaissance",
      version: 3,
      action: "scout_area",
      steps: Object.freeze([
        "travel_to_scan_cell",
        "scan_area",
        "return_to_headquarters",
        "report_result"
      ])
    }),
    resource_gathering: Object.freeze({
      id: "resource_gathering",
      version: 2,
      action: "gather_resource",
      steps: Object.freeze([
        "travel_to_resource",
        "mine_resource",
        "return_to_headquarters",
        "report_result"
      ])
    })
  });

  function get(id) {
    const behavior = behaviors[String(id || "")];
    return behavior || null;
  }

  function getForAction(action) {
    return Object.values(behaviors).find(behavior => behavior.action === String(action || "")) || null;
  }

  namespace.BotBehaviorLibrary = Object.freeze({
    get,
    getForAction,
    list: () => Object.values(behaviors).map(behavior => ({
      id: behavior.id,
      version: behavior.version,
      action: behavior.action,
      steps: [...behavior.steps]
    }))
  });
})();