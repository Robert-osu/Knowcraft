"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.LegacyProgramDomAdapter = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function create(options = {}) {
    const {
      nodes, nodeById, startNode, moveNode, turnNode,
      getEdges, setEdges, graphInteraction,
      cloneNode, registerNode, domBridge,
      getQuickSequence, setQuickSequence,
      documentRef = typeof document !== "undefined" ? document : null,
      escapeSelector = value => CSS.escape(value)
    } = options;

    function snapshot() {
      return {
        version: 5,
        nodes: nodes.map(node => ({
          id: node.id,
          x: node.offsetLeft,
          y: node.offsetTop,
          parameters: Object.fromEntries(Array.from(node.querySelectorAll("input, select, textarea"))
            .filter(field => field.id)
            .map(field => [field.id, field.value]))
        })),
        connections: getEdges().map(edge => ({ from: edge.from, to: edge.to }))
      };
    }

    function applyProgram(data) {
      if (!data || ![1, 2, 3, 4, 5].includes(data.version) || !Array.isArray(data.nodes)) {
        throw new Error("Некорректный формат программы");
      }

      const savedNodeIds = new Set(
        data.nodes.filter(saved => saved && typeof saved.id === "string").map(saved => saved.id)
      );
      for (let index = nodes.length - 1; index >= 0; index--) {
        const node = nodes[index];
        if (node === startNode || savedNodeIds.has(node.id)) continue;
        graphInteraction.unregisterNode(node);
        nodeById.delete(node.id);
        node.remove();
        nodes.splice(index, 1);
      }

      data.nodes.forEach(saved => {
        if (!saved || typeof saved.id !== "string" || nodeById.has(saved.id)) return;
        const match = domBridge.templateForSavedId(saved.id, documentRef);
        const template = match?.template;
        if (!template) return;
        const dynamicNode = cloneNode(template, match.suffix, 0);
        nodes.push(dynamicNode);
        nodeById.set(dynamicNode.id, dynamicNode);
        registerNode(dynamicNode);
        const sequence = Number.parseInt(match.suffix.replace("quick-", ""), 10);
        if (Number.isFinite(sequence)) setQuickSequence(Math.max(getQuickSequence(), sequence));
      });

      const legacyLayoutCollapsed = data.version <= 4 && data.nodes.length > 1 &&
        data.nodes.every(saved => Number.isFinite(saved.x) && Number.isFinite(saved.y) &&
          Math.abs(saved.x) < 0.001 && Math.abs(saved.y) < 0.001);

      data.nodes.forEach(saved => {
        const node = nodes.find(item => item.id === saved.id);
        if (!node) return;

        if (legacyLayoutCollapsed) {
          const dynamicIndex = nodes.indexOf(node) - 7;
          if (dynamicIndex >= 0) {
            node.style.left = (260 + (dynamicIndex % 5) * 240) + "px";
            node.style.top = (210 + Math.floor(dynamicIndex / 5) * 190) + "px";
          }
        } else if (Number.isFinite(saved.x)) {
          node.style.left = data.version >= 5
            ? Math.max(0, saved.x) + "px"
            : (Math.max(0, Math.min(1, saved.x)) * 100) + "%";
        }
        if (!legacyLayoutCollapsed && Number.isFinite(saved.y)) {
          node.style.top = data.version >= 5
            ? Math.max(0, saved.y) + "px"
            : (Math.max(0, Math.min(1, saved.y)) * 100) + "%";
        }

        if (saved.parameters && typeof saved.parameters === "object") {
          Object.entries(saved.parameters).forEach(([id, value]) => {
            const field = node.querySelector("#" + escapeSelector(id));
            if (field && (typeof value === "string" || typeof value === "number")) {
              field.value = String(value);
            }
          });
        }
      });

      if (data.version === 2 && Array.isArray(data.connections)) {
        setEdges(data.connections.filter(edge =>
          edge && edge.from === startNode.id && edge.to === moveNode.id
        ).slice(0, 1));
      } else if ([3, 4, 5].includes(data.version) && Array.isArray(data.connections)) {
        const idMap = {
          "program-node-move": moveNode.id,
          "program-node-turn": turnNode.id
        };
        const valid = data.connections.map(edge => edge && ({
          from: idMap[edge.from] || edge.from,
          to: idMap[edge.to] || edge.to
        })).filter(edge =>
          edge && nodeById.has(edge.from) && nodeById.has(edge.to) && edge.from !== edge.to
        );
        setEdges(valid.filter((edge, index) =>
          valid.findIndex(item => item.from === edge.from) === index
        ));
      }
    }

    function applyCanonicalProgram(program) {
      const sequenceByType = { move: 0, turn: 0, empty: 0 };
      const idMap = new Map();
      const legacyNodes = program.nodes.map(node => {
        let domId;
        if (node.type === "start") {
          domId = startNode.id;
        } else {
          const template = domBridge.templateForType(node.type, documentRef);
          if (!template) throw new Error("Неизвестный тип ноды: " + node.type);
          const prefix = template.id + "-";
          const isRestorableDomId = nodeById.has(node.id) ||
            Boolean(domBridge.templateForSavedId(node.id, documentRef));
          if (node.id.startsWith(prefix) && isRestorableDomId) {
            domId = node.id;
          } else {
            sequenceByType[node.type] += 1;
            domId = prefix + "quick-import-" + sequenceByType[node.type];
          }
        }
        idMap.set(node.id, domId);
        return {
          id: domId,
          x: node.position.x,
          y: node.position.y,
          parameters: domBridge.getLegacyParameters(node.type, domId, node.params)
        };
      });
      const connections = program.edges.map(edge => ({
        from: idMap.get(edge.from),
        to: idMap.get(edge.to)
      })).filter(edge => edge.from && edge.to);
      applyProgram({ version: 5, nodes: legacyNodes, connections });

      // The DOM adapter may need to assign a restorable legacy DOM id to a
      // canonical node id (for example, an imported "move-1"). Keep the
      // canonical model in the exact same identity space as the rendered DOM,
      // otherwise later drag operations cannot update the persisted node.
      return {
        ...program,
        startNodeId: idMap.get(program.startNodeId),
        nodes: program.nodes.map(node => ({ ...node, id: idMap.get(node.id) })),
        edges: program.edges.map(edge => ({
          ...edge,
          from: idMap.get(edge.from),
          to: idMap.get(edge.to)
        }))
      };
    }

    return Object.freeze({ snapshot, applyProgram, applyCanonicalProgram });
  }

  return Object.freeze({ create });
});
