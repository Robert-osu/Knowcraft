(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.getConfidenceLevel = function getConfidenceLevel(score) {
    if (score >= 0.62) return "high";
    if (score >= 0.34) return "medium";
    return "low";
  };
})();