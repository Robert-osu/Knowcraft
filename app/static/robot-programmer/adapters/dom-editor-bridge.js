"use strict";

(function (root, factory) {
  let registry = root?.RobotProgrammerCore?.NodeRegistry || null;
  let model = root?.RobotProgrammerCore?.ProgramModel || null;
  if (typeof module !== "undefined" && module.exports) {
    registry = registry || require("../core/node-registry.js");
    model = model || require("../core/program-model.js");
    module.exports = factory(registry, model);
  } else {
    const api = factory(registry, model);
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.DomEditorBridge = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (NodeRegistry, ProgramModel) {
  function typeForElement(element) {
    if (!element?.classList) return null;
    const definitions = NodeRegistry.list().sort((a, b) => b.domClasses.length - a.domClasses.length);
    const definition = definitions.find(item =>
      item.domClasses.length && item.domClasses.every(className => element.classList.contains(className))
    );
    return definition?.type || null;
  }

  function templateForType(type, documentRef = document) {
    const definition = NodeRegistry.get(type);
    if (!definition?.domTemplateId) return null;
    return documentRef.getElementById(definition.domTemplateId);
  }

  function readProgram(options = {}) {
    const nodes = Array.isArray(options.nodes) ? options.nodes : [];
    const edges = Array.isArray(options.edges) ? options.edges : [];
    const startNodeId = options.startNodeId;
    const program = ProgramModel.createProgram({ startNodeId });

    program.nodes = nodes.map(element => {
      const type = typeForElement(element) || "unknown";
      const definition = NodeRegistry.get(type);
      const params = {};
      for (const [key, selector] of Object.entries(definition?.domFields || {})) {
        const field = element.querySelector(selector);
        if (field) params[key] = field.value;
      }
      return {
        id: element.id,
        type,
        position: { x: element.offsetLeft, y: element.offsetTop },
        params
      };
    });

    program.edges = edges.map((edge, index) => ({
      id: edge.id || "dom-edge-" + index,
      from: edge.from,
      to: edge.to
    }));
    program.requiredCapabilities = NodeRegistry.requiredCapabilities(program.nodes);
    return program;
  }

  return Object.freeze({ typeForElement, templateForType, readProgram });
});
