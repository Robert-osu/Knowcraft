// Static multi-tile buildings. Footprints use world tile coordinates;
// artwork is anchored at the bottom centre of the footprint.
export function createBuildingSystem({ tileSize, onReady }) {
  const definitions = Object.freeze({
    headquarters: Object.freeze({
      id: "headquarters", name: "Штаб",
      src: "/static/worlds/2d/headquarters/Isometric Sci-Fi Command Base.png",
      width: 6, height: 5, visualWidth: 8, visualHeight: 8,
      entrance: { x: 2, y: 5 }
    })
  });
  const instances = [{ definition: definitions.headquarters, x: -3, y: -6 }];
  const images = new Map();
  for (const { definition } of instances) {
    const image = new Image();
    image.onload = () => onReady?.();
    image.onerror = () => console.error('Building texture failed:', definition.src);
    image.src = definition.src;
    images.set(definition.id, image);
  }
  function contains(b, x, y) {
    return x >= b.x && y >= b.y &&
      x < b.x + b.definition.width && y < b.y + b.definition.height;
  }
  function at(x, y) { return instances.find(b => contains(b, x, y)) || null; }
  function draw(context, options) {
    const { worldX, worldY, width, height, splitY, front } = options;
    for (const b of instances) {
      const d = b.definition, image = images.get(d.id);
      if (!image?.complete || !image.naturalWidth) continue;
      const depth = (b.y + d.height) * tileSize;
      if ((depth > splitY) !== front) continue;
      const w = d.visualWidth * tileSize;
      const h = w * image.naturalHeight / image.naturalWidth;
      const x = (b.x + d.width / 2) * tileSize - w / 2 - worldX;
      const y = depth - h - worldY;
      if (x + w < 0 || y + h < 0 || x > width || y > height) continue;
      context.drawImage(image, x, y, w, h);
    }
  }
  return Object.freeze({ at, draw, list: () => instances.map(b => ({
    id: b.definition.id, x: b.x, y: b.y,
    width: b.definition.width, height: b.definition.height,
    entrance: { x: b.x + b.definition.entrance.x, y: b.y + b.definition.entrance.y }
  })) });
}
