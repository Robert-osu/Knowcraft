/* Knowcraft background grid — spider runtime state and checkpoint lifecycle. */
(() => {
  "use strict";

  function createSpiderRuntime({
    graphModel, persistence, getPointer, reducedMotion,
    getGraphRestored, getGraphReady, flushGraphSave, getViewport,
    saveGraph, getNow
  }) {
    const agents = [];
    const dynamicNodes = new Set();
    const dynamicLinks = new Set();
    const crowdedNodeCandidates = new Set();
    let checkpointReady = false;

    function refreshCrowdedCandidate(node) {
      if (!node) return;
      const degree = (node.links || []).filter(link => !link.fading).length;
      if (degree >= 8) crowdedNodeCandidates.add(node);
      else crowdedNodeCandidates.delete(node);
    }

    function saveCheckpoints() {
      if (!checkpointReady || !getGraphReady() || agents.length !== 3) return false;
      if (!flushGraphSave()) return false;
      const nodes = graphModel.nodes;
      const checkpoints = [];
      for (const agent of agents) {
        if (!agent.currentNode || !nodes.includes(agent.currentNode)) return false;
        checkpoints.push({ nodeId: agent.currentNode.id });
      }
      return persistence.writeSpiderCheckpoints(checkpoints);
    }

    function updatePosition(agent) {
      if (!agent || !agent.link) return;
      const pointer = getPointer();
      const link = agent.link;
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
      const t = agent.from === link.a ? agent.progress : 1 - agent.progress;
      const inverse = 1 - t;
      agent.x = inverse * inverse * ax + 2 * inverse * t * controlX + t * t * bx;
      agent.y = inverse * inverse * ay + 2 * inverse * t * controlY + t * t * by;
      let tangentX = 2 * inverse * (controlX - ax) + 2 * t * (bx - controlX);
      let tangentY = 2 * inverse * (controlY - ay) + 2 * t * (by - controlY);
      if (agent.from !== link.a) { tangentX *= -1; tangentY *= -1; }
      agent.progressScale = Math.max(1, Math.sqrt(tangentX * tangentX + tangentY * tangentY));
      const targetAngle = Math.atan2(tangentY, tangentX);
      if (!agent.angleInitialized) {
        agent.angle = targetAngle;
        agent.angleInitialized = true;
      }
      agent.targetAngle = targetAngle;
    }

    function rebuildCrowdedCandidates() {
      crowdedNodeCandidates.clear();
      for (const node of graphModel.nodes) refreshCrowdedCandidate(node);
    }

    function start() {
      rebuildCrowdedCandidates();
      const nodes = graphModel.nodes;
      if (!nodes.length) {
        agents.splice(0, agents.length);
        checkpointReady = false;
        return agents;
      }
      const stationaryRoute = node => ({
        a: node, b: node, bend: 0, side: 1,
        alpha: 1, targetAlpha: 1, dynamic: false, stationary: true
      });
      const savedNodes = getGraphRestored() ? persistence.readSpiderCheckpoints() : [];
      const claimedNodes = new Set();
      const claimedLinks = new Set();
      const restored = [];

      for (let index = 0; index < 3; index += 1) {
        const nodeId = savedNodes[index]?.nodeId;
        let node = Number.isInteger(nodeId)
          ? nodes.find(item => item.id === nodeId) : null;
        let edge = node
          ? (node.links || []).filter(link => link.a && link.b)
              .slice().sort((a, b) => {
                const an = a.a === node ? a.b : a.a;
                const bn = b.a === node ? b.b : b.a;
                return an.id - bn.id;
              })[0] || null
          : null;

        // A checkpoint is authoritative whenever its node still exists.
        // Random placement is only the fallback for a missing checkpoint node.
        if (!node) {
          let availableNodes = nodes
            .filter(item => !claimedNodes.has(item.id))
            .map(item => ({
              node: item,
              edges: (item.links || []).filter(link =>
                link.a && link.b && !claimedLinks.has(link))
            }))
            .filter(item => item.edges.length);
          // Keep all three agents alive even in a very small restored graph.
          // If every usable node is already claimed, allow independent agents
          // to share a node rather than silently dropping one.
          if (!availableNodes.length) {
            availableNodes = nodes.map(item => ({
              node: item,
              edges: (item.links || []).filter(link => link.a && link.b)
            })).filter(item => item.edges.length);
          }
          if (availableNodes.length) {
            const selected = availableNodes[Math.floor(Math.random() * availableNodes.length)];
            node = selected.node;
            edge = selected.edges[Math.floor(Math.random() * selected.edges.length)];
          }
        }
        if (!node) continue;
        if (!edge) edge = stationaryRoute(node);
        const neighbor = edge.a === node ? edge.b : edge.a;
        claimedNodes.add(node.id);
        if (!edge.stationary) claimedLinks.add(edge);
        restored.push({
          link: edge, from: neighbor, to: node, currentNode: node,
          progress: 1, direction: 1, x: node.x, y: node.y,
          angle: 0, gaitPhase: 0, progressScale: 1
        });
      }

      agents.splice(0, agents.length, ...restored);
      checkpointReady = getGraphReady();
      for (const agent of agents) updatePosition(agent);
      return agents;
    }


    let retractingCrowdedNode = null;
    let lastSpiderGrowthAt = -Infinity;
    function addLink(a, b, type = "thread", alpha = 1) {
      const link = graphModel.addLink(a, b, type, alpha);
      if (link) {
        if (link.dynamic) dynamicLinks.add(link);
        refreshCrowdedCandidate(a);
        refreshCrowdedCandidate(b);
      }
      return link;
    }
    function growFromJunction(current, previous, neighbors) {
      if (graphModel.nodes.length >= 2200) return null;
      const { width, height } = getViewport();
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
        if (x < 24 || x > width - 24 || y < 24 || y > height - 24) continue;
        if (graphModel.querySpatialNodes({ x, y }, 42).length) continue;
        const nodeId = graphModel.allocateNodeId();
        const node = {
          x, y, weight: .85, id: nodeId, index: graphModel.nodes.length,
          seed: graphModel.noise(nodeId + 1, 0, 41), alpha: 0, dynamic: true,
          born: getNow(), pendingAnchor: anchor || null, freshGrowth: true
        };
        graphModel.addNode(node);
        dynamicNodes.add(node);
        const travelLink = addLink(current, node, "thread", 0);
        if (!travelLink) {
          graphModel.removeNode(node);
          dynamicNodes.delete(node);
          refreshCrowdedCandidate(current);
            return null;
        }
        saveGraph();
        return { node, link: travelLink };
      }
      return null;
    }
    function retractCrowdedNodes() {
      if (retractingCrowdedNode) return;
      const protectedNodes = new Set(agents.flatMap(agent => [agent.from, agent.to]));
      for (const node of crowdedNodeCandidates) {
        if (!node || node.retracting || !graphModel.nodes.includes(node)) {
          crowdedNodeCandidates.delete(node);
          continue;
        }
        if (protectedNodes.has(node)) continue;
        const incident = (node.links || []).filter(link => !link.fading);
        if (incident.length < 8) { crowdedNodeCandidates.delete(node); continue; }
        if (agents.some(agent => incident.includes(agent.link))) continue;
        crowdedNodeCandidates.delete(node);
        graphModel.updateNode(node, {
          retracting: true, retractProgress: 0,
          retractStartedWeight: node.weight, dynamic: true
        });
        dynamicNodes.add(node);
        for (const link of incident) {
          graphModel.updateLink(link, { retractFrom: node, dynamic: true });
          dynamicLinks.add(link);
        }
        retractingCrowdedNode = node;
        return;
      }
    }
  function chooseNextLink(agent) {
    if (!agent) return;
    const { width, height } = getViewport();
    const current = agent.to;
    const previous = agent.from;

    if (current.freshGrowth) {
      graphModel.updateNode(current, { freshGrowth: false });
      retractCrowdedNodes();
    }

    // The spider has reached the original graph. Only now create the deferred
    // connection, then let the new thread finish fading in beneath its feet.
    if (agent.pendingConnection) {
      const { from, to } = agent.pendingConnection;
      agent.pendingConnection = null;
      const anchorLink = addLink(from, to, "cross", 0);
      if (anchorLink) {
        agent.from = from;
        agent.to = to;
        agent.link = anchorLink;
        agent.progress = 1;

        saveGraph();
      }
      return;
    }

    // After reaching the freshly grown endpoint, run back to the selected
    // original junction along the still-invisible route. The actual thread
    // is created only when the spider arrives there.
    if (current.pendingAnchor) {
      const anchor = current.pendingAnchor;
      graphModel.updateNode(current, { pendingAnchor: null });
      const anchorVisible = anchor.x > 24 && anchor.x < width - 24 &&
        anchor.y > 24 && anchor.y < height - 24;
      if (anchorVisible) {
        agent.pendingConnection = { from: current, to: anchor };
        agent.from = current;
        agent.to = anchor;
        agent.link = {
          a: current, b: anchor, bend: .105,
          side: graphModel.noise(current.id, anchor.id, 37) > .5 ? 1 : -1,
          dynamic: false
        };
        agent.progress = 0;
        // Use the same silk-building drop/leg-spread animation as when
        // the spider creates a fresh node, while traversing this route.
        agent.weaving = true;
        agent.fallActive = true;
        agent.fallStarted = getNow();
        agent.fallDuration = 920;
        agent.fallPose = 1;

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
    const nearbyTargets = graphModel.querySpatialNodes(current, 140)
      .filter(node => node !== current && node !== previous &&
        !linkedNodes.has(node) && !node.retracting && node.alpha > .8 &&
        node.x > 24 && node.x < width - 24 &&
        node.y > 24 && node.y < height - 24)
      .map(node => ({
        node,
        degree: (node.links || []).filter(link => !link.fading).length
      }))
      .filter(candidate => candidate.degree <= 3);

    const growthAvailable = getNow() - lastSpiderGrowthAt >= 900;
    if (nearbyTargets.length && growthAvailable) {
      lastSpiderGrowthAt = getNow();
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
      agent.pendingConnection = { from: current, to: target };
      agent.from = current;
      agent.to = target;
      agent.link = {
        a: current, b: target, bend: .105,
        side: graphModel.noise(current.id, target.id, 37) > .5 ? 1 : -1,
        dynamic: false
      };
      agent.progress = 0;
      agent.weaving = true;
      agent.fallActive = true;
      agent.fallStarted = getNow();
      agent.fallDuration = 920;
      agent.fallPose = 1;

      return;
    }

    // Growth becomes less likely as the current junction gains connections.
    // At a dead end it is attempted unconditionally.
    const degree = (current.links || []).filter(link => !link.fading).length;
    const buildChance = Math.min(.42, .42 / (1 + Math.max(0, degree - 2) * .7));
    const shouldBuild = growthAvailable && graphModel.nodes.length < 2200 &&
      (options.length === 0 || Math.random() < buildChance);

    if (shouldBuild) {
      const grown = growFromJunction(current, previous, eligibleNeighbors);
      if (grown) {
        lastSpiderGrowthAt = getNow();
        agent.from = current;
        agent.to = grown.node;
        agent.link = grown.link;
        agent.progress = 0;
        agent.weaving = true;
        agent.fallActive = true;
        agent.fallStarted = getNow();
        agent.fallDuration = 920;
        agent.fallPose = 1;
        graphModel.updateNode(grown.node, { waitingForSpider: true });

        return;
      }
    }

    if (!options.length) {
      // No safe growth location: reverse along the arrival thread.
      agent.from = current;
      agent.to = previous;
      agent.progress = 0;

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
    agent.from = current;
    agent.to = next.a === current ? next.b : next.a;
    agent.link = next;
    agent.progress = 0;
    agent.weaving = false;

  }


    function advance(deltaTime, now) {
      const pointer = getPointer();
      const { width } = getViewport();
      let needsAnotherFrame = false;
      for (const agent of agents) {
        if (!agent.link || !agent.from || !agent.to) continue;
        let threadTouchesCursorRegion = false;
        if (pointer.active) {
          const ax = pointer.x - agent.link.a.x, ay = pointer.y - agent.link.a.y;
          const bx = pointer.x - agent.link.b.x, by = pointer.y - agent.link.b.y;
          const radiusSquared = 175 * 175;
          threadTouchesCursorRegion =
            ax * ax + ay * ay < radiusSquared || bx * bx + by * by < radiusSquared;
        }
        agent.paused = threadTouchesCursorRegion;
        const previousX = agent.x;
        const previousY = agent.y;
        const waitingForSilk = agent.link.dynamic || agent.to.dynamic;
        if (!threadTouchesCursorRegion && (!waitingForSilk || agent.fallActive)) {
          needsAnotherFrame = true;
          if (agent.fallActive) {
            const fallProgress = Math.min(1,
              (now - agent.fallStarted) / Math.max(1, agent.fallDuration));
            agent.progress = fallProgress;
            const tuck = Math.max(0, Math.min(1, (fallProgress - .58) / .42));
            agent.fallPose = 1 - tuck * tuck * (3 - 2 * tuck);
            if (fallProgress >= 1) {
              agent.fallActive = false;
              agent.fallPose = 0;
              graphModel.updateNode(agent.to, { waitingForSpider: false });
              agent.currentNode = agent.to;
              saveCheckpoints();
              chooseNextLink(agent);
            }
          } else {
            updatePosition(agent);
            const speed = width < 600 ? .022 : .019;
            agent.progress += deltaTime * speed / agent.progressScale;
            while (agent.progress >= 1) {
              agent.progress -= 1;
              agent.currentNode = agent.to;
              saveCheckpoints();
              chooseNextLink(agent);
              if (agent.link.dynamic || agent.to.dynamic) break;
            }
          }
        }
        updatePosition(agent);
        const angleDelta = Math.atan2(
          Math.sin(agent.targetAngle - agent.angle),
          Math.cos(agent.targetAngle - agent.angle)
        );
        if (Math.abs(angleDelta) > .001) needsAnotherFrame = true;
        const turnEase = 1 - Math.exp(-deltaTime / 240);
        agent.angle += angleDelta * turnEase;
        const travelled = Math.hypot(agent.x - previousX, agent.y - previousY);
        if (!threadTouchesCursorRegion && travelled > 0) {
          agent.gaitPhase = ((agent.gaitPhase || 0) + travelled / 40) % 1;
          needsAnotherFrame = true;
        }
      }
      return needsAnotherFrame;
    }
    function completeRetraction(node) {
      if (retractingCrowdedNode === node) retractingCrowdedNode = null;
      crowdedNodeCandidates.delete(node);
    }
    return Object.freeze({
      agents,
      start,
      saveCheckpoints,
      updatePosition,
      advance,
      completeRetraction,
      refreshCrowdedCandidate,
      dynamicNodes,
      dynamicLinks,
    });
  }

  window.KnowcraftGridSpiderRuntime = Object.freeze({ create: createSpiderRuntime });
})();
