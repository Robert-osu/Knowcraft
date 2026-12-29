export function createGraphPropertiesController({
  properties,
  getGraph,
  getSelectedId,
  setSelectedId,
  getLibraryCard,
  getLibraryData,
  getLibraryPairs,
  markChanged,
  removeNode,
  openLibrary,
  render,
  esc,
  getBranches,
}) {
  const emptyMarkup = `<div class="properties-empty"><span class="empty-icon">◇</span><strong>Ничего не выбрано</strong><p>Выберите узел на холсте, чтобы посмотреть и изменить его свойства.</p></div>`;

  function render() {
    const graph = getGraph();
    const node = graph.nodes.find(item => item.id === getSelectedId());
    if (!node) {
      properties.innerHTML = emptyMarkup;
      return;
    }

    const incoming = graph.edges.filter(edge => edge.to === (node.pairId || node.id));
    const outgoing = graph.edges.filter(edge => edge.from === node.id);
    const card = node.cardId ? getLibraryCard(node.cardId) : null;
    const libraryData = getLibraryData();
    const categoryName = libraryData?.categories?.find(item => item.id === card?.category)?.name || card?.category || "";
    const pairs = getLibraryPairs();
    const cardDetails = card ? `<div class="property-card-details">
      <h3>Описание</h3><p>${esc(card.description)}</p>
      <h3>Категория</h3><p>${esc(categoryName)}</p>
      <h3>Механики</h3><ul>${(card.mechanics || []).map(item => `<li>${esc(item)}</li>`).join("") || "<li>Не указаны</li>"}</ul>
      <h3>Эффекты</h3><p>${(card.effects || []).map(esc).join(", ") || "Не заданы"}</p>
      <h3>Предпосылки</h3><ul>${(card.prerequisites || []).map(id => `<li>${esc(getLibraryCard(id)?.name || id)}</li>`).join("") || "<li>Нет</li>"}</ul>
      ${pairs.has(card.id) ? `<h3>Парная альтернатива</h3><p>${esc(getLibraryCard(pairs.get(card.id))?.name || pairs.get(card.id))}</p>` : ""}
    </div>` : node.cardId ? `<div class="property-card-details"><h3>Описание</h3><p>${esc(node.description || "Описание не сохранено")}</p><p>Дополнительные данные карточки недоступны: библиотека не загружена.</p></div>` : "";

    properties.innerHTML = `<div class="property-form">
      <span class="property-branch ${node.branch}">${getBranches()[node.branch].label}</span>
      <label>Название</label>
      <div class="property-node-title">${esc(card?.name || node.title || (node.type === "card" ? "Пустой слот карточки" : "Условие не задано"))}</div>
      ${node.type === "conditional" ? `<label for="node-condition">Условие</label><textarea id="node-condition" rows="4" placeholder="Опишите условие перехода">${esc(node.condition)}</textarea>` : `<button class="toolbar-button" id="open-card-library" type="button">${card ? "Заменить карточку" : "Выбрать карточку из библиотеки"}</button>${cardDetails}`}
      <div class="connection-summary"><strong>Связи</strong><span>Входящие: ${incoming.length}</span><span>Исходящие: ${outgoing.length}</span></div>
      <button class="toolbar-button danger-button" id="delete-node" type="button">Удалить узел</button>
    </div>`;

    if (node.type === "conditional") {
      properties.querySelector("#node-condition").addEventListener("change", event => {
        node.condition = event.target.value;
        markChanged();
      });
    } else {
      properties.querySelector("#open-card-library").addEventListener("click", () => openLibrary(node.id));
    }

    properties.querySelector("#delete-node").addEventListener("click", () => {
      if (!confirm("Удалить узел и все его связи?")) return;
      removeNode(graph, node.id);
      setSelectedId(null);
      markChanged();
      render();
    });
  }

  return { render };
}
