"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.ConnectionGeometry = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function roundedPolyline(points, radius = 12) {
    if (points.length < 2) return "";
    const parts = ["M", points[0].x, points[0].y];
    for (let index = 1; index < points.length - 1; index++) {
      const previous = points[index - 1];
      const corner = points[index];
      const next = points[index + 1];
      const inX = corner.x - previous.x;
      const inY = corner.y - previous.y;
      const outX = next.x - corner.x;
      const outY = next.y - corner.y;
      const inLength = Math.hypot(inX, inY);
      const outLength = Math.hypot(outX, outY);
      const cross = inX * outY - inY * outX;
      if (inLength < 0.001 || outLength < 0.001 || Math.abs(cross) < 0.001) {
        parts.push("L", corner.x, corner.y);
        continue;
      }
      const r = Math.min(radius, inLength / 2, outLength / 2);
      const entry = { x: corner.x - inX / inLength * r, y: corner.y - inY / inLength * r };
      const exit = { x: corner.x + outX / outLength * r, y: corner.y + outY / outLength * r };
      parts.push("L", entry.x, entry.y, "Q", corner.x, corner.y, exit.x, exit.y);
    }
    const last = points[points.length - 1];
    parts.push("L", last.x, last.y);
    return parts.join(" ");
  }

  function buildPath(a, b, options = {}) {
    const sourceDirection = options.sourceDirection ?? 1;
    const targetDirection = options.targetDirection ?? -1;
    const startStub = { x: a.x + sourceDirection * 24, y: a.y };
    const endStub = { x: b.x + targetDirection * 24, y: b.y };
    const left = Math.min(a.x, b.x, startStub.x, endStub.x);
    const right = Math.max(a.x, b.x, startStub.x, endStub.x);
    const top = Math.min(a.y, b.y);
    const bottom = Math.max(a.y, b.y);
    const obstacles = (options.obstacles || []).filter(rect =>
      rect.right > left + 8 && rect.left < right - 8 &&
      rect.bottom > top - 12 && rect.top < bottom + 12
    );

    if (options.targetOnLeft) {
      const lane = Math.max(12, Math.min(options.sourceTop, options.targetTop) - 24);
      return roundedPolyline([
        a, startStub,
        { x: startStub.x, y: lane },
        { x: endStub.x, y: lane },
        { x: endStub.x, y: b.y }, b
      ], 12);
    }

    if (obstacles.length) {
      const lane = Math.max(12, Math.min(...obstacles.map(rect => rect.top)) - 24);
      return roundedPolyline([
        a, startStub,
        { x: startStub.x, y: lane },
        { x: endStub.x, y: lane },
        { x: endStub.x, y: b.y }, b
      ], 12);
    }

    const bend = Math.max(32, Math.min(72, Math.abs(b.x - a.x) * 0.42));
    return "M " + a.x + " " + a.y +
      " C " + (a.x + sourceDirection * bend) + " " + a.y +
      ", " + (b.x + targetDirection * bend) + " " + b.y +
      ", " + b.x + " " + b.y;
  }

  return Object.freeze({ roundedPolyline, buildPath });
});
