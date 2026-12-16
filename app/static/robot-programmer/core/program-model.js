(() => {
  "use strict";

  const VERSION = 1;

  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function copyRecord(value) {
    if (!isRecord(value)) return {};
    return { ...value };
  }

  function cloneProgram(program) {
    return {
      version: VERSION,
      startNodeId: program.startNodeId,
      requiredCapabilities: Array.isArray(program.requiredCapabilities)
        ? [...program.requiredCapabilities]
        : [],
      nodes: program.nodes.map(node => ({
        id: node.id,
        type: node.type,
        position: { x: node.position.x, y: node.position.y },
        params: copyRecord(node.params)
      })),
      edges: program.edges.map(edge => ({
        id: edge.id,
        from: edge.from,
        to: edge.to
      }))
    };
  }

  function createProgram(options = {}) {
    const startNodeId = options.startNodeId || "start";
    return {
      version: VERSION,
      startNodeId,
      requiredCapabilities: [],
      nodes: [{
        id: startNodeId,
        type: "start",
        position: { x: 20, y: 40 },
        params: {}
      }],
      edges: []
    };
  }

  function validateProgram(program) {
    const errors = [];
    if (!isRecord(program)) return ["Program must be an object"];
    if (!Array.isArray(program.nodes)) return ["Program nodes must be an array"];
    if (!Array.isArray(program.edges)) return ["Program edges must be an array"];

    const ids = new Set();
    const outgoing = new Set();
    const adjacency = new Map();

    for (const node of program.nodes) {
      if (!isRecord(node) || typeof node.id !== "string" || !node.id.trim()) {
        errors.push("Every node must have a non-empty string id");
        continue;
      }
      if (ids.has(node.id)) errors.push("Duplicate node id: " + node.id);
      ids.add(node.id);
      if (typeof node.type !== "string" || !node.type.trim()) {
        errors.push("Node " + node.id + " has no valid type");
      }
      if (!isRecord(node.position) ||
          !Number.isFinite(node.position.x) || !Number.isFinite(node.position.y)) {
        errors.push("Node " + node.id + " has an invalid position");
      }
      if (!isRecord(node.params)) errors.push("Node " + node.id + " has invalid params");
      adjacency.set(node.id, []);
    }

    if (typeof program.startNodeId !== "string" || !ids.has(program.startNodeId)) {
      errors.push("Program start node does not exist");
    } else {
      const start = program.nodes.find(node => node.id === program.startNodeId);
      if (start && start.type !== "start") errors.push("Program start node must have type start");
    }

    const edgeIds = new Set();
    const pairs = new Set();
    for (const edge of program.edges) {
      if (!isRecord(edge) || typeof edge.from !== "string" || typeof edge.to !== "string") {
        errors.push("Every edge must reference source and target node ids");
        continue;
      }
      if (!ids.has(edge.from) || !ids.has(edge.to)) {
        errors.push("Edge references a missing node: " + edge.from + " -> " + edge.to);
        continue;
      }
      if (edge.from === edge.to) errors.push("Self-connections are not allowed: " + edge.from);
      if (outgoing.has(edge.from)) errors.push("Node has more than one outgoing connection: " + edge.from);
      outgoing.add(edge.from);
      const pair = edge.from + "\u0000" + edge.to;
      if (pairs.has(pair)) errors.push("Duplicate connection: " + edge.from + " -> " + edge.to);
      pairs.add(pair);
      if (edge.id !== undefined) {
        if (typeof edge.id !== "string" || !edge.id.trim()) errors.push("Edge id must be a non-empty string");
        else if (edgeIds.has(edge.id)) errors.push("Duplicate edge id: " + edge.id);
        edgeIds.add(edge.id);
      }
      adjacency.get(edge.from).push(edge.to);
    }

    const visiting = new Set();
    const visited = new Set();
    function visit(id) {
      if (visiting.has(id)) return true;
      if (visited.has(id)) return false;
      visiting.add(id);
      for (const next of adjacency.get(id) || []) {
        if (visit(next)) return true;
      }
      visiting.delete(id);
      visited.add(id);
      return false;
    }
    for (const id of adjacency.keys()) {
      if (visit(id)) {
        errors.push("Program graph contains a cycle");
        break;
      }
    }

    if (program.requiredCapabilities !== undefined &&
        (!Array.isArray(program.requiredCapabilities) ||
         program.requiredCapabilities.some(item => typeof item !== "string" || !item.trim()))) {
      errors.push("requiredCapabilities must be an array of non-empty strings");
    }
    return errors;
  }

  function assertValid(program) {
    const errors = validateProgram(program);
    if (errors.length) throw new Error(errors.join("; "));
  }

  function addNode(program, node) {
    assertValid(program);
    if (!isRecord(node) || typeof node.id !== "string" || !node.id.trim()) {
      throw new TypeError("Node id is required");
    }
    if (program.nodes.some(item => item.id === node.id)) {
      throw new Error("Node already exists: " + node.id);
    }
    if (typeof node.type !== "string" || !node.type.trim()) {
      throw new TypeError("Node type is required");
    }
    if (!isRecord(node.position) ||
        !Number.isFinite(node.position.x) || !Number.isFinite(node.position.y)) {
      throw new TypeError("Node position must contain finite x and y values");
    }
    const next = cloneProgram(program);
    next.nodes.push({
      id: node.id,
      type: node.type,
      position: { x: node.position.x, y: node.position.y },
      params: copyRecord(node.params)
    });
    return next;
  }

  function updateNodeParams(program, nodeId, params) {
    assertValid(program);
    if (!isRecord(params)) throw new TypeError("Node params must be an object");
    const next = cloneProgram(program);
    const node = next.nodes.find(item => item.id === nodeId);
    if (!node) throw new Error("Node not found: " + nodeId);
    node.params = copyRecord(params);
    return next;
  }

  function moveNodes(program, positions) {
    assertValid(program);
    if (!isRecord(positions)) throw new TypeError("Positions must be an object keyed by node id");
    const next = cloneProgram(program);
    for (const [id, position] of Object.entries(positions)) {
      const node = next.nodes.find(item => item.id === id);
      if (!node) throw new Error("Node not found: " + id);
      if (!isRecord(position) || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
        throw new TypeError("Invalid position for node: " + id);
      }
      node.position = { x: position.x, y: position.y };
    }
    return next;
  }

  function removeNodes(program, nodeIds) {
    assertValid(program);
    const ids = new Set(nodeIds);
    if (ids.has(program.startNodeId)) throw new Error("Start node cannot be removed");
    const known = new Set(program.nodes.map(node => node.id));
    for (const id of ids) {
      if (!known.has(id)) throw new Error("Node not found: " + id);
    }
    const next = cloneProgram(program);
    next.nodes = next.nodes.filter(node => !ids.has(node.id));
    next.edges = next.edges.filter(edge => !ids.has(edge.from) && !ids.has(edge.to));
    return next;
  }

  function connectNodes(program, from, to, edgeId) {
    assertValid(program);
    const next = cloneProgram(program);
    if (!next.nodes.some(node => node.id === from)) throw new Error("Source node not found: " + from);
    if (!next.nodes.some(node => node.id === to)) throw new Error("Target node not found: " + to);
    if (next.edges.some(edge => edge.from === from)) {
      next.edges = next.edges.filter(edge => edge.from !== from);
    }
    next.edges.push({ id: edgeId || "edge-" + from + "-" + to, from, to });
    assertValid(next);
    return next;
  }

  function disconnectNodeOutput(program, from) {
    assertValid(program);
    const next = cloneProgram(program);
    next.edges = next.edges.filter(edge => edge.from !== from);
    return next;
  }

  function setRequiredCapabilities(program, capabilities) {
    assertValid(program);
    if (!Array.isArray(capabilities) ||
        capabilities.some(item => typeof item !== "string" || !item.trim())) {
      throw new TypeError("Capabilities must be an array of non-empty strings");
    }
    const next = cloneProgram(program);
    next.requiredCapabilities = [...new Set(capabilities)];
    return next;
  }

  const api = Object.freeze({
    VERSION,
    createProgram,
    cloneProgram,
    validateProgram,
    addNode,
    updateNodeParams,
    moveNodes,
    removeNodes,
    connectNodes,
    disconnectNodeOutput,
    setRequiredCapabilities
  });

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") {
    window.RobotProgrammerCore = window.RobotProgrammerCore || {};
    window.RobotProgrammerCore.ProgramModel = api;
  }
})();
