# Tile World Core

Модульное ядро тайлового 2D-мира. Оно не зависит от DOM-разметки, конкретного Canvas, программатора или реализации мира.

## Состав

- **TextureLoader** — загружает изображения и повторно использует общий Promise для одинаковых URL.
- **TileDefinition** — описывает тайл: идентификатор, текстуру и прямоугольник исходного изображения.
- **TileRegistry** — хранит определения тайлов и не допускает случайных повторных регистраций.
- **TileMap** — хранит размещение тайлов по координатам и слоям. Поддерживает конечные и бесконечные по размеру карты.
- **TileRenderer** — рисует только клетки, попадающие в переданную область просмотра.

## Базовый пример

```js
const tiles = window.KnowcraftTileWorld;
const textureLoader = tiles.TextureLoader.createTextureLoader();
const image = await textureLoader.load("/static/worlds/2d/grass.png");

const grass = tiles.TileDefinition.create({
  id: "grass",
  texture: image,
  width: 32,
  height: 32
});

const registry = tiles.TileRegistry.createRegistry();
registry.register(grass);

const map = tiles.TileMap.create({ tileWidth: 32, tileHeight: 32 });
map.setTile(0, 0, "grass");

const renderer = tiles.TileRenderer.createRenderer();
renderer.render(context, map, registry, {
  width: canvas.clientWidth,
  height: canvas.clientHeight,
  defaultTileId: "grass"
});
```

`defaultTileId` позволяет задать базовый тайл для пустых клеток видимой области. Это удобно для первого фонового слоя. Текстурные файлы и подключение карты к существующему окну мира добавляются отдельным этапом.
