(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const holder = options.holder;
    const canvas = options.canvas;
    const uiCanvas = options.uiCanvas;
    const originalNextSibling = options.originalNextSibling || null;
    const createViewport = options.createViewport;
    const resize = typeof options.resize === "function" ? options.resize : () => {};
    const isActive = typeof options.isActive === "function" ? options.isActive : () => true;
    const isReady = typeof options.isReady === "function" ? options.isReady : () => true;
    const onViewportReady = typeof options.onViewportReady === "function" ? options.onViewportReady : () => {};
    const onViewportError = typeof options.onViewportError === "function" ? options.onViewportError : () => {};
    const isStandalone = Boolean(options.isStandalone);
    const zoomStorageKey = options.zoomStorageKey || "";
    const onClose = typeof options.onClose === "function" ? options.onClose : () => {};
    const onZoomStateChange = typeof options.onZoomStateChange === "function" ? options.onZoomStateChange : () => {};
    const onActiveViewportChange = typeof options.onActiveViewportChange === "function" ? options.onActiveViewportChange : () => {};
    const onZoomViewportCreated = typeof options.onZoomViewportCreated === "function" ? options.onZoomViewportCreated : () => {};

    if (!holder || !canvas || !uiCanvas || typeof createViewport !== "function") {
      throw new TypeError("World viewport lifecycle requires holder, canvases and createViewport");
    }

    let overlay = null;
    let gameFrame = null;
    let zoomCanvas = null;
    let zoomViewport = null;
    let zoomed = false;
    let resizeObserver = null;
    let hostResizeObserver = null;
    let hostLayoutObserver = null;
    let activeViewport = holder;
    let achievementsModule = null;
    let skillsModule = null;

    let assistantModule = null;
    let actionButtonsModule = null;

    function setZoomed(value) {
      zoomed = Boolean(value);
      onZoomStateChange(zoomed);
    }

    function shouldRestoreExpandedView() {
      if (isStandalone) return true;
      try { return localStorage.getItem(zoomStorageKey) === "true"; }
      catch (_) { return false; }
    }



    function createOverlay() {
      overlay = document.createElement("div");
      overlay.className = "island-zoom-overlay";
      overlay.dataset.worldViewport = "topdown-2d";
      overlay.hidden = true;

      gameFrame = document.createElement("div");
      gameFrame.className = "island-game-frame";
      gameFrame.dataset.gameFrame = "topdown-2d";

      const mapBackground = document.createElement("img");
      mapBackground.className = "island-map-background";
      mapBackground.src = "/static/worlds/2d/ui/map/bg.png";
      mapBackground.alt = "";
      mapBackground.setAttribute("aria-hidden", "true");

      const mapViewport = document.createElement("div");
      mapViewport.className = "island-map-viewport";
      mapViewport.setAttribute("data-map-viewport", "topdown-2d");

      const mapBorder = document.createElement("img");
      mapBorder.className = "island-map-border";
      mapBorder.src = "/static/worlds/2d/ui/map/border.png";
      mapBorder.alt = "";
      mapBorder.setAttribute("aria-hidden", "true");

      gameFrame.append(mapBackground, mapViewport);
      zoomCanvas = document.createElement("canvas");
      zoomCanvas.className = "island-viewport-canvas";
      zoomCanvas.setAttribute("aria-label", "Новый мир, увеличенный вид сверху");
      mapViewport.append(zoomCanvas);
      zoomViewport = createViewport(zoomCanvas);
      onZoomViewportCreated(zoomCanvas, zoomViewport);
      gameFrame.append(mapBorder);
      assistantModule?.moveTo(gameFrame);
      skillsModule = namespace.WorldSkillsDialog.create({ gameFrame, gameEvents: namespace.GameEvents });
      achievementsModule = namespace.WorldAchievementsDialog.create({ gameFrame });

      overlay.dataset.appModal = "";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Новый мир");

      const close = document.createElement("button");
      close.className = "island-zoom-close";
      close.type = "button";
      close.setAttribute("aria-label", "Закрыть мир");
      // The standalone game has no website exit control.
      close.hidden = isStandalone;

      actionButtonsModule = namespace.WorldGameActionButtons.create({
        gameFrame,
        skillsModule,
        achievementsModule
      });
      overlay.append(close, gameFrame);
      document.body.append(overlay);

      close.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        closeZoom();
      });
      overlay.addEventListener("pointerdown", event => {
        if (event.target === overlay) closeZoom();
      });
      document.addEventListener("keydown", handleEscape);

      if ("ResizeObserver" in window) {
        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(overlay);
        resizeObserver.observe(gameFrame);
      }
    }

    function handleEscape(event) {
      if (event.key === "Escape" && skillsModule?.isOpen()) {
        event.preventDefault();
        skillsModule.close();
        return;
      }
      if (event.key === "Escape" && achievementsModule?.isOpen()) {
        event.preventDefault();
        achievementsModule.close();
        return;
      }
      if (event.key === "Escape" && zoomed) {
        event.preventDefault();
        // Escape must not navigate away from the standalone game.
        if (isStandalone) return;
        closeZoom();
      }
    }

    function openZoom() {
      if (!isReady()) return false;
      if (!overlay) createOverlay();
      setZoomed(true);
      if (!isStandalone) {
        try { localStorage.setItem(zoomStorageKey, "true"); } catch (_) { /* Storage may be unavailable. */ }
      }
      overlay.hidden = false;
      overlay.setAttribute("aria-modal", "true");
      activeViewport = gameFrame;
      onActiveViewportChange(activeViewport);
      if (window.AppModalManager) window.AppModalManager.open(overlay);
      document.body.classList.add("island-zoom-open");

      try {
        resize();
      } catch (error) {
        onViewportError(error);
        return false;
      }
      requestAnimationFrame(() => {
        if (!zoomed || !gameFrame?.isConnected) return;
        try {
          resize();
          requestAnimationFrame(() => {
            if (!zoomed || !gameFrame?.isConnected) return;
            try {
              if (resize() === false) {
                onViewportError(new Error("Не удалось отрисовать первый кадр игрового мира."));
                return;
              }
              onViewportReady();
            } catch (error) {
              onViewportError(error);
            }
          });
        } catch (error) {
          onViewportError(error);
        }
      });
      overlay.querySelector("button")?.focus();
    }

    function closeZoom() {
      if (isStandalone) {
        try { localStorage.removeItem(zoomStorageKey); } catch (_) { /* Storage may be unavailable. */ }
        window.location.replace("/");
        return;
      }
      if (!zoomed || !overlay) return;

      skillsModule?.close();
      achievementsModule?.close();
      setZoomed(false);
      try { localStorage.removeItem(zoomStorageKey); } catch (_) { /* Storage may be unavailable. */ }
      overlay.hidden = true;
      overlay.classList.remove("is-open");
      overlay.removeAttribute("aria-modal");
      document.body.classList.remove("island-zoom-open");

      activeViewport = holder;
      assistantModule?.moveTo(holder);
      onActiveViewportChange(activeViewport);

      try {
        if (window.AppModalManager) window.AppModalManager.close(overlay);
      } catch (error) {
        console.error("[2D world] Modal manager close failed:", error);
      }

      onClose();
      try {
        resize();
      } catch (error) {
        console.error("[2D world] Redraw after closing failed:", error);
      }
      holder.querySelector(".sidebar-island-expand")?.focus();
    }

    function handleExpandClick(event) {
      const button = event.target instanceof Element
        ? event.target.closest(".sidebar-island-expand")
        : null;
      if (!button || !isActive()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openZoom();
    }

    function setProgrammerHost(host) {
      if (zoomed) {
        if (host instanceof HTMLElement) closeZoom();
        else {
          resize();
          return;
        }
      }
      const nextViewport = host instanceof HTMLElement ? host : holder;
      if (hostResizeObserver && activeViewport) hostResizeObserver.unobserve(activeViewport);
      activeViewport = nextViewport;
      onActiveViewportChange(activeViewport);
      canvas.style.display = "block";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      if (nextViewport === holder) {
        holder.insertBefore(canvas, originalNextSibling);
        holder.insertBefore(uiCanvas, canvas.nextSibling);
      } else {
        nextViewport.append(canvas, uiCanvas);
      }
      if (hostResizeObserver) hostResizeObserver.observe(activeViewport);
      resize();
    }

    function restoreExpandedView() {
      if (!isReady() || !shouldRestoreExpandedView() || !isActive() || zoomed) return;
      requestAnimationFrame(() => {
        if (isReady() && shouldRestoreExpandedView() && isActive() && !zoomed) openZoom();
      });
    }

    function handleWorldChange(event) {
      const active = isStandalone || event.detail?.worldId === "topdown-2d";
      assistantModule?.setWorldActive(active);
      canvas.hidden = !active;
      uiCanvas.hidden = !active;
      if (zoomed && !active) closeZoom();
      return { active, zoomed };
    }

    assistantModule = namespace.WorldAssistantWidget.create({ holder, isActive });
    document.addEventListener("click", handleExpandClick, true);
    if ("ResizeObserver" in window) {
      hostResizeObserver = new ResizeObserver(resize);
      hostResizeObserver.observe(holder);
      hostLayoutObserver = new ResizeObserver(() => {
        if (!zoomed) resize();
      });
      hostLayoutObserver.observe(holder);
    }
    window.addEventListener("resize", resize, { passive: true });
    window.addEventListener("pageshow", restoreExpandedView);

    return {
      open: openZoom,
      close: closeZoom,
      isZoomed: () => zoomed,
      getGameFrame: () => gameFrame,
      getActiveViewport: () => activeViewport,
      setSkillProgress: (...args) => skillsModule?.setProgress(...args),
      setAssistantAnimationEnabled: enabled => assistantModule?.setAnimationEnabled(enabled),
      setAssistantMessage: (...args) => assistantModule?.setMessage(...args),
      setProgrammerHost,
      restoreExpandedView,
      handleWorldChange,
      destroy() {
        document.removeEventListener("click", handleExpandClick, true);
        document.removeEventListener("keydown", handleEscape);
        assistantModule?.destroy();
        assistantModule = null;
        actionButtonsModule?.destroy();
        actionButtonsModule = null;
        skillsModule?.destroy();
        skillsModule = null;
        achievementsModule?.destroy();
        achievementsModule = null;
        window.removeEventListener("resize", resize);
        window.removeEventListener("pageshow", restoreExpandedView);
        resizeObserver?.disconnect();
        hostResizeObserver?.disconnect();
        hostLayoutObserver?.disconnect();
        overlay?.remove();
      }
    };
  }

  namespace.WorldViewportLifecycle = Object.freeze({ create });
})();