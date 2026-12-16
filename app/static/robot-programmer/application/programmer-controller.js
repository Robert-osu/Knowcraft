"use strict";

(function (root, factory) {
  let model = root?.RobotProgrammerCore?.ProgramModel || null;
  let registry = root?.RobotProgrammerCore?.NodeRegistry || null;
  let validator = root?.RobotProgrammerCore?.GraphValidator || null;
  let compiler = root?.RobotProgrammerCore?.CommandCompiler || null;
  let schema = root?.RobotProgrammerCore?.ProgramSchema || null;
  if (typeof module !== "undefined" && module.exports) {
    model = model || require("../core/program-model.js");
    registry = registry || require("../core/node-registry.js");
    validator = validator || require("../core/graph-validator.js");
    compiler = compiler || require("../core/command-compiler.js");
    schema = schema || require("../core/program-schema.js");
    module.exports = factory(model, registry, validator, compiler, schema);
  } else {
    const api = factory(model, registry, validator, compiler, schema);
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.ProgrammerController = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (ProgramModel, NodeRegistry, GraphValidator, CommandCompiler, ProgramSchema) {
  function create(options = {}) {
    const storage = options.storage || null;
    const programId = options.programId || "default";
    let current = options.initialProgram
      ? ProgramSchema.normalize(options.initialProgram).program
      : ProgramModel.createProgram();

    function snapshot() {
      return ProgramModel.cloneProgram(current);
    }

    function replaceProgram(program, settings = {}) {
      const normalized = ProgramSchema.normalize(program);
      GraphValidator.assertValid(normalized.program);
      current = ProgramModel.cloneProgram(normalized.program);
      if (settings.persist === true) save();
      return { program: snapshot(), warnings: normalized.warnings };
    }

    function addNode(node, settings = {}) {
      const normalized = NodeRegistry.createNode(node.type, node);
      return replaceProgram(ProgramModel.addNode(current, normalized), settings).program;
    }

    function updateNodeParams(nodeId, params, settings = {}) {
      const node = current.nodes.find(item => item.id === nodeId);
      if (!node) throw new Error("Node not found: " + nodeId);
      const normalized = NodeRegistry.normalizeParams(node.type, params);
      if (!normalized.valid) throw new TypeError(normalized.errors.join("; "));
      return replaceProgram(ProgramModel.updateNodeParams(current, nodeId, normalized.params), settings).program;
    }

    function moveNodes(positions, settings = {}) {
      return replaceProgram(ProgramModel.moveNodes(current, positions), settings).program;
    }

    function connectNodes(from, to, edgeId, settings = {}) {
      return replaceProgram(ProgramModel.connectNodes(current, from, to, edgeId), settings).program;
    }

    function disconnectNodeOutput(from, settings = {}) {
      return replaceProgram(ProgramModel.disconnectNodeOutput(current, from), settings).program;
    }

    function removeNodes(ids, settings = {}) {
      return replaceProgram(ProgramModel.removeNodes(current, ids), settings).program;
    }

    function compile(target = {}) {
      return CommandCompiler.compile(snapshot(), target);
    }

    function save() {
      if (!storage) return false;
      storage.save(programId, snapshot());
      return true;
    }

    function load() {
      if (!storage) return null;
      const result = storage.load(programId);
      if (!result) return null;
      current = ProgramModel.cloneProgram(result.program);
      return { program: snapshot(), warnings: result.warnings };
    }

    function importData(data, settings = {}) {
      return replaceProgram(data, settings);
    }

    function exportData(pretty = true) {
      return ProgramSchema.serialize(snapshot(), pretty);
    }

    return Object.freeze({
      getProgram: snapshot,
      replaceProgram,
      addNode,
      updateNodeParams,
      moveNodes,
      connectNodes,
      disconnectNodeOutput,
      removeNodes,
      compile,
      save,
      load,
      importData,
      exportData
    });
  }

  return Object.freeze({ create });
});
