"use strict";

(function (root, factory) {
  let registry = root?.RobotProgrammerCore?.NodeRegistry || null;
  let validator = root?.RobotProgrammerCore?.GraphValidator || null;
  if (typeof module !== "undefined" && module.exports) {
    registry = registry || require("./node-registry.js");
    validator = validator || require("./graph-validator.js");
    module.exports = factory(registry, validator);
  } else {
    const api = factory(registry, validator);
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.CommandCompiler = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (NodeRegistry, GraphValidator) {
  const VERSION = 1;

  function compile(program, options = {}) {
    const validation = GraphValidator.validateProgram(program, {
      worldCapabilities: options.worldCapabilities
    });
    if (!validation.valid) {
      const error = new Error(validation.errors.map(item => item.message).join("; "));
      error.validation = validation;
      throw error;
    }

    const nodesById = new Map(program.nodes.map(node => [node.id, node]));
    const nextById = new Map(program.edges.map(edge => [edge.from, edge.to]));
    const startId = program.startNodeId || program.nodes.find(node => node.type === "start")?.id;
    if (!startId) throw new Error("Program start node is missing");

    const commands = [];
    const sourceNodeIds = [];
    const visited = new Set();
    let currentId = startId;

    while (nextById.has(currentId)) {
      const nextId = nextById.get(currentId);
      if (visited.has(nextId)) throw new Error("Program contains a cycle");
      visited.add(nextId);
      const node = nodesById.get(nextId);
      if (!node) throw new Error("Program references a missing node: " + nextId);
      const definition = NodeRegistry.get(node.type);
      if (!definition) throw new Error("Unknown node type: " + node.type);
      sourceNodeIds.push(node.id);

      if (node.type === "move") {
        const count = NodeRegistry.normalizeParams("move", node.params || {}).params.count;
        // Keep each movement node as a separate command. Worlds may stop a
        // command at an obstacle while continuing with the following node;
        // merging adjacent moves would change that observable behavior.
        commands.push({ type: "move", count, sourceNodeIds: [node.id] });
      } else if (node.type === "turn") {
        const direction = NodeRegistry.normalizeParams("turn", node.params || {}).params.direction;
        commands.push({ type: "turn", direction, sourceNodeIds: [node.id] });
      } else if (!definition.passThrough && node.type !== "start") {
        throw new Error("Node type cannot be compiled: " + node.type);
      }
      currentId = nextId;
    }

    const publicCommands = commands.map(command => ({
      type: command.type,
      ...(command.type === "move" ? { count: command.count } : { direction: command.direction })
    }));

    return Object.freeze({
      version: VERSION,
      programVersion: program.version || 1,
      targetWorldId: options.targetWorldId || null,
      requiredCapabilities: [...validation.requiredCapabilities],
      warnings: [...validation.warnings],
      sourceNodeIds,
      commands: publicCommands
    });
  }

  return Object.freeze({ VERSION, compile });
});
