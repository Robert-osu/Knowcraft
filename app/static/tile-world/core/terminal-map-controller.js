(() => {
  "use strict";

  const MAX_LEVEL = 4;

  function create({ frame, canvas, onLevelChange }) {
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
        offsetY: mapOffsetY
      };
      frame.classList.add("is-dragging");
      frame.setPointerCapture(event.pointerId);
    });

    frame.addEventListener("pointermove", event => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      mapOffsetX = dragState.offsetX + event.clientX - dragState.startX;
      mapOffsetY = dragState.offsetY + event.clientY - dragState.startY;
      applyMapOffset();
    });

    function finishMapDrag(event) {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      dragState = null;
      frame.classList.remove("is-dragging");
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
      level = nextLevel;
      if (typeof onLevelChange === "function") onLevelChange(level);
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
