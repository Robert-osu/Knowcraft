export function createGraphCreationController({
  getGraph,
  getActiveBranch,
  getLayout,
  getLayoutMeta,
  getRootNodeId,
  getBranches,
  createNode,
  makeId,
  esc,
  createDialog,
  createForm,
  getElement,
  setSelectedId,
  markChanged,
  render,
  GraphModelError,
}) {
  let pendingCreate = null;

  function createPair(graph, branch, from, outcome) {
    const pairId = `pair-${crypto.randomUUID()}`;
    for (let slot = 0; slot < 2; slot += 1) {
      const node = createNode(graph, { id: makeId(), type: "card", branch, title: "" });
      node.pairId = pairId;
      node.pairSlot = slot;
      node.pairTitle = "";
      node.createdFrom = from;
      node.createdOutcome = outcome || null;
    }
    return pairId;
  }

  function createConditional(graph, branch, from, outcome) {
    const node = createNode(graph, { id: makeId(), type: "conditional", branch, title: "", condition: "" });
    node.createdFrom = from;
    node.createdOutcome = outcome || null;
    return node;
  }

  function insertionCellsMarkup() {
    const graph = getGraph();
    const activeBranch = getActiveBranch();
    const layout = getLayout();
    const layoutMeta = getLayoutMeta();
    const branches = getBranches();
    const cells = [];
    const activeRootId = getRootNodeId(activeBranch);
    const rootOccupied = graph.edges.some(edge => edge.from === activeRootId)
      || graph.nodes.some(node => node.createdFrom === activeRootId);
    if (!rootOccupied) {
      const x = layoutMeta.rootCenter;
      cells.push(`<div class="insertion-cell-position" style="left:${x}px;top:195px"><button class="insertion-cell ${activeBranch}" type="button" data-insert-from="${activeRootId}" data-insert-branch="${activeBranch}" aria-label="Добавить первый узел: ${branches[activeBranch].label}"><span class="insertion-plus">＋</span><span>Добавить</span></button></div>`);
    }
    for (const node of graph.nodes) {
      const pos = layout.get(node.id);
      if (!pos) continue;
      const outputs = node.type === "conditional"
        ? [{ outcome: "yes", label: "Да", offset: -100 }, { outcome: "no", label: "Нет", offset: 100 }]
        : [{ outcome: "", label: "Добавить", offset: 0 }];
      for (const output of outputs) {
        const alreadyHasCreatedChild = graph.nodes.some(child =>
          child.createdFrom === node.id && (child.createdOutcome || null) === (output.outcome || null)
        );
        if (alreadyHasCreatedChild) continue;
        if (output.outcome && graph.edges.some(edge => edge.from === node.id && edge.outcome === output.outcome)) continue;
        const x = layoutMeta.insertionPositions.get(node.id + ":" + output.outcome) ?? pos.x + output.offset;
        const label = output.outcome ? `${output.label} — добавить` : output.label;
        cells.push(`<div class="insertion-cell-position" style="left:${x}px;top:${pos.y + 180}px"><button class="insertion-cell ${node.branch}" type="button" data-insert-from="${esc(node.id)}" data-insert-branch="${node.branch}" data-insert-outcome="${output.outcome}" aria-label="${label}"><span class="insertion-plus">＋</span><span>${label}</span></button></div>`);
      }
    }
    return cells.join("");
  }

  function handleInsertionClick(event) {
    const insertionCell = event.target.closest("[data-insert-from]");
    if (!insertionCell) return;
    pendingCreate = {
      from: insertionCell.dataset.insertFrom,
      branch: insertionCell.dataset.insertBranch,
      outcome: insertionCell.dataset.insertOutcome || null,
    };
    getElement("create-dialog-title").textContent = `Добавить узел — ${getBranches()[pendingCreate.branch].label}`;
    createDialog.showModal();
  }

  function handleCreateClick(event) {
    const action = event.target.closest("[data-create]")?.dataset.create;
    if (!action || !pendingCreate) return;
    const { from, branch, outcome } = pendingCreate;
    const graph = getGraph();
    try {
      if (action === "pair") createPair(graph, branch, from, outcome);
      else if (action === "conditional") createConditional(graph, branch, from, outcome);
      else return;
      pendingCreate = null;
      setSelectedId(null);
      createDialog.close();
      markChanged();
      render();
    } catch (error) {
      alert(error instanceof GraphModelError ? error.message : "Не удалось добавить узел.");
    }
  }

  return { insertionCellsMarkup, handleInsertionClick, handleCreateClick };
}
