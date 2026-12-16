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
  // Legacy HTML mapping belongs to this adapter, never to the core registry.
  const presentation = Object.freeze({
    start: { templateId: "program-node-start", classes: ["program-node-start"], fields: {} },
    move: {
      templateId: "program-node-move",
      classes: ["program-node-action"],
      fields: { count: 'input[type="number"]' }
    },
    turn: {
      templateId: "program-node-turn",
      classes: ["program-node-action", "program-node-turn"],
      fields: { direction: "select" }
    },
    empty: { templateId: "program-node-empty", classes: ["program-node-empty"], fields: {} }
  });

  function typeForElement(element) {
    if (!element?.classList) return null;
    const definitions = Object.entries(presentation)
      .sort((a, b) => b[1].classes.length - a[1].classes.length);
    const match = definitions.find(([, item]) =>
      item.classes.every(className => element.classList.contains(className))
    );
    return match?.[0] || null;
  }

  function templateForType(type, documentRef = document) {
    const item = presentation[type];
    if (!item || !NodeRegistry.has(type)) return null;
    return documentRef.getElementById(item.templateId);
  }

  function templateForSavedId(id, documentRef = document) {
    for (const [type, item] of Object.entries(presentation)) {
      if (type === "start" || !id.startsWith(item.templateId + "-quick-")) continue;
      return {
        type,
        template: templateForType(type, documentRef),
        suffix: id.slice(item.templateId.length + 1)
      };
    }
    return null;
  }

  function getLegacyParameters(type, nodeId, params = {}) {
    const item = presentation[type];
    if (!item) return {};
    return Object.fromEntries(Object.keys(item.fields).map(key => [
      nodeId + "-" + key,
      String(params[key])
    ]));
  }

  function readNodeParams(element) {
    const type = typeForElement(element);
    if (!type || !presentation[type]) throw new Error("Unknown legacy DOM node type");
    const params = {};
    for (const [key, selector] of Object.entries(presentation[type].fields)) {
      const field = element.querySelector(selector);
      if (field) params[key] = field.value;
    }
    return { type, params };
  }

  function readProgram(options = {}) {
    const nodes = Array.isArray(options.nodes) ? options.nodes : [];
    const edges = Array.isArray(options.edges) ? options.edges : [];
    const program = ProgramModel.createProgram({ startNodeId: options.startNodeId });

    program.nodes = nodes.map(element => {
      const type = typeForElement(element) || "unknown";
      const params = {};
      for (const [key, selector] of Object.entries(presentation[type]?.fields || {})) {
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

  return Object.freeze({
    typeForElement,
    templateForType,
    templateForSavedId,
    getLegacyParameters,
    readNodeParams,
    readProgram
  });
});
