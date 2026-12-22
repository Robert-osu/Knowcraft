import { getNodeLevels } from "./evolution-graph-model.js";

export function createGraphLayout({ isRootNodeId, scene, connectorLayer }) {
  const positions = new Map();
  const meta = {
    rootCenter: 600,
    branchCenters: { round: 300, square: 900 },
    branchStarts: { round: 0, square: 650 },
    insertionPositions: new Map(),
  };

  function groupNodes(nodes) {
    const groups = new Map();
    for (const node of nodes) {
      const key = node.pairId || node.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(node);
    }
    return [...groups.entries()].map(([key, members]) => ({
      key,
      members: [...members].sort((a, b) => (a.pairSlot ?? 0) - (b.pairSlot ?? 0)),
      width: members.some(node => node.pairId) ? 434 : (members[0]?.type === "conditional" ? 190 : 210),
    }));
  }

  function computeLayout(graph, activeBranch) {
    const layout = positions;
    const layoutMeta = meta;
    // Созданные через «Добавить» узлы сохраняют логического родителя,
    // даже если связь между ними ещё не проведена вручную. Используем эти
    // метаданные только для раскладки, не добавляя реальные связи в граф.
    const layoutEdges = [...graph.edges];
    const linkedTargets = new Set(graph.edges.map(edge => edge.to));
    const layoutGroups = groupNodes(graph.nodes);
    for (const group of layoutGroups) {
      if (linkedTargets.has(group.key)) continue;
      const parentId = group.members.find(node => node.createdFrom)?.createdFrom;
      if (parentId && (isRootNodeId(parentId) || graph.nodes.some(node => node.id === parentId))) {
        layoutEdges.push({ from: parentId, to: group.key });
      }
    }
    const layoutGraph = { ...graph, edges: layoutEdges };
    const levels = getNodeLevels(layoutGraph);
    layout.clear();
    const branchRows = {};
    const branchWidths = {};
    let maxLevel = 0;

    // Сначала объединяем карточки каждой пары в один блок и определяем
    // реальную ширину каждого уровня, а не распределяем пары как одиночные узлы.
    for (const branch of ["round", "square"]) {
      const byLevel = new Map();
      for (const node of graph.nodes.filter(item => item.branch === branch)) {
        const level = levels.get(node.id) ?? 1;
        maxLevel = Math.max(maxLevel, level);
        if (!byLevel.has(level)) byLevel.set(level, []);
        byLevel.get(level).push(node);
        // Оставляем следующий уровень даже без карточек: на нём могут быть
        // только доступные точки добавления от узлов текущего уровня.
        if (!byLevel.has(level + 1)) byLevel.set(level + 1, []);
      }
      branchRows[branch] = [...byLevel.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([level, nodes]) => ({ level, groups: groupNodes(nodes) }));
      branchWidths[branch] = Math.max(
        640,
        ...branchRows[branch].map(row =>
          row.groups.reduce((sum, group) => sum + group.width, 0) + Math.max(0, row.groups.length - 1) * 70 + 120
        ),
      );
    }

    const sceneWidth = branchWidths[activeBranch];
    const rootCenter = sceneWidth / 2;
    Object.assign(layoutMeta, { rootCenter, branchCenters: { round: rootCenter, square: rootCenter }, branchStarts: { round: 0, square: 0 } });
    layoutMeta.insertionPositions.clear();
    scene.style.width = `${sceneWidth}px`;
    const levelSpacing = 280;
    const sceneHeight = Math.max(560, 355 + maxLevel * levelSpacing);
    scene.style.height = `${sceneHeight}px`;
    connectorLayer.setAttribute("viewBox", `0 0 ${sceneWidth} ${sceneHeight}`);

    for (const branch of [activeBranch]) {
      const center = layoutMeta.branchCenters[branch];
      for (const row of branchRows[branch]) {
        const groups = row.groups;
        const gap = 70;
        const ordered = groups.map(group => {
          const incoming = layoutEdges.filter(edge => edge.to === group.key);
          const parentXs = incoming.map(edge => isRootNodeId(edge.from)
            ? center
            : layout.get(edge.from)?.x
          ).filter(Number.isFinite);
          return { kind: "node", group, width: group.width, desired: parentXs.length
            ? parentXs.reduce((sum, value) => sum + value, 0) / parentXs.length
            : center };
        });

        // Точки «Добавить» участвуют в раскладке как элементы уровня.
        for (const parent of graph.nodes.filter(node =>
          node.branch === branch && (levels.get(node.id) ?? 1) + 1 === row.level
        )) {
          const outputs = parent.type === "conditional" ? ["yes", "no"] : [""];
          for (const outcome of outputs) {
            const hasCreatedChild = graph.nodes.some(child =>
              child.createdFrom === parent.id && (child.createdOutcome || "") === outcome
            );
            const hasConnectedChild = graph.edges.some(edge =>
              edge.from === parent.id && (edge.outcome || "") === outcome
            );
            if (hasCreatedChild || hasConnectedChild) continue;
            const parentX = layout.get(parent.id)?.x;
            if (!Number.isFinite(parentX)) continue;
            ordered.push({ kind: "insertion", parentId: parent.id, outcome, width: 164,
              desired: parentX + (outcome === "yes" ? -100 : outcome === "no" ? 100 : 0) });
          }
        }

        ordered.sort((a, b) => a.desired - b.desired);
        const offsets = [0];
        for (let index = 1; index < ordered.length; index += 1) {
          offsets[index] = offsets[index - 1] + ordered[index - 1].width / 2 + gap + ordered[index].width / 2;
        }
        const pools = [];
        for (let index = 0; index < ordered.length; index += 1) {
          pools.push({ value: ordered[index].desired - offsets[index], weight: 1, start: index, end: index });
          while (pools.length > 1 && pools[pools.length - 2].value > pools[pools.length - 1].value) {
            const right = pools.pop();
            const left = pools.pop();
            const weight = left.weight + right.weight;
            pools.push({ value: (left.value * left.weight + right.value * right.weight) / weight,
              weight, start: left.start, end: right.end });
          }
        }
        const centers = new Array(ordered.length);
        for (const pool of pools) {
          for (let index = pool.start; index <= pool.end; index += 1) centers[index] = pool.value + offsets[index];
        }
        // Центрируем весь уровень как единое целое после расчёта всех
        // карточек, пар и точек добавления. Раскладка не зависит от порядка вставки.
        if (centers.length) {
          const levelLeft = centers[0] - ordered[0].width / 2;
          const lastIndex = centers.length - 1;
          const levelRight = centers[lastIndex] + ordered[lastIndex].width / 2;
          const shift = center - (levelLeft + levelRight) / 2;
          for (let index = 0; index < centers.length; index += 1) centers[index] += shift;
        }
        for (let index = 0; index < ordered.length; index += 1) {
          const item = ordered[index];
          if (item.kind === "insertion") {
            layoutMeta.insertionPositions.set(item.parentId + ":" + item.outcome, centers[index]);
            continue;
          }
          const groupX = centers[index];
          if (item.group.members.some(node => node.pairId)) {
            for (const node of item.group.members) {
              const slotOffset = (node.pairSlot ?? 0) === 0 ? -104.5 : 104.5;
              layout.set(node.id, { x: groupX + slotOffset, y: 330 + (row.level - 1) * levelSpacing, level: row.level, groupX, groupWidth: item.group.width });
            }
          } else {
            const node = item.group.members[0];
            layout.set(node.id, { x: groupX, y: 330 + (row.level - 1) * levelSpacing, level: row.level, groupX, groupWidth: item.group.width });
          }
        }
      }
    }
  }


  return { positions, meta, compute: computeLayout };
}
