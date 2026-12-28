(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  const behaviors = Object.freeze({
    reconnaissance: Object.freeze({
      id: "reconnaissance",
      version: 2,
      action: "scout_area",
      steps: Object.freeze([
        "scan_at_current_position",
        "return_to_terminal",
        "report_result"
      ])
    }),
    area_reconnaissance: Object.freeze({
      id: "area_reconnaissance",
      version: 1,
      action: "scout_area",
      steps: Object.freeze([
        "travel_to_area_center",
        "scan_area",
        "return_to_terminal",
        "report_result"
      ])
    }),
    resource_gathering: Object.freeze({
      id: "resource_gathering",
      version: 1,
      action: "gather_resource",
      steps: Object.freeze([
        "travel_to_resource",
        "mine_resource",
        "return_to_terminal",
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