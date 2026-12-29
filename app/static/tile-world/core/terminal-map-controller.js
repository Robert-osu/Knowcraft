(() => {
  "use strict";

  const MAX_LEVEL = 4;

  function create({ frame, canvas, getMapGeometry, onLevelChange, onCellClick }) {
    let mapOffsetX = 0;
    let mapOffsetY = 0;
    let dragState = null;
    let level = 0;

    function applyMapOffset() {
      canvas.style.transform = "translate(-50%, -50%) translate3d(" + mapOffsetX + "px," + mapOffsetY + "px,0)";
    }

    frame.addEventListener("pointerdown", event => {
      if (event.button !== 0 || canvas.hidden || dragState) return;
      event.preventDefault();
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: mapOffsetX,
        offsetY: mapOffsetY,
        moved: false
      };
      frame.classList.add("is-dragging");
      frame.setPointerCapture(event.pointerId);
    });

    frame.addEventListener("pointermove", event => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      mapOffsetX = dragState.offsetX + event.clientX - dragState.startX;
      const deltaX = event.clientX - dragState.startX;
      const deltaY = event.clientY - dragState.startY;
      if (Math.hypot(deltaX, deltaY) > 5) dragState.moved = true;
      mapOffsetX = dragState.offsetY === undefined ? mapOffsetY : dragState.offsetY + deltaY;
      mapOffsetX = dragState.offsetX + deltaX;
      applyMapOffset();
    });

    function finishMapDrag(event) {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      const completedDrag = dragState;
      dragState = null;
      frame.classList.remove("is-dragging");
      if (!completedDrag.moved && typeof onCellClick === "function") {
        onCellClick(event.clientX, event.clientY);
      }
      if (frame.hasPointerCapture(event.pointerId)) frame.releasePointerCapture(event.pointerId);
    }

    frame.addEventListener("pointerup", finishMapDrag);
    frame.addEventListener("pointercancel", finishMapDrag);
    frame.addEventListener("lostpointercapture", event => {
      if (dragState && event.pointerId === dragState.pointerId) {
        dragState = null;
        frame.classList.remove("is-dragging");
      }
    });

    frame.addEventListener("wheel", event => {
      if (canvas.hidden || event.deltaY === 0) return;
      event.preventDefault();
      const nextLevel = Math.max(0, Math.min(MAX_LEVEL, level + (event.deltaY > 0 ? 1 : -1)));
      if (nextLevel === level) return;

      const geometry = typeof getMapGeometry === "function" ? getMapGeometry() : null;
      const canvasRect = canvas.getBoundingClientRect();
      const frameRect = frame.getBoundingClientRect();
      const anchor = geometry && canvasRect.width > 0 && canvasRect.height > 0
        ? {
          worldX: (geometry.left + ((event.clientX - canvasRect.left) / canvasRect.width) *
            geometry.width) * geometry.cellSpan,
          worldY: (geometry.top + ((event.clientY - canvasRect.top) / canvasRect.height) *
            geometry.height) * geometry.cellSpan,
          screenX: event.clientX - (frameRect.left + frameRect.width / 2),
          screenY: event.clientY - (frameRect.top + frameRect.height / 2)
        }
        : null;

      level = nextLevel;
      const prepared = typeof onLevelChange === "function" ? onLevelChange(level) : null;
      if (!anchor || !prepared || !canvas.width || !canvas.height) return;

      // Keep the exact world point under the cursor at the same screen position.
      const mapPointX = (anchor.worldX / prepared.cellSpan - prepared.left) * 64;
      const mapPointY = (anchor.worldY / prepared.cellSpan - prepared.top) * 64;
      mapOffsetX = anchor.screenX - (mapPointX - canvas.width / 2);
      mapOffsetY = anchor.screenY - (mapPointY - canvas.height / 2);
      applyMapOffset();
    }, { passive: false });

    function reset() {
      mapOffsetX = 0;
      mapOffsetY = 0;
      level = 0;
      applyMapOffset();
    }

    return Object.freeze({ reset, getLevel: () => level });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.TerminalMapController = Object.freeze({ create });
})();
