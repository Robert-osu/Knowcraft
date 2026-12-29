export function createGraphInteractionController({
  viewport,
  scene,
  zoomValue,
  zoomInButton,
  zoomOutButton,
  zoomResetButton,
  nodeLayer,
  connectorLayer,
  getGraph,
  getActiveBranch,
  getSelectedId,
  setSelectedId,
  getRootNodeId,
  isRootNodeId,
  connectNodes,
  removeEdge,
  markChanged,
  render,
  renderEdges,
  GraphModelError,
}) {
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  let panPointer = null;
  let connectionPointer = null;

  function transform() {
    scene.style.transform = `translate(calc(-50% + ${offsetX}px), calc(-50% + ${offsetY}px)) scale(${scale})`;
    zoomValue.textContent = `${Math.round(scale * 100)}%`;
  }

  function setZoom(value) {
    scale = Math.max(.45, Math.min(1.8, value));
    transform();
  }

  function resetZoom() {
    scale = 1;
    offsetX = 0;
    offsetY = 0;
    transform();
  }

  function scenePoint(event) {
    const rect = scene.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / scale,
      y: (event.clientY - rect.top) / scale,
    };
  }

  function stopPointer(event) {
    if (connectionPointer?.id === event.pointerId) {
      const sourceId = connectionPointer.from;
      const outcome = connectionPointer.outcome;
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const pairTarget = hit?.closest("[data-pair-id]")?.dataset.pairId;
      const nodeTarget = hit?.closest("[data-node-id]")?.dataset.nodeId;
      const targetId = pairTarget || nodeTarget;
      connectionPointer = null;

      if (targetId && !isRootNodeId(targetId)) {
        try {
          connectNodes(getGraph(), sourceId, targetId, outcome);
          markChanged();
        } catch (error) {
          alert(error instanceof GraphModelError ? error.message : "Не удалось создать связь.");
        }
      }
      render();
    }

    if (panPointer?.id === event.pointerId) {
      panPointer = null;
      viewport.classList.remove("is-panning");
    }
  }

  function initialize() {
    zoomInButton.addEventListener("click", () => setZoom(scale + .1));
    zoomOutButton.addEventListener("click", () => setZoom(scale - .1));
    zoomResetButton.addEventListener("click", resetZoom);

    nodeLayer.addEventListener("click", event => {
      if (event.target.closest(".connection-handle, [data-open-library]")) return;
      const node = event.target.closest("[data-node-id]");
      if (!node) return;
      setSelectedId(node.dataset.nodeId);
      render();
    });

    viewport.addEventListener("click", event => {
      if (event.target.closest("[data-node-id], .connection-handle, .graph-edge")) return;
      if (getSelectedId() === null) return;
      setSelectedId(null);
      render();
    });

    viewport.addEventListener("pointerdown", event => {
      // ПКМ панорамирует холст, даже если указатель находится над узлом.
      if (event.button === 2) {
        event.preventDefault();
        panPointer = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          ox: offsetX,
          oy: offsetY,
        };
        viewport.setPointerCapture(event.pointerId);
        viewport.classList.add("is-panning");
        return;
      }

      // ЛКМ начинает соединение только с выходного порта.
      if (event.button !== 0) return;
      const handle = event.target.closest(".connection-handle");
      if (!handle) return;
      event.preventDefault();
      const owner = handle.closest("[data-node-id]");
      connectionPointer = {
        id: event.pointerId,
        from: owner?.dataset.nodeId || getRootNodeId(getActiveBranch()),
        outcome: handle.dataset.outcome || null,
        ...scenePoint(event),
      };
      viewport.setPointerCapture(event.pointerId);
      renderEdges();
    });

    viewport.addEventListener("contextmenu", event => event.preventDefault());

    viewport.addEventListener("pointermove", event => {
      if (connectionPointer?.id === event.pointerId) {
        Object.assign(connectionPointer, scenePoint(event));
        renderEdges();
      } else if (panPointer?.id === event.pointerId) {
        offsetX = panPointer.ox + event.clientX - panPointer.x;
        offsetY = panPointer.oy + event.clientY - panPointer.y;
        transform();
      }
    });

    viewport.addEventListener("pointerup", stopPointer);
    viewport.addEventListener("pointercancel", stopPointer);
    viewport.addEventListener("lostpointercapture", event => {
      if (connectionPointer?.id === event.pointerId) {
        connectionPointer = null;
        renderEdges();
      }
      if (panPointer?.id === event.pointerId) {
        panPointer = null;
        viewport.classList.remove("is-panning");
      }
    });

    viewport.addEventListener("wheel", event => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom(scale + (event.deltaY < 0 ? .06 : -.06));
    }, { passive: false });

    connectorLayer.addEventListener("click", event => {
      const path = event.target.closest("[data-from][data-to]");
      if (!path || !confirm("Удалить эту связь?")) return;
      removeEdge(getGraph(), path.dataset.from, path.dataset.to);
      markChanged();
      render();
    });

    transform();
  }

  function cancelConnection() {
    connectionPointer = null;
  }

  return {
    initialize,
    getConnectionPointer: () => connectionPointer,
    cancelConnection,
  };
}
