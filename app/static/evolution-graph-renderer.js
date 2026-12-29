export function createGraphRenderer({
  getGraph, getActiveBranch, getSelectedId, getLibraryCard, esc,
  isRootNodeId, getLayout, getLayoutMeta, connectorLayer,
}) {
  function nodeMarkup(node) {
    const isConditional = node.type === "conditional";
    const branchClass = node.branch === "round" ? "round-node" : "square-node";
    const card = node.cardId ? getLibraryCard(node.cardId) : null;
    const title = card?.name || node.title || (isConditional ? "Условие не задано" : "Пустой слот карточки");
    if (isConditional) {
      return `<article class="graph-node conditional-node ${branchClass}${getSelectedId() === node.id ? " is-selected" : ""}" data-node-id="${esc(node.id)}">
        <span class="connection-input" aria-hidden="true"></span>
        <button class="node-main" type="button"><span class="node-type">УСЛОВИЕ</span><strong>${esc(title)}</strong><small>${esc(node.condition || "Условие не задано")}</small></button>
        <button class="connection-handle conditional-output" data-outcome="yes" type="button" aria-label="Начать связь по условию Да"><span>Да</span></button>
        <button class="connection-handle conditional-output" data-outcome="no" type="button" aria-label="Начать связь по условию Нет"><span>Нет</span></button>
      </article>`;
    }
    return `<article class="graph-node card-node ${node.pairId ? "pair-slot-node " : ""}${branchClass}${getSelectedId() === node.id ? " is-selected" : ""}" data-node-id="${esc(node.id)}">
      ${node.pairId ? "" : '<span class="connection-input" aria-hidden="true"></span>'}
      <button class="node-main" type="button"><span class="node-type">КАРТОЧКА ${node.pairId ? "· ПАРА" : ""}</span><strong>${esc(title)}</strong><small>${esc(card?.description || node.description || "Карточка ещё не выбрана")}</small></button>
      <button class="node-library-action" type="button" data-open-library="${esc(node.id)}">${card ? "Изменить карточку" : "＋ Выбрать карточку"}</button>
      <button class="connection-handle" type="button" aria-label="Начать связь от узла"></button>
    </article>`;
  }

  function renderEdges(connectionPointer) {
    const graph = getGraph();
    const activeBranch = getActiveBranch();
    const layout = getLayout();
    const layoutMeta = getLayoutMeta();
    const nodesById = new Map(graph.nodes.map(node => [node.id, node]));
    const nodesByPair = new Map();
    for (const node of graph.nodes) {
      if (!node.pairId) continue;
      if (!nodesByPair.has(node.pairId)) nodesByPair.set(node.pairId, []);
      nodesByPair.get(node.pairId).push(node);
    }

    const paths = [];
    for (const edge of graph.edges) {
      const targetNode = nodesById.get(edge.to) || nodesByPair.get(edge.to)?.[0];
      if (targetNode?.branch !== activeBranch) continue;
      const targetNodes = nodesByPair.get(edge.to) || [];
      const targetPositions = targetNodes.length
        ? targetNodes.map(node => layout.get(node.id)).filter(Boolean)
        : [layout.get(edge.to)].filter(Boolean);
      const target = targetPositions.length
        ? {
            x: targetNodes.length
              ? targetPositions.reduce((sum, pos) => sum + (pos.groupX ?? pos.x), 0) / targetPositions.length
              : targetPositions[0].x,
            y: targetPositions[0].y,
            isPair: targetNodes.length > 0,
          }
        : null;
      const sourceNode = nodesById.get(edge.from);
      const source = isRootNodeId(edge.from) ? { x: layoutMeta.rootCenter, y: 133 } : layout.get(edge.from);
      if (!source || !target) continue;
      const sx = source.x;
      const sy = isRootNodeId(edge.from) ? source.y : source.y + (sourceNode?.pairId ? 74 : 65);
      const tx = target.x;
      const ty = target.y - (target.isPair ? 105 : targetNode?.type === "conditional" ? 8 : 65);
      const mid = sy + Math.max(35, (ty - sy) / 2);
      paths.push(`<path class="graph-edge" d="M ${sx} ${sy} V ${mid} H ${tx} V ${ty}" data-from="${esc(edge.from)}" data-to="${esc(edge.to)}"></path>`);
      if (edge.outcome) {
        paths.push(`<text class="graph-edge-label" x="${(sx + tx) / 2}" y="${mid - 7}" text-anchor="middle">${edge.outcome === "yes" ? "Да" : "Нет"}</text>`);
      }
    }
    if (connectionPointer) {
      const source = isRootNodeId(connectionPointer.from)
        ? { x: layoutMeta.rootCenter, y: 133 }
        : layout.get(connectionPointer.from);
      if (source) {
        const activeSourceNode = nodesById.get(connectionPointer.from);
        const sy = isRootNodeId(connectionPointer.from)
          ? source.y
          : source.y + (activeSourceNode?.pairId ? 74 : activeSourceNode?.type === "conditional" ? 165 : 65);
        paths.push(`<path class="graph-edge is-drawing" d="M ${source.x} ${sy} L ${connectionPointer.x} ${connectionPointer.y}"></path>`);
      }
    }
    connectorLayer.innerHTML = paths.join("");
  }

  return { nodeMarkup, renderEdges };
}
