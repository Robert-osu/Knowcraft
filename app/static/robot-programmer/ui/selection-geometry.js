"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.SelectionGeometry = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function boundsFromPoints(a, b) {
    return {
      left: Math.min(a.x, b.x),
      top: Math.min(a.y, b.y),
      right: Math.max(a.x, b.x),
      bottom: Math.max(a.y, b.y)
    };
  }

  function intersects(rect, bounds) {
    return rect.right >= bounds.left && rect.left <= bounds.right &&
      rect.bottom >= bounds.top && rect.top <= bounds.bottom;
  }

  function isDrag(start, end, threshold = 4) {
    return Math.abs(end.x - start.x) > threshold ||
      Math.abs(end.y - start.y) > threshold;
  }

  return Object.freeze({ boundsFromPoints, intersects, isDrag });
});
