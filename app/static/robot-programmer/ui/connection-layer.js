"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.ConnectionLayer = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function create(options = {}) {
    const {
      workspace, visiblePath, previewPath, hitPath, edgePaths, svgNS,
      getNodes, getEdges, getWireState, getWorkspaceZoom, getPort,
      renderMinimap, documentRef = document
    } = options;

    function pointFor(element) {
      const area = workspace.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      const zoom = getWorkspaceZoom();
      return {
        x: (rect.left + rect.width / 2 - area.left) / zoom,
        y: (rect.top + rect.height / 2 - area.top) / zoom
      };
    }

    function portDirection(node, portElement, fallback) {
      if (!node || !portElement) return fallback;
      const nodeRect = node.getBoundingClientRect();
      const portRect = portElement.getBoundingClientRect();
      const nodeCenter = nodeRect.left + nodeRect.width / 2;
      const portCenter = portRect.left + portRect.width / 2;
      return portCenter < nodeCenter ? -1 : 1;
    }

    function curve(a, b, sourceNode, targetNode, sourcePort, targetPort) {
      const geometry = window.RobotProgrammerCore?.ConnectionGeometry;
      if (!geometry) throw new Error("Connection geometry module is not loaded");
      const sourceDirection = portDirection(sourceNode, sourcePort, 1);
      const targetDirection = portDirection(targetNode, targetPort, -1);
      const area = workspace.getBoundingClientRect();
      const zoom = getWorkspaceZoom();
      const toLocalRect = node => {
        const rect = node.getBoundingClientRect();
        return {
          left: (rect.left - area.left) / zoom,
          right: (rect.right - area.left) / zoom,
          top: (rect.top - area.top) / zoom,
          bottom: (rect.bottom - area.top) / zoom
        };
      };
      const sourceRect = sourceNode ? toLocalRect(sourceNode) : null;
      const targetRect = targetNode ? toLocalRect(targetNode) : null;
      const obstacles = getNodes()
        .filter(node => node !== sourceNode && node !== targetNode)
        .map(toLocalRect);
      return geometry.buildPath(a, b, {
        sourceDirection,
        targetDirection,
        targetOnLeft: Boolean(targetNode && b.x < a.x),
        sourceTop: sourceRect?.top,
        targetTop: targetRect?.top,
        obstacles
      });
    }

    function draw(pointer) {
      const nodes = getNodes();
      const edges = getEdges();
      const portPoints = new Map();
      const getPortPoint = (node, type) => {
        const element = getPort(node, type);
        if (!element) return null;
        if (!portPoints.has(element)) portPoints.set(element, pointFor(element));
        return portPoints.get(element);
      };

      while (edgePaths.length < edges.length) {
        const path = documentRef.createElementNS(svgNS, "path");
        visiblePath.parentNode.insertBefore(path, previewPath);
        edgePaths.push(path);
      }
      while (edgePaths.length > Math.max(1, edges.length)) {
        edgePaths.pop()?.remove();
      }

      edgePaths.forEach((path, index) => {
        const edge = edges[index];
        if (!edge) {
          path.setAttribute("d", "");
          return;
        }
        const from = nodes.find(node => node.id === edge.from);
        const to = nodes.find(node => node.id === edge.to);
        const sourcePort = from && getPort(from, "output");
        const targetPort = to && getPort(to, "input");
        const sourcePoint = from && getPortPoint(from, "output");
        const targetPoint = to && getPortPoint(to, "input");
        path.setAttribute("d", sourcePoint && targetPoint
          ? curve(sourcePoint, targetPoint, from, to, sourcePort, targetPort)
          : "");
      });

      if (hitPath) hitPath.setAttribute("d", edges[0] ? edgePaths[0].getAttribute("d") : "");
      renderMinimap?.();

      const wireState = getWireState();
      if (wireState) {
        const from = nodes.find(node => node.id === wireState.from);
        if (!from) return;
        const cursor = pointer || wireState.pointer;
        const sourcePort = getPort(from, "output");
        previewPath.setAttribute("d", curve(
          getPortPoint(from, "output"), cursor, from, null, sourcePort, null
        ));
      } else {
        previewPath.setAttribute("d", "");
      }
    }

    return Object.freeze({ draw });
  }

  return Object.freeze({ create });
});
