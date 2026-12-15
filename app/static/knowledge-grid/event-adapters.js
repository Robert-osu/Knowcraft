/* Knowcraft background grid — browser and page event adapters. */
(() => {
  "use strict";
  function createEventAdapters({ window, document, pointer, reducedMotion, scheduler, viewport, flushPersistence }) {
    function onPointerMove(event) {
      if (event.pointerType === "touch" || reducedMotion.matches) return;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.active = true;
      scheduler.request();
    }
    function onPointerLeave() {
      pointer.active = false;
      scheduler.request();
    }
    function onPageExit() { flushPersistence(); }
    function onResize() { viewport.resize(); }
    function onThemeChange() {
      viewport.refreshTheme();
      scheduler.request();
    }
    function onVisibilityChange() {
      if (document.hidden) {
        scheduler.pause();
        flushPersistence();
      } else scheduler.request();
    }
    function onReducedMotionChange() {
      pointer.active = false;
      if (reducedMotion.matches) scheduler.renderOnce();
      else scheduler.request();
    }

    function attach() {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("pointerleave", onPointerLeave, { passive: true });
      window.addEventListener("pagehide", onPageExit);
      window.addEventListener("beforeunload", onPageExit);
      window.addEventListener("resize", onResize, { passive: true });
      window.addEventListener("knowcraft:theme-change", onThemeChange);
      document.addEventListener("visibilitychange", onVisibilityChange);
      reducedMotion.addEventListener?.("change", onReducedMotionChange);
    }

    function detach() {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("pagehide", onPageExit);
      window.removeEventListener("beforeunload", onPageExit);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("knowcraft:theme-change", onThemeChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      reducedMotion.removeEventListener?.("change", onReducedMotionChange);
    }

    return Object.freeze({ attach, detach });
  }
  window.KnowcraftGridEventAdapters = Object.freeze({ create: createEventAdapters });
})();
