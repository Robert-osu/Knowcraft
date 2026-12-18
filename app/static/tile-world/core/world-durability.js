((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.WorldDurability = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  function create(options) {
    const config = options || {};
    const chunkTiles = Number.isInteger(config.chunkTiles) && config.chunkTiles > 0
      ? config.chunkTiles : 16;
    const hitPointsByTile = new Map();
    const hitPointChunks = new Map();
    const maxHitPointsByTile = new Map();

    function tileKey(x, y) { return x + ":" + y; }
    function chunkKey(x, y) {
      return Math.floor(x / chunkTiles) + ":" + Math.floor(y / chunkTiles);
    }

    function setHitPoints(x, y, hitPoints) {
      const key = tileKey(x, y);
      const value = Number(hitPoints);
      hitPointsByTile.set(key, Number.isFinite(value) ? Math.max(0, value) : 0);
      const groupKey = chunkKey(x, y);
      let group = hitPointChunks.get(groupKey);
      if (!group) {
        group = new Set();
        hitPointChunks.set(groupKey, group);
      }
      group.add(key);
    }

    function clearTile(x, y) {
      const key = tileKey(x, y);
      hitPointsByTile.delete(key);
      maxHitPointsByTile.delete(key);
      const groupKey = chunkKey(x, y);
      const group = hitPointChunks.get(groupKey);
      if (!group) return;
      group.delete(key);
      if (!group.size) hitPointChunks.delete(groupKey);
    }

    function getHitPoints(x, y, fallback) {
      const key = tileKey(x, y);
      return hitPointsByTile.has(key) ? hitPointsByTile.get(key) : fallback;
    }

    function getMaxHitPoints(x, y, entityId, entity) {
      const key = tileKey(x, y);
      if (maxHitPointsByTile.has(key)) return maxHitPointsByTile.get(key);
      const min = entityId === "crystal-cluster" ? 3
        : entityId === "stone-cliff" ? 5
        : 0;
      const max = entityId === "crystal-cluster" ? 100
        : entityId === "stone-cliff" ? 200
        : Math.max(0, Number(entity?.properties?.durability) || 0);
      const value = min + Math.random() * (max - min);
      maxHitPointsByTile.set(key, value);
      return value;
    }

    function forEachInBounds(minX, minY, maxX, maxY, callback) {
      if (typeof callback !== "function") throw new TypeError("A durability callback is required");
      const minChunkX = Math.floor(minX / chunkTiles);
      const minChunkY = Math.floor(minY / chunkTiles);
      const maxChunkX = Math.floor(maxX / chunkTiles);
      const maxChunkY = Math.floor(maxY / chunkTiles);
      for (let chunkY = minChunkY; chunkY <= maxChunkY; chunkY += 1) {
        for (let chunkX = minChunkX; chunkX <= maxChunkX; chunkX += 1) {
          const keys = hitPointChunks.get(chunkX + ":" + chunkY);
          if (!keys) continue;
          for (const key of keys) {
            const hitPoints = hitPointsByTile.get(key);
            const separator = key.indexOf(":");
            const tileX = Number(key.slice(0, separator));
            const tileY = Number(key.slice(separator + 1));
            if (tileX < minX || tileX > maxX || tileY < minY || tileY > maxY) continue;
            callback(tileX, tileY, hitPoints);
          }
        }
      }
    }

    return Object.freeze({
      setHitPoints,
      clearTile,
      getHitPoints,
      getMaxHitPoints,
      forEachInBounds,
      get size() { return hitPointsByTile.size; }
    });
  }

  return Object.freeze({ create });
});
