"use strict";

(function (root, factory) {
  let model = root?.RobotProgrammerCore?.ProgramModel || null;
  let registry = root?.RobotProgrammerCore?.NodeRegistry || null;
  let validator = root?.RobotProgrammerCore?.GraphValidator || null;
  if (typeof module !== "undefined" && module.exports) {
    model = model || require("./program-model.js");
    registry = registry || require("./node-registry.js");
    validator = validator || require("./graph-validator.js");
    module.exports = factory(model, registry, validator);
  } else {
    const api = factory(model, registry, validator);
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.ProgramSchema = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (ProgramModel, NodeRegistry, GraphValidator) {
  const FORMAT = "knowcraft-robot-program";
  const VERSION = 1;
  const LEGACY_VERSIONS = [1, 2, 3, 4, 5];

  function legacyType(id) {
    if (id === "program-node-start") return "start";
    if (typeof id !== "string") return null;
    if (/^program-node-move(?:-|$)/.test(id)) return "move";
    if (/^program-node-turn(?:-|$)/.test(id)) return "turn";
    if (/^program-node-empty(?:-|$)/.test(id)) return "empty";
    return null;
  }

  function legacyParam(saved, suffix, fallback) {
    const values = saved?.parameters;
    if (!values || typeof values !== "object" || Array.isArray(values)) return fallback;
    const key = Object.keys(values).find(name => name.endsWith(suffix));
    return key === undefined ? fallback : values[key];
  }

  function migrateLegacy(data) {
    if (!data || !LEGACY_VERSIONS.includes(data.version) || !Array.isArray(data.nodes)) {
      throw new Error("Unsupported legacy robot program format");
    }
    const warnings = [];
    const nodes = [];
    const knownIds = new Set();

    for (const saved of data.nodes) {
      if (!saved || typeof saved.id !== "string") continue;
      const type = legacyType(saved.id);
      if (!type) {
        warnings.push({ code: "LEGACY_NODE_SKIPPED", nodeId: saved.id });
        continue;
      }
      if (knownIds.has(saved.id)) {
        warnings.push({ code: "DUPLICATE_LEGACY_NODE", nodeId: saved.id });
        continue;
      }
      knownIds.add(saved.id);
      const position = {
        x: Number.isFinite(saved.x) ? Math.max(0, saved.x) : 0,
        y: Number.isFinite(saved.y) ? Math.max(0, saved.y) : 0
      };
      let params = {};
      if (type === "move") params = { count: legacyParam(saved, "-count", 1) };
      if (type === "turn") params = { direction: legacyParam(saved, "-direction", "right") };
      const normalized = NodeRegistry.normalizeParams(type, params);
      if (!normalized.valid) {
        warnings.push({
          code: "LEGACY_PARAMS_RESET",
          nodeId: saved.id,
          messages: normalized.errors
        });
        params = NodeRegistry.get(type).defaultParams;
      } else {
        params = normalized.params;
      }
      nodes.push({ id: saved.id, type, position, params });
    }

    const start = nodes.find(node => node.type === "start");
    if (!start) throw new Error("Legacy program has no start node");

    const edges = [];
    const outgoing = new Set();
    const seenPairs = new Set();
    for (const connection of Array.isArray(data.connections) ? data.connections : []) {
      if (!connection || !knownIds.has(connection.from) || !knownIds.has(connection.to)) continue;
      if (connection.from === connection.to || outgoing.has(connection.from)) continue;
      const pair = connection.from + "\u0000" + connection.to;
      if (seenPairs.has(pair)) continue;
      edges.push({
        id: "legacy-edge-" + edges.length,
        from: connection.from,
        to: connection.to
      });
      outgoing.add(connection.from);
      seenPairs.add(pair);
    }

    const program = {
      version: ProgramModel.VERSION,
      startNodeId: start.id,
      requiredCapabilities: [],
      nodes,
      edges
    };
    const structuralErrors = ProgramModel.validateProgram(program);
    if (structuralErrors.length) throw new Error("Legacy program cannot be migrated: " + structuralErrors.join("; "));
    const validation = GraphValidator.validateProgram(program);
    if (!validation.valid) {
      throw new Error("Legacy program cannot be migrated: " +
        validation.errors.map(item => item.message).join("; "));
    }
    program.requiredCapabilities = validation.requiredCapabilities;
    warnings.push(...validation.warnings.filter(warning =>
      warning.code !== "CAPABILITY_METADATA_OUTDATED"
    ));
    return { program, warnings };
  }

  function normalize(value) {
    if (typeof value === "string") {
      try { value = JSON.parse(value); }
      catch { throw new Error("Invalid program JSON"); }
    }
    if (value && value.format === FORMAT) {
      if (value.schemaVersion !== VERSION) throw new Error("Unsupported program schema version");
      value = value.program;
    } else if (value && Array.isArray(value.connections)) {
      return migrateLegacy(value);
    }

    const errors = ProgramModel.validateProgram(value);
    if (errors.length) throw new Error("Invalid program: " + errors.join("; "));
    const result = GraphValidator.validateProgram(value);
    if (!result.valid) throw new Error("Invalid program: " + result.errors.map(item => item.message).join("; "));
    return {
      program: {
        ...ProgramModel.cloneProgram(value),
        requiredCapabilities: result.requiredCapabilities
      },
      warnings: result.warnings
    };
  }

  function serialize(program, pretty = true) {
    const normalized = normalize(program).program;
    return JSON.stringify({
      format: FORMAT,
      schemaVersion: VERSION,
      program: normalized
    }, null, pretty ? 2 : 0);
  }

  return Object.freeze({
    FORMAT,
    VERSION,
    migrateLegacy,
    normalize,
    serialize
  });
});
