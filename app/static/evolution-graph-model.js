export const GRAPH_SCHEMA_VERSION = 2;
export const ROOT_NODE_IDS = Object.freeze({ round: "root:round", square: "root:square" });
export const ROOT_NODE_ID = ROOT_NODE_IDS.round;
export function getRootNodeId(branch) { requireBranch(branch); return ROOT_NODE_IDS[branch]; }
export function isRootNodeId(id) { return Object.values(ROOT_NODE_IDS).includes(id); }
export const BRANCHES = Object.freeze({
  round: Object.freeze({ id: "branch:round", label: "Круглый робот", color: "blue" }),
  square: Object.freeze({ id: "branch:square", label: "Квадратный робот", color: "orange" }),
});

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
  normalized.edges = Array.isArray(normalized.edges) ? normalized.edges.map(edge => {
    if (edge.from !== "root") return { ...edge };
    const target = normalized.nodes.find(node => node.id === edge.to || node.pairId === edge.to);
    return { ...edge, from: ROOT_NODE_IDS[target?.branch || "round"] };
  }) : [];
  delete normalized.root;
  return normalized;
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
    roots: Object.fromEntries(Object.entries(BRANCHES).map(([key]) => [key, {
      id: ROOT_NODE_IDS[key], type: "root", branch: key, title: "Старт", fixed: true,
    }])),
    branches: Object.fromEntries(
      Object.entries(BRANCHES).map(([key, branch]) => [key, { ...branch }]),
    ),
    nodes: [],
    edges: [],
  };
}

function requireBranch(branch) {
  if (!Object.hasOwn(BRANCHES, branch)) {
    throw new GraphModelError("unknown_branch", "Неизвестная ветка робота.");
  }
}

function requireNode(graph, id) {
  const node = graph.nodes.find((item) => item.id === id);
  if (!node) throw new GraphModelError("node_not_found", "Узел не найден.");
  return node;
}

function pairMembers(graph, pairId) {
  return graph.nodes.filter((node) => node.pairId === pairId);
}

function targetMembers(graph, targetId) {
  const paired = pairMembers(graph, targetId);
  if (paired.length) return paired;
  const node = graph.nodes.find((item) => item.id === targetId);
  if (!node) return [];
  return node.pairId ? pairMembers(graph, node.pairId) : [node];
}

function canonicalTargetId(graph, targetId) {
  const node = graph.nodes.find((item) => item.id === targetId);
  return node?.pairId || targetId;
}

function hasPath(graph, startId, targetId) {
  const pending = [startId];
  const visited = new Set();
  while (pending.length) {
    const current = pending.pop();
    if (current === targetId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    const sources = pairMembers(graph, current).map((node) => node.id);
    for (const edge of graph.edges) {
      if (edge.from === current || sources.includes(edge.from)) pending.push(edge.to);
    }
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
  if (isRootNodeId(id) || graph.nodes.some((node) => node.id === id)) {
    throw new GraphModelError("duplicate_node", "Узел с таким идентификатором уже существует.");
  }

  const node = { id, type, branch, title: String(title), condition: "" };
  graph.nodes.push(node);
  return node;
}

export function connectNodes(graph, fromId, toId, rootBranch = null, outcome = null) {
  if (fromId === toId) {
    throw new GraphModelError("self_connection", "Нельзя соединить узел с самим собой.");
  }
  const targets = targetMembers(graph, toId);
  if (!targets.length) throw new GraphModelError("node_not_found", "Целевой узел или пара не найдены.");
  const target = targets[0];
  const targetId = canonicalTargetId(graph, toId);
  if (isRootNodeId(fromId)) {
    const rootBranchKey = Object.keys(ROOT_NODE_IDS).find(key => ROOT_NODE_IDS[key] === fromId);
    if (rootBranchKey !== target.branch) {
      throw new GraphModelError("root_port_branch_mismatch", "Корень может соединяться только с деревом своей вкладки.");
    }
    if (graph.edges.some((edge) => edge.from === fromId)) {
      throw new GraphModelError("root_output_occupied", "Выход корня для этой ветки уже занят.");
    }
  } else {
    const source = requireNode(graph, fromId);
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
    if (source.type === "conditional" && graph.edges.some((edge) => edge.from === fromId && edge.outcome === outcome)) {
      throw new GraphModelError("conditional_output_occupied", "Этот выход условного узла уже занят.");
    }
  }

  if (targets.some((node) => node.pairId) && graph.edges.some((edge) => edge.to === targetId)) {
    throw new GraphModelError("pair_input_occupied", "У этой пары уже есть входящая связь.");
  }
  if (graph.edges.some((edge) => edge.from === fromId && edge.to === targetId)) {
    throw new GraphModelError("duplicate_edge", "Такая связь уже существует.");
  }
  if (hasPath(graph, targetId, fromId)) {
    throw new GraphModelError("cycle", "Связь создаст цикл и поэтому запрещена.");
  }

  const levels = getNodeLevels(graph);
  const sourceLevel = isRootNodeId(fromId) ? 0 : levels.get(fromId);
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
  const index = graph.edges.findIndex((edge) => edge.from === fromId && edge.to === toId);
  if (index < 0) return false;
  graph.edges.splice(index, 1);
  return true;
}

export function removeNode(graph, nodeId) {
  if (isRootNodeId(nodeId)) {
    throw new GraphModelError("fixed_root", "Корневой узел нельзя удалить.");
  }
  const index = graph.nodes.findIndex((node) => node.id === nodeId);
  if (index < 0) return false;
  const node = graph.nodes[index];
  graph.nodes.splice(index, 1);
  const remainingPair = node.pairId && graph.nodes.some((item) => item.pairId === node.pairId);
  graph.edges = graph.edges.filter((edge) =>
    edge.from !== nodeId && edge.to !== nodeId && !(edge.to === node.pairId && !remainingPair)
  );
  return true;
}

/**
 * Returns the longest distance from the fixed root.
 * Unreachable nodes have a null level; the layout layer may place them in
 * a separate temporary row until they become reachable.
 */
export function getNodeLevels(graph) {
  const rootIds = Object.values(ROOT_NODE_IDS);
  const levels = new Map(graph.nodes.map((node) => [node.id, null]));
  const indegree = new Map([...rootIds.map(id => [id, 0]), ...graph.nodes.map((node) => [node.id, 0])]);
  const outgoing = new Map([...rootIds.map(id => [id, []]), ...graph.nodes.map((node) => [node.id, []])]);

  for (const edge of graph.edges) {
    const targets = targetMembers(graph, edge.to);
    if (!targets.length || !indegree.has(edge.from)) continue;
    for (const target of targets) indegree.set(target.id, indegree.get(target.id) + 1);
    outgoing.get(edge.from).push(...targets.map((target) => target.id));
  }

  const queue = [...rootIds, ...graph.nodes
    .filter((node) => indegree.get(node.id) === 0)
    .map((node) => node.id)];
  const distances = new Map(rootIds.map(id => [id, 0]));
  const processed = new Set();

  for (let index = 0; index < queue.length; index += 1) {
    const current = queue[index];
    processed.add(current);
    const currentLevel = distances.get(current) ?? null;
    for (const targetId of outgoing.get(current) || []) {
      if (currentLevel !== null) {
        const nextLevel = currentLevel + 1;
        if (nextLevel > (distances.get(targetId) ?? 0)) {
          distances.set(targetId, nextLevel);
        }
      }
      indegree.set(targetId, indegree.get(targetId) - 1);
      if (indegree.get(targetId) === 0) queue.push(targetId);
    }
  }

  for (const node of graph.nodes) {
    if (processed.has(node.id) && distances.has(node.id)) {
      levels.set(node.id, distances.get(node.id));
    }
  }
  return levels;
}

export function validateGraph(graph) {
  const errors = [];
  const ids = new Set();

  for (const node of graph.nodes) {
    if (!node.id || ids.has(node.id) || isRootNodeId(node.id)) {
      errors.push({ code: "duplicate_node", nodeId: node.id ?? null });
    }
    ids.add(node.id);
    if (!Object.hasOwn(BRANCHES, node.branch)) {
      errors.push({ code: "unknown_branch", nodeId: node.id });
    }
    if (!["card", "conditional"].includes(node.type)) {
      errors.push({ code: "invalid_node_type", nodeId: node.id });
    }
  }

  const edgeKeys = new Set();
  const occupiedRoots = new Set();
  const occupiedPairs = new Set();
  for (const edge of graph.edges) {
    const key = `${edge.from}\u0000${edge.to}`;
    if (edgeKeys.has(key)) errors.push({ code: "duplicate_edge", edge });
    edgeKeys.add(key);

    const targets = targetMembers(graph, edge.to);
    const target = targets[0];
    const source = isRootNodeId(edge.from)
      ? null
      : graph.nodes.find((node) => node.id === edge.from);

    if (!target || (!isRootNodeId(edge.from) && !source)) {
      errors.push({ code: "missing_endpoint", edge });
      continue;
    }
    if (source && source.branch !== target.branch) {
      errors.push({ code: "cross_branch", edge });
    }
    if (target?.pairId) {
      if (occupiedPairs.has(target.pairId)) {
        errors.push({ code: "pair_input_occupied", edge, pairId: target.pairId });
      }
      occupiedPairs.add(target.pairId);
    }
    if (isRootNodeId(edge.from) && target) {
      const rootBranch = Object.keys(ROOT_NODE_IDS).find(key => ROOT_NODE_IDS[key] === edge.from);
      if (rootBranch !== target.branch) errors.push({ code: "root_branch_mismatch", edge });
      if (occupiedRoots.has(edge.from)) errors.push({ code: "root_output_occupied", edge, branch: rootBranch });
      occupiedRoots.add(edge.from);
    }
  }

  const visiting = new Set();
  const visited = new Set();
  function visit(id) {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    const sources = pairMembers(graph, id).map((node) => node.id);
    for (const edge of graph.edges) {
      if ((edge.from === id || sources.includes(edge.from)) && visit(edge.to)) return true;
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  }
  for (const rootId of Object.values(ROOT_NODE_IDS)) if (visit(rootId)) errors.push({ code: "cycle" });
  for (const node of graph.nodes) {
    if (!visited.has(node.id) && visit(node.id)) {
      errors.push({ code: "cycle" });
      break;
    }
  }

  if (!errors.some((error) => error.code === "cycle")) {
    const levels = getNodeLevels(graph);
    for (const edge of graph.edges) {
      const sourceLevel = isRootNodeId(edge.from) ? 0 : levels.get(edge.from);
      const targetLevel = targetMembers(graph, edge.to).reduce((level, node) => {
        const value = levels.get(node.id);
        return value === null ? null : Math.max(level ?? 0, value ?? 0);
      }, 0);
      if (sourceLevel === null && targetLevel !== null) {
        errors.push({ code: "invalid_level", edge });
      }
    }
  }

  return { valid: errors.length === 0, errors };
}
