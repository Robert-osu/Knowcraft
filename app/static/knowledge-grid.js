(() => {
  const canvas = document.getElementById("knowledge-grid-background");
  if (!canvas) return;
  const baseCtx = canvas.getContext("2d", { alpha: true });
  if (!baseCtx) return;
  // Keep the cached mesh untouched. A background-colored mask sits between
  // the static mesh and the transparent dynamic overlay to cover old thread
  // positions while the cursor-displaced versions are drawn above it.
  const maskCanvas = document.createElement("canvas");
  maskCanvas.id = "knowledge-grid-mask";
  maskCanvas.setAttribute("aria-hidden", "true");
  canvas.insertAdjacentElement("afterend", maskCanvas);
  const maskCtx = maskCanvas.getContext("2d", { alpha: true });
  if (!maskCtx) return;
  const overlayCanvas = document.createElement("canvas");
  overlayCanvas.id = "knowledge-grid-dynamic";
  overlayCanvas.setAttribute("aria-hidden", "true");
  maskCanvas.insertAdjacentElement("afterend", overlayCanvas);
  const ctx = overlayCanvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pointer = { x: -10000, y: -10000, active: false };
  let width = 0, height = 0, dpr = 1, frame = 0, lastFrame = 0;
  let nodes = [], links = [], nextNodeId = 0;
  // Keep transient elements separately so animation never scans the full graph.
  const dynamicNodes = new Set();
  const dynamicLinks = new Set();
  // O(1) lookup for an undirected edge, keyed by its endpoint IDs.
  let linkByKey = new Map();
  // Nodes with 8+ active connections are indexed incrementally.
  const crowdedNodeCandidates = new Set();
  let retractingCrowdedNode = null;
  function linkKey(a, b) {
    const low = Math.min(a.id, b.id);
    const high = Math.max(a.id, b.id);
    return low + ":" + high;
  }
  function getLink(a, b) {
    return linkByKey.get(linkKey(a, b)) || null;
  }

  function refreshCrowdedCandidate(node) {
    if (!node || node.retracting) {
      if (node) crowdedNodeCandidates.delete(node);
      return;
    }
    const degree = (node.links || []).reduce((count, link) => count + (!link.fading ? 1 : 0), 0);
    if (degree >= 8) crowdedNodeCandidates.add(node);
    else crowdedNodeCandidates.delete(node);
  }

  // Uniform spatial hash: cursor and spider proximity checks visit only cells
  // intersecting the requested radius instead of scanning every graph node.
  const SPATIAL_CELL_SIZE = 175;
  let spatialBuckets = new Map();
  function spatialKey(column, row) { return column + "," + row; }
  function indexSpatialNode(node) {
    const column = Math.floor(node.x / SPATIAL_CELL_SIZE);
    const row = Math.floor(node.y / SPATIAL_CELL_SIZE);
    const key = spatialKey(column, row);
    let bucket = spatialBuckets.get(key);
    if (!bucket) spatialBuckets.set(key, bucket = new Set());
    bucket.add(node);
    node.spatialKey = key;
  }
  function removeSpatialNode(node) {
    const bucket = node.spatialKey && spatialBuckets.get(node.spatialKey);
    if (bucket) {
      bucket.delete(node);
      if (!bucket.size) spatialBuckets.delete(node.spatialKey);
    }
    node.spatialKey = null;
  }
  function rebuildSpatialIndex() {
    spatialBuckets = new Map();
    for (const node of nodes) indexSpatialNode(node);
  }
  function querySpatialNodes(point, radius) {
    const minColumn = Math.floor((point.x - radius) / SPATIAL_CELL_SIZE);
    const maxColumn = Math.floor((point.x + radius) / SPATIAL_CELL_SIZE);
    const minRow = Math.floor((point.y - radius) / SPATIAL_CELL_SIZE);
    const maxRow = Math.floor((point.y + radius) / SPATIAL_CELL_SIZE);
    const found = [];
    const radiusSquared = radius * radius;
    for (let row = minRow; row <= maxRow; row += 1) {
      for (let column = minColumn; column <= maxColumn; column += 1) {
        const bucket = spatialBuckets.get(spatialKey(column, row));
        if (!bucket) continue;
        for (const node of bucket) {
          const dx = node.x - point.x, dy = node.y - point.y;
          if (dx * dx + dy * dy <= radiusSquared) found.push(node);
        }
      }
    }
    return found;
  }
  let positionX = new Float32Array(0), positionY = new Float32Array(0);
  let palette = null;
  let previousMask = null;
  const staticCanvas = document.createElement("canvas");
  const staticCtx = staticCanvas.getContext("2d", { alpha: true });
  let staticCacheDirty = true;
  let spider = null, spiders = [], lastSpiderSaveAt = 0, lastSpiderGrowthAt = -Infinity;
  // Spider persistence is locked until graph and all spider routes are initialized.
  let spiderPersistenceReady = false;
  let graphPersistenceReady = false;
  let graphInitialized = false;

  function noise(a, b, salt = 0) {
    const value = Math.sin(a * 127.1 + b * 311.7 + salt * 74.7) * 43758.5453;
    return value - Math.floor(value);
  }

  function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  function addLink(a, b, type = "thread", alpha = 1) {
    if (!a || !b || a === b) return null;
    const key = linkKey(a, b);
    if (linkByKey.has(key)) return null;
    const bend = type === "thread" ? .018 : type === "anchor" ? .055 : .105;
    const side = noise(a.id, b.id, 37) > .5 ? 1 : -1;
    const link = { a, b, type, bend, side, alpha, targetAlpha: 1, dynamic: alpha < 1 };
    links.push(link);
    linkByKey.set(key, link);
    if (link.dynamic) dynamicLinks.add(link);
    // Keep per-node adjacency so local cursor redraws only inspect nearby links.
    (a.links ||= []).push(link);
    (b.links ||= []).push(link);
    refreshCrowdedCandidate(a);
    refreshCrowdedCandidate(b);
    return link;
  }

  function buildGraph() {
    nodes = [];
    links = [];
    linkByKey = new Map();
    spatialBuckets = new Map();
    nextNodeId = 0;
    const spacing = width < 600 ? 92 : 116;
    const columns = Math.ceil(width / spacing) + 2;
    const rows = Math.ceil(height / spacing) + 2;
    const grid = [];

    for (let row = -1; row < rows; row += 1) {
      const line = [];
      for (let column = -1; column < columns; column += 1) {
        const node = {
          x: column * spacing + (noise(column, row, 1) - .5) * spacing * .72,
          y: row * spacing + (noise(column, row, 2) - .5) * spacing * .72,
          weight: noise(column, row, 3) > .91 ? 1.65 : .6,
          id: nextNodeId++, index: nodes.length, seed: noise(nextNodeId, 0, 41), alpha: 1, born: 0
        };
        nodes.push(node);
        line.push(node);
      }
      grid.push(line);
    }

    for (let r = 0; r < grid.length; r += 1) {
      for (let c = 0; c < grid[r].length; c += 1) {
        const node = grid[r][c];
        const candidates = [grid[r][c + 1], grid[r + 1]?.[c], grid[r + 1]?.[c + 1], grid[r + 1]?.[c - 1]];
        candidates.forEach((target, index) => {
          if (!target) return;
          if (noise(node.id, target.id, 4 + index) < [0.82, 0.78, 0.34, 0.24][index]) {
            addLink(node, target, index < 2 ? "thread" : "cross");
          }
        });
      }
    }

    for (let r = 0; r < grid.length; r += 2) {
      for (let c = 0; c < grid[r].length; c += 3) {
        const target = grid[r + 1]?.[c + 2];
        if (target && noise(r, c, 29) > .38) addLink(grid[r][c], target, "anchor");
      }
    }

    rebuildSpatialIndex();
    for (const node of nodes) {
      if (noise(node.id, 0, 31) > .965) {
        const nearby = querySpatialNodes(node, spacing * 1.75)
          .filter(other => other !== node)
          .sort((a, b) => distance(a, node) - distance(b, node)).slice(0, 3);
        nearby.forEach(target => addLink(node, target, "spoke"));
        node.weight = 2;
      }
    }
    positionX = Float32Array.from(nodes, node => node.x);
    positionY = Float32Array.from(nodes, node => node.y);
    staticCacheDirty = true;
    saveGraph();
  }

  const SPIDER_STORAGE_KEY = "knowcraft-graph-spider-position";
  const GRAPH_STORAGE_KEY = "knowcraft-graph-state";

  const GRAPH_BACKUP_KEY = GRAPH_STORAGE_KEY + "-backup";
  let graphSaveTimer = 0;
  let graphDirty = false;

  function writeGraphSnapshot() {
    if (!graphPersistenceReady || !width || !height || !nodes.length) return false;
    try {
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
      const serialized = JSON.stringify(snapshot);
      const previous = localStorage.getItem(GRAPH_STORAGE_KEY);
      if (previous) {
        try {
          const parsed = JSON.parse(previous);
          if (parsed?.version === 1 && Array.isArray(parsed.nodes) &&
              parsed.nodes.length >= 2 && Array.isArray(parsed.links)) {
            localStorage.setItem(GRAPH_BACKUP_KEY, previous);
          }
        } catch (_) {}
      }
      localStorage.setItem(GRAPH_STORAGE_KEY, serialized);
      graphDirty = false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function saveGraph() {
    if (!graphPersistenceReady) return;
    graphDirty = true;
    if (graphSaveTimer) return;
    graphSaveTimer = window.setTimeout(() => {
      graphSaveTimer = 0;
      if (graphDirty) writeGraphSnapshot();
    }, 3000);
  }

  function flushGraphSave() {
    if (graphSaveTimer) {
      clearTimeout(graphSaveTimer);
      graphSaveTimer = 0;
    }
    return !graphDirty || writeGraphSnapshot();
  }

  function restoreGraph() {
    let snapshot;
    try {
      snapshot = JSON.parse(localStorage.getItem(GRAPH_STORAGE_KEY) || "null");
      if (!snapshot || snapshot.version !== 1 ||
          !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.links) ||
          snapshot.nodes.length < 2 || snapshot.nodes.length > 2300 ||
          snapshot.links.length > 16000) {
        snapshot = JSON.parse(localStorage.getItem(GRAPH_BACKUP_KEY) || "null");
      }
    } catch (_) {
      try { snapshot = JSON.parse(localStorage.getItem(GRAPH_BACKUP_KEY) || "null"); }
      catch (_) { return false; }
    }
    if (!snapshot || snapshot.version !== 1 ||
        !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.links) ||
        snapshot.nodes.length < 2 || snapshot.nodes.length > 2300 ||
        snapshot.links.length > 16000) return false;

    const restored = [];
    const byId = new Map();
    for (const item of snapshot.nodes) {
      if (!Number.isInteger(item.id) || !Number.isFinite(item.x) ||
          !Number.isFinite(item.y) || !Number.isFinite(item.weight) ||
          !Number.isFinite(item.seed)) return false;
      const node = {
        x: item.x * width,
        y: item.y * height,
        weight: Math.max(.1, Math.min(4, item.weight)),
        id: item.id,
        index: restored.length,
        seed: item.seed,
        alpha: 1,
        born: 0
      };
      restored.push(node);
      byId.set(node.id, node);
    }

    const restoredLinks = [];
    for (const item of snapshot.links) {
      const a = byId.get(item.a), b = byId.get(item.b);
      if (!a || !b || a === b) continue;
      const link = {
        a, b,
        type: ["thread", "cross", "anchor", "spoke"].includes(item.type) ? item.type : "thread",
        bend: Number.isFinite(item.bend) ? item.bend : .018,
        side: item.side === -1 ? -1 : 1,
        alpha: 1,
        targetAlpha: 1,
        dynamic: false
      };
      restoredLinks.push(link);
      linkByKey.set(linkKey(a, b), link);
      (a.links ||= []).push(link);
      (b.links ||= []).push(link);
      refreshCrowdedCandidate(a);
      refreshCrowdedCandidate(b);
    }
    if (!restoredLinks.length) return false;

    nodes = restored;
    links = restoredLinks;
    rebuildSpatialIndex();
    nextNodeId = Math.max(
      Number.isInteger(snapshot.nextNodeId) ? snapshot.nextNodeId : 0,
      ...nodes.map(node => node.id + 1)
    );
    for (let i = 0; i < snapshot.nodes.length; i += 1) {
      const anchorId = snapshot.nodes[i].pendingAnchorId;
      if (anchorId !== null && anchorId !== undefined) {
        nodes[i].pendingAnchor = byId.get(anchorId) || null;
      }
    }
    positionX = Float32Array.from(nodes, node => node.x);
    positionY = Float32Array.from(nodes, node => node.y);
    staticCacheDirty = true;
    graphPersistenceReady = true;
    // Restoring is read-only. Do not schedule a graph rewrite just because
    // the page was opened or the viewport changed.
    return true;
  }

  function readSavedSpider() {
    try {
      const value = JSON.parse(localStorage.getItem(SPIDER_STORAGE_KEY) || "null");
      if (Array.isArray(value)) return value;
      if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y)) return null;
      return value;
    } catch (_) { return null; }
  }

  function saveSpiderPosition() {
    // Commit graph changes first so every node referenced by the spider
    // snapshot already exists in the durable graph snapshot.
    if (!spiderPersistenceReady || spiders.length !== 3 || !width || !height) return;
    if (!flushGraphSave()) return;
    const activeSpider = spider;
    try {
      const positions = spiders.map(agent => {
        if (!agent?.from || !agent?.to || !agent?.link ||
            !Number.isFinite(agent.progress)) throw new Error("Invalid spider state");
        // Route changes can happen before the animation loop recalculates x/y.
        // Recompute each agent before serializing route and coordinates together.
        spider = agent;
        updateSpiderPosition();
        if (!Number.isFinite(agent.x) || !Number.isFinite(agent.y)) {
          throw new Error("Invalid spider coordinates");
        }
        const isTemporaryRoute = linkByKey.get(linkKey(agent.link.a, agent.link.b)) !== agent.link;
        return {
          fromId: agent.from.id,
          toId: agent.to.id,
          progress: Math.max(0, Math.min(1, agent.progress)),
          x: agent.x / width,
          y: agent.y / height,
          temporaryRoute: isTemporaryRoute ? {
            aId: agent.link.a.id,
            bId: agent.link.b.id,
            bend: Number.isFinite(agent.link.bend) ? agent.link.bend : .018,
            side: agent.link.side === -1 ? -1 : 1
          } : null,
          pendingConnection: agent.pendingConnection ? {
            fromId: agent.pendingConnection.from.id,
            toId: agent.pendingConnection.to.id
          } : null
        };
      });
      // One localStorage write commits all three positions together.
      localStorage.setItem(SPIDER_STORAGE_KEY, JSON.stringify(positions));
    } catch (_) {
      // Keep the previous complete snapshot if any agent is invalid.
    } finally {
      spider = activeSpider;
    }
  }

  function startSpider() {
    // Restoration must consider every surviving graph edge, including edges
    // whose endpoints are currently outside the viewport.
    const candidates = links.filter(link => !link.fading);
    if (!candidates.length) return;
    const hasSavedSnapshot = localStorage.getItem(SPIDER_STORAGE_KEY) !== null;
    const savedValue = readSavedSpider();
    const savedList = Array.isArray(savedValue) ? savedValue : [savedValue];
    const usedLinks = new Set();
    let restorationIncomplete = false;
    spiders = [];

    for (let index = 0; index < 3; index += 1) {
      const saved = savedList[index];
      let link = null, from = null, progress = 0;

      if (saved) {
        const savedFrom = nodes.find(node => node.id === saved.fromId);
        const savedTo = nodes.find(node => node.id === saved.toId);
        const savedLink = candidates.find(item =>
          (item.a === savedFrom && item.b === savedTo) ||
          (item.a === savedTo && item.b === savedFrom)) || null;

        // Temporary construction routes are persisted explicitly. They are
        // not graph edges yet, so reconstruct their exact curve instead of
        // projecting the spider onto an unrelated nearby thread.
        if (saved.temporaryRoute && Number.isInteger(saved.temporaryRoute.aId) &&
            Number.isInteger(saved.temporaryRoute.bId)) {
          const routeA = nodes.find(node => node.id === saved.temporaryRoute.aId);
          const routeB = nodes.find(node => node.id === saved.temporaryRoute.bId);
          if (routeA && routeB && routeA !== routeB && savedFrom && savedTo) {
            link = {
              a: routeA,
              b: routeB,
              bend: Number.isFinite(saved.temporaryRoute.bend) ? saved.temporaryRoute.bend : .105,
              side: saved.temporaryRoute.side === -1 ? -1 : 1,
              dynamic: false,
              temporary: true
            };
            from = savedFrom;
            progress = Math.max(0, Math.min(1, Number(saved.progress) || 0));
          }
        }

        // Otherwise restore the exact saved graph edge whenever it exists.
        if (!link && savedLink) {
          link = savedLink;
          from = savedFrom;
          progress = Math.max(0, Math.min(1, Number(saved.progress) || 0));
        }

        // A spider can be travelling along a temporary curved route that is
        // intentionally not part of the graph yet. Restore from its last
        // saved coordinates by projecting onto the actual quadratic thread
        // curves, not onto straight endpoint-to-endpoint segments.
        if (!link && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
          const targetX = saved.x * width;
          const targetY = saved.y * height;
          let bestDistance = Infinity;
          for (const candidate of candidates) {
            if (candidate.fading) continue;
            const ax = candidate.a.x, ay = candidate.a.y;
            const bx = candidate.b.x, by = candidate.b.y;
            const dx = bx - ax, dy = by - ay;
            const bend = (candidate.bend || .018) * (candidate.side || 1);
            const controlX = (ax + bx) * .5 - dy * bend;
            const controlY = (ay + by) * .5 + dx * bend;

            // Coarse sampling finds the right part of the curve; ternary
            // refinement then gives a stable sub-pixel position.
            let bestT = 0;
            for (let sample = 0; sample <= 32; sample += 1) {
              const t = sample / 32, inverse = 1 - t;
              const px = inverse * inverse * ax + 2 * inverse * t * controlX + t * t * bx;
              const py = inverse * inverse * ay + 2 * inverse * t * controlY + t * t * by;
              const distanceSquared = (px - targetX) ** 2 + (py - targetY) ** 2;
              if (distanceSquared < bestDistance) {
                bestDistance = distanceSquared;
                bestT = t;
                link = candidate;
              }
            }
            if (link === candidate) {
              let low = Math.max(0, bestT - 1 / 32);
              let high = Math.min(1, bestT + 1 / 32);
              for (let iteration = 0; iteration < 10; iteration += 1) {
                const left = low + (high - low) / 3;
                const right = high - (high - low) / 3;
                const pointDistance = t => {
                  const inverse = 1 - t;
                  const px = inverse * inverse * ax + 2 * inverse * t * controlX + t * t * bx;
                  const py = inverse * inverse * ay + 2 * inverse * t * controlY + t * t * by;
                  return (px - targetX) ** 2 + (py - targetY) ** 2;
                };
                if (pointDistance(left) < pointDistance(right)) high = right;
                else low = left;
              }
              const t = (low + high) * .5;
              const inverse = 1 - t;
              const px = inverse * inverse * ax + 2 * inverse * t * controlX + t * t * bx;
              const py = inverse * inverse * ay + 2 * inverse * t * controlY + t * t * by;
              const refinedDistance = (px - targetX) ** 2 + (py - targetY) ** 2;
              // The coarse sample selected this edge. Keep its endpoint and
              // refined progress even if ternary refinement is microscopically
              // worse than the sampled distance; otherwise link is set while
              // from remains null and drawSpider crashes on the next frame.
              bestDistance = Math.min(bestDistance, refinedDistance);
              from = candidate.a;
              progress = t;
            }
          }
        }
        // If the saved edge no longer exists, the saved coordinates are
        // projected onto the nearest surviving graph edge below.
      }

      // Random routes are allowed only for a genuinely new installation.
      // If a saved route cannot be recovered, keep the old snapshot untouched.
      if (!link && hasSavedSnapshot) restorationIncomplete = true;
      if (!link) {
        const available = candidates.filter(candidate => !usedLinks.has(candidate));
        const pool = available.length ? available : candidates;
        link = pool[Math.floor(Math.random() * pool.length)];
        from = link.a;
        progress = 0;
      }

      const to = link.a === from ? link.b : link.a;
      const agent = {
        link, from, to, progress,
        direction: 1, x: 0, y: 0, angle: 0, gaitPhase: 0, progressScale: 1
      };
      const saved = savedList[index];
      if (saved?.pendingConnection) {
        const pendingFrom = nodes.find(node => node.id === saved.pendingConnection.fromId);
        const pendingTo = nodes.find(node => node.id === saved.pendingConnection.toId);
        if (pendingFrom && pendingTo && pendingFrom !== pendingTo) {
          agent.pendingConnection = { from: pendingFrom, to: pendingTo };
        } else if (hasSavedSnapshot) {
          restorationIncomplete = true;
        }
      }
      spiders.push(agent);
      spider = agent;
      updateSpiderPosition();

      // Multiple spiders may legitimately share the same thread.
    }
    spider = spiders[0] || null;
    // A saved snapshot is writable only if every saved spider was recovered.
    // Runtime fallback spiders may still animate, but cannot overwrite the
    // last known-good positions until a complete restoration succeeds.
    spiderPersistenceReady = !restorationIncomplete;
  }

  function updateSpiderPosition() {
    if (!spider) return;
    const link = spider.link;
    // Calculate displaced endpoints as scalars to avoid allocating temporary
    // point/control objects on every animation frame.
    let ax = link.a.x, ay = link.a.y;
    let bx = link.b.x, by = link.b.y;
    if (pointer.active && !reducedMotion.matches) {
      let dx = ax - pointer.x, dy = ay - pointer.y;
      let distanceSquared = dx * dx + dy * dy;
      if (distanceSquared < 175 * 175 && distanceSquared > .01) {
        const distance = Math.sqrt(distanceSquared);
        const force = Math.pow(1 - distance / 175, 2) * 13;
        ax += dx / distance * force;
        ay += dy / distance * force;
      }
      dx = bx - pointer.x; dy = by - pointer.y;
      distanceSquared = dx * dx + dy * dy;
      if (distanceSquared < 175 * 175 && distanceSquared > .01) {
        const distance = Math.sqrt(distanceSquared);
        const force = Math.pow(1 - distance / 175, 2) * 13;
        bx += dx / distance * force;
        by += dy / distance * force;
      }
    }
    const dx = bx - ax, dy = by - ay;
    const bend = link.bend * link.side;
    const controlX = (ax + bx) * .5 - dy * bend;
    const controlY = (ay + by) * .5 + dx * bend;

    // The spider follows the exact same quadratic curve that is painted for its thread.
    const t = spider.from === link.a ? spider.progress : 1 - spider.progress;
    const inverse = 1 - t;
    spider.x = inverse * inverse * ax + 2 * inverse * t * controlX + t * t * bx;
    spider.y = inverse * inverse * ay + 2 * inverse * t * controlY + t * t * by;

    let tangentX = 2 * inverse * (controlX - ax) + 2 * t * (bx - controlX);
    let tangentY = 2 * inverse * (controlY - ay) + 2 * t * (by - controlY);
    if (spider.from !== link.a) { tangentX *= -1; tangentY *= -1; }
    spider.progressScale = Math.max(1, Math.sqrt(tangentX * tangentX + tangentY * tangentY));
    const targetAngle = Math.atan2(tangentY, tangentX);
    if (!spider.angleInitialized) {
      spider.angle = targetAngle;
      spider.angleInitialized = true;
    }
    spider.targetAngle = targetAngle;
  }

  function growFromJunction(current, previous, neighbors) {
    if (nodes.length >= 2200) return null;
    // Select the least-connected neighbor now, but attach it only after
    // the spider has travelled all the way to the new endpoint.
    const anchor = neighbors
      .map(node => ({ node, degree: (node.links || []).filter(link => !link.fading).length }))
      .sort((a, b) => a.degree - b.degree)[0]?.node;
    const length = 78;
    const travelAngle = Math.atan2(current.y - previous.y, current.x - previous.x);
    const baseAngle = anchor
      ? Math.atan2(anchor.y - current.y, anchor.x - current.x)
      : travelAngle;
    const offsets = anchor
      ? [Math.PI * .5, -Math.PI * .5, .9, -.9, 1.25, -1.25, Math.PI]
      : [0, -.55, .55, -1.05, 1.05, -1.57, 1.57, Math.PI];
    for (const offset of offsets) {
      const angle = baseAngle + offset;
      const origin = anchor || current;
      const x = origin.x + Math.cos(angle) * length;
      const y = origin.y + Math.sin(angle) * length;
      // New growth must remain fully inside the visible viewport.
      if (x < 24 || x > width - 24 || y < 24 || y > height - 24) continue;
      if (querySpatialNodes({ x, y }, 42).length) continue;
      const node = {
        x, y, weight: .85, id: nextNodeId++, index: nodes.length,
        seed: noise(nextNodeId, 0, 41), alpha: 0, dynamic: true, born: performance.now(),
        pendingAnchor: anchor || null,
        freshGrowth: true
      };
      nodes.push(node);
      indexSpatialNode(node);
      dynamicNodes.add(node);
      positionX = Float32Array.from(nodes, item => item.x);
      positionY = Float32Array.from(nodes, item => item.y);
      // At creation time the endpoint is connected only to the current junction.
      const travelLink = addLink(current, node, "thread", 0);
      if (!travelLink) {
        nodes.pop();
        removeSpatialNode(node);
        dynamicNodes.delete(node);
        positionX = Float32Array.from(nodes, item => item.x);
        positionY = Float32Array.from(nodes, item => item.y);
        return null;
      }
      staticCacheDirty = true;
      saveGraph();
      return { node, link: travelLink };
    }
    return null;
  }

  function retractCrowdedNodes() {
    // Allow only one crowded node to retract at a time.
    if (retractingCrowdedNode) return;
    const protectedNodes = new Set(spiders.flatMap(agent => [agent.from, agent.to]));
    for (const node of crowdedNodeCandidates) {
      if (!node || node.retracting || !nodes.includes(node)) {
        crowdedNodeCandidates.delete(node);
        continue;
      }
      if (protectedNodes.has(node)) continue;
      const incident = (node.links || []).filter(link => !link.fading);
      if (incident.length < 8) {
        crowdedNodeCandidates.delete(node);
        continue;
      }
      if (spiders.some(agent => incident.includes(agent.link))) continue;
      crowdedNodeCandidates.delete(node);
      node.retracting = true;
      node.retractProgress = 0;
      node.retractStartedWeight = node.weight;
      node.dynamic = true;
      dynamicNodes.add(node);
      for (const link of incident) {
        link.retractFrom = node;
        link.dynamic = true;
        dynamicLinks.add(link);
      }
      retractingCrowdedNode = node;
      staticCacheDirty = true;
      return;
    }
  }

  function chooseNextLink() {
    if (!spider) return;
    const current = spider.to;
    const previous = spider.from;

    if (current.freshGrowth) {
      current.freshGrowth = false;
      retractCrowdedNodes();
    }

    // The spider has reached the original graph. Only now create the deferred
    // connection, then let the new thread finish fading in beneath its feet.
    if (spider.pendingConnection) {
      const { from, to } = spider.pendingConnection;
      spider.pendingConnection = null;
      const anchorLink = addLink(from, to, "cross", 0);
      if (anchorLink) {
        spider.from = from;
        spider.to = to;
        spider.link = anchorLink;
        spider.progress = 1;
        staticCacheDirty = true;
        saveSpiderPosition();
        saveGraph();
      }
      return;
    }

    // After reaching the freshly grown endpoint, run back to the selected
    // original junction along the still-invisible route. The actual thread
    // is created only when the spider arrives there.
    if (current.pendingAnchor) {
      const anchor = current.pendingAnchor;
      current.pendingAnchor = null;
      const anchorVisible = anchor.x > 24 && anchor.x < width - 24 &&
        anchor.y > 24 && anchor.y < height - 24;
      if (anchorVisible) {
        spider.pendingConnection = { from: current, to: anchor };
        spider.from = current;
        spider.to = anchor;
        spider.link = {
          a: current, b: anchor, bend: .105,
          side: noise(current.id, anchor.id, 37) > .5 ? 1 : -1,
          dynamic: false
        };
        spider.progress = 0;
        // Use the same silk-building drop/leg-spread animation as when
        // the spider creates a fresh node, while traversing this route.
        spider.weaving = true;
        spider.fallActive = true;
        spider.fallStarted = performance.now();
        spider.fallDuration = 920;
        spider.fallPose = 1;
        saveSpiderPosition();
        return;
      }
    }
    const options = (current.links || []).filter(link => {
      if (link.alpha <= .85 || link.fading) return false;
      const nextNode = link.a === current ? link.b : link.a;
      return nextNode !== previous &&
        nextNode.x > 18 && nextNode.x < width - 18 &&
        nextNode.y > 18 && nextNode.y < height - 18;
    });
    const eligibleNeighbors = (current.links || [])
      .filter(link => !link.fading)
      .map(link => link.a === current ? link.b : link.a)
      .filter(node => node !== previous && node.alpha > .8);

    // Before growing a brand-new node, look for a nearby lightly-connected
    // node that is not already linked to this junction. The spider travels
    // there first; the connecting thread is committed only on arrival.
    const linkedNodes = new Set((current.links || []).map(link =>
      link.a === current ? link.b : link.a
    ));
    const nearbyTargets = querySpatialNodes(current, 140)
      .filter(node => node !== current && node !== previous &&
        !linkedNodes.has(node) && !node.retracting && node.alpha > .8 &&
        node.x > 24 && node.x < width - 24 &&
        node.y > 24 && node.y < height - 24)
      .map(node => ({
        node,
        degree: (node.links || []).filter(link => !link.fading).length
      }))
      .filter(candidate => candidate.degree <= 3);

    const growthAvailable = performance.now() - lastSpiderGrowthAt >= 900;
    if (nearbyTargets.length && growthAvailable) {
      lastSpiderGrowthAt = performance.now();
      const weightedTargets = nearbyTargets.map(candidate => ({
        ...candidate,
        weight: 1 / Math.pow(1 + candidate.degree, 2)
      }));
      const totalTargetWeight = weightedTargets.reduce((sum, candidate) => sum + candidate.weight, 0);
      let targetRoll = Math.random() * totalTargetWeight;
      let target = weightedTargets[weightedTargets.length - 1].node;
      for (const candidate of weightedTargets) {
        targetRoll -= candidate.weight;
        if (targetRoll <= 0) {
          target = candidate.node;
          break;
        }
      }
      spider.pendingConnection = { from: current, to: target };
      spider.from = current;
      spider.to = target;
      spider.link = {
        a: current, b: target, bend: .105,
        side: noise(current.id, target.id, 37) > .5 ? 1 : -1,
        dynamic: false
      };
      spider.progress = 0;
      spider.weaving = true;
      spider.fallActive = true;
      spider.fallStarted = performance.now();
      spider.fallDuration = 920;
      spider.fallPose = 1;
      saveSpiderPosition();
      return;
    }

    // Growth becomes less likely as the current junction gains connections.
    // At a dead end it is attempted unconditionally.
    const degree = (current.links || []).filter(link => !link.fading).length;
    const buildChance = Math.min(.42, .42 / (1 + Math.max(0, degree - 2) * .7));
    const shouldBuild = growthAvailable && nodes.length < 2200 &&
      (options.length === 0 || Math.random() < buildChance);

    if (shouldBuild) {
      const grown = growFromJunction(current, previous, eligibleNeighbors);
      if (grown) {
        lastSpiderGrowthAt = performance.now();
        spider.from = current;
        spider.to = grown.node;
        spider.link = grown.link;
        spider.progress = 0;
        spider.weaving = true;
        spider.fallActive = true;
        spider.fallStarted = performance.now();
        spider.fallDuration = 920;
        spider.fallPose = 1;
        grown.node.waitingForSpider = true;
        saveSpiderPosition();
        return;
      }
    }

    if (!options.length) {
      // No safe growth location: reverse along the arrival thread.
      spider.from = current;
      spider.to = previous;
      spider.progress = 0;
      saveSpiderPosition();
      return;
    }
    // Prefer less-connected destinations, while keeping the route choice random.
    const weightedOptions = options.map(link => {
      const target = link.a === current ? link.b : link.a;
      const targetDegree = (target.links || []).filter(candidate => !candidate.fading).length;
      return { link, weight: 1 / Math.pow(1 + targetDegree, 2) };
    });
    const totalWeight = weightedOptions.reduce((sum, option) => sum + option.weight, 0);
    let roll = Math.random() * totalWeight;
    let next = weightedOptions[weightedOptions.length - 1].link;
    for (const option of weightedOptions) {
      roll -= option.weight;
      if (roll <= 0) {
        next = option.link;
        break;
      }
    }
    spider.from = current;
    spider.to = next.a === current ? next.b : next.a;
    spider.link = next;
    spider.progress = 0;
    spider.weaving = false;
    saveSpiderPosition();
  }

  function moved(node) {
    let x = node.x, y = node.y;
    if (pointer.active && !reducedMotion.matches) {
      const dx = x - pointer.x, dy = y - pointer.y, distanceToPointer = Math.hypot(dx, dy);
      if (distanceToPointer < 175 && distanceToPointer > .1) {
        const force = Math.pow(1 - distanceToPointer / 175, 2) * 13;
        x += dx / distanceToPointer * force;
        y += dy / distanceToPointer * force;
      }
    }
    return { x, y };
  }

  function drawLink(link, xs, ys, targetCtx = ctx) {
    const ax = xs[link.a.index], ay = ys[link.a.index];
    const bx = xs[link.b.index], by = ys[link.b.index];
    const dx = bx - ax, dy = by - ay;
    const control = {
      x: (ax + bx) * .5 - dy * link.bend * link.side,
      y: (ay + by) * .5 + dx * link.bend * link.side
    };
    const progress = link.retractFrom
      ? Math.max(0, Math.min(1, link.retractFrom.retractProgress || 0)) : 0;
    const t0 = link.retractFrom === link.a ? progress : 0;
    const t1 = link.retractFrom === link.b ? 1 - progress : 1;
    const inv = 1 - t0;
    const start = {
      x: inv * inv * ax + 2 * inv * t0 * control.x + t0 * t0 * bx,
      y: inv * inv * ay + 2 * inv * t0 * control.y + t0 * t0 * by
    };
    const endInv = 1 - t1;
    const end = {
      x: endInv * endInv * ax + 2 * endInv * t1 * control.x + t1 * t1 * bx,
      y: endInv * endInv * ay + 2 * endInv * t1 * control.y + t1 * t1 * by
    };
    const derivative = {
      x: 2 * (inv * (control.x - ax) + t0 * (bx - control.x)),
      y: 2 * (inv * (control.y - ay) + t0 * (by - control.y))
    };
    const span = t1 - t0;
    targetCtx.moveTo(start.x, start.y);
    targetCtx.quadraticCurveTo(
      start.x + derivative.x * span * .5,
      start.y + derivative.y * span * .5,
      end.x, end.y
    );
  }

  const SPIDER_HIPS = [1.8, 0, -1.8];
  const SPIDER_KNEE_FAN = [1.35, .15, -1.05];
  const SPIDER_STRIDE = [34, 27, 20];

  function drawSpider(now, neural) {
    // A malformed/legacy snapshot must never take down the entire canvas.
    if (!spider || !spider.from || !spider.to || !spider.link) return;
    const gaitPhase = spider.gaitPhase || 0;

    ctx.save();
    ctx.translate(spider.x, spider.y);
    ctx.rotate(spider.angle);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const legColor = neural ? "rgba(0,238,255,.92)" : "rgba(39,49,72,.94)";
    const jointColor = neural ? "#54f5ff" : "#647493";
    const bodyColor = neural ? "#071827" : "#263149";
    const bodyEdge = neural ? "rgba(0,224,245,.8)" : "rgba(107,126,163,.85)";
    // Three leg pairs per side (six legs total), moving in three
    // alternating diagonal pairs. The other four feet remain in stance.
    // Attach the legs along the thorax with a compact, naturally fanned stance.
    // Spread the attachment points along the thorax without changing leg proportions.
    // kneeFan and all relative knee/foot offsets stay unchanged, so each leg keeps its shape.
    // Project both ends of the current thread into the spider's local frame.
    // Feet are kept between these limits so a stride cannot overshoot a junction
    // and visibly step into empty space at the end of a short thread.
    const cos = Math.cos(spider.angle);
    const sin = Math.sin(spider.angle);
    const fromDx = spider.from.x - spider.x;
    const fromDy = spider.from.y - spider.y;
    const toDx = spider.to.x - spider.x;
    const toDy = spider.to.y - spider.y;
    const threadStartX = fromDx * cos + fromDy * sin;
    const threadEndX = toDx * cos + toDy * sin;
    const footMinX = Math.min(threadStartX, threadEndX, 0);
    const footMaxX = Math.max(threadStartX, threadEndX, 0);

    for (let pair = 0; pair < 3; pair += 1) {
      for (const side of [-1, 1]) {
        const group = (pair + (side > 0 ? 1 : 0)) % 3;
        const phase = ((gaitPhase + group / 3) % 1 + 1) % 1;
        const swingDuration = 1 / 3;
        const hipX = SPIDER_HIPS[pair];
        const splay = Math.max(0, Math.min(1, spider.fallPose || 0));
        const hipY = side * (1.45 + splay * .35);
        const stride = SPIDER_STRIDE[pair];
        const strideStart = stride * .43;
        let kneeX;
        let kneeY;
        let footX;
        let footY;

        // During stance the foot is fixed to the web. Relative to the moving
        // body it travels smoothly from ahead to behind; all six support feet
        // remain planted while only the active diagonal pair is lifted.
        if (phase >= swingDuration) {
          const stance = (phase - swingDuration) / (1 - swingDuration);
          footX = hipX + strideStart - stride * stance;
          footY = 0;
          kneeX = hipX + SPIDER_KNEE_FAN[pair] + (footX - hipX) * .22;
          kneeY = side * (7.4 + splay * 4.2);
          footX += (pair - 1) * splay * 5;
          footY = side * splay * 8;
        } else {
          // Only the distal tip leaves the silk. It travels forward along the
          // thread axis (local X); the small normal offset lifts it clear of
          // the line, then returns it to y=0 for magnetic contact.
          const swing = phase / swingDuration;
          const alongThread = swing * swing * (3 - 2 * swing);
          const lift = Math.sin(swing * Math.PI) * 8;
          footX = hipX + strideStart - stride + stride * alongThread +
            (pair - 1) * splay * 5;
          // During the drop, legs fan outward; the ordinary stepping lift
          // remains visible underneath that wider pose.
          footY = side * (lift + splay * 8);

          // Keep the same forward/backward knee path, while lifting the knee
          // outward with the foot instead of leaving it pressed against the line.
          kneeX = hipX + SPIDER_KNEE_FAN[pair] + (footX - hipX) * .22;
          kneeY = side * (7.4 + lift * .7 + splay * 4.2);
        }

        // Clamp the actual contact point to the current thread segment.
        // This matters most when the spider reaches a short link's endpoint.
        footX = Math.max(footMinX, Math.min(footMaxX, footX));

        ctx.strokeStyle = legColor;
        // Both sides use identical opacity and thickness; neither side is dimmed.
        ctx.globalAlpha = 1;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(hipX, hipY);
        ctx.lineTo(kneeX, kneeY);
        ctx.lineTo(footX, footY);
        ctx.stroke();

        // Rounded knee joint emphasizes the articulation instead of a straight line.
        ctx.fillStyle = jointColor;
        ctx.beginPath();
        ctx.arc(kneeX, kneeY, .72, 0, Math.PI * 2);
        ctx.fill();

        // Show the hooked contact only while the foot is planted on the web.
        // During swing the tip is visibly lifted and has no silk contact.
        if (phase >= swingDuration) {
          ctx.lineWidth = .95;
          ctx.beginPath();
          ctx.moveTo(footX, footY);
          ctx.lineTo(Math.max(footMinX, Math.min(footMaxX, footX + .9)), footY);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    }
    // A heavier abdomen and a separate head give the spider a readable body.
    ctx.fillStyle = bodyColor;
    ctx.strokeStyle = bodyEdge;
    ctx.lineWidth = neural ? .72 : .58;
    ctx.beginPath();
    ctx.ellipse(-3.0, 0, 4.25, 2.85, -.12, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(2.0, 0, 2.65, 2.05, .04, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Forward-facing eyes and short chelicerae make the head unmistakable.
    ctx.fillStyle = neural ? "#8dfaff" : "#b6c4df";
    ctx.beginPath();
    ctx.arc(3.55, -.78, .48, 0, Math.PI * 2);
    ctx.arc(3.55, .78, .48, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = legColor;
    ctx.lineWidth = .85;
    ctx.beginPath();
    ctx.moveTo(3.45, -.95);
    ctx.quadraticCurveTo(4.8, -1.8, 5.0, -1.25);
    ctx.moveTo(3.45, .95);
    ctx.quadraticCurveTo(4.8, 1.8, 5.0, 1.25);
    ctx.stroke();

    ctx.fillStyle = neural ? "rgba(0,220,240,.22)" : "rgba(153,171,205,.28)";
    ctx.beginPath();
    ctx.ellipse(-3.45, 0, 2.15, 1.05, -.12, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawNode(targetCtx, node, alpha = 1) {
    if (alpha <= .01) return;
    targetCtx.globalAlpha = alpha;
    targetCtx.beginPath();
    targetCtx.arc(node.x, node.y, node.weight, 0, Math.PI * 2);
    targetCtx.fillStyle = node.seed > .72
      ? (palette?.violet || "rgba(126,111,202,.36)")
      : (palette?.dot || "rgba(88,111,174,.3)");
    targetCtx.fill();
  }

  function rebuildStaticCache() {
    // Resizing a canvas clears its backing store. Only resize when the actual
    // pixel dimensions changed; ordinary cache refreshes must not reset it.
    if (staticCanvas.width !== canvas.width) staticCanvas.width = canvas.width;
    if (staticCanvas.height !== canvas.height) staticCanvas.height = canvas.height;
    staticCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    staticCtx.clearRect(0, 0, width, height);
    staticCtx.beginPath();
    for (const link of links) {
      if (link.dynamic || link.fading || link.alpha <= .01) continue;
      staticCtx.globalAlpha = link.alpha;
      drawLink(link, positionX, positionY, staticCtx);
    }
    staticCtx.lineWidth = document.documentElement.dataset.theme === "neural" ? 1.05 : .85;
    staticCtx.strokeStyle = palette?.line || "rgba(77,94,153,.12)";
    staticCtx.stroke();
    staticCtx.globalAlpha = 1;
    for (const node of nodes) if (!node.dynamic) drawNode(staticCtx, node, node.alpha);
    staticCacheDirty = false;
  }

  function draw(now = performance.now()) {
    if (document.hidden) return;
    if (staticCacheDirty) {
      rebuildStaticCache();
      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      baseCtx.clearRect(0, 0, width, height);
      baseCtx.drawImage(staticCanvas, 0, 0, width, height);
    }
    // Erase only the previous mask footprint, then place an opaque patch
    // beneath the dynamic canvas. The original static canvas is never modified.
    if (previousMask) {
      maskCtx.clearRect(previousMask.x - previousMask.radius,
        previousMask.y - previousMask.radius,
        previousMask.radius * 2, previousMask.radius * 2);
      previousMask = null;
    }
    if (pointer.active && !reducedMotion.matches) {
      const maskRadius = 175 + 18;
      const affectedNodes = querySpatialNodes(pointer, maskRadius);
      const affectedLinks = new Set();
      for (const node of affectedNodes) {
        for (const link of node.links || []) affectedLinks.add(link);
      }

      // Erase only the original geometry belonging to nearby nodes. The
      // displaced versions are painted by the transparent dynamic layer.
      maskCtx.save();
      maskCtx.beginPath();
      maskCtx.arc(pointer.x, pointer.y, maskRadius, 0, Math.PI * 2);
      maskCtx.clip();
      maskCtx.strokeStyle = palette?.background || "#f5f6f8";
      maskCtx.fillStyle = palette?.background || "#f5f6f8";
      maskCtx.lineWidth = 3.2;
      maskCtx.lineCap = "round";
      maskCtx.lineJoin = "round";

      for (const link of affectedLinks) {
        if (link.dynamic || link.fading || link.alpha <= .01) continue;
        const a = link.a, b = link.b;
        const dx = b.x - a.x, dy = b.y - a.y;
        maskCtx.globalAlpha = link.alpha ?? 1;
        maskCtx.beginPath();
        maskCtx.moveTo(a.x, a.y);
        maskCtx.quadraticCurveTo((a.x + b.x) * .5 - dy * link.bend * link.side,
          (a.y + b.y) * .5 + dx * link.bend * link.side, b.x, b.y);
        maskCtx.stroke();
      }

      maskCtx.globalAlpha = 1;
      for (const node of affectedNodes) {
        if (node.dynamic) continue;
        maskCtx.beginPath();
        maskCtx.arc(node.x, node.y, node.weight + 1.8, 0, Math.PI * 2);
        maskCtx.fill();
      }
      maskCtx.restore();
      previousMask = { x: pointer.x, y: pointer.y, radius: maskRadius };
    }

    ctx.clearRect(0, 0, width, height);

    // Locally redraw the cached mesh with cursor displacement, leaving the rest untouched.
    if (pointer.active && !reducedMotion.matches) {
      const influenceRadius = 175;
      const redrawRadius = influenceRadius + 18;
      const isNeuralTheme = document.documentElement.dataset.theme === "neural";
      const affected = new Map();
      for (const node of querySpatialNodes(pointer, redrawRadius)) {
        affected.set(node, moved(node));
      }

      ctx.save();
      ctx.beginPath();
      ctx.arc(pointer.x, pointer.y, redrawRadius, 0, Math.PI * 2);
      ctx.clip();
      ctx.clearRect(pointer.x - redrawRadius, pointer.y - redrawRadius,
        redrawRadius * 2, redrawRadius * 2);

      // Gather connections from the nearby nodes instead of scanning the
      // entire graph's link array on every cursor frame.
      const affectedLinks = new Set();
      for (const node of affected.keys()) {
        for (const link of node.links || []) affectedLinks.add(link);
      }

      // Redraw displaced threads with their original palette and opacity.
      // Hover emphasis is reserved for nodes; threads receive no highlight.
      ctx.lineWidth = document.documentElement.dataset.theme === "neural" ? 1.05 : .85;
      ctx.strokeStyle = palette?.line || "rgba(77,94,153,.12)";
      for (const link of affectedLinks) {
        if (link.dynamic || link.fading) continue;
        const a = affected.get(link.a) || link.a;
        const b = affected.get(link.b) || link.b;
        const dx = b.x - a.x, dy = b.y - a.y;
        ctx.globalAlpha = link.alpha ?? 1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo((a.x + b.x) * .5 - dy * link.bend * link.side,
          (a.y + b.y) * .5 + dx * link.bend * link.side, b.x, b.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      for (const [node, point] of affected) {
        if (node.dynamic) continue;
        const distanceToPointer = Math.hypot(node.x - pointer.x, node.y - pointer.y);
        if (distanceToPointer >= influenceRadius) continue;
        const proximity = 1 - distanceToPointer / influenceRadius;
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(point.x, point.y, node.weight, 0, Math.PI * 2);
        ctx.fillStyle = node.seed > .72
          ? (palette?.violet || "rgba(126,111,202,.36)")
          : (palette?.dot || "rgba(88,111,174,.3)");
        ctx.fill();

        // Brighten the existing node color instead of replacing it with a
        // generic hover color. The white overlay preserves its original hue.
        ctx.globalAlpha = proximity * (isNeuralTheme ? .24 : .3);
        ctx.beginPath();
        ctx.arc(point.x, point.y, node.weight, 0, Math.PI * 2);
        ctx.fillStyle = "#fff";
        ctx.fill();
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // Draw transient growth/removal elements after the cursor's clipped redraw.
    // Otherwise clearRect() erases them wherever the pointer influence overlaps.
    ctx.beginPath();
    for (const link of dynamicLinks) {
      if (link.alpha <= .01) continue;
      ctx.globalAlpha = link.alpha;
      drawLink(link, positionX, positionY);
    }
    ctx.lineWidth = document.documentElement.dataset.theme === "neural" ? 1.05 : .85;
    ctx.strokeStyle = palette?.line || "rgba(77,94,153,.12)";
    ctx.stroke();
    ctx.globalAlpha = 1;
    for (const node of dynamicNodes) drawNode(ctx, node, node.alpha);

    const neural = document.documentElement.dataset.theme === "neural";
    for (const agent of spiders) { spider = agent; drawSpider(now, neural); }
    spider = spiders[0] || null;
  }

  function animate(now) {
    frame = 0;
    if (document.hidden || reducedMotion.matches) return;
    const neural = document.documentElement.dataset.theme === "neural";
    // The neon canvas is decorative; 30 FPS is enough for its motion and halves
    // the amount of per-frame graph work compared with a 60 FPS loop.
    if (lastFrame && now - lastFrame < 1000 / 30) {
      frame = requestAnimationFrame(animate);
      return;
    }
    const dt = Math.min(40, now - (lastFrame || now));
    lastFrame = now;

    if (spiders.length && now - lastSpiderSaveAt >= 250) {
      saveSpiderPosition();
      lastSpiderSaveAt = now;
    }

    // Share one animation loop and one graph between all three agents.
    // Each agent keeps its own route, gait, cursor pause and silk-building state.
    for (const agent of spiders) {
      spider = agent;
      let threadTouchesCursorRegion = false;
      if (pointer.active) {
        const ax = pointer.x - spider.link.a.x, ay = pointer.y - spider.link.a.y;
        const bx = pointer.x - spider.link.b.x, by = pointer.y - spider.link.b.y;
        const radiusSquared = 175 * 175;
        threadTouchesCursorRegion =
          ax * ax + ay * ay < radiusSquared || bx * bx + by * by < radiusSquared;
      }
      spider.paused = threadTouchesCursorRegion;

      const previousX = spider.x;
      const previousY = spider.y;
      const waitingForSilk = spider.link.dynamic || spider.to.dynamic;
      if (!threadTouchesCursorRegion && (!waitingForSilk || spider.fallActive)) {
        if (spider.fallActive) {
          const fallProgress = Math.min(1,
            (now - spider.fallStarted) / Math.max(1, spider.fallDuration));
          spider.progress = fallProgress;
          const tuck = Math.max(0, Math.min(1, (fallProgress - .58) / .42));
          spider.fallPose = 1 - tuck * tuck * (3 - 2 * tuck);
          if (fallProgress >= 1) {
            spider.fallActive = false;
            spider.fallPose = 0;
            spider.to.waitingForSpider = false;
            chooseNextLink();
          }
        } else {
          updateSpiderPosition();
          const speed = width < 600 ? .022 : .019;
          spider.progress += dt * speed / spider.progressScale;
          while (spider.progress >= 1) {
            spider.progress -= 1;
            chooseNextLink();
            if (spider.link.dynamic || spider.to.dynamic) break;
          }
        }
      }
      updateSpiderPosition();
      const angleDelta = Math.atan2(
        Math.sin(spider.targetAngle - spider.angle),
        Math.cos(spider.targetAngle - spider.angle)
      );
      const turnEase = 1 - Math.exp(-dt / 240);
      spider.angle += angleDelta * turnEase;
      const travelled = Math.hypot(spider.x - previousX, spider.y - previousY);
      if (!threadTouchesCursorRegion && travelled > 0) {
        spider.gaitPhase = ((spider.gaitPhase || 0) + travelled / 40) % 1;
      }
    }
    spider = spiders[0] || null;

    const completedRetractions = [];
    for (const node of dynamicNodes) {
      if (!node.retracting) continue;
      node.retractProgress = Math.min(1, node.retractProgress + dt / 1050);
      node.weight = Math.max(.01, node.retractStartedWeight * (1 - node.retractProgress));
      node.alpha = 1 - node.retractProgress;
      if (node.retractProgress >= 1) completedRetractions.push(node);
    }
    if (completedRetractions.length) {
      const removedNodes = new Set(completedRetractions);
      const removedLinks = new Set();
      const affectedNodes = new Set();
      for (const node of completedRetractions) {
        if (retractingCrowdedNode === node) retractingCrowdedNode = null;
        crowdedNodeCandidates.delete(node);
        for (const link of node.links || []) {
          removedLinks.add(link);
          affectedNodes.add(link.a === node ? link.b : link.a);
        }
        dynamicNodes.delete(node);
        removeSpatialNode(node);
      }
      for (const link of removedLinks) {
        dynamicLinks.delete(link);
        const key = linkKey(link.a, link.b);
        if (linkByKey.get(key) === link) linkByKey.delete(key);
        link.a.links = (link.a.links || []).filter(item => item !== link);
        link.b.links = (link.b.links || []).filter(item => item !== link);
      }
      for (const node of affectedNodes) {
        if (!removedNodes.has(node)) refreshCrowdedCandidate(node);
      }
      links = links.filter(link => !removedLinks.has(link));
      nodes = nodes.filter(node => !removedNodes.has(node));
      nodes.forEach((node, index) => { node.index = index; });
      positionX = Float32Array.from(nodes, node => node.x);
      positionY = Float32Array.from(nodes, node => node.y);
      rebuildSpatialIndex();
      staticCacheDirty = true;
      saveGraph();
    }

    // Fade newly woven threads in and removed threads out without rebuilding the canvas graph.
    for (const link of dynamicLinks) {
      if (link.retractFrom) continue;
      link.alpha += ((link.targetAlpha ?? 1) - link.alpha) * .055;
      if (!link.fading && link.alpha > .985) {
        link.alpha = 1;
        link.dynamic = false;
        dynamicLinks.delete(link);
        staticCacheDirty = true;
      }
    }
    for (const node of dynamicNodes) {
      if (node.waitingForSpider || node.retracting) continue;
      node.alpha += (1 - node.alpha) * .045;
      if (node.alpha > .985) {
        node.alpha = 1;
        node.dynamic = false;
        dynamicNodes.delete(node);
        staticCacheDirty = true;
      }
    }
    const expiredLinks = Array.from(dynamicLinks).filter(link => link.fading && link.alpha < .035);
    if (expiredLinks.length) {
      const expired = new Set(expiredLinks);
      for (const link of expiredLinks) {
        dynamicLinks.delete(link);
        const key = linkKey(link.a, link.b);
        if (linkByKey.get(key) === link) linkByKey.delete(key);
        link.a.links = (link.a.links || []).filter(item => !expired.has(item));
        link.b.links = (link.b.links || []).filter(item => !expired.has(item));
      }
      links = links.filter(link => !expired.has(link));
      staticCacheDirty = true;
      saveGraph();
    }
    draw(now);
    frame = requestAnimationFrame(animate);
  }

  function scheduleDraw() {
    if (frame) return;
    if (!reducedMotion.matches && !document.hidden) {
      lastFrame = 0;
      frame = requestAnimationFrame(animate);
    } else {
      frame = requestAnimationFrame(() => { frame = 0; draw(); });
    }
  }

  function refreshCanvasTheme() {
    const neural = document.documentElement.dataset.theme === "neural";
    const styles = getComputedStyle(document.documentElement);
    staticCacheDirty = true;
    palette = {
      background: styles.getPropertyValue("--bg").trim() || "#f5f6f8",
      line: styles.getPropertyValue("--grid-line").trim(),
      dot: styles.getPropertyValue("--grid-dot").trim(),
      violet: styles.getPropertyValue("--grid-dot-violet").trim(),
      gold: styles.getPropertyValue("--grid-dot-gold").trim()
    };
    const nextDpr = Math.min(window.devicePixelRatio || 1, neural ? 1 : 1.5);
    if (nextDpr !== dpr) {
      dpr = nextDpr;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      maskCanvas.width = canvas.width;
      maskCanvas.height = canvas.height;
      overlayCanvas.width = canvas.width;
      overlayCanvas.height = canvas.height;
      previousMask = null;
      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      maskCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function resize() {
    const nextWidth = Math.max(1, window.innerWidth);
    const nextHeight = Math.max(1, window.innerHeight);
    const previousWidth = width;
    const previousHeight = height;
    const dimensionsChanged = nextWidth !== width || nextHeight !== height;
    width = nextWidth;
    height = nextHeight;
    refreshCanvasTheme();

    const pixelWidth = Math.round(width * dpr);
    const pixelHeight = Math.round(height * dpr);
    const backingStoreChanged = canvas.width !== pixelWidth || canvas.height !== pixelHeight ||
      maskCanvas.width !== pixelWidth || maskCanvas.height !== pixelHeight ||
      overlayCanvas.width !== pixelWidth || overlayCanvas.height !== pixelHeight;
    if (backingStoreChanged) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      maskCanvas.width = pixelWidth;
      maskCanvas.height = pixelHeight;
      overlayCanvas.width = pixelWidth;
      overlayCanvas.height = pixelHeight;
      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      maskCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      previousMask = null;
      staticCacheDirty = true;
    }

    // Initialize the graph exactly once. Later resizes scale the live graph
    // and spider positions; they never reload the snapshot or restart agents.
    if (!graphInitialized) {
      const hadSavedSpiderState = localStorage.getItem(SPIDER_STORAGE_KEY) !== null;
      const hadSavedGraphState =
        localStorage.getItem(GRAPH_STORAGE_KEY) !== null ||
        localStorage.getItem(GRAPH_BACKUP_KEY) !== null;
      const restored = restoreGraph();
      if (!restored) {
        // A generated fallback is runtime-only if any previous persisted
        // state existed. Never replace an unrecoverable snapshot with a new graph.
        graphPersistenceReady = !hadSavedGraphState && !hadSavedSpiderState;
        buildGraph();
        if (hadSavedGraphState || hadSavedSpiderState) spiderPersistenceReady = false;
      }
      // Spider initialization is a separate phase: run exactly once after
      // either the saved graph has been restored or a new graph has been built.
      startSpider();
      graphInitialized = true;
    } else if (dimensionsChanged && previousWidth > 0 && previousHeight > 0) {
      const scaleX = width / previousWidth;
      const scaleY = height / previousHeight;
      for (const node of nodes) {
        node.x *= scaleX;
        node.y *= scaleY;
      }
      positionX = Float32Array.from(nodes, node => node.x);
      positionY = Float32Array.from(nodes, node => node.y);
      rebuildSpatialIndex();
      for (const agent of spiders) {
        spider = agent;
        updateSpiderPosition();
      }
      spider = spiders[0] || null;
      staticCacheDirty = true;
      // Normalized coordinates are unchanged by a resize; no forced save.
    }
    if (dimensionsChanged || backingStoreChanged || staticCacheDirty) scheduleDraw();
  }

  window.addEventListener("pointermove", event => {
    if (event.pointerType === "touch" || reducedMotion.matches) return;
    pointer.x = event.clientX; pointer.y = event.clientY; pointer.active = true;
    scheduleDraw();
  }, { passive: true });
  window.addEventListener("pointerleave", () => {
    pointer.active = false;
    scheduleDraw();
  }, { passive: true });
  function flushAllPersistence() {
    flushGraphSave();
    saveSpiderPosition();
  }
  window.addEventListener("pagehide", flushAllPersistence);
  window.addEventListener("beforeunload", flushAllPersistence);
  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("knowcraft:theme-change", () => {
    refreshCanvasTheme();
    scheduleDraw();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      flushAllPersistence();
    }
    else scheduleDraw();
  });
  reducedMotion.addEventListener?.("change", () => {
    pointer.active = false;
    if (reducedMotion.matches) { if (frame) cancelAnimationFrame(frame); frame = 0; draw(); }
    else scheduleDraw();
  });
  resize();
})();