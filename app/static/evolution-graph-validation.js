export function createGraphValidationController({ getGraph, getNodeLevels, validateGraph }) {
  function collectIssues() {
    const graph = getGraph();
    const result = validateGraph(graph);
    const issues = [...result.errors];

    const levels = getNodeLevels(graph);
    for (const node of graph.nodes) {
      if (levels.get(node.id) === null) {
        issues.push({ code: "unreachable", nodeId: node.id });
      }
      if (node.type === "conditional" && !node.condition.trim()) {
        issues.push({ code: "missing_condition", nodeId: node.id });
      }
    }

    const pairs = new Map();
    for (const node of graph.nodes.filter(item => item.pairId)) {
      pairs.set(node.pairId, (pairs.get(node.pairId) || 0) + 1);
    }
    for (const [pairId, count] of pairs) {
      if (count !== 2) issues.push({ code: "incomplete_pair", pairId });
    }

    const cardUsage = new Map();
    for (const node of graph.nodes.filter(item => item.cardId)) {
      const key = `${node.branch}:${node.cardId}`;
      if (cardUsage.has(key)) issues.push({ code: "duplicate_card_in_branch", nodeId: node.id });
      else cardUsage.set(key, node.id);
    }
    return issues;
  }

  function showReport() {
    const issues = collectIssues();
    if (!issues.length) {
      alert("Проверка завершена: ошибок не обнаружено.");
      return issues;
    }
    alert("Проверка завершена. Найдено замечаний: " + issues.length + "\n" + issues.map(item => item.code).join("\n"));
    return issues;
  }

  return { collectIssues, showReport };
}
