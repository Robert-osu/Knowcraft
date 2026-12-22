(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  // Single owner for active-turn identity, interruption and compound replies.
  root.createTurnController = function createTurnController() {
    let requestId = 0;
    let responseCollector = null;
    let currentTurnAllowsResponse = true;

    return Object.freeze({
      beginRequest() { requestId += 1; return requestId; },
      invalidate() { requestId += 1; return requestId; },
      getRequestId() { return requestId; },
      isCurrent(value) { return value === requestId; },
      getResponseCollector() { return responseCollector; },
      setResponseCollector(value) { responseCollector = value || null; return responseCollector; },
      clearResponseCollector(expected) {
        if (responseCollector === expected) responseCollector = null;
      },
      allowsResponse() { return currentTurnAllowsResponse; },
      setResponseAllowed(value) { currentTurnAllowsResponse = value !== false; }
    });
  };
})();
