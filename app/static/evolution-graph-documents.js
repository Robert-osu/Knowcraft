export function createGraphDocumentController({
  getGraph,
  setGraph,
  createInitialGraph,
  normalizeGraph,
  setSelectedId,
  render,
  loadLibrary,
  getElement,
  esc,
}) {
  async function apiRequest(url, options = {}) {
    const response = await fetch(url, {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    });
    if (!response.ok) {
      let detail = "Не удалось выполнить операцию с графом.";
      try { detail = (await response.json()).detail || detail; } catch {}
      throw new Error(detail);
    }
    return response.status === 204 ? null : response.json();
  }

  let graphId = null;
  let graphName = "Новый граф";
  let dirty = false;
  let changeVersion = 0;
  let saveTimer = null;
  let saving = false;
  let saveAgain = false;

  function scheduleAutosave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveGraph(), 750);
  }

  function markChanged() {
    dirty = true;
    changeVersion += 1;
    getElement("save-status").textContent = "Есть несохранённые изменения";
    getElement("save-graph").disabled = false;
    scheduleAutosave();
  }

  async function saveGraph() {
    clearTimeout(saveTimer);
    if (!dirty) return true;
    if (saving) { saveAgain = true; return false; }
    saving = true;
    let succeeded = true;
    try {
      do {
        saveAgain = false;
        const version = changeVersion;
        getElement("save-status").textContent = "Сохранение...";
        getElement("save-graph").disabled = true;
        const payload = { name: graphName.trim() || "Новый граф", graph: getGraph() };
        const saved = graphId
          ? await apiRequest(`/api/evolution-graphs/${encodeURIComponent(graphId)}`, { method: "PUT", body: JSON.stringify(payload) })
          : await apiRequest("/api/evolution-graphs", { method: "POST", body: JSON.stringify(payload) });
        graphId = saved.id;
        if (version === changeVersion) {
          dirty = false;
          getElement("save-status").textContent = "Сохранено";
          getElement("save-graph").disabled = true;
        } else {
          saveAgain = true;
        }
      } while (saveAgain);
    } catch (error) {
      succeeded = false;
      dirty = true;
      getElement("save-status").textContent = "Ошибка сохранения";
      getElement("save-graph").disabled = false;
      alert(error.message || "Не удалось сохранить граф.");
    } finally {
      saving = false;
    }
    return succeeded;
  }

  function confirmDiscardChanges() {
    return !dirty || confirm("Есть несохранённые изменения. Перейти без сохранения?");
  }

  async function applyDocument(documentData) {
    clearTimeout(saveTimer);
    saveTimer = null;
    graphId = documentData.id;
    graphName = documentData.name || "Новый граф";
    setGraph(normalizeGraph(documentData.graph));
    setSelectedId(null);
    dirty = false;
    changeVersion += 1;
    getElement("document-name").value = graphName;
    getElement("save-status").textContent = "Сохранено";
    getElement("save-graph").disabled = true;
    if (getGraph().nodes.some(node => node.cardId)) {
      try { await loadLibrary(); }
      catch (error) { console.warn("Не удалось загрузить библиотеку карточек:", error); }
    }
    render();
  }

  async function refreshGraphList() {
    const list = getElement("graph-document-list");
    list.innerHTML = '<div class="library-empty">Загружаю графы…</div>';
    try {
      const result = await apiRequest("/api/evolution-graphs");
      if (!result.graphs.length) {
        list.innerHTML = '<div class="library-empty">Пока нет сохранённых графов. Создайте первый граф.</div>';
        return;
      }
      list.innerHTML = result.graphs.map(item => `<article class="graph-document-row" data-graph-id="${esc(item.id)}">
        <div class="graph-document-info"><strong>${esc(item.name)}</strong><small>Изменён: ${esc(new Date(item.updated_at).toLocaleString())}</small></div>
        <div class="graph-document-actions">
          <button type="button" data-open-graph="${esc(item.id)}">Открыть</button>
          <button type="button" data-copy-graph="${esc(item.id)}">Копировать</button>
          <button type="button" data-delete-graph="${esc(item.id)}">Удалить</button>
        </div>
      </article>`).join("");
    } catch (error) {
      list.innerHTML = `<div class="library-empty">${esc(error.message)}</div>`;
    }
  }

  async function openGraphsDialog() {
    await refreshGraphList();
    getElement("graphs-dialog").showModal();
  }

  async function openSavedGraph(id) {
    if (saving) { alert("Дождитесь завершения сохранения текущего графа."); return; }
    if (!confirmDiscardChanges()) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    try {
      const documentData = await apiRequest(`/api/evolution-graphs/${encodeURIComponent(id)}`);
      await applyDocument(documentData);
      getElement("graphs-dialog").close();
    } catch (error) {
      if (dirty) scheduleAutosave();
      alert(error.message);
    }
  }

  async function createNewGraph() {
    if (saving) { alert("Дождитесь завершения сохранения текущего графа."); return; }
    if (!confirmDiscardChanges()) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    setGraph(createInitialGraph());
    graphId = null;
    graphName = "Новый граф";
    dirty = false;
    changeVersion += 1;
    setSelectedId(null);
    getElement("document-name").value = graphName;
    getElement("save-status").textContent = "Новый граф";
    getElement("save-graph").disabled = false;
    getElement("graphs-dialog").close();
    render();
  }

  async function saveAsCopy() {
    if (saving) { alert("Дождитесь завершения сохранения текущего графа."); return; }
    if (!graphId) {
      if (!dirty) markChanged();
      if (await saveGraph()) alert("Граф сохранён как новый документ. Для существующего графа можно создать отдельную копию.");
      return;
    }
    if (dirty && !(await saveGraph())) return;
    try {
      const copy = await apiRequest(`/api/evolution-graphs/${encodeURIComponent(graphId)}/copy`, { method: "POST" });
      await applyDocument(copy);
      alert("Создана отдельная копия графа.");
    } catch (error) { alert(error.message); }
  }

  async function copyGraph(id) {
    try {
      await apiRequest(`/api/evolution-graphs/${encodeURIComponent(id)}/copy`, { method: "POST" });
      await refreshGraphList();
    } catch (error) { alert(error.message); }
  }

  async function deleteGraph(id) {
    const deletingActive = graphId === id;
    if (deletingActive && saving) { alert("Дождитесь завершения сохранения текущего графа."); return; }
    if (deletingActive && !confirmDiscardChanges()) return;
    if (!confirm("Удалить этот граф без возможности восстановления?")) return;
    if (deletingActive) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      await apiRequest(`/api/evolution-graphs/${encodeURIComponent(id)}`, { method: "DELETE" });
      await refreshGraphList();
      if (deletingActive) {
        graphId = null;
        setGraph(createInitialGraph());
        graphName = "Новый граф";
        dirty = false;
        changeVersion += 1;
        getElement("document-name").value = graphName;
        getElement("save-status").textContent = "Новый граф";
        getElement("save-graph").disabled = false;
        render();
      }
    } catch (error) {
      if (deletingActive && dirty) scheduleAutosave();
      alert(error.message);
    }
  }

  function setName(value) {
    graphName = value;
    markChanged();
  }

  function normalizeName() {
    const normalized = graphName.trim() || "Новый граф";
    if (normalized !== graphName) {
      graphName = normalized;
      getElement("document-name").value = normalized;
      markChanged();
    }
  }

  return {
    markChanged,
    saveGraph,
    openGraphsDialog,
    openSavedGraph,
    createNewGraph,
    saveAsCopy,
    copyGraph,
    deleteGraph,
    refreshGraphList,
    setName,
    normalizeName,
    isDirty: () => dirty,
    isSaving: () => saving,
    hasSavedGraph: () => Boolean(graphId),
    getGraphId: () => graphId,
    getGraphName: () => graphName,
  };
}
