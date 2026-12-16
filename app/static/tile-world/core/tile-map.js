((root, factory) => {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.TileMap = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  function create(options) {
    const config = options || {};
    const width = config.width === undefined ? null : config.width;
    const height = config.height === undefined ? null : config.height;
    const tileWidth = config.tileWidth === undefined ? 32 : config.tileWidth;
    const tileHeight = config.tileHeight === undefined ? 32 : config.tileHeight;
    if (width !== null && (!Number.isInteger(width) || width <= 0)) throw new TypeError("Map width must be a positive integer or null");
    if (height !== null && (!Number.isInteger(height) || height <= 0)) throw new TypeError("Map height must be a positive integer or null");
    if (!Number.isInteger(tileWidth) || tileWidth <= 0) throw new TypeError("Tile width must be a positive integer");
    if (!Number.isInteger(tileHeight) || tileHeight <= 0) throw new TypeError("Tile height must be a positive integer");
    const layers = new Map();
    function validatePosition(x, y) {
      if (!Number.isInteger(x) || !Number.isInteger(y)) throw new TypeError("Tile coordinates must be integers");
      if ((width !== null && (x < 0 || x >= width)) || (height !== null && (y < 0 || y >= height))) {
        throw new RangeError("Tile coordinates are outside map bounds");
      }
    }
    function getLayer(name, createIfMissing) {
      const key = name || "ground";
      if (!layers.has(key) && createIfMissing) layers.set(key, new Map());
      return layers.get(key) || null;
    }
    function cellKey(x, y) { return x + "," + y; }
    function setTile(x, y, tileId, layerName) {
      validatePosition(x, y);
      const layer = getLayer(layerName, true);
      const key = cellKey(x, y);
      if (tileId === null || tileId === undefined || tileId === "") { layer.delete(key); return null; }
      if (typeof tileId !== "string" || !tileId.trim()) throw new TypeError("Tile id must be a non-empty string");
      const cell = Object.freeze({ x, y, tileId });
      layer.set(key, cell);
      return cell;
    }
    function getTile(x, y, layerName) {
      validatePosition(x, y);
      const layer = getLayer(layerName, false);
      return layer ? layer.get(cellKey(x, y)) || null : null;
    }
    function removeTile(x, y, layerName) {
      validatePosition(x, y);
      const layer = getLayer(layerName, false);
      return layer ? layer.delete(cellKey(x, y)) : false;
    }
    function clear(layerName) {
      if (layerName === undefined) { layers.clear(); return; }
      const layer = getLayer(layerName, false);
      if (layer) layer.clear();
    }
    function getLayers() { return Array.from(layers.keys()); }
    function forEachCell(callback, layerName) {
      if (typeof callback !== "function") throw new TypeError("Cell callback must be a function");
      const selected = layerName === undefined ? Array.from(layers.entries()) : [[layerName, getLayer(layerName, false)]];
      selected.forEach(([name, layer]) => { if (layer) layer.forEach(cell => callback(cell, name)); });
    }
    return Object.freeze({ width, height, tileWidth, tileHeight, setTile, getTile, removeTile, clear, getLayers, forEachCell });
  }
  return Object.freeze({ create });
});
