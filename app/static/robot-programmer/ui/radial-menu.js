"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.RadialMenu = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function getOptions(registry) {
    if (!registry || typeof registry.getPaletteEntries !== "function") return [];
    return registry.getPaletteEntries().map(definition => ({
      kind: definition.type,
      icon: definition.icon,
      label: definition.label,
      className: "is-" + definition.type
    }));
  }

  function getSelectionIndex(rect, clientX, clientY, optionCount) {
    if (!rect || optionCount < 1) return -1;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const dx = clientX - centerX;
    const dy = clientY - centerY;
    const distance = Math.hypot(dx, dy);
    const radius = Math.min(rect.width, rect.height) / 2;
    if (optionCount === 1 && distance <= radius) return 0;
    if (distance < 18 || distance > radius) return -1;
    const step = (Math.PI * 2) / optionCount;
    const angle = Math.atan2(dy, dx);
    const relativeAngle = (angle + Math.PI / 2 + Math.PI * 2) % (Math.PI * 2);
    return Math.min(optionCount - 1, Math.floor(relativeAngle / step));
  }

  return Object.freeze({ getOptions, getSelectionIndex });
});
