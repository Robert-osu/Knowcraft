/**
 * World Entities
 *
 * Describes semantic entities that occupy world tiles.
 * This module deliberately contains no movement, rendering, or input logic.
 */

const definitions = [
  {
    id: "stone-cliff",
    name: "Скала",
    description: "Выступ твёрдой каменной породы. Его можно исследовать и добывать.",
    category: "rock",
    texture: {
      src: "/static/worlds/2d/textures/stone_cliff_rock_psx.png",
      width: 128,
      height: 128
    },
    properties: {
      walkable: true,
      mineable: true,
      buildable: false
    }
  },
  {
    id: "earth-gravel",
    name: "Земля",
    description: "Плотный слой сухой земли с мелкими камнями.",
    category: "terrain",
    texture: { src: "/static/worlds/2d/underground-earth-atlas.webp", sourceX: 0, sourceY: 128, width: 128, height: 128 },
    properties: {
      walkable: true,
      mineable: true,
      buildable: true
    }
  },
  {
    id: "earth-warm",
    name: "Земля",
    description: "Плотная земля с тёплым оттенком.",
    category: "terrain",
    texture: { src: "/static/worlds/2d/underground-earth-atlas.webp", sourceX: 0, sourceY: 0, width: 128, height: 128 },
    properties: { walkable: true, mineable: true, buildable: true }
  },
  {
    id: "earth-dark",
    name: "Тёмная земля",
    description: "Тёмный и плотный слой грунта.",
    category: "terrain",
    texture: { src: "/static/worlds/2d/underground-earth-atlas.webp", sourceX: 128, sourceY: 0, width: 128, height: 128 },
    properties: { walkable: true, mineable: true, buildable: true }
  },
  {
    id: "earth-rocky",
    name: "Каменистая земля",
    description: "Земля с большим количеством камней.",
    category: "terrain",
    texture: { src: "/static/worlds/2d/underground-earth-atlas.webp", sourceX: 128, sourceY: 128, width: 128, height: 128 },
    properties: { walkable: true, mineable: true, buildable: true }
  }
];

export function createWorldEntityRegistry() {
  const entities = new Map();

  for (const definition of definitions) {
    entities.set(definition.id, Object.freeze({
      ...definition,
      properties: Object.freeze({ ...definition.properties }),
      texture: definition.texture ? Object.freeze({ ...definition.texture }) : null
    }));
  }

  return Object.freeze({
    get(id) {
      return entities.get(id) || null;
    },
    has(id) {
      return entities.has(id);
    },
    list() {
      return [...entities.values()];
    }
  });
}
