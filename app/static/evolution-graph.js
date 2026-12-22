(() => {
  "use strict";

  const viewport = document.getElementById("graph-viewport");
  const scene = document.getElementById("graph-scene");
  const zoomValue = document.getElementById("zoom-value");
  const zoomIn = document.getElementById("zoom-in");
  const zoomOut = document.getElementById("zoom-out");
  const zoomReset = document.getElementById("zoom-reset");
  const fullscreen = document.getElementById("fullscreen");

  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  let pointer = null;

  function renderTransform() {
    scene.style.transform =
      `translate(calc(-50% + ${offsetX}px), calc(-50% + ${offsetY}px)) scale(${scale})`;
    zoomValue.textContent = `${Math.round(scale * 100)}%`;
  }

  function setZoom(nextScale) {
    scale = Math.max(0.55, Math.min(1.8, nextScale));
    renderTransform();
  }

  zoomIn.addEventListener("click", () => setZoom(scale + 0.1));
  zoomOut.addEventListener("click", () => setZoom(scale - 0.1));
  zoomReset.addEventListener("click", () => {
    scale = 1;
    offsetX = 0;
    offsetY = 0;
    renderTransform();
  });

  viewport.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.target.closest("button, a")) return;
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, ox: offsetX, oy: offsetY };
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add("is-panning");
  });

  viewport.addEventListener("pointermove", event => {
    if (!pointer || pointer.id !== event.pointerId) return;
    offsetX = pointer.ox + event.clientX - pointer.x;
    offsetY = pointer.oy + event.clientY - pointer.y;
    renderTransform();
  });

  function stopPan(event) {
    if (!pointer || (event && pointer.id !== event.pointerId)) return;
    pointer = null;
    viewport.classList.remove("is-panning");
  }
  viewport.addEventListener("pointerup", stopPan);
  viewport.addEventListener("pointercancel", stopPan);
  viewport.addEventListener("lostpointercapture", stopPan);

  viewport.addEventListener("wheel", event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    setZoom(scale + (event.deltaY < 0 ? 0.06 : -0.06));
  }, { passive: false });

  fullscreen.addEventListener("click", async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
      else await document.exitFullscreen();
    } catch (error) {
      console.error("[Evolution graph] Fullscreen request failed:", error);
    }
  });

  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  });

  renderTransform();
})();