((root) => {
  "use strict";

  const CHUNK_TILES = 32;
  const TILE_SIZE = 32;
  const TILE_IDS = Object.freeze(["earth", "stone-cliff", "crystal-cluster"]);
  const TILE_KIND = new Map(TILE_IDS.map((id, index) => [id, index]));

  function hashCoordinates(x, y, seed) {
    let value = (Math.imul(x | 0, 374761393) +
      Math.imul(y | 0, 668265263) +
      Math.imul(seed | 0, 1442695041)) | 0;
    value = Math.imul(value ^ (value >>> 13), 1274126177);
    value ^= value >>> 16;
    return value >>> 0;
  }

  function variationFlags(x, y, tileWidth, tileHeight, seed) {
    const hash = hashCoordinates(x, y, seed);
    const turns = tileWidth === tileHeight ? hash & 3 : 0;
    const flipX = (hash >>> 3) & 1;
    return turns | (flipX << 2);
  }

  function collectChunk(map, chunkX, chunkY, options = {}) {
    if (!map || typeof map.getTile !== "function") {
      throw new TypeError("A Knowcraft TileMap instance is required");
    }
    if (!Number.isInteger(chunkX) || !Number.isInteger(chunkY)) {
      throw new TypeError("Chunk coordinates must be integers");
    }

    const layerName = options.layerName || "ground";
    const defaultTileId = options.defaultTileId || "earth";
    const defaultTileIdAt = typeof options.defaultTileIdAt === "function"
      ? options.defaultTileIdAt : () => defaultTileId;
    const seed = Number.isInteger(options.seed) ? options.seed : 20261216;
    const originX = chunkX * CHUNK_TILES;
    const originY = chunkY * CHUNK_TILES;
    const tiles = new Uint8Array(CHUNK_TILES * CHUNK_TILES * 4);
    let revision = 2166136261;

    for (let y = 0; y < CHUNK_TILES; y += 1) {
      for (let x = 0; x < CHUNK_TILES; x += 1) {
        const worldX = originX + x;
        const worldY = originY + y;
        const cell = map.getTile(worldX, worldY, layerName);
        const tileId = cell?.tileId || defaultTileIdAt(worldX, worldY) || defaultTileId;
        const kind = TILE_KIND.get(tileId);
        if (kind === undefined) {
          throw new Error("Unsupported tile id in Rust atlas: " + tileId);
        }
        const flags = variationFlags(worldX, worldY, map.tileWidth || TILE_SIZE,
          map.tileHeight || TILE_SIZE, seed);
        const offset = (y * CHUNK_TILES + x) * 4;
        tiles.set([x, y, kind, flags], offset);
        revision ^= ((worldX & 0xffff) << 16) ^ (worldY & 0xffff) ^ (kind << 8) ^ flags;
        revision = Math.imul(revision, 16777619);
      }
    }

    return Object.freeze({
      chunkX,
      chunkY,
      revision: revision >>> 0,
      tileCount: CHUNK_TILES * CHUNK_TILES,
      tiles
    });
  }

  const ELEVATION_BY_ID = Object.freeze({
    earth: 0,
    "stone-cliff": 23,
    "crystal-cluster": 0
  });

  // Scene records preserve the elevated geometry needed by the Rust renderer:
  // [local_x, local_y, tile_kind, variation, elevation_px, lower_elevation_px].
  function collectSceneChunk(map, chunkX, chunkY, options = {}) {
    if (!map || typeof map.getTile !== "function") {
      throw new TypeError("A Knowcraft TileMap instance is required");
    }
    if (!Number.isInteger(chunkX) || !Number.isInteger(chunkY)) {
      throw new TypeError("Chunk coordinates must be integers");
    }
    const layerName = options.layerName || "ground";
    const defaultTileId = options.defaultTileId || "earth";
    const defaultTileIdAt = typeof options.defaultTileIdAt === "function"
      ? options.defaultTileIdAt : () => defaultTileId;
    const seed = Number.isInteger(options.seed) ? options.seed : 20261216;
    const originX = chunkX * CHUNK_TILES;
    const originY = chunkY * CHUNK_TILES;
    const records = new Uint8Array(CHUNK_TILES * CHUNK_TILES * 6);
    let revision = 2166136261;
    for (let y = 0; y < CHUNK_TILES; y += 1) {
      for (let x = 0; x < CHUNK_TILES; x += 1) {
        const worldX = originX + x;
        const worldY = originY + y;
        const cell = map.getTile(worldX, worldY, layerName);
        const tileId = cell?.tileId || defaultTileIdAt(worldX, worldY) || defaultTileId;
        const kind = TILE_KIND.get(tileId);
        if (kind === undefined) throw new Error("Unsupported tile id in Rust atlas: " + tileId);
        const elevation = ELEVATION_BY_ID[tileId] || 0;
        const below = map.getTile(worldX, worldY + 1, layerName);
        const belowId = below?.tileId || defaultTileIdAt(worldX, worldY + 1) || defaultTileId;
        const lowerElevation = Math.min(elevation, ELEVATION_BY_ID[belowId] || 0);
        const flags = variationFlags(worldX, worldY, map.tileWidth || TILE_SIZE,
          map.tileHeight || TILE_SIZE, seed);
        const offset = (y * CHUNK_TILES + x) * 6;
        records.set([x, y, kind, flags, elevation, lowerElevation], offset);
        for (const value of [worldX & 0xffff, worldY & 0xffff, kind, flags, elevation, lowerElevation]) {
          revision ^= value;
          revision = Math.imul(revision, 16777619);
        }
      }
    }
    return Object.freeze({
      chunkX, chunkY, revision: revision >>> 0,
      tileCount: CHUNK_TILES * CHUNK_TILES, records
    });
  }

  function createTextureAtlas(registry) {
    if (!registry || typeof registry.get !== "function") {
      throw new TypeError("A Knowcraft TileRegistry instance is required");
    }
    const definitions = TILE_IDS.map(id => {
      const definition = registry.get(id);
      if (!definition) throw new Error("Missing tile texture definition: " + id);
      return definition;
    });

    const width = definitions.reduce((sum, definition) => sum + definition.width, 0);
    const height = Math.max(...definitions.map(definition => definition.height));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not create texture atlas canvas");
    context.imageSmoothingEnabled = false;

    const rects = new Float32Array(definitions.length * 4);
    let offsetX = 0;
    definitions.forEach((definition, index) => {
      const source = definition.getSourceRect();
      context.drawImage(definition.texture, source.x, source.y, source.width, source.height,
        offsetX, 0, definition.width, definition.height);
      const base = index * 4;
      // Half-texel inset prevents nearest sampling from bleeding into a neighbor.
      rects[base] = (offsetX + 0.5) / width;
      rects[base + 1] = 0.5 / height;
      rects[base + 2] = (offsetX + definition.width - 0.5) / width;
      rects[base + 3] = (definition.height - 0.5) / height;
      offsetX += definition.width;
    });

    const pixels = context.getImageData(0, 0, width, height).data;
    return Object.freeze({
      width,
      height,
      pixels: new Uint8Array(pixels.buffer.slice(0)),
      rects
    });
  }

  const api = Object.freeze({
    CHUNK_TILES,
    TILE_IDS,
    collectChunk,
    collectSceneChunk,
    createTextureAtlas,
    variationFlags
  });
  root.KnowcraftRustTileAdapter = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
