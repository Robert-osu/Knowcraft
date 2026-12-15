/* Knowcraft background grid — graph model indexes. */
(() => {
  "use strict";
  function createGraphModel(cellSize = 175) {
    let linksByKey = new Map(), spatialBuckets = new Map();
    const nodes = [], links = [];
    // Membership checks happen in animation updates; keep them O(1) without
    // changing the public arrays or their stable object identities.
    const nodeSet = new Set();
    const nodeById = new Map();
    const linkSet = new Set();
    const listeners = new Set();
    let batchDepth = 0, batchChanged = false;
    let nextNodeId = 0;
    function notify() {
      if (batchDepth) { batchChanged = true; return; }
      for (const listener of listeners) {
        try { listener(); } catch (_) {}
      }
    }
    function subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
    const replace = (target, source) => target.splice(0, target.length, ...source);
    function allocateNodeId() { return nextNodeId++; }
    function updateNode(node, changes) {
      if (!node || !nodeSet.has(node) || !changes || typeof changes !== "object") return false;
      const moves = Number.isFinite(changes.x) || Number.isFinite(changes.y);
      if (moves) removeSpatialNode(node);
      Object.assign(node, changes);
      if (moves) indexSpatialNode(node);
      if (moves || Object.prototype.hasOwnProperty.call(changes, "dynamic")) notify();
      return true;
    }
    function updateLink(link, changes) {
      if (!link || !linkSet.has(link) || !changes || typeof changes !== "object") return false;
      Object.assign(link, changes);
      if (Object.prototype.hasOwnProperty.call(changes, "dynamic") ||
          Object.prototype.hasOwnProperty.call(changes, "retractFrom")) notify();
      return true;
    }
    function scaleNodes(scaleX, scaleY) {
      if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY)) return false;
      for (const node of nodes) { node.x *= scaleX; node.y *= scaleY; }
      rebuildSpatialIndex(nodes);
      notify();
      return true;
    }
    function addNode(node) {
      if (!node || !Number.isInteger(node.id) || nodeById.has(node.id)) return null;
      node.index = nodes.length; nodes.push(node); nodeSet.add(node); nodeById.set(node.id, node);
      nextNodeId = Math.max(nextNodeId, node.id + 1);
      indexSpatialNode(node);
      notify();
      return node;
    }
    function keyFor(a,b) { return Math.min(a.id,b.id)+":"+Math.max(a.id,b.id); }
    function getLink(a,b) { return linksByKey.get(keyFor(a,b)) || null; }
    function removeLinks(linksToRemove) {
      const removed = new Set(linksToRemove);
      for (const link of removed) {
        if (!linkSet.has(link)) continue;
        linkSet.delete(link);
        unregisterLink(link);
        link.a.links = (link.a.links || []).filter(item => item !== link);
        link.b.links = (link.b.links || []).filter(item => item !== link);
      }
      replace(links, links.filter(link => !removed.has(link)));
      for (const link of removed) linkSet.delete(link);
      if (removed.size) notify();
      return links;
    }

    function removeNodes(nodesToRemove) {
      const removedNodes = new Set(nodesToRemove);
      const incidentLinks = new Set();
      const affectedNodes = new Set();
      for (const node of removedNodes) {
        nodeSet.delete(node);
        if (nodeById.get(node.id) === node) nodeById.delete(node.id);
        for (const link of node.links || []) {
          incidentLinks.add(link);
          affectedNodes.add(link.a === node ? link.b : link.a);
        }
        removeSpatialNode(node);
      }
      removeLinks(incidentLinks);
      replace(nodes, nodes.filter(node => !removedNodes.has(node)));
      nodes.forEach((node, index) => { node.index = index; });
      rebuildSpatialIndex(nodes);
      notify();
      return { nodes, links, affectedNodes, removedLinks: incidentLinks };
    }

    function removeNode(node) {
      const result = removeNodes([node]);
      return result.nodes;
    }

    function hydrate(snapshot, width, height) {
      if (!snapshot || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.links)) return null;
      const restoredNodes = [], byId = new Map();
      for (const item of snapshot.nodes) {
        if (!Number.isInteger(item.id) || !Number.isFinite(item.x) ||
            !Number.isFinite(item.y) || !Number.isFinite(item.weight) ||
            !Number.isFinite(item.seed) || byId.has(item.id)) return null;
        const node = {
          x: item.x * width, y: item.y * height,
          weight: Math.max(.1, Math.min(4, item.weight)),
          id: item.id, index: restoredNodes.length, seed: item.seed,
          alpha: 1, born: 0
        };
        restoredNodes.push(node);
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
          alpha: 1, targetAlpha: 1, dynamic: false
        };
        restoredLinks.push(link);
        (a.links ||= []).push(link);
        (b.links ||= []).push(link);
      }
      if (restoredNodes.length < 2 || !restoredLinks.length) return null;
      for (let i = 0; i < snapshot.nodes.length; i += 1) {
        const anchorId = snapshot.nodes[i].pendingAnchorId;
        if (anchorId !== null && anchorId !== undefined) {
          restoredNodes[i].pendingAnchor = byId.get(anchorId) || null;
        }
      }
      replace(nodes, restoredNodes);
      replace(links, restoredLinks);
      nodeSet.clear();
      nodeById.clear();
      linkSet.clear();
      for (const node of restoredNodes) { nodeSet.add(node); nodeById.set(node.id, node); }
      for (const link of restoredLinks) linkSet.add(link);
      nextNodeId = Math.max(Number.isInteger(snapshot.nextNodeId) ? snapshot.nextNodeId : 0, ...nodes.map(node => node.id + 1));
      resetLinks();
      for (const link of links) registerLink(link);
      rebuildSpatialIndex(nodes);
      notify();
      return { nodes, links, nextNodeId };
    }

    function addLink(a, b, type = "thread", alpha = 1) {
      if (!a || !b || a === b || hasLink(a, b)) return null;
      const bend = type === "thread" ? .018 : type === "anchor" ? .055 : .105;
      const side = noise(a.id, b.id, 37) > .5 ? 1 : -1;
      const link = { a, b, type, bend, side, alpha, targetAlpha: 1, dynamic: alpha < 1 };
      links.push(link);
      linkSet.add(link);
      registerLink(link);
      (a.links ||= []).push(link);
      (b.links ||= []).push(link);
      notify();
      return link;
    }

    function hasLink(a,b) { return linksByKey.has(keyFor(a,b)); }
    function registerLink(link) { linksByKey.set(keyFor(link.a,link.b),link); }
    function unregisterLink(link) {
      const key=keyFor(link.a,link.b);
      if(linksByKey.get(key)===link) linksByKey.delete(key);
    }
    function resetLinks() { linksByKey=new Map(); }
    function cellKey(column,row) { return column+","+row; }
    function indexSpatialNode(node) {
      const key=cellKey(Math.floor(node.x/cellSize),Math.floor(node.y/cellSize));
      let bucket=spatialBuckets.get(key);
      if(!bucket) spatialBuckets.set(key,bucket=new Set());
      bucket.add(node); node.spatialKey=key;
    }
    function removeSpatialNode(node) {
      const bucket=node.spatialKey && spatialBuckets.get(node.spatialKey);
      if(bucket) { bucket.delete(node); if(!bucket.size) spatialBuckets.delete(node.spatialKey); }
      node.spatialKey=null;
    }
    function rebuildSpatialIndex(nodes) {
      spatialBuckets=new Map();
      for(const node of nodes) indexSpatialNode(node);
    }
    function querySpatialNodes(point,radius,results=[]) {
      results.length=0;
      const minColumn=Math.floor((point.x-radius)/cellSize), maxColumn=Math.floor((point.x+radius)/cellSize);
      const minRow=Math.floor((point.y-radius)/cellSize), maxRow=Math.floor((point.y+radius)/cellSize);
      const radiusSquared=radius*radius;
      for(let row=minRow;row<=maxRow;row+=1) for(let column=minColumn;column<=maxColumn;column+=1) {
        const bucket=spatialBuckets.get(cellKey(column,row));
        if(!bucket) continue;
        for(const node of bucket) {
          const dx=node.x-point.x, dy=node.y-point.y;
          if(dx*dx+dy*dy<=radiusSquared) results.push(node);
        }
      }
      return results;
    }
    function noise(a, b, salt = 0) {
      const value = Math.sin(a * 127.1 + b * 311.7 + salt * 74.7) * 43758.5453;
      return value - Math.floor(value);
    }

    function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

    function buildGraph({ width, height }) {
      batchDepth += 1;
      resetLinks(); replace(nodes, []); replace(links, []);
      nodeSet.clear(); nodeById.clear(); linkSet.clear();
      nextNodeId = 0;
      const builtNodes = [];
      const addGeneratedLink = (a, b, type) => addLink(a, b, type, 1);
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
            id: nextNodeId++, index: builtNodes.length, seed: noise(nextNodeId, 0, 41), alpha: 1, born: 0
          };
          builtNodes.push(node);
          line.push(node);
        }
        grid.push(line);
      }

      for (let row = 0; row < grid.length; row += 1) {
        for (let column = 0; column < grid[row].length; column += 1) {
          const node = grid[row][column];
          const candidates = [grid[row][column + 1], grid[row + 1]?.[column],
            grid[row + 1]?.[column + 1], grid[row + 1]?.[column - 1]];
          candidates.forEach((target, index) => {
            if (!target) return;
            if (noise(node.id, target.id, 4 + index) < [0.82, 0.78, 0.34, 0.24][index]) {
              addGeneratedLink(node, target, index < 2 ? "thread" : "cross");
            }
          });
        }
      }

      for (let row = 0; row < grid.length; row += 2) {
        for (let column = 0; column < grid[row].length; column += 3) {
          const target = grid[row + 1]?.[column + 2];
          if (target && noise(row, column, 29) > .38) addGeneratedLink(grid[row][column], target, "anchor");
        }
      }

      replace(nodes, builtNodes);
      nodeSet.clear();
      nodeById.clear();
      for (const node of builtNodes) { nodeSet.add(node); nodeById.set(node.id, node); }
      rebuildSpatialIndex(nodes);
      for (const node of nodes) {
        if (noise(node.id, 0, 31) > .965) {
          const nearby = querySpatialNodes(node, spacing * 1.75)
            .filter(other => other !== node)
            .sort((a, b) => distance(a, node) - distance(b, node)).slice(0, 3);
          nearby.forEach(target => addGeneratedLink(node, target, "spoke"));
          node.weight = 2;
        }
      }
      batchDepth -= 1;
      if (batchChanged) { batchChanged = false; notify(); }
      else notify();
      return { nodes, links, nextNodeId };
    }

    return Object.freeze({
      get nodes() { return nodes; }, get links() { return links; }, get nextNodeId() { return nextNodeId; },
      getNodeById(id) { return nodeById.get(id) || null; }, subscribe,
      querySpatialNodes,noise,allocateNodeId,addNode,updateNode,updateLink,scaleNodes,
      addLink,buildGraph,hydrate,removeLinks,removeNodes,removeNode
    });
  }
  window.KnowcraftGridGraphModel=Object.freeze({create:createGraphModel});
})();
