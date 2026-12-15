/* Knowcraft background grid — startup orchestration. */
(() => {
  "use strict";
  function createBootstrap({ graphModel, graphPersistence, spiderRuntime, renderer, getViewport }) {
    function initializeGraph() {
      const { width, height } = getViewport();
      const restored = graphPersistence.restoreGraph();
      if (restored) {
        renderer.syncGraph();
      } else {
        graphModel.buildGraph({
          width,
          height,
          refreshCrowdedCandidate: spiderRuntime.refreshCrowdedCandidate
        });
        renderer.syncGraph();
        graphPersistence.saveInitialGraph();
      }

      const saved = graphPersistence.restoredFromStorage
        ? graphPersistence.readSpiderCheckpoints() : [];
      const ids = saved.map(item => item?.nodeId);
      const complete = ids.length === 3 &&
        ids.every(Number.isInteger) &&
        new Set(ids).size === 3 &&
        ids.every(id => graphModel.nodes.some(node => node.id === id));

      spiderRuntime.start();
      if (!complete && spiderRuntime.agents.length === 3) {
        spiderRuntime.saveCheckpoints();
      }
    }

    return Object.freeze({ initializeGraph });
  }
  window.KnowcraftGridBootstrap = Object.freeze({ create: createBootstrap });
})();
