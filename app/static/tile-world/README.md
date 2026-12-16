# Tile World Core

Модульное ядро тайлового 2D-мира. Оно не зависит от DOM-разметки, конкретного Canvas, программатора или реализации мира.

## Состав

- **TextureLoader** — загружает изображения и повторно использует общий Promise для одинаковых URL.
- **TileDefinition** — описывает тайл: идентификатор, текстуру и прямоугольник исходного изображения.
- **TileRegistry** — хранит определения тайлов и не допускает случайных повторных регистраций.
- **TileMap** — хранит размещение тайлов по координатам и слоям. Поддерживает конечные и бесконечные по размеру карты.
- **TileRenderer** — рисует только клетки, попадающие в переданную область просмотра.

## Первый набор: Underground Earth

Пробный набор находится в `app/static/worlds/2d/underground-earth-atlas.webp`.

- Атлас 256×256 пикселей.
- Четыре варианта грунта по 128×128 пикселей.
- Координаты источника: (0, 0), (128, 0), (0, 128), (128, 128).
- В карте каждый вариант отображается в клетке 32×32.
- Для текущего прототипа выбран только левый нижний вариант атласа (гравийная земля). Он используется как единый базовый грунт без случайного смешивания с другими тремя вариантами.

Набор сгенерирован специально для прототипа Knowcraft. Это стартовая графика для проверки масштаба и общего направления, а не окончательная система автосоединения грунтов. Рендерер по умолчанию использует сглаживание при масштабировании; для пиксельной графики его можно отключить через `createRenderer({ imageSmoothing: false })`.

## Базовый пример

```js
const tiles = window.KnowcraftTileWorld;
const textureLoader = tiles.TextureLoader.createTextureLoader();
const atlas = await textureLoader.load("/static/worlds/2d/underground-earth-atlas.webp");

const earth = tiles.TileDefinition.create({
  id: "earth-warm",
  texture: atlas,
  sourceX: 0,
  sourceY: 0,
  width: 128,
  height: 128
});

const registry = tiles.TileRegistry.createRegistry();
registry.register(earth);

const map = tiles.TileMap.create({ tileWidth: 32, tileHeight: 32 });
map.setTile(0, 0, "earth-warm");

const renderer = tiles.TileRenderer.createRenderer();
renderer.render(context, map, registry, {
  width: canvas.clientWidth,
  height: canvas.clientHeight,
  defaultTileId: "earth-warm"
});
```

`defaultTileId` задаёт базовый тайл для пустых клеток видимой области. Карта и рендерер остаются независимыми от конкретного мира и программатора.
