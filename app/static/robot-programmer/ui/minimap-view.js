"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.MinimapView = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function create(options = {}) {
    const {
      svg, workspace, viewport, getNodes, getEdges, getStartNode, getZoom,
      documentRef = document
    } = options;
    const svgNS = "http://www.w3.org/2000/svg";
    const mapWidth = 180;
    const mapHeight = 112;
    let background = null;
    let viewportRect = null;
    const edgePaths = [];
    const nodeRects = [];

    function render() {
      if (!svg || !viewport) return;
      const nodes = getNodes();
      const edges = getEdges();
      const contentWidth = Math.max(1, workspace.offsetWidth);
      const contentHeight = Math.max(1, workspace.offsetHeight);
      const scaleX = mapWidth / contentWidth;
      const scaleY = mapHeight / contentHeight;

      if (!background) {
        background = documentRef.createElementNS(svgNS, "rect");
        background.setAttribute("width", mapWidth);
        background.setAttribute("height", mapHeight);
        background.setAttribute("rx", "7");
        background.setAttribute("class", "programmer-minimap-bg");
        svg.appendChild(background);
      }

      while (edgePaths.length < edges.length) {
        const line = documentRef.createElementNS(svgNS, "path");
        line.setAttribute("class", "programmer-minimap-edge");
        svg.insertBefore(line, nodeRects[0] || viewportRect || null);
        edgePaths.push(line);
      }
      while (edgePaths.length > edges.length) edgePaths.pop()?.remove();

      const nodesById = new Map(nodes.map(node => [node.id, node]));
      edges.forEach((edge, index) => {
        const from = nodesById.get(edge.from);
        const to = nodesById.get(edge.to);
        const line = edgePaths[index];
        if (!from || !to) {
          line.setAttribute("d", "");
          return;
        }
        line.setAttribute("d",
          "M " + (from.offsetLeft + from.offsetWidth / 2) * scaleX + " " +
          (from.offsetTop + from.offsetHeight / 2) * scaleY + " L " +
          (to.offsetLeft + to.offsetWidth / 2) * scaleX + " " +
          (to.offsetTop + to.offsetHeight / 2) * scaleY
        );
      });

      while (nodeRects.length < nodes.length) {
        const rect = documentRef.createElementNS(svgNS, "rect");
        rect.setAttribute("rx", "2");
        svg.insertBefore(rect, viewportRect || null);
        nodeRects.push(rect);
      }
      while (nodeRects.length > nodes.length) nodeRects.pop()?.remove();

      nodes.forEach((node, index) => {
        const rect = nodeRects[index];
        rect.setAttribute("x", node.offsetLeft * scaleX);
        rect.setAttribute("y", node.offsetTop * scaleY);
        rect.setAttribute("width", Math.max(3, node.offsetWidth * scaleX));
        rect.setAttribute("height", Math.max(3, node.offsetHeight * scaleY));
        rect.setAttribute("class", "programmer-minimap-node" +
          (node === getStartNode() ? " is-start" : ""));
      });

      if (!viewportRect) {
        viewportRect = documentRef.createElementNS(svgNS, "rect");
        viewportRect.setAttribute("class", "programmer-minimap-viewport");
        svg.appendChild(viewportRect);
      }
      const visible = window.RobotProgrammerCore.ViewportGeometry.minimapViewport({
        mapWidth, mapHeight, contentWidth, contentHeight,
        scrollLeft: viewport.scrollLeft,
        scrollTop: viewport.scrollTop,
        clientWidth: viewport.clientWidth,
        clientHeight: viewport.clientHeight,
        zoom: getZoom()
      });
      viewportRect.setAttribute("x", visible.x);
      viewportRect.setAttribute("y", visible.y);
      viewportRect.setAttribute("width", visible.width);
      viewportRect.setAttribute("height", visible.height);
    }

    return Object.freeze({ render });
  }

  return Object.freeze({ create });
});
