export function createGraphUiController({
  nodeLayer,
  createForm,
  branchTabs,
  getGraph,
  getActiveBranch,
  setActiveBranch,
  setSelectedId,
  graphCreationController,
  graphInteractionController,
  openLibrary,
  markChanged,
  render,
}) {
  function handlePairTitleInput(event) {
    const titleInput = event.target.closest("[data-pair-title]");
    if (!titleInput) return;
    const pairId = titleInput.dataset.pairTitle;
    for (const node of getGraph().nodes.filter(item => item.pairId === pairId)) {
      node.pairTitle = titleInput.value;
    }
    markChanged();
  }

  function handleLibraryOpen(event) {
    const libraryAction = event.target.closest("[data-open-library]");
    if (libraryAction) openLibrary(libraryAction.dataset.openLibrary);
  }

  function handleBranchChange(tab) {
    const nextBranch = tab.dataset.graphBranch;
    if (getActiveBranch() === nextBranch) return;
    setActiveBranch(nextBranch);
    setSelectedId(null);
    graphInteractionController.cancelConnection();
    render();
  }

  function initialize() {
    nodeLayer.addEventListener("click", event => graphCreationController.handleInsertionClick(event));
    createForm.addEventListener("click", event => graphCreationController.handleCreateClick(event));
    nodeLayer.addEventListener("input", handlePairTitleInput);
    nodeLayer.addEventListener("click", handleLibraryOpen);
    branchTabs.forEach(tab => tab.addEventListener("click", () => handleBranchChange(tab)));
  }

  return { initialize };
}
