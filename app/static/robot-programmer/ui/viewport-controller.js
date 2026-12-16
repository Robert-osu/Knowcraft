"use strict";

(function (root, factory) {
  let geometry = root?.RobotProgrammerCore?.ViewportGeometry || null;
  if (typeof module !== "undefined" && module.exports) {
    geometry = geometry || require("./viewport-geometry.js");
    module.exports = factory(geometry);
  } else {
    const api = factory(geometry);
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.ViewportController = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (ViewportGeometry) {
  function create(options = {}) {
    const {
      workspace, viewport, minimap, minimapSvg, zoomSlider, zoomValue,
      getNodes, getZoom, setZoomValue, draw, renderMinimap,
      documentRef = typeof document !== "undefined" ? document : null,
      windowRef = typeof window !== "undefined" ? window : null,
      storage = typeof localStorage !== "undefined" ? localStorage : null,
      storageKey = "knowcraft:programmer-camera:v1"
    } = options;

    const minZoom = 0.4;
    const maxZoom = 1.5;
    let savedCamera = null;
    let restoringCamera = false;
    let cameraSaveTimer = null;
    let destroyed = false;
    let panState = null;
    let minimapDragging = false;
    let minimapPointerId = null;

    try {
      const raw = storage?.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Number.isFinite(parsed.centerX) &&
          Number.isFinite(parsed.centerY) && Number.isFinite(parsed.zoom)) {
        savedCamera = {
          centerX: parsed.centerX,
          centerY: parsed.centerY,
          zoom: ViewportGeometry.clampZoom(parsed.zoom, minZoom, maxZoom)
        };
      }
    } catch (error) {
      // Corrupt camera state must not prevent the editor from opening.
    }

    function setZoom(nextZoom, anchorX, anchorY) {
      if (!viewport) return getZoom();
      const next = ViewportGeometry.clampZoom(nextZoom, minZoom, maxZoom);
      const old = getZoom();
      if (Math.abs(next - old) < 0.001) return old;
      const rect = viewport.getBoundingClientRect();
      const x = anchorX ?? rect.left + viewport.clientWidth / 2;
      const y = anchorY ?? rect.top + viewport.clientHeight / 2;
      const scroll = ViewportGeometry.scrollForZoom({
        scrollLeft: viewport.scrollLeft,
        scrollTop: viewport.scrollTop,
        localX: x - rect.left,
        localY: y - rect.top,
        oldZoom: old,
        newZoom: next
      });
      setZoomValue(next);
      workspace.style.zoom = String(next);
      viewport.scrollLeft = scroll.scrollLeft;
      viewport.scrollTop = scroll.scrollTop;
      if (zoomSlider) zoomSlider.value = String(Math.round(next * 100));
      if (zoomValue) zoomValue.textContent = Math.round(next * 100) + "%";
      draw();
      return next;
    }

    function saveCameraState() {
      if (destroyed || restoringCamera || !viewport || viewport.clientWidth <= 0) return;
      savedCamera = {
        centerX: (viewport.scrollLeft + viewport.clientWidth / 2) / getZoom(),
        centerY: (viewport.scrollTop + viewport.clientHeight / 2) / getZoom(),
        zoom: getZoom()
      };
      try {
        storage?.setItem(storageKey, JSON.stringify(savedCamera));
      } catch (error) {
        // Storage can be unavailable in private browsing; camera remains usable.
      }
    }

    function centerViewportOnWorkspace() {
      if (!viewport || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) return false;
      const nodes = getNodes();
      const bounds = nodes.reduce((area, node) => ({
        left: Math.min(area.left, node.offsetLeft),
        top: Math.min(area.top, node.offsetTop),
        right: Math.max(area.right, node.offsetLeft + node.offsetWidth),
        bottom: Math.max(area.bottom, node.offsetTop + node.offsetHeight)
      }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
      if (!Number.isFinite(bounds.left)) return false;
      const target = ViewportGeometry.centerScroll({
        bounds,
        zoom: getZoom(),
        clientWidth: viewport.clientWidth,
        clientHeight: viewport.clientHeight,
        scrollWidth: workspace.scrollWidth,
        scrollHeight: workspace.scrollHeight
      });
      viewport.scrollTo({ left: target.left, top: target.top, behavior: "instant" });
      renderMinimap();
      return true;
    }

    function restoreCameraOrCenter() {
      if (!viewport || viewport.clientWidth <= 0 || viewport.clientHeight <= 0) return false;
      if (!savedCamera) {
        centerViewportOnWorkspace();
        saveCameraState();
        return true;
      }
      restoringCamera = true;
      setZoom(savedCamera.zoom);
      viewport.scrollLeft = savedCamera.centerX * getZoom() - viewport.clientWidth / 2;
      viewport.scrollTop = savedCamera.centerY * getZoom() - viewport.clientHeight / 2;
      restoringCamera = false;
      renderMinimap();
      draw();
      return true;
    }

    function scheduleCameraSave() {
      if (restoringCamera || !windowRef) return;
      if (cameraSaveTimer !== null) windowRef.clearTimeout(cameraSaveTimer);
      cameraSaveTimer = windowRef.setTimeout(() => {
        cameraSaveTimer = null;
        saveCameraState();
      }, 140);
    }

    function onViewportScroll() {
      scheduleCameraSave();
      renderMinimap();
    }

    function onPageHide() {
      if (cameraSaveTimer !== null) windowRef.clearTimeout(cameraSaveTimer);
      cameraSaveTimer = null;
      saveCameraState();
    }

    function onZoomInput() {
      setZoom(Number(zoomSlider.value) / 100);
      saveCameraState();
    }

    function onWheel(event) {
      event.preventDefault();
      setZoom(getZoom() + (event.deltaY < 0 ? 0.05 : -0.05), event.clientX, event.clientY);
      saveCameraState();
    }

    function onContextMenu(event) {
      event.preventDefault();
    }

    function onPanPointerDown(event) {
      if (event.button !== 2 || event.target.closest("#programmer-minimap")) return;
      workspace.focus({ preventScroll: true });
      panState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: viewport.scrollLeft,
        scrollTop: viewport.scrollTop
      };
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.add("is-panning");
      event.preventDefault();
    }

    function onPanPointerMove(event) {
      if (!panState || panState.pointerId !== event.pointerId) return;
      viewport.scrollLeft = panState.scrollLeft - (event.clientX - panState.startX);
      viewport.scrollTop = panState.scrollTop - (event.clientY - panState.startY);
      renderMinimap();
      event.preventDefault();
    }

    function stopPan(event) {
      if (!panState || panState.pointerId !== event.pointerId) return;
      panState = null;
      viewport.classList.remove("is-panning");
      saveCameraState();
    }

    function moveViewportFromMinimap(event) {
      if (!minimapSvg || !viewport) return;
      const target = ViewportGeometry.scrollForMinimapPointer({
        clientX: event.clientX,
        clientY: event.clientY,
        rect: minimapSvg.getBoundingClientRect(),
        contentWidth: workspace.offsetWidth,
        contentHeight: workspace.offsetHeight,
        zoom: getZoom(),
        clientWidth: viewport.clientWidth,
        clientHeight: viewport.clientHeight
      });
      viewport.scrollLeft = target.scrollLeft;
      viewport.scrollTop = target.scrollTop;
      renderMinimap();
    }

    function onMinimapPointerDown(event) {
      minimapDragging = true;
      minimapPointerId = event.pointerId;
      minimap.setPointerCapture(event.pointerId);
      moveViewportFromMinimap(event);
    }
    function onMinimapPointerMove(event) {
      if (minimapDragging && minimapPointerId === event.pointerId) moveViewportFromMinimap(event);
    }
    function onMinimapPointerUp(event) {
      if (!minimapDragging || minimapPointerId !== event.pointerId) return;
      minimapDragging = false;
      minimapPointerId = null;
      saveCameraState();
    }
    function onMinimapPointerCancel(event) {
      if (!minimapDragging || minimapPointerId !== event.pointerId) return;
      minimapDragging = false;
      minimapPointerId = null;
    }

    function centerAfterLayout() {
      if (destroyed) return;
      windowRef.requestAnimationFrame(() => {
        if (destroyed) return;
        windowRef.requestAnimationFrame(() => {
          if (destroyed) return;
          restoreCameraOrCenter();
          draw();
        });
      });
    }

    function onViewChanged(event) {
      if (event.detail?.view === "programmer") centerAfterLayout();
    }

    const navItem = documentRef?.querySelector('.nav-item[data-view="programmer"]');
    viewport?.addEventListener("scroll", onViewportScroll, { passive: true });
    windowRef?.addEventListener("pagehide", onPageHide);
    zoomSlider?.addEventListener("input", onZoomInput);
    viewport?.addEventListener("wheel", onWheel, { passive: false });
    viewport?.addEventListener("contextmenu", onContextMenu);
    viewport?.addEventListener("pointerdown", onPanPointerDown);
    viewport?.addEventListener("pointermove", onPanPointerMove);
    viewport?.addEventListener("pointerup", stopPan);
    viewport?.addEventListener("pointercancel", stopPan);
    minimap?.addEventListener("pointerdown", onMinimapPointerDown);
    minimap?.addEventListener("pointermove", onMinimapPointerMove);
    minimap?.addEventListener("pointerup", onMinimapPointerUp);
    minimap?.addEventListener("pointercancel", onMinimapPointerCancel);
    windowRef?.addEventListener("devroadmap:view-changed", onViewChanged);
    navItem?.addEventListener("click", centerAfterLayout);
    centerAfterLayout();

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      if (cameraSaveTimer !== null) windowRef.clearTimeout(cameraSaveTimer);
      cameraSaveTimer = null;
      viewport?.removeEventListener("scroll", onViewportScroll);
      windowRef?.removeEventListener("pagehide", onPageHide);
      zoomSlider?.removeEventListener("input", onZoomInput);
      viewport?.removeEventListener("wheel", onWheel);
      viewport?.removeEventListener("contextmenu", onContextMenu);
      viewport?.removeEventListener("pointerdown", onPanPointerDown);
      viewport?.removeEventListener("pointermove", onPanPointerMove);
      viewport?.removeEventListener("pointerup", stopPan);
      viewport?.removeEventListener("pointercancel", stopPan);
      minimap?.removeEventListener("pointerdown", onMinimapPointerDown);
      minimap?.removeEventListener("pointermove", onMinimapPointerMove);
      minimap?.removeEventListener("pointerup", onMinimapPointerUp);
      minimap?.removeEventListener("pointercancel", onMinimapPointerCancel);
      windowRef?.removeEventListener("devroadmap:view-changed", onViewChanged);
      navItem?.removeEventListener("click", centerAfterLayout);
      if (panState && viewport?.hasPointerCapture?.(panState.pointerId)) {
        try { viewport.releasePointerCapture(panState.pointerId); } catch (_) {}
      }
      if (minimapPointerId !== null && minimap?.hasPointerCapture?.(minimapPointerId)) {
        try { minimap.releasePointerCapture(minimapPointerId); } catch (_) {}
      }
      viewport?.classList.remove("is-panning");
      panState = null;
      minimapDragging = false;
      minimapPointerId = null;
    }

    return Object.freeze({
      setZoom,
      saveCameraState,
      centerViewportOnWorkspace,
      centerAfterLayout,
      restoreCameraOrCenter,
      destroy
    });
  }

  return Object.freeze({ create });
});
