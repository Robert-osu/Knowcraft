"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.DomNodeFactory = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function cloneTemplate(source, options = {}) {
    if (!source || typeof source.cloneNode !== "function") {
      throw new TypeError("A node template element is required");
    }
    const workspace = options.workspace;
    if (!workspace || typeof workspace.appendChild !== "function") {
      throw new TypeError("A workspace element is required");
    }
    const suffix = String(options.suffix || "copy");
    const clone = source.cloneNode(true);
    clone.hidden = false;
    clone.id = source.id + "-" + suffix;
    clone.querySelectorAll("[id]").forEach(field => {
      field.id = field.id.replace(source.id, clone.id);
    });
    clone.querySelectorAll("[for]").forEach(field => {
      field.htmlFor = field.htmlFor.replace(source.id, clone.id);
    });
    clone.style.left = (Number.isFinite(options.left) ? options.left : 0) + "px";
    clone.style.top = (Number.isFinite(options.top) ? options.top : 210) + "px";
    workspace.appendChild(clone);
    return clone;
  }

  return Object.freeze({ cloneTemplate });
});
