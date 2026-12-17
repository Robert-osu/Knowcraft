const test = require("node:test");
const assert = require("node:assert/strict");
const adapter = require("../../static/rust-renderer/tile-adapter.js");

function createMap(overrides = new Map()) {
  return {
    tileWidth: 32,
    tileHeight: 32,
    getTile(x, y, layer) {
      if (layer !== "ground") return null;
      return overrides.get(x + ":" + y) || null;
    }
  };
}

test("collectChunk emits all 1024 cells and fills absent cells with earth", () => {
  const map = createMap(new Map([
    ["2:3", { x: 2, y: 3, tileId: "stone-cliff" }],
    ["4:5", { x: 4, y: 5, tileId: "crystal-cluster" }]
  ]));
  const chunk = adapter.collectChunk(map, 0, 0);
  assert.equal(chunk.tileCount, 1024);
  assert.equal(chunk.tiles.length, 4096);
  assert.deepEqual(Array.from(chunk.tiles.slice((3 * 32 + 2) * 4, (3 * 32 + 2) * 4 + 4)).slice(0, 3),
    [2, 3, 1]);
  assert.deepEqual(Array.from(chunk.tiles.slice((5 * 32 + 4) * 4, (5 * 32 + 4) * 4 + 4)).slice(0, 3),
    [4, 5, 2]);
  assert.equal(chunk.tiles[0], 0);
  assert.equal(chunk.tiles[2], 0);
});

test("chunk revisions are stable and change when tile content changes", () => {
  const first = adapter.collectChunk(createMap(), -1, 2);
  const same = adapter.collectChunk(createMap(), -1, 2);
  const changed = adapter.collectChunk(createMap(new Map([
    ["-32:64", { x: -32, y: 64, tileId: "stone-cliff" }]
  ])), -1, 2);
  assert.equal(first.revision, same.revision);
  assert.notEqual(first.revision, changed.revision);
});

test("variation flags are deterministic and encode only four rotations plus flip", () => {
  const a = adapter.variationFlags(17, -9, 32, 32, 20261216);
  const b = adapter.variationFlags(17, -9, 32, 32, 20261216);
  assert.equal(a, b);
  assert.ok(a >= 0 && a <= 7);
  assert.equal(adapter.variationFlags(17, -9, 32, 16, 20261216) & 3, 0);
});

test("texture atlas packs real definitions in stable earth, rock, crystal order", () => {
  const previousDocument = global.document;
  global.document = {
    createElement() {
      const canvas = { width: 0, height: 0 };
      canvas.getContext = () => ({
        imageSmoothingEnabled: true,
        drawImage() {},
        getImageData(_x, _y, width, height) {
          return { data: new Uint8ClampedArray(width * height * 4) };
        }
      });
      return canvas;
    }
  };
  try {
    const makeDefinition = (id, width, height) => ({
      id, width, height, texture: {},
      getSourceRect: () => ({ x: 0, y: 0, width, height })
    });
    const definitions = new Map([
      ["earth", makeDefinition("earth", 128, 128)],
      ["stone-cliff", makeDefinition("stone-cliff", 128, 128)],
      ["crystal-cluster", makeDefinition("crystal-cluster", 128, 128)]
    ]);
    const atlas = adapter.createTextureAtlas({ get: id => definitions.get(id) });
    assert.equal(atlas.width, 384);
    assert.equal(atlas.height, 128);
    assert.equal(atlas.pixels.length, 384 * 128 * 4);
    assert.equal(atlas.rects.length, 12);
    assert.ok(atlas.rects[0] > 0);
    assert.ok(atlas.rects[6] > atlas.rects[2]);
  } finally {
    global.document = previousDocument;
  }
});

test("collectChunk uses the game's procedural fallback for unloaded cells", () => {
  const map = createMap();
  const chunk = adapter.collectChunk(map, 0, 0, {
    defaultTileIdAt(x, y) {
      return x === 0 && y === 0 ? "stone-cliff" : "earth";
    }
  });
  assert.equal(chunk.tiles[2], 1);
  assert.equal(chunk.tiles[6], 0);
});


test("collectSceneChunk encodes cliff elevation and lower-neighbor height", () => {
  const map = createMap(new Map([
    ["2:3", { x: 2, y: 3, tileId: "stone-cliff" }],
    ["2:4", { x: 2, y: 4, tileId: "earth" }],
    ["4:5", { x: 4, y: 5, tileId: "crystal-cluster" }]
  ]));
  const chunk = adapter.collectSceneChunk(map, 0, 0);
  assert.equal(chunk.records.length, 1024 * 6);
  const cliffOffset = (3 * 32 + 2) * 6;
  assert.deepEqual(Array.from(chunk.records.slice(cliffOffset, cliffOffset + 6)),
    [2, 3, 1, chunk.records[cliffOffset + 3], 23, 0]);
  const crystalOffset = (5 * 32 + 4) * 6;
  assert.equal(chunk.records[crystalOffset + 2], 2);
  assert.equal(chunk.records[crystalOffset + 4], 0);
  assert.equal(chunk.revision, adapter.collectSceneChunk(map, 0, 0).revision);
});
