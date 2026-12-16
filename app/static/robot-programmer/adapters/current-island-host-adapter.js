"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.CurrentIslandHostAdapter = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function setHost(element) {
    const island = typeof window !== "undefined" ? window.DevRoadmapIsland : null;
    if (typeof island?.setProgrammerHost !== "function") return false;
    island.setProgrammerHost(element || null);
    return true;
  }

  return Object.freeze({ setHost });
});
