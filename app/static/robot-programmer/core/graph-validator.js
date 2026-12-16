"use strict";

(function (root, factory) {
  let registry = root?.RobotProgrammerCore?.NodeRegistry || null;
  let model = root?.RobotProgrammerCore?.ProgramModel || null;
  if (typeof module !== "undefined" && module.exports) {
    registry = registry || require("./node-registry.js");
    model = model || require("./program-model.js");
    module.exports = factory(registry, model);
  } else {
    const api = factory(registry, model);
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.GraphValidator = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (NodeRegistry, ProgramModel) {
  function issue(code, message, details = {}) {
    return { code, message, ...details };
  }

  function normalizeCapabilities(source) {
    if (Array.isArray(source)) {
      return new Set(source.filter(item => typeof item === "string"));
    }
    if (!source || typeof source !== "object") return new Set();
    if (Array.isArray(source.supported)) {
      return new Set(source.supported.filter(item => typeof item === "string"));
    }
    return new Set(Object.entries(source)
      .filter(([, enabled]) => enabled === true)
      .map(([capability]) => capability));
  }

  function reachableNodeIds(program) {
    const adjacency = new Map();
    program.nodes.forEach(node => {
      if (node && typeof node.id === "string") adjacency.set(node.id, []);
    });
    program.edges.forEach(edge => {
      if (edge && adjacency.has(edge.from) && adjacency.has(edge.to)) {
        adjacency.get(edge.from).push(edge.to);
      }
    });
    const start = program.nodes.find(node => node && node.type === "start");
    const reachable = new Set();
    if (!start || typeof start.id !== "string") return reachable;
    const pending = [start.id];
    while (pending.length) {
      const id = pending.pop();
      if (reachable.has(id)) continue;
      reachable.add(id);
      (adjacency.get(id) || []).forEach(next => pending.push(next));
    }
    return reachable;
  }

  function validateProgram(program, options = {}) {
    const errors = [];
    const warnings = [];
    if (!program || typeof program !== "object" || Array.isArray(program)) {
      return {
        valid: false,
        errors: [issue("INVALID_PROGRAM", "Program must be an object")],
        warnings,
        requiredCapabilities: [],
        unsupportedCapabilities: []
      };
    }

    const structuralErrors = ProgramModel
      ? ProgramModel.validateProgram(program)
      : [];
    structuralErrors.forEach(message => errors.push(issue("INVALID_GRAPH", message)));

    if (!Array.isArray(program.nodes) || !Array.isArray(program.edges)) {
      return {
        valid: false,
        errors,
        warnings,
        requiredCapabilities: [],
        unsupportedCapabilities: []
      };
    }

    const nodesById = new Map();
    const startNodes = [];
    for (const node of program.nodes) {
      if (!node || typeof node !== "object" || Array.isArray(node)) continue;
      if (typeof node.id === "string") nodesById.set(node.id, node);
      if (node.type === "start") startNodes.push(node);
      const nodeErrors = NodeRegistry.validateNode(node);
      nodeErrors.forEach(message => errors.push(issue(
        message.startsWith("Unknown node type") ? "UNKNOWN_NODE_TYPE" : "INVALID_NODE_PARAMS",
        message,
        { nodeId: node.id }
      )));
    }

    if (startNodes.length !== 1) {
      errors.push(issue(
        "INVALID_START_NODE_COUNT",
        "Program must contain exactly one start node",
        { count: startNodes.length }
      ));
    }

    for (const edge of program.edges) {
      if (!edge || typeof edge !== "object") continue;
      const source = nodesById.get(edge.from);
      const target = nodesById.get(edge.to);
      if (!source || !target) continue;
      const sourceDefinition = NodeRegistry.get(source.type);
      const targetDefinition = NodeRegistry.get(target.type);
      if (!sourceDefinition || !targetDefinition) continue;

      if (!sourceDefinition.ports.output) {
        errors.push(issue(
          "OUTPUT_PORT_NOT_SUPPORTED",
          "Node type " + source.type + " does not provide an output port",
          { nodeId: source.id, edgeId: edge.id }
        ));
      }
      if (!targetDefinition.ports.input) {
        errors.push(issue(
          "INPUT_PORT_NOT_SUPPORTED",
          "Node type " + target.type + " does not provide an input port",
          { nodeId: target.id, edgeId: edge.id }
        ));
      }
    }

    // Only nodes reachable from the program entry point can be executed.
    // Detached palette nodes must not make an otherwise compatible world fail.
    const reachable = reachableNodeIds(program);
    const requiredCapabilities = NodeRegistry.requiredCapabilities(
      program.nodes.filter(node => node && reachable.has(node.id))
    );
    const unsupportedCapabilities = [];
    if (options.worldCapabilities !== undefined && options.worldCapabilities !== null) {
      const available = normalizeCapabilities(options.worldCapabilities);
      requiredCapabilities.forEach(capability => {
        if (!available.has(capability)) unsupportedCapabilities.push(capability);
      });
      unsupportedCapabilities.forEach(capability => errors.push(issue(
        "WORLD_CAPABILITY_UNSUPPORTED",
        "Selected world does not support required capability: " + capability,
        { capability }
      )));
    }

    if (Array.isArray(program.requiredCapabilities)) {
      const declared = new Set(program.requiredCapabilities);
      requiredCapabilities.forEach(capability => {
        if (!declared.has(capability)) {
          warnings.push(issue(
            "CAPABILITY_METADATA_OUTDATED",
            "Program metadata does not declare capability: " + capability,
            { capability }
          ));
        }
      });
    }

    program.nodes.forEach(node => {
      if (node && typeof node.id === "string" && !reachable.has(node.id)) {
        warnings.push(issue(
          "UNREACHABLE_NODE",
          "Node is not reachable from the start node",
          { nodeId: node.id }
        ));
      }
    });

    return {
      valid: errors.length === 0,
      errors,
      warnings,
      requiredCapabilities,
      unsupportedCapabilities
    };
  }

  function assertValid(program, options = {}) {
    const result = validateProgram(program, options);
    if (!result.valid) {
      const error = new Error(result.errors.map(item => item.message).join("; "));
      error.validation = result;
      throw error;
    }
    return result;
  }

  return Object.freeze({
    validateProgram,
    assertValid,
    normalizeCapabilities
  });
});
