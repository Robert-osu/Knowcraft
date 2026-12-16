"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.ViewportGeometry = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function clampZoom(value, min, max) {
    return Math.max(min, Math.min(max, Math.round(value * 100) / 100));
  }

  function scrollForZoom(options) {
    const localX = options.localX;
    const localY = options.localY;
    const contentX = (options.scrollLeft + localX) / options.oldZoom;
    const contentY = (options.scrollTop + localY) / options.oldZoom;
    return {
      scrollLeft: contentX * options.newZoom - localX,
      scrollTop: contentY * options.newZoom - localY
    };
  }

  function minimapViewport(options) {
    const scaleX = options.mapWidth / Math.max(1, options.contentWidth);
    const scaleY = options.mapHeight / Math.max(1, options.contentHeight);
    return {
      x: (options.scrollLeft / options.zoom) * scaleX,
      y: (options.scrollTop / options.zoom) * scaleY,
      width: Math.min(options.mapWidth, (options.clientWidth / options.zoom) * scaleX),
      height: Math.min(options.mapHeight, (options.clientHeight / options.zoom) * scaleY)
    };
  }

  function scrollForMinimapPointer(options) {
    const x = Math.max(0, Math.min(1, (options.clientX - options.rect.left) / options.rect.width));
    const y = Math.max(0, Math.min(1, (options.clientY - options.rect.top) / options.rect.height));
    return {
      scrollLeft: x * options.contentWidth * options.zoom - options.clientWidth / 2,
      scrollTop: y * options.contentHeight * options.zoom - options.clientHeight / 2
    };
  }

  function centerScroll(options) {
    const centerX = (options.bounds.left + options.bounds.right) / 2;
    const centerY = (options.bounds.top + options.bounds.bottom) / 2;
    const maxLeft = Math.max(0, options.scrollWidth - options.clientWidth);
    const maxTop = Math.max(0, options.scrollHeight - options.clientHeight);
    return {
      left: Math.round(Math.max(0, Math.min(maxLeft,
        centerX * options.zoom - options.clientWidth / 2))),
      top: Math.round(Math.max(0, Math.min(maxTop,
        centerY * options.zoom - options.clientHeight / 2)))
    };
  }

  return Object.freeze({ clampZoom, scrollForZoom, minimapViewport, scrollForMinimapPointer, centerScroll });
});
