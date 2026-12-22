export const GRAPH_SCHEMA_VERSION = 2;
export const ROOT_NODE_IDS = Object.freeze({ round: "root:round", square: "root:square" });
export function getRootNodeId(branch) { requireBranch(branch); return ROOT_NODE_IDS[branch]; }
export function isRootNodeId(id) { return id === ROOT_NODE_IDS.round || id === ROOT_NODE_IDS.square; }
export const BRANCHES = Object.freeze({
  round: Object.freeze({ id: "branch:round", label: "Круглый робот", color: "blue" }),
  square: Object.freeze({ id: "branch:square", label: "Квадратный робот", color: "orange" }),
});

function requireBranch(branch) {
  if (!Object.hasOwn(BRANCHES, branch)) {
    throw new GraphModelError("unknown_branch", "Неизвестная ветка робота.");
  }
}

export class GraphModelError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "GraphModelError";
    this.code = code;
  }
}

export function createInitialGraph() {
  return {
    schemaVersion: GRAPH_SCHEMA_VERSION,
    roots: Object.fromEntries(Object.keys(BRANCHES).map(branch => [branch, {
      id: ROOT_NODE_IDS[branch], type: "root", branch, title: "Старт", fixed: true,
    }])),
    branches: Object.fromEntries(
      Object.entries(BRANCHES).map(([key, branch]) => [key, { ...branch }]),
    ),
    nodes: [],
    edges: [],
  };
}

export function normalizeGraph(graph) {
  if (!graph || typeof graph !== "object") return createInitialGraph();
  const normalized = { ...graph, schemaVersion: GRAPH_SCHEMA_VERSION };
  normalized.roots = normalized.roots && typeof normalized.roots === "object" ? { ...normalized.roots } : {};
  for (const [branch, rootId] of Object.entries(ROOT_NODE_IDS)) {
    const oldRoot = normalized.root || {};
    normalized.roots[branch] = {
      id: rootId, type: "root", branch, title: oldRoot.title || "Старт", fixed: true,
      ...(normalized.roots[branch] || {}), id: rootId, branch,
    };
  }
  normalized.nodes = Array.isArray(normalized.nodes) ? normalized.nodes.map(node => ({
    ...node, ...(node.createdFrom === "root" ? { createdFrom: ROOT_NODE_IDS[node.branch] } : {}),
  })) : [];
  const nodesById = new Map(normalized.nodes.map(node => [node.id, node]));
  normalized.edges = Array.isArray(normalized.edges) ? normalized.edges.map(edge => {
    if (edge.from !== "root") return { ...edge };
    const target = nodesById.get(edge.to) || normalized.nodes.find(node => node.pairId === edge.to);
    return { ...edge, from: ROOT_NODE_IDS[target?.branch || "round"] };
  }) : [];
  delete normalized.root;
  return normalized;
}

// Build indexes once per operation instead of repeatedly scanning nodes/edges.
function createIndexes(graph, includeEdgeIndexes = true) {
  const nodesById = new Map();
  const nodesByPair = new Map();
  const membersByTarget = new Map();
  const rootBranchById = new Map(Object.entries(ROOT_NODE_IDS).map(([branch, id]) => [id, branch]));
  for (const node of graph.nodes) {
    if (!nodesById.has(node.id)) nodesById.set(node.id, node);
    if (node.pairId) {
      if (!nodesByPair.has(node.pairId)) nodesByPair.set(node.pairId, []);
      nodesByPair.get(node.pairId).push(node);
    }
  }
  for (const node of graph.nodes) {
    const members = node.pairId ? nodesByPair.get(node.pairId) : [node];
    membersByTarget.set(node.id, members);
  }
  for (const [pairId, members] of nodesByPair) membersByTarget.set(pairId, members);
  const outgoing = new Map();
  const incoming = new Map();
  if (includeEdgeIndexes) {
    for (const edge of graph.edges) {
      if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
      outgoing.get(edge.from).push(edge);
      if (!incoming.has(edge.to)) incoming.set(edge.to, []);
      incoming.get(edge.to).push(edge);
    }
  }
  return { nodesById, membersByTarget, rootBranchById, outgoing, incoming };
}

function targetMembers(index, targetId) {
  return index.membersByTarget.get(targetId) || [];
}

function groupIdForNode(index, nodeId) {
  return index.nodesById.get(nodeId)?.pairId || nodeId;
}

function buildGroupAdjacency(graph, index = createIndexes(graph, false)) {
  const adjacency = new Map();
  for (const node of graph.nodes) {
    const groupId = node.pairId || node.id;
    if (!adjacency.has(groupId)) adjacency.set(groupId, []);
  }
  for (const rootId of Object.values(ROOT_NODE_IDS)) adjacency.set(rootId, []);
  for (const edge of graph.edges) {
    const from = groupIdForNode(index, edge.from);
    const to = groupIdForNode(index, edge.to);
    if (!adjacency.has(from)) continue;
    adjacency.get(from).push(to);
  }
  return adjacency;
}

function hasPath(adjacency, startId, targetId) {
  const pending = [startId];
  const visited = new Set();
  while (pending.length) {
    const current = pending.pop();
    if (current === targetId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of adjacency.get(current) || []) pending.push(next);
  }
  return false;
}

export function createNode(graph, { id, type = "card", branch, title = "" } = {}) {
  requireBranch(branch);
  if (!["card", "conditional"].includes(type)) {
    throw new GraphModelError("invalid_node_type", "Недопустимый тип узла.");
  }
  if (typeof id !== "string" || !id.trim()) {
    throw new GraphModelError("invalid_node_id", "У узла должен быть непустой идентификатор.");
  }
  if (isRootNodeId(id) || graph.nodes.some(node => node.id === id)) {
    throw new GraphModelError("duplicate_node", "Узел с таким идентификатором уже существует.");
  }
  const node = { id, type, branch, title: String(title), condition: "" };
  graph.nodes.push(node);
  return node;
}

export function connectNodes(graph, fromId, toId, outcome = null) {
  if (fromId === toId) {
    throw new GraphModelError("self_connection", "Нельзя соединить узел с самим собой.");
  }
  const index = createIndexes(graph);
  const targets = targetMembers(index, toId);
  if (!targets.length) throw new GraphModelError("node_not_found", "Целевой узел или пара не найдены.");
  const target = targets[0];
  const targetId = target.pairId || target.id;
  const source = isRootNodeId(fromId) ? null : index.nodesById.get(fromId);
  if (!isRootNodeId(fromId) && !source) {
    throw new GraphModelError("node_not_found", "Узел не найден.");
  }

  if (!source) {
    if (index.rootBranchById.get(fromId) !== target.branch) {
      throw new GraphModelError("root_port_branch_mismatch", "Корень может соединяться только с деревом своей вкладки.");
    }
    if ((index.outgoing.get(fromId) || []).length) {
      throw new GraphModelError("root_output_occupied", "Выход корня для этой ветки уже занят.");
    }
  } else {
    if (source.pairId && source.pairId === targetId) {
      throw new GraphModelError("pair_self_connection", "Нельзя вести выход карточки обратно во вход той же пары.");
    }
    if (source.branch !== target.branch) {
      throw new GraphModelError("cross_branch", "Связи между ветками роботов запрещены.");
    }
    if (source.type === "conditional" && !["yes", "no"].includes(outcome)) {
      throw new GraphModelError("conditional_outcome_required", "Для условного узла выберите выход «Да» или «Нет».");
    }
    if (source.type !== "conditional" && outcome !== null) {
      throw new GraphModelError("unexpected_outcome", "Исходы «Да/Нет» доступны только условному узлу.");
    }
    const sourceEdges = index.outgoing.get(fromId) || [];
    if (source.type === "conditional" && sourceEdges.some(edge => edge.outcome === outcome)) {
      throw new GraphModelError("conditional_output_occupied", "Этот выход условного узла уже занят.");
    }
  }

  if (target.pairId && (index.incoming.get(targetId) || []).length) {
    throw new GraphModelError("pair_input_occupied", "У этой пары уже есть входящая связь.");
  }
  if ((index.outgoing.get(fromId) || []).some(edge => edge.to === targetId)) {
    throw new GraphModelError("duplicate_edge", "Такая связь уже существует.");
  }

  const adjacency = buildGroupAdjacency(graph, index);
  const sourceGroup = source?.pairId || fromId;
  if (hasPath(adjacency, targetId, sourceGroup)) {
    throw new GraphModelError("cycle", "Связь создаст цикл и поэтому запрещена.");
  }

  const levels = getNodeLevels(graph);
  const sourceLevel = source ? levels.get(source.id) : 0;
  const targetLevel = targets.reduce((level, node) => {
    const value = levels.get(node.id);
    return value === null ? null : Math.max(level ?? 0, value ?? 0);
  }, 0);
  if (sourceLevel === null && targetLevel !== null) {
    throw new GraphModelError("invalid_level", "Нельзя вести связь из недостижимого узла в существующую часть графа.");
  }

  const edge = { from: fromId, to: targetId, ...(outcome ? { outcome } : {}) };
  graph.edges.push(edge);
  return edge;
}

export function removeEdge(graph, fromId, toId) {
  const index = graph.edges.findIndex(edge => edge.from === fromId && edge.to === toId);
  if (index < 0) return false;
  graph.edges.splice(index, 1);
  return true;
}

export function removeNode(graph, nodeId) {
  if (isRootNodeId(nodeId)) {
    throw new GraphModelError("fixed_root", "Корневой узел нельзя удалить.");
  }
  const index = graph.nodes.findIndex(node => node.id === nodeId);
  if (index < 0) return false;
  const node = graph.nodes[index];
  graph.nodes.splice(index, 1);
  const remainingPair = node.pairId && graph.nodes.some(item => item.pairId === node.pairId);
  graph.edges = graph.edges.filter(edge =>
    edge.from !== nodeId && edge.to !== nodeId && !(edge.to === node.pairId && !remainingPair)
  );
  return true;
}

/** Returns the longest distance from each branch root; unreachable nodes are null. */
export function getNodeLevels(graph) {
  const index = createIndexes(graph, false);
  const adjacency = new Map();
  const indegree = new Map();
  const rootIds = Object.values(ROOT_NODE_IDS);
  for (const rootId of rootIds) {
    adjacency.set(rootId, []);
    indegree.set(rootId, 0);
  }
  for (const node of graph.nodes) {
    const groupId = node.pairId || node.id;
    if (!adjacency.has(groupId)) {
      adjacency.set(groupId, []);
      indegree.set(groupId, 0);
    }
  }
  for (const edge of graph.edges) {
    const targets = targetMembers(index, edge.to);
    if (!targets.length) continue;
    const from = groupIdForNode(index, edge.from);
    const to = groupIdForNode(index, targets[0].id);
    if (!adjacency.has(from) || !indegree.has(to)) continue;
    adjacency.get(from).push(to);
    indegree.set(to, indegree.get(to) + 1);
  }

  const queue = [...rootIds, ...[...indegree].filter(([id, degree]) =>
    !isRootNodeId(id) && degree === 0
  ).map(([id]) => id)];
  const distances = new Map(rootIds.map(id => [id, 0]));
  const processed = new Set();
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const current = queue[cursor];
    processed.add(current);
    const currentLevel = distances.get(current) ?? null;
    for (const targetId of adjacency.get(current) || []) {
      if (currentLevel !== null) {
        const nextLevel = currentLevel + 1;
        if (nextLevel > (distances.get(targetId) ?? 0)) distances.set(targetId, nextLevel);
      }
      indegree.set(targetId, indegree.get(targetId) - 1);
      if (indegree.get(targetId) === 0) queue.push(targetId);
    }
  }

  const levels = new Map();
  for (const node of graph.nodes) {
    const groupId = node.pairId || node.id;
    levels.set(node.id, processed.has(groupId) && distances.has(groupId) ? distances.get(groupId) : null);
  }
  return levels;
}

export function validateGraph(graph) {
  const errors = [];
  const ids = new Set();
  const index = createIndexes(graph, false);
  for (const node of graph.nodes) {
    if (!node.id || ids.has(node.id) || isRootNodeId(node.id)) {
      errors.push({ code: "duplicate_node", nodeId: node.id ?? null });
    }
    ids.add(node.id);
    if (!Object.hasOwn(BRANCHES, node.branch)) errors.push({ code: "unknown_branch", nodeId: node.id });
    if (!["card", "conditional"].includes(node.type)) errors.push({ code: "invalid_node_type", nodeId: node.id });
  }

  const edgeKeys = new Set();
  const occupiedRoots = new Set();
  const occupiedPairs = new Set();
  for (const edge of graph.edges) {
    const key = `${edge.from}\u0000${edge.to}`;
    if (edgeKeys.has(key)) errors.push({ code: "duplicate_edge", edge });
    edgeKeys.add(key);
    const targets = targetMembers(index, edge.to);
    const target = targets[0];
    const source = isRootNodeId(edge.from) ? null : index.nodesById.get(edge.from);
    if (!target || (!isRootNodeId(edge.from) && !source)) {
      errors.push({ code: "missing_endpoint", edge });
      continue;
    }
    if (source && source.branch !== target.branch) errors.push({ code: "cross_branch", edge });
    if (target.pairId) {
      if (occupiedPairs.has(target.pairId)) errors.push({ code: "pair_input_occupied", edge, pairId: target.pairId });
      occupiedPairs.add(target.pairId);
    }
    if (isRootNodeId(edge.from)) {
      const rootBranch = index.rootBranchById.get(edge.from);
      if (rootBranch !== target.branch) errors.push({ code: "root_branch_mismatch", edge });
      if (occupiedRoots.has(edge.from)) errors.push({ code: "root_output_occupied", edge, branch: rootBranch });
      occupiedRoots.add(edge.from);
    }
  }

  const adjacency = buildGroupAdjacency(graph, index);
  const visiting = new Set();
  const visited = new Set();
  let hasCycle = false;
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
    if (!visited.has(id) && visit(id)) {
      hasCycle = true;
      errors.push({ code: "cycle" });
      break;
    }
  }

  if (!hasCycle) {
    const levels = getNodeLevels(graph);
    for (const edge of graph.edges) {
      const sourceLevel = isRootNodeId(edge.from) ? 0 : levels.get(edge.from);
      const targets = targetMembers(index, edge.to);
      const targetLevel = targets.reduce((level, node) => {
        const value = levels.get(node.id);
        return value === null ? null : Math.max(level ?? 0, value ?? 0);
      }, 0);
      if (sourceLevel === null && targetLevel !== null) errors.push({ code: "invalid_level", edge });
    }
  }
  return { valid: errors.length === 0, errors };
}
