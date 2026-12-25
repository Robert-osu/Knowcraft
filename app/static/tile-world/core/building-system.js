// Building placement and per-tile collision masks.
// Coordinates and dimensions are expressed in world tiles.
// collisionGrid[y][x] === true means that tile is blocked.
export function createBuildingSystem({ tileSize, onReady, definitions: suppliedDefinitions, placements: suppliedPlacements } = {}) {
  const defaultDefinitions = {
    headquarters: {
      id: "headquarters",
      name: "Штаб",
      src: "/static/worlds/2d/headquarters/Isometric Sci-Fi Command Base.png",
      width: 6,
      height: 5,
      visualWidth: 8,
      entrance: { x: 2, y: 5 },
      // Rows correspond to Y, columns to X. false cells remain walkable.
      collisionGrid: [
        [false, true,  true,  true,  true,  false],
        [true,  true,  true,  true,  true,  true ],
        [true,  true,  true,  true,  true,  true ],
        [true,  true,  true,  true,  true,  true ],
        [false, true,  true,  true,  true,  false]
      ]
    }
  };

  const definitions = Object.freeze({ ...defaultDefinitions, ...(suppliedDefinitions || {}) });
  const instances = (suppliedPlacements || [{ id: "headquarters", x: -3, y: -6 }]).map(placement => {
    const definition = definitions[placement.id];
    if (!definition) throw new Error("Unknown building definition: " + placement.id);
    const width = Number(definition.width), height = Number(definition.height);
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
      throw new TypeError("Building width and height must be positive tile counts: " + placement.id);
    }
    const grid = definition.collisionGrid;
    if (!Array.isArray(grid) || grid.length !== height ||
      grid.some(row => !Array.isArray(row) || row.length !== width ||
        row.some(cell => typeof cell !== "boolean"))) {
      throw new TypeError("Building collisionGrid must be a " + width + "x" + height + " boolean grid: " + placement.id);
    }
    if (!Number.isInteger(placement.x) || !Number.isInteger(placement.y)) {
      throw new TypeError("Building placement coordinates must be integer tile coordinates");
    }
    return Object.freeze({ definition, x: placement.x, y: placement.y });
  });

  const images = new Map();
  for (const { definition } of instances) {
    if (images.has(definition.id)) continue;
    const image = new Image();
    image.onload = () => onReady?.();
    image.onerror = () => console.error("Building texture failed:", definition.src);
    image.src = definition.src;
    images.set(definition.id, image);
  }

  function at(x, y) {
    return instances.find(b => x >= b.x && y >= b.y &&
      x < b.x + b.definition.width && y < b.y + b.definition.height) || null;
  }

  function isBlocked(x, y) {
    const building = at(x, y);
    if (!building) return false;
    return building.definition.collisionGrid[y - building.y][x - building.x];
  }

  function draw(context, options) {
    const { worldX, worldY, width, height, splitY, front } = options;
    for (const b of instances) {
      const d = b.definition, image = images.get(d.id);
      if (!image?.complete || !image.naturalWidth) continue;
      const depth = (b.y + d.height) * tileSize;
      if ((depth > splitY) !== front) continue;
      const w = (Number(d.visualWidth) || d.width) * tileSize;
      const h = w * image.naturalHeight / image.naturalWidth;
      const x = (b.x + d.width / 2) * tileSize - w / 2 - worldX;
      const y = depth - h - worldY;
      if (x + w < 0 || y + h < 0 || x > width || y > height) continue;
      context.drawImage(image, x, y, w, h);
    }
  }

  return Object.freeze({
    at,
    isBlocked,
    draw,
    list: () => instances.map(b => ({
      id: b.definition.id,
      x: b.x,
      y: b.y,
      width: b.definition.width,
      height: b.definition.height,
      collisionGrid: b.definition.collisionGrid.map(row => row.slice()),
      entrance: { x: b.x + b.definition.entrance.x, y: b.y + b.definition.entrance.y }
    }))
  });
}
