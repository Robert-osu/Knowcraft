/* Knowcraft background grid — persistence boundary.
 * This is the only module allowed to access browser storage. It owns the
 * serialized formats, validation, backup rotation and spider checkpoints.
 */
(() => {
  "use strict";

  const KEYS = Object.freeze({
    graph: "knowcraft-graph-state",
    graphBackup: "knowcraft-graph-state-backup",
    spiders: "knowcraft-graph-spider-position"
  });

  function readRaw(key) {
    try { return window.localStorage.getItem(key); }
    catch (_) { return null; }
  }

  function writeRaw(key, value) {
    try {
      window.localStorage.setItem(key, String(value));
      return true;
    } catch (_) {
      return false;
    }
  }

  function removeRaw(key) {
    try {
      window.localStorage.removeItem(key);
      return true;
    } catch (_) {
      return false;
    }
  }

  function parseJson(raw) {
    if (typeof raw !== "string" || !raw) return null;
    try { return JSON.parse(raw); }
    catch (_) { return null; }
  }

  function isValidGraphSnapshot(snapshot) {
    return !!snapshot && snapshot.version === 1 &&
      Array.isArray(snapshot.nodes) && snapshot.nodes.length >= 2 &&
      snapshot.nodes.length <= 2300 &&
      Array.isArray(snapshot.links) && snapshot.links.length > 0 &&
      snapshot.links.length <= 16000 &&
      snapshot.nodes.every(node => Number.isInteger(node?.id) &&
        Number.isFinite(node.x) && Number.isFinite(node.y) &&
        Number.isFinite(node.weight) && Number.isFinite(node.seed)) &&
      snapshot.links.every(link => Number.isInteger(link?.a) &&
        Number.isInteger(link?.b) && link.a !== link.b);
  }

  function readGraphSnapshot() {
    const primary = parseJson(readRaw(KEYS.graph));
    if (isValidGraphSnapshot(primary)) return primary;
    const backup = parseJson(readRaw(KEYS.graphBackup));
    return isValidGraphSnapshot(backup) ? backup : null;
  }

  function writeGraphSnapshot(snapshot) {
    if (!isValidGraphSnapshot(snapshot)) return false;
    const serialized = JSON.stringify(snapshot);
    const previousRaw = readRaw(KEYS.graph);
    const previous = parseJson(previousRaw);
    if (isValidGraphSnapshot(previous)) writeRaw(KEYS.graphBackup, previousRaw);
    return writeRaw(KEYS.graph, serialized);
  }

  function writeGraph({ nodes, links, width, height, nextNodeId }) {
    if (!Array.isArray(nodes) || !Array.isArray(links) ||
        !Number.isFinite(width) || width <= 0 ||
        !Number.isFinite(height) || height <= 0) return false;
    const snapshot = {
      version: 1,
      width,
      height,
      nextNodeId,
      nodes: nodes.map(node => ({
        id: node.id,
        x: node.x / width,
        y: node.y / height,
        weight: node.weight,
        seed: node.seed,
        pendingAnchorId: node.pendingAnchor?.id ?? null
      })),
      links: links.filter(link => !link.fading).map(link => ({
        a: link.a.id,
        b: link.b.id,
        type: link.type,
        bend: link.bend,
        side: link.side
      }))
    };
    return writeGraphSnapshot(snapshot);
  }

  let graphSaveTimer = 0;
  let graphDirty = false;

  function scheduleGraphSave(getGraphData, delay = 3000) {
    if (typeof getGraphData !== "function") return false;
    graphDirty = true;
    if (graphSaveTimer) return true;
    graphSaveTimer = window.setTimeout(() => {
      graphSaveTimer = 0;
      if (graphDirty) flushGraphSave(getGraphData);
    }, delay);
    return true;
  }

  function flushGraphSave(getGraphData) {
    if (graphSaveTimer) {
      window.clearTimeout(graphSaveTimer);
      graphSaveTimer = 0;
    }
    if (!graphDirty) return true;
    if (typeof getGraphData !== "function") return false;
    try {
      if (!writeGraph(getGraphData())) return false;
      graphDirty = false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function normalizeSpiderCheckpoints(value) {
    if (value && !Array.isArray(value) && typeof value === "object") value = [value];
    if (!Array.isArray(value)) return [];
    return value.slice(0, 3).map(item => {
      if (!item || typeof item !== "object") return null;
      if (Number.isInteger(item.nodeId)) return { nodeId: item.nodeId };
      // Read the previous in-flight format without changing the stored format
      // until the next successful checkpoint write.
      if (Number.isFinite(item.progress) && item.progress >= 1 &&
          Number.isInteger(item.toId)) return { nodeId: item.toId };
      if (Number.isInteger(item.fromId)) return { nodeId: item.fromId };
      return null;
    });
  }

  function readSpiderCheckpoints() {
    return normalizeSpiderCheckpoints(parseJson(readRaw(KEYS.spiders)));
  }

  function writeSpiderCheckpoints(checkpoints) {
    if (!Array.isArray(checkpoints) || checkpoints.length !== 3 ||
        !checkpoints.every(item => Number.isInteger(item?.nodeId))) return false;
    return writeRaw(KEYS.spiders, JSON.stringify(
      checkpoints.map(item => ({ nodeId: item.nodeId }))
    ));
  }

  function createController({ graphModel, getViewport, refreshCrowdedCandidate }) {
    let ready = false;
    let restoredFromStorage = false;
    function getGraphData() {
      const { width, height } = getViewport();
      return {
        nodes: graphModel.nodes,
        links: graphModel.links,
        width,
        height,
        nextNodeId: graphModel.nextNodeId
      };
    }
    function restoreGraph() {
      const snapshot = readGraphSnapshot();
      if (!snapshot) return false;
      const { width, height } = getViewport();
      const restored = graphModel.hydrate(snapshot, width, height, refreshCrowdedCandidate);
      if (!restored) return false;
      ready = true;
      restoredFromStorage = true;
      return true;
    }
    function saveGraph() {
      if (!ready) return false;
      return scheduleGraphSave(getGraphData);
    }
    function flush() { return flushGraphSave(getGraphData); }
    function saveInitialGraph() {
      ready = true;
      return writeGraph(getGraphData());
    }
    return Object.freeze({
      restoreGraph,
      saveGraph,
      flushGraphSave: flush,
      saveInitialGraph,
      readSpiderCheckpoints,
      writeSpiderCheckpoints,
      get ready() { return ready; },
      get restoredFromStorage() { return restoredFromStorage; }
    });
  }

  window.KnowcraftGridPersistence = Object.freeze({
    keys: KEYS,
    createController,
    readGraphSnapshot,
    writeGraphSnapshot,
    writeGraph,
    scheduleGraphSave,
    flushGraphSave,
    readSpiderCheckpoints,
    writeSpiderCheckpoints,
    removeGraph: () => removeRaw(KEYS.graph),
    removeGraphBackup: () => removeRaw(KEYS.graphBackup),
    removeSpiderCheckpoints: () => removeRaw(KEYS.spiders)
  });
})();
