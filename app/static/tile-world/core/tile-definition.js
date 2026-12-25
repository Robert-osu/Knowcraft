((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileDefinition = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  function positiveInteger(value, name) {
    if (!Number.isInteger(value) || value <= 0) throw new TypeError(name + " must be a positive integer");
    return value;
  }
  function create(options) {
    const config = options || {};
    const id = typeof config.id === "string" ? config.id.trim() : "";
    if (!id) throw new TypeError("Tile id is required");
    const texture = config.texture;
    if (!texture || typeof texture !== "object") throw new TypeError("Tile texture must be an image-like object");
    const width = positiveInteger(config.width, "Tile width");
    const height = positiveInteger(config.height, "Tile height");
    const repeat = config.repeat === undefined ? 1 : config.repeat;
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > 4) throw new TypeError("Tile repeat must be an integer from 1 to 4");
    const appearance = config.appearance && typeof config.appearance === "object"
      ? Object.freeze({ ...config.appearance }) : null;
    const rockSurfaceTextures = config.rockSurfaceTextures && typeof config.rockSurfaceTextures === "object"
      ? Object.freeze({
          top: Object.freeze(Array.isArray(config.rockSurfaceTextures.top)
            ? config.rockSurfaceTextures.top.filter(item => item && typeof item === "object") : []),
          side: Object.freeze(Array.isArray(config.rockSurfaceTextures.side)
            ? config.rockSurfaceTextures.side.filter(item => item && typeof item === "object") : [])
        })
      : null;
    const sourceX = config.sourceX === undefined ? 0 : config.sourceX;
    const sourceY = config.sourceY === undefined ? 0 : config.sourceY;
    if (!Number.isInteger(sourceX) || sourceX < 0 || !Number.isInteger(sourceY) || sourceY < 0) {
      throw new TypeError("Tile source coordinates must be non-negative integers");
    }
    const textureWidth = texture.naturalWidth || texture.videoWidth || texture.width || 0;
    const textureHeight = texture.naturalHeight || texture.videoHeight || texture.height || 0;
    if (textureWidth && sourceX + width > textureWidth) throw new RangeError("Tile source rectangle exceeds texture width");
    if (textureHeight && sourceY + height > textureHeight) throw new RangeError("Tile source rectangle exceeds texture height");
    return Object.freeze({
      id, texture, width, height, sourceX, sourceY, repeat, appearance, rockSurfaceTextures,
      getSourceRect() { return Object.freeze({ x: sourceX, y: sourceY, width, height }); }
    });
  }
  return Object.freeze({ create });
});
