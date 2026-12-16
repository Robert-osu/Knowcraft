"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.KeyboardShortcuts = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function create(options = {}) {
    const {
      documentRef = typeof document !== "undefined" ? document : null,
      isFocused = () => false,
      isEditable = () => false,
      hasSelection = () => false,
      onDelete = () => {},
      onCopy = () => {},
      onPaste = () => false
    } = options;

    function onKeyDown(event) {
      if (event.isComposing || isEditable(event.target)) return;
      if (event.key === "Delete" && !event.repeat) {
        if (!isFocused(event) || !hasSelection()) return;
        event.preventDefault();
        event.stopPropagation();
        onDelete();
        return;
      }
      if (!isFocused(event) || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.code;
      if (key === "KeyC" && hasSelection()) {
        event.preventDefault();
        event.stopPropagation();
        onCopy();
      } else if (key === "KeyV" && onPaste()) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    documentRef.addEventListener("keydown", onKeyDown, true);
    return Object.freeze({
      destroy() { documentRef.removeEventListener("keydown", onKeyDown, true); }
    });
  }

  return Object.freeze({ create });
});
