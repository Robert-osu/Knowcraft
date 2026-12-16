"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.GraphInteractionController = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function create(options = {}) {
    const {
      workspace, documentRef = document,
      getNodes, getEdges, setEdges,
      selectedNodes, renderNodeSelection,
      getPort, workspacePointFromClient, getWorkspaceZoom,
      getWireState, setWireState, draw, save,
      onNodesMoved = null,
      onConnectNodes = null,
      onDisconnectOutput = null,
      onParamsChanged = null
    } = options;

    let dragState = null;
    let selectionState = null;
    let selectionBox = null;
    const registered = new Map();
    const capturedPointers = new Set();

    function capturePointer(event) {
      workspace.setPointerCapture(event.pointerId);
      capturedPointers.add(event.pointerId);
    }

    function releasePointer(pointerId) {
      if (!capturedPointers.has(pointerId)) return;
      try {
        if (workspace.hasPointerCapture?.(pointerId)) workspace.releasePointerCapture?.(pointerId);
      } catch (_) {}
      capturedPointers.delete(pointerId);
    }

    function nodeRect(node) {
      return {
        left: node.offsetLeft,
        top: node.offsetTop,
        right: node.offsetLeft + node.offsetWidth,
        bottom: node.offsetTop + node.offsetHeight
      };
    }

    function startWire(event, sourceNode) {
      if (event.button !== 0) return;
      const area = workspace.getBoundingClientRect();
      if (onDisconnectOutput) onDisconnectOutput(sourceNode.id);
      else setEdges(getEdges().filter(item => item.from !== sourceNode.id));
      setWireState({
        from: sourceNode.id,
        pointerId: event.pointerId,
        pointer: {
          x: (event.clientX - area.left) / getWorkspaceZoom(),
          y: (event.clientY - area.top) / getWorkspaceZoom()
        }
      });
      capturePointer(event);
      save();
      draw(getWireState().pointer);
      event.preventDefault();
      event.stopPropagation();
    }

    function updateSelectionBox(event) {
      if (!selectionState || selectionState.pointerId !== event.pointerId || !selectionBox) return;
      const area = workspace.getBoundingClientRect();
      const x = (event.clientX - area.left) / getWorkspaceZoom();
      const y = (event.clientY - area.top) / getWorkspaceZoom();
      const bounds = window.RobotProgrammerCore.SelectionGeometry.boundsFromPoints(
        { x: selectionState.startX, y: selectionState.startY }, { x, y }
      );
      Object.assign(selectionBox.style, {
        left: bounds.left + "px",
        top: bounds.top + "px",
        width: (bounds.right - bounds.left) + "px",
        height: (bounds.bottom - bounds.top) + "px"
      });
    }

    function finishSelection(event) {
      if (!selectionState || selectionState.pointerId !== event.pointerId) return;
      const area = workspace.getBoundingClientRect();
      const end = {
        x: (event.clientX - area.left) / getWorkspaceZoom(),
        y: (event.clientY - area.top) / getWorkspaceZoom()
      };
      const start = { x: selectionState.startX, y: selectionState.startY };
      const geometry = window.RobotProgrammerCore.SelectionGeometry;
      const bounds = geometry.boundsFromPoints(start, end);
      if (geometry.isDrag(start, end)) {
        if (!selectionState.additive) selectedNodes.clear();
        getNodes().forEach(node => {
          if (geometry.intersects(nodeRect(node), bounds)) selectedNodes.add(node);
        });
      } else if (!selectionState.additive) {
        selectedNodes.clear();
      }
      releasePointer(event.pointerId);
      selectionBox?.remove();
      selectionBox = null;
      selectionState = null;
      renderNodeSelection();
    }

    function onWorkspacePointerDown(event) {
      if (event.button !== 0 || event.target !== workspace) return;
      const area = workspace.getBoundingClientRect();
      selectionState = {
        pointerId: event.pointerId,
        startX: (event.clientX - area.left) / getWorkspaceZoom(),
        startY: (event.clientY - area.top) / getWorkspaceZoom(),
        additive: event.ctrlKey || event.metaKey || event.shiftKey
      };
      selectionBox = documentRef.createElement("div");
      selectionBox.className = "programmer-selection-box";
      workspace.appendChild(selectionBox);
      capturePointer(event);
      updateSelectionBox(event);
      event.preventDefault();
    }

    function onDocumentPointerMove(event) {
      if (dragState && dragState.pointerId === event.pointerId) {
        const current = workspacePointFromClient(event.clientX, event.clientY);
        const dx = current.x - dragState.startPointer.x;
        const dy = current.y - dragState.startPointer.y;
        dragState.startPositions.forEach((position, node) => {
          const left = Math.max(0, Math.min(workspace.clientWidth - node.offsetWidth, position.left + dx));
          const top = Math.max(0, Math.min(workspace.clientHeight - node.offsetHeight, position.top + dy));
          node.style.left = left + "px";
          node.style.top = top + "px";
        });
        draw();
      }
      const wire = getWireState();
      if (wire && wire.pointerId === event.pointerId) {
        const area = workspace.getBoundingClientRect();
        setWireState({
          ...wire,
          pointer: {
            x: (event.clientX - area.left) / getWorkspaceZoom(),
            y: (event.clientY - area.top) / getWorkspaceZoom()
          }
        });
        draw();
      }
    }

    function finishNodeDrag(event) {
      if (!dragState || dragState.pointerId !== event.pointerId) return;
      const positions = {};
      dragState.startPositions.forEach((position, node) => {
        node.classList.remove("is-dragging");
        positions[node.id] = { x: node.offsetLeft, y: node.offsetTop };
      });
      onNodesMoved?.(positions);
      releasePointer(event.pointerId);
      dragState = null;
      save();
      draw();
    }

    function finishWire(event) {
      const wire = getWireState();
      if (!wire || wire.pointerId !== event.pointerId) return;
      const targetPort = documentRef.elementFromPoint(event.clientX, event.clientY)
        ?.closest(".program-node-port-input");
      const targetNode = targetPort?.closest(".program-node");
      if (targetNode && targetNode.id !== wire.from) {
        if (onConnectNodes) onConnectNodes(wire.from, targetNode.id);
        else setEdges([
          ...getEdges().filter(item => item.from !== wire.from),
          { from: wire.from, to: targetNode.id }
        ]);
      }
      setWireState(null);
      releasePointer(event.pointerId);
      save();
      draw();
    }

    function cancelWire(event) {
      const wire = getWireState();
      if (!wire || wire.pointerId !== event.pointerId) return;
      setWireState(null);
      releasePointer(event.pointerId);
      save();
      draw();
    }

    function registerNode(node) {
      if (registered.has(node)) return;
      const listeners = [];
      const add = (element, name, handler) => {
        if (!element) return;
        element.addEventListener(name, handler);
        listeners.push([element, name, handler]);
      };

      add(getPort(node, "output"), "pointerdown", event => startWire(event, node));
      add(getPort(node, "input"), "pointerdown", event => {
        const edge = getEdges().find(item => item.to === node.id);
        if (!edge) return;
        const source = getNodes().find(item => item.id === edge.from);
        if (source) startWire(event, source);
      });

      const header = node.querySelector(".program-node-header");
      add(header, "pointerdown", event => {
        if (event.button !== 0 || event.target.closest(".program-node-port")) return;
        if (event.ctrlKey || event.metaKey || event.shiftKey) {
          if (selectedNodes.has(node)) selectedNodes.delete(node);
          else selectedNodes.add(node);
          renderNodeSelection();
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (!selectedNodes.has(node)) {
          selectedNodes.clear();
          selectedNodes.add(node);
          renderNodeSelection();
        }
        const startPositions = new Map();
        selectedNodes.forEach(selected => {
          startPositions.set(selected, { left: selected.offsetLeft, top: selected.offsetTop });
          selected.classList.add("is-dragging");
        });
        dragState = {
          node,
          pointerId: event.pointerId,
          startPointer: workspacePointFromClient(event.clientX, event.clientY),
          startPositions
        };
        capturePointer(event);
        event.preventDefault();
      });

      node.querySelectorAll("input, select, textarea").forEach(field => {
        const commitParams = () => {
          onParamsChanged?.(node);
          save();
        };
        add(field, "input", commitParams);
        add(field, "change", commitParams);
      });
      registered.set(node, listeners);
    }

    workspace.addEventListener("pointerdown", onWorkspacePointerDown);
    workspace.addEventListener("pointermove", updateSelectionBox);
    workspace.addEventListener("pointerup", finishSelection);
    workspace.addEventListener("pointercancel", finishSelection);
    documentRef.addEventListener("pointermove", onDocumentPointerMove);
    documentRef.addEventListener("pointerup", finishNodeDrag);
    documentRef.addEventListener("pointerup", finishWire);
    documentRef.addEventListener("pointercancel", finishNodeDrag);
    documentRef.addEventListener("pointercancel", cancelWire);

    function unregisterNode(node) {
      const listeners = registered.get(node);
      if (!listeners) return false;
      listeners.forEach(([element, name, handler]) => element.removeEventListener(name, handler));
      registered.delete(node);
      return true;
    }

    function destroy() {
      workspace.removeEventListener("pointerdown", onWorkspacePointerDown);
      workspace.removeEventListener("pointermove", updateSelectionBox);
      workspace.removeEventListener("pointerup", finishSelection);
      workspace.removeEventListener("pointercancel", finishSelection);
      documentRef.removeEventListener("pointermove", onDocumentPointerMove);
      documentRef.removeEventListener("pointerup", finishNodeDrag);
      documentRef.removeEventListener("pointerup", finishWire);
      documentRef.removeEventListener("pointercancel", finishNodeDrag);
      documentRef.removeEventListener("pointercancel", cancelWire);
      for (const pointerId of [...capturedPointers]) releasePointer(pointerId);
      for (const node of [...registered.keys()]) unregisterNode(node);
      selectionBox?.remove();
      selectionBox = null;
      selectionState = null;
      dragState?.startPositions.forEach((position, node) => node.classList.remove("is-dragging"));
      dragState = null;
      setWireState(null);
    }

    return Object.freeze({ registerNode, unregisterNode, destroy });
  }

  return Object.freeze({ create });
});
