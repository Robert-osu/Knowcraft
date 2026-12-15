/* Knowcraft background grid — spider runtime state and checkpoint lifecycle. */
(() => {
  "use strict";

  function createSpiderRuntime({
    graphModel, persistence, getPointer, reducedMotion,
    getGraphRestored, getGraphReady, flushGraphSave, getViewport
  }) {
    const agents = [];
    let active = null;
    let checkpointReady = false;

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

    function start() {
      const nodes = graphModel.nodes;
      if (!nodes.length) {
        agents.splice(0, agents.length);
        active = null;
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
          const availableNodes = nodes
            .filter(item => !claimedNodes.has(item.id))
            .map(item => ({
              node: item,
              edges: (item.links || []).filter(link =>
                link.a && link.b && !claimedLinks.has(link))
            }))
            .filter(item => item.edges.length);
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
      active = agents[0] || null;
      checkpointReady = getGraphReady();
      for (const agent of agents) updatePosition(agent);
      return agents;
    }

    return Object.freeze({
      agents,
      get active() { return active; },
      setActive(agent) { active = agent || null; },
      start,
      saveCheckpoints,
      updatePosition,
      get checkpointReady() { return checkpointReady; }
    });
  }

  window.KnowcraftGridSpiderRuntime = Object.freeze({ create: createSpiderRuntime });
})();
