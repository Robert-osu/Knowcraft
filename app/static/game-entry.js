(() => {
  "use strict";

  const versionedScripts = [
    "/static/tile-world/core/tile-definition.js?v=tile-core-1",
    "/static/tile-world/core/texture-loader.js?v=tile-core-1",
    "/static/tile-world/core/tile-registry.js?v=tile-core-1",
    "/static/tile-world/core/tile-map.js?v=tile-map-revision-2",
    "/static/tile-world/core/tile-navigation.js?v=tile-navigation-1",
    "/static/tile-world/core/tile-variation-generator.js?v=tile-variation-1",
    "/static/tile-world/core/tile-renderer.js?v=obstacle-cache-diagnostics-2"
  ];

  // The experimental renderer bridge is opt-in and is not downloaded by the
  // normal game route. It is kept only for the explicit diagnostic preview.
  if (new URLSearchParams(window.location.search).get("rust-preview") === "1") {
    versionedScripts.push("/static/rust-renderer/tile-adapter.js?v=tile-map-bridge-1");
  }
  versionedScripts.push("/static/new-world.js?v=obstacle-scene-invalidation-2");

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = false;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Не удалось загрузить игровой модуль: " + src));
      document.head.append(script);
    });
  }

  async function start() {
    try {
      for (const src of versionedScripts) await loadScript(src);
      document.documentElement.dataset.gameReady = "true";
      window.dispatchEvent(new Event("knowcraft:game-ready"));
    } catch (error) {
      console.error("[Knowcraft game] Startup failed:", error);
      const notice = document.createElement("div");
      notice.id = "game-load-error";
      notice.setAttribute("role", "alert");
      notice.textContent = error.message || "Не удалось запустить игру.";
      document.body.append(notice);
    }
  }

  start();
})();
