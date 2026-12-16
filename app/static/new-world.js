(() => {
  "use strict";

  const canvas = document.getElementById("sidebar-world-canvas");
  const holder = canvas?.closest(".sidebar-island");
  if (!canvas || !holder) return;

  const STORAGE_KEY = "knowcraft-current-world";
  const GROUND_COLOR = "#78945f";
  const context = canvas.getContext("2d", { alpha: false });
  const originalNextSibling = canvas.nextSibling;
  let activeViewport = holder;
  let overlay = null;
  let zoomed = false;
  let resizeObserver = null;
  let hostResizeObserver = null;

  function isActive() {
    try { return localStorage.getItem(STORAGE_KEY) !== "island-3d"; }
    catch (_) { return true; }
  }

  function resize() {
    if (!context || !activeViewport) return;
    const rect = activeViewport.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = GROUND_COLOR;
    context.fillRect(0, 0, width, height);
  }

  function createOverlay() {
    overlay = document.createElement("div");
    overlay.className = "island-zoom-overlay";
    overlay.hidden = true;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Новый мир");
    const close = document.createElement("button");
    close.className = "island-zoom-close";
    close.type = "button";
    close.setAttribute("aria-label", "Закрыть мир");
    overlay.append(close);
    document.body.append(overlay);
    close.addEventListener("click", closeZoom);
    overlay.addEventListener("pointerdown", event => {
      if (event.target === overlay) closeZoom();
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && zoomed) closeZoom();
    });
    if ("ResizeObserver" in window) {
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(overlay);
    }
  }

  function openZoom() {
    if (!overlay) createOverlay();
    zoomed = true;
    overlay.hidden = false;
    canvas.style.width = "";
    canvas.style.height = "";
    overlay.append(canvas);
    activeViewport = overlay;
    document.body.classList.add("island-zoom-open");
    resize();
    overlay.querySelector("button")?.focus();
  }

  function closeZoom() {
    if (!zoomed || !overlay) return;
    zoomed = false;
    holder.insertBefore(canvas, originalNextSibling);
    activeViewport = holder;
    overlay.hidden = true;
    document.body.classList.remove("island-zoom-open");
    resize();
    holder.querySelector(".sidebar-island-expand")?.focus();
  }

  document.addEventListener("click", event => {
    const button = event.target instanceof Element
      ? event.target.closest(".sidebar-island-expand")
      : null;
    if (!button || !isActive()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openZoom();
  }, true);

  if ("ResizeObserver" in window) {
    hostResizeObserver = new ResizeObserver(resize);
    hostResizeObserver.observe(holder);
    const observer = new ResizeObserver(() => {
      if (!zoomed) resize();
    });
    observer.observe(holder);
  }
  window.addEventListener("resize", resize, { passive: true });

  function setProgrammerHost(host) {
    if (zoomed) closeZoom();
    const nextViewport = host instanceof HTMLElement ? host : holder;
    if (hostResizeObserver && activeViewport) hostResizeObserver.unobserve(activeViewport);
    activeViewport = nextViewport;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    if (nextViewport === holder) holder.insertBefore(canvas, originalNextSibling);
    else nextViewport.append(canvas);
    if (hostResizeObserver) hostResizeObserver.observe(activeViewport);
    resize();
  }

  window.DevRoadmapTopDownWorld = window.DevRoadmapTopDownWorld || {};
  window.DevRoadmapTopDownWorld.setProgrammerHost = setProgrammerHost;

  window.addEventListener("knowcraft:current-world-change", event => {
    const active = event.detail?.worldId === "topdown-2d";
    canvas.hidden = !active;
    if (zoomed && !active) closeZoom();
    if (active && !zoomed) requestAnimationFrame(resize);
  });
  canvas.hidden = !isActive();
  holder.classList.toggle("is-2d-world", isActive());
  requestAnimationFrame(resize);
})();
