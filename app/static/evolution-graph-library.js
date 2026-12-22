export function createGraphLibraryController({
  libraryDialog,
  libraryCardList,
  getElement,
  getGraph,
  getActiveBranch,
  getBranches,
  libraryDataController,
  getLibraryCard,
  getLibraryPairs,
  markChanged,
  render,
  esc,
}) {
  let activeLibraryNodeId = null;
  let activeCollection = "common";
  let activeCategory = "all";
  let dependentOnly = false;

  const getLibraryData = () => libraryDataController.getData();

  function activeLibraryNode() {
    return getGraph().nodes.find(node => node.id === activeLibraryNodeId && node.type === "card") || null;
  }

  function renderLibrary() {
    const node = activeLibraryNode();
    if (!node || !getLibraryData()) return;
    getElement("library-branch-label").textContent = `Ветка: ${getBranches()[node.branch].label}. Общие карточки можно использовать по одному разу в каждой ветке.`;
    for (const tab of document.querySelectorAll("[data-library-collection]")) {
      tab.classList.toggle("is-active", tab.dataset.libraryCollection === activeCollection);
      tab.disabled = tab.dataset.libraryCollection !== "common" && tab.dataset.libraryCollection !== node.branch;
    }
    const categorySelect = getElement("library-category");
    if (categorySelect.options.length === 1) {
      const knownCategories = new Set();
      for (const category of getLibraryData().categories) {
        const option = document.createElement("option");
        option.value = category.id;
        option.textContent = category.name;
        categorySelect.append(option);
        knownCategories.add(category.id);
      }
      const unlistedCategories = [...new Set(getLibraryData().cards.map(card => card.category).filter(id => id && !knownCategories.has(id)))];
      for (const categoryId of unlistedCategories) {
        const option = document.createElement("option");
        option.value = categoryId;
        option.textContent = `${categoryId} (нет в справочнике)`;
        categorySelect.append(option);
      }
    }
    categorySelect.value = activeCategory;
    getElement("library-dependent").checked = dependentOnly;
    const graph = getGraph();
    const sibling = node.pairId ? graph.nodes.find(item => item.pairId === node.pairId && item.id !== node.id) : null;
    const visible = getLibraryData().cards.filter(card =>
      libraryDataController.collectionFor(card) === activeCollection &&
      libraryDataController.isCompatible(card, node.branch) &&
      (activeCategory === "all" || card.category === activeCategory) &&
      (!dependentOnly || (card.prerequisites || []).length > 0)
    );
    getElement("library-result-count").textContent = `Карточек: ${visible.length} из ${getLibraryData().cards.length}`;
    if (!visible.length) {
      libraryCardList.innerHTML = `<div class="library-empty">В этой коллекции пока нет карточек, подходящих для выбранной ветки и фильтров.</div>`;
      return;
    }
    libraryCardList.innerHTML = visible.map(card => {
      const category = getLibraryData().categories.find(item => item.id === card.category)?.name || card.category || "Без категории";
      const used = libraryDataController.findUsedNode(card.id, node.branch, [node.id]);
      const alreadySelected = node.cardId === card.id;
      const pairedId = getLibraryPairs().get(card.id);
      const pairedCard = pairedId ? getLibraryCard(pairedId) : null;
      const pairedCompatible = pairedCard && libraryDataController.isCompatible(pairedCard, node.branch);
      const pairedUsed = pairedCard ? libraryDataController.findUsedNode(pairedCard.id, node.branch, [node.id, ...(sibling ? [sibling.id] : [])]) : null;
      const pairButtonDisabled = !pairedCard || !pairedCompatible || !sibling || Boolean(used || pairedUsed);
      const pairLabel = !pairedCard ? "Нет парной карточки" : !pairedCompatible ? "Пара несовместима с формой" : pairedUsed ? "Вторая карточка уже используется" : sibling?.cardId && sibling.cardId !== pairedCard.id ? "Заменить и установить пару" : "Установить обе карточки";
      const usage = used ? "Уже используется в этой ветке" : alreadySelected ? "Уже установлена в этом слоте" : "Свободна в этой ветке";
      const prereq = (card.prerequisites || []).length ? `Зависимая · ${card.prerequisites.length} требований` : "Без предпосылок";
      return `<article class="library-card ${used ? "is-used" : ""}">
        <div class="library-card-heading"><strong>${esc(card.name)}</strong><span class="library-card-category">${esc(category)}</span></div>
        <p class="library-card-description">${esc(card.description)}</p>
        <div class="library-card-meta"><span class="library-chip">${esc(card.status || "без статуса")}</span><span class="library-chip">${esc(prereq)}</span><span class="library-chip ${used ? "used" : ""}">${esc(usage)}</span></div>
        ${pairedCard ? `<div class="library-card-pair">Парная альтернатива: <strong>${esc(pairedCard.name)}</strong>${pairedCard.description ? ` — ${esc(pairedCard.description)}` : ""}</div>` : ""}
        <div class="library-card-actions">
          <button class="primary" type="button" data-select-card="${esc(card.id)}" ${used ? "disabled" : ""}>Выбрать карточку</button>
          <button type="button" data-select-pair="${esc(card.id)}" ${pairButtonDisabled ? "disabled" : ""}>${esc(pairLabel)}</button>
        </div>
      </article>`;
    }).join("");
  }

  async function open(nodeId) {
    activeLibraryNodeId = nodeId;
    activeCollection = "common";
    activeCategory = "all";
    dependentOnly = false;
    libraryCardList.innerHTML = `<div class="library-empty">Загружаю библиотеку карточек…</div>`;
    libraryDialog.showModal();
    try {
      await libraryDataController.load();
      renderLibrary();
    } catch (error) {
      libraryCardList.innerHTML = `<div class="library-empty">${esc(error.message || "Не удалось загрузить библиотеку.")}</div>`;
    }
  }

  function selectLibraryCard(cardId, withPair) {
    const graph = getGraph();
    const node = activeLibraryNode();
    const card = getLibraryCard(cardId);
    if (!node || !card) return;
    if (!libraryDataController.isCompatible(card, node.branch)) {
      alert("Эта карточка несовместима с выбранной формой робота.");
      return;
    }
    const sibling = node.pairId ? graph.nodes.find(item => item.pairId === node.pairId && item.id !== node.id) : null;
    const excluded = [node.id, ...(withPair && sibling ? [sibling.id] : [])];
    if (libraryDataController.findUsedNode(card.id, node.branch, excluded)) {
      alert("Эта карточка уже используется в выбранной ветке.");
      return;
    }
    let pairedCard = null;
    if (withPair) {
      if (!sibling) { alert("У этого узла не найдена вторая карточка пары."); return; }
      pairedCard = getLibraryCard(getLibraryPairs().get(card.id));
      if (!pairedCard || !libraryDataController.isCompatible(pairedCard, node.branch)) {
        alert("Парная карточка несовместима с выбранной формой робота.");
        return;
      }
      if (libraryDataController.findUsedNode(pairedCard.id, node.branch, excluded)) {
        alert("Парная карточка уже используется в другой части этой ветки.");
        return;
      }
      if (sibling.cardId && sibling.cardId !== pairedCard.id) {
        if (!confirm(`Во втором слоте уже установлена карточка «${getLibraryCard(sibling.cardId)?.name || sibling.title}». Заменить её парной карточкой «${pairedCard.name}»?`)) return;
      }
    }
    libraryDataController.assignCard(node, card);
    if (withPair && sibling && pairedCard) libraryDataController.assignCard(sibling, pairedCard);
    markChanged();
    libraryDialog.close();
    render();
  }

  document.querySelectorAll("[data-library-collection]").forEach(tab => tab.addEventListener("click", () => {
    activeCollection = tab.dataset.libraryCollection;
    renderLibrary();
  }));
  getElement("library-category").addEventListener("change", event => { activeCategory = event.target.value; renderLibrary(); });
  getElement("library-dependent").addEventListener("change", event => { dependentOnly = event.target.checked; renderLibrary(); });
  libraryCardList.addEventListener("click", event => {
    const single = event.target.closest("[data-select-card]");
    const pair = event.target.closest("[data-select-pair]");
    if (single) selectLibraryCard(single.dataset.selectCard, false);
    if (pair) selectLibraryCard(pair.dataset.selectPair, true);
  });
  getElement("close-library").addEventListener("click", () => libraryDialog.close());

  return { open, render: renderLibrary };
}
