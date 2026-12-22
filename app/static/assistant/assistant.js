(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  // Wait until the Russian grammar API is actually registered before asking
  // the adapter to inspect coverage. assistant.js may be loaded before the
  // game's ordered script bundle, so script onload alone is not sufficient.
  if (!root.gfRglAdapterReady) {
    root.gfRglAdapterReady = (async () => {
      if (!root.russianGrammar) {
        await new Promise(resolve => {
          window.addEventListener("knowcraft:russian-grammar-ready", resolve, { once: true });
        });
      }
      if (!root.russianGrammar) {
        throw new Error("Knowcraft Russian grammar API did not become available.");
      }
      if (!root.gfRglAdapter) {
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "/static/assistant/engine/gf-rgl-adapter.js?v=155";
          script.onload = resolve;
          script.onerror = () => reject(new Error("GF RGL adapter failed to load."));
          document.head.appendChild(script);
        });
      }
      const adapter = root.gfRglAdapter || null;
      if (!adapter?.loadCoverage) {
        throw new Error("GF RGL adapter API is unavailable.");
      }
      root.gfRglCoverage = await adapter.loadCoverage();
      console.info("[Knowcraft assistant] GF RGL coverage inventory loaded.", root.gfRglCoverage.counts);
      return adapter;
    })();
  }
  root.createAssistantSessionCoordinator();

})();
