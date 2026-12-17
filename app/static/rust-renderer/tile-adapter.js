(() => {
  "use strict";

  const CHUNK_TILES = 32;
  const TILE_KIND = Object.freeze({
    earth: 0,
    "stone-cliff": 1,
    "crystal-cluster": 2
  });

  function collectChunk(map, chunkX, chunkY, layerName = "ground") {
    if (!map || typeof map.forEachCell !== "function") {
      throw new TypeError("A Knowcraft TileMap instance is required");
    }
    if (!Number.isInteger(chunkX) || !Number.isInteger(chunkY)) {
      throw new TypeError("Chunk coordinates must be integers");
    }

    const originX = chunkX * CHUNK_TILES;
    const originY = chunkY * CHUNK_TILES;
    const records = [];
    let revision = 2166136261;

    map.forEachCell((cell, layer) => {
      if (layer !== layerName) return;
      const localX = cell.x - originX;
      const localY = cell.y - originY;
      if (localX < 0 || localY < 0 || localX >= CHUNK_TILES || localY >= CHUNK_TILES) return;

      const kind = TILE_KIND[cell.tileId];
      if (kind === undefined) return;
      records.push([localX, localY, kind, 0]);

      // Stable per-chunk fingerprint: unrelated map edits do not invalidate this chunk.
      const token = ((cell.x & 0xffff) << 16) ^ (cell.y & 0xffff) ^ (kind << 8);
      revision ^= token;
      revision = Math.imul(revision, 16777619);
    });

    records.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const tiles = new Uint8Array(records.length * 4);
    records.forEach((record, index) => tiles.set(record, index * 4));

    return Object.freeze({
      chunkX,
      chunkY,
      revision: revision >>> 0,
      tileCount: records.length,
      tiles
    });
  }

  window.KnowcraftRustTileAdapter = Object.freeze({
    CHUNK_TILES,
    collectChunk
  });
})();
