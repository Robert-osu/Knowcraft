(() => {
  "use strict";

  function create({ frame, canvas }) {
    let mapOffsetX = 0;
    let mapOffsetY = 0;
    let dragState = null;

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

    function reset() {
      mapOffsetX = 0;
      mapOffsetY = 0;
      applyMapOffset();
    }

    return Object.freeze({ reset });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.TerminalMapController = Object.freeze({ create });
})();
