/* Knowcraft background grid — graph model indexes. */
(() => {
  "use strict";
  function createGraphModel(cellSize = 175) {
    let linksByKey = new Map(), spatialBuckets = new Map();
    function keyFor(a,b) { return Math.min(a.id,b.id)+":"+Math.max(a.id,b.id); }
    function getLink(a,b) { return linksByKey.get(keyFor(a,b)) || null; }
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
    function querySpatialNodes(point,radius) {
      const minColumn=Math.floor((point.x-radius)/cellSize), maxColumn=Math.floor((point.x+radius)/cellSize);
      const minRow=Math.floor((point.y-radius)/cellSize), maxRow=Math.floor((point.y+radius)/cellSize);
      const found=[], radiusSquared=radius*radius;
      for(let row=minRow;row<=maxRow;row+=1) for(let column=minColumn;column<=maxColumn;column+=1) {
        const bucket=spatialBuckets.get(cellKey(column,row));
        if(!bucket) continue;
        for(const node of bucket) {
          const dx=node.x-point.x, dy=node.y-point.y;
          if(dx*dx+dy*dy<=radiusSquared) found.push(node);
        }
      }
      return found;
    }
    return Object.freeze({keyFor,getLink,hasLink,registerLink,unregisterLink,resetLinks,indexSpatialNode,removeSpatialNode,rebuildSpatialIndex,querySpatialNodes});
  }
  window.KnowcraftGridGraphModel=Object.freeze({create:createGraphModel});
})();
