"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.CurrentIslandHostAdapter = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  let activeHost = null;
  let selectedWorldId = "topdown-2d";

  function syncHost() {
    const island = typeof window !== "undefined" ? window.DevRoadmapIsland : null;
    const topDown = typeof window !== "undefined" ? window.DevRoadmapTopDownWorld : null;
    if (typeof island?.setProgrammerHost === "function") {
      island.setProgrammerHost(selectedWorldId === "island-3d" ? activeHost : null);
    }
    if (typeof topDown?.setProgrammerHost === "function") {
      topDown.setProgrammerHost(selectedWorldId === "topdown-2d" ? activeHost : null);
    }
  }

  if (typeof window !== "undefined") {
    const select = window.document?.getElementById("current-world-select");
    selectedWorldId = select?.value || "topdown-2d";
    window.addEventListener("knowcraft:current-world-change", event => {
      selectedWorldId = event.detail?.worldId === "island-3d" ? "island-3d" : "topdown-2d";
      syncHost();
    });
  }

  function setHost(element) {
    activeHost = typeof HTMLElement !== "undefined" && element instanceof HTMLElement ? element : null;
    syncHost();
    return true;
  }

  return Object.freeze({ setHost });
});
