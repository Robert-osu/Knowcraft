# Tile World Core

Модульное ядро тайлового 2D-мира. Оно не зависит от DOM-разметки, конкретного Canvas, программатора или реализации мира.

## Состав

- **TextureLoader** — загружает изображения и повторно использует общий Promise для одинаковых URL.
- **TileDefinition** — описывает тайл: идентификатор, текстуру и прямоугольник исходного изображения.
- **TileRegistry** — хранит определения тайлов и не допускает случайных повторных регистраций.
- **TileMap** — хранит размещение тайлов по координатам и слоям. Поддерживает конечные и бесконечные по размеру карты.
- **RockSurfaceRenderer** — отрисовывает верхние поверхности скальных кластеров и их боковые грани, включая детерминированный контур и фактуру.
- **ShadowRenderer** — строит и композитит тени скальных кластеров, обслуживает spatial fallback и использует общий bitmap cache.
- **DrawableRenderer** — группирует и кэширует пространственные drawable-объекты, рисует препятствия и скальные фрагменты с учётом глубины и fallback.
- **TileScenePreparer** — сканирует область мира, группирует скальные клетки, строит группы теней и пространственные индексы drawable-объектов. Не рисует кадр и не управляет bitmap-композитингом.
- **TileRenderer** — управляет отрисовкой тайлов, кэшированием и композитингом подготовленной сцены в переданной области просмотра.
- **WorldViewportRenderer** — управляет Canvas-поверхностями игровых viewport, backing-store scale, лимитом пикселей, композитингом кадра и освобождением viewport-ресурсов.
- **WorldViewportLifecycle** — создаёт и закрывает увеличенный игровой viewport, управляет модальным overlay, восстановлением раскрытого вида, ResizeObserver и переносом Canvas между хостами. Геометрия и рендеринг остаются в WorldViewportRenderer.
- **WorldEffectsRenderer** — рисует фонарик, след движения и волны сканирования; хранит ограниченный кэш статической виньетки.
- **CharacterRegistry** — хранит клиентские render-records персонажей со стабильными ID, метаданными, позициями и visual-параметрами; серверные player actors регистрируются как read-only projections, локальное управление ими не подразумевается.
- **WorldSceneRenderer** — собирает игровой кадр в фиксированном порядке: земля и следы, задний слой препятствий, персонажи с сортировкой по глубине, передний слой препятствий, сканирование и эффекты добычи. Получает состояние и зависимости через frame-state, не владеет игровым состоянием.
- **WorldLoop** — управляет планированием кадров через requestAnimationFrame, ограничением delta time, остановкой в паузе и в неактивном мире. Не содержит игровую механику.
- **WorldNetworkClient** — подключает браузер к same-origin Network Gateway по WebSocket, принимает компактный каталог Region и начальное окно активных Region, обрабатывает потоковые загрузку/выгрузку Region и упорядоченные Domain Events, передаёт direction-only `player.move` commands.
- **PlayerController** — обрабатывает WASD и локальную механику старого режима; для серверного актора отключает локальное изменение позиции. Подтверждённое движение сглаживает presentation layer.
- **WorldInput** — регистрирует клавиатурные события игрового viewport и передаёт WASD как direction intents; не назначает identity и не меняет авторитетную позицию.
- **WorldPerformanceMonitor** — с низкой частотой собирает показатели игрового и render FPS, среднее время рендера и сбрасывает выборки в паузе/неактивном мире. Не создаёт отдельный requestAnimationFrame.
- **BuildingSystem** — хранит определения самостоятельных зданий, их размещение, коллизии и взаимодействия; поддерживает именованные комплексы с опорным зданием и относительными смещениями участников. Комплекс раскрывается в обычные экземпляры зданий, поэтому существующие рендеринг и механика остаются независимыми.
- **WorldHud** — рисует отдельный UI-слой: показатели LOOP/WORLD/DRAW/OBS, координаты игрока и индикатор режима добычи. Не управляет игровым циклом и не меняет размер Canvas.
- **GroundLayerRenderer** — обновляет и композитит буфер базовой земли из кэшированных областей.
- **GroundTerrainManager** — отвечает за генерацию ещё не открытых клеток в видимой области, получение чанков базовой земли для композитинга и инвалидацию чанкового/viewport-кэша после изменения грунта. Не рисует итоговый кадр и не управляет GroundLayerRenderer.
- **ObstacleLayerRenderer** — готовит back/front слои препятствий за один проход и сохраняет разделение по глубине.
- **GroundChunkCache** — хранит кэш чанков земли с ограничением по числу пикселей.
- **BitmapCache** — общий LRU-кэш bitmap-ресурсов с ограниченным pixel budget.
- **WorldMiningController** — управляет режимами добычи, переходами подготовки/отключения и интервалом ударов. Сам удар делегирует MiningAction, а изменение режима сообщает игровому циклу через callbacks.
- **WorldScanController** — управляет удержанием сканирования, прогрессом, импульсами, определением объекта перед игроком и временем показа результата.
- **MiningAction** и **MiningEffectsRenderer** — отдельно выполняют механику удара и рисуют эффекты добычи.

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

## Вариативность тайлов

- **TileVariationGenerator** — детерминированно выбирает преобразование тайла по координатам и seed мира.
- Для квадратных тайлов используются четыре поворота и горизонтальное отражение (восемь комбинаций).
- Для прямоугольных тайлов повороты на 90° отключены, чтобы не менять их геометрию.
- Одинаковые координаты и seed всегда дают одинаковое преобразование, поэтому рисунок не меняется при перерисовке или изменении размера окна.
- Генератор не меняет цвет отдельных клеток: это позволяет не создавать искусственные цветовые границы между соседями.
- Рендерер принимает необязательный `variationProvider`; без него сохраняется прежнее поведение.

На первом этапе используется текущий грунт `earth-gravel`. Повороты и отражения дают вариативность только при условии, что базовая текстура действительно бесшовная; визуальную проверку больших участков необходимо выполнить в браузере.

- Published World Snapshot: Gateway передаёт проверенные manifest и компактный каталог всех Region (ID + grid coordinates), но terrain/resource payloads — только для активного окна. Первичное окно имеет радиус 1 Region (до 3×3). После подтверждённого перехода игрока между Region Gateway сдвигает окно, отправляет новые снимки и выгружает дальние; event cursors ведутся только для активных Region. WorldBootstrap добавляет/удаляет terrain и ресурсы в TileMap. Локальная процедурная генерация не подменяет опубликованный мир.

## Серверные акторы в отображении

`new-world.js` читает `getRuntimeWorldSnapshot()` и регистрирует остальных `kind=player` из активных Region-проекций в `CharacterRegistry`. Локальный актор не дублируется; остальные игроки рисуются тем же спрайтом робота и участвуют в общем depth sorting. Синхронизация повторяется по `knowcraft:world-event` и `knowcraft:world-runtime-snapshot-ready`, поэтому состав персонажей следует за загрузкой/выгрузкой Region. Эти записи только для отображения. WASD отправляет серверу направление; Region проверяет маску terrain/resource/building collision и занятость клетки, сохраняет позицию с Domain Event, а браузер интерполирует только подтверждённые координаты. Пересечение Region поддерживает атомарный same-server transfer; cross-server owner routing остаётся отложенным. Наличие сохранённого актора не означает online-presence.


## Streaming limits

- The Region catalog is intentionally global and compact; it contains no terrain or resource payloads.
- The client retains terrain/resource cells only for the active Region window. A 3×3 window is a prefetch buffer, not a viewport-only slice.
- Static building definitions/placements use a compact global object catalog, so Headquarters remains available even when the player reconnects far away. Terrain/resources remain windowed. Runtime placement deltas and player-built structures require a follow-up change.
- PostgreSQL and the authoritative Region runtime continue to retain the complete world. Client unload is never a server-side world deletion.
- The implementation is source-reviewed only; browser boundary-crossing and two-client acceptance remain pending.


## Client startup module boundary (2027-01-02)

The authenticated browser entry point is `app/static/game-entry.js`. Its ordered eager script list is a dependency closure, not a list of every file in `tile-world/core`.

Current static source audit:

- 82 ordered scripts: 78 active `tile-world/core` modules plus four Runtime/Gateway modules (`runtime-contracts`, `activity-manager`, `client-world-runtime`, and `network-client`).
- Three trailing scripts are loaded after the authenticated Gateway snapshot: `new-world.js`, `evolution-choice.js`, and `evolution-stage-choice.js`.
- Assistant presentation/bootstrap modules are loaded by a separate assistant initialization path.
- `ClientWorldRuntime` and `WorldActivityManager` are active: Runtime owns published-World bootstrap initialization and the existing `WorldLoop` driver boundary. `RenderScheduler` remains excluded to avoid a second frame scheduler.
- `WorldNetworkClient` remains active and depends on `runtime/shared/runtime-contracts.js`.

The current world still depends on the existing `KnowcraftTileWorld` modules. The dependency paths include:

- `WorldBootstrap` → texture loader, tile registry/definition/map/navigation/variation → `TileRenderer` → lighting, bitmap cache, rock surface, shadow, drawable, and tile-scene preparation.
- `WorldSceneRenderer` → render-command queue and depth resolver.
- `WorldViewportLifecycle` → skills dialog, game events, achievements dialog, action buttons, and assistant widget.
- `WorldLoop` → runtime activity monitor and world profiler.
- `WorldAgentBridge` → agent runtime, game events, path codec, and agent player context → agent world map.
- `BotManager` → bot processor and bot brain; `BaseCoordinationCenter` → terminal endpoint and path codec.
- Headquarters dispatch/worker services depend on the pathfinder, behavior library, knowledge map, skills, mining controller, and territory scan.

The following nine scripts remain outside the eager list because they have no active caller or would create a competing scheduler (the source files remain in the repository): `achievement-client.js`, the six `terminal-map-*.js` modules, `terminal-management.js`, and `render-scheduler.js`.

This is a bounded loading cleanup and first lifecycle integration, not completion of the Runtime migration: `new-world.js` still assembles most active game subsystems through the legacy global `KnowcraftTileWorld` API. No tests, CI, or browser runtime checks were run; this boundary is based on static source reachability only.


## Client Runtime lifecycle ownership (2027-01-02)

The authenticated startup graph now loads `WorldActivityManager` and `ClientWorldRuntime` before the Gateway client. `new-world.js` creates one Runtime instance keyed by the transient authenticated client session identifier and registers the published-World bootstrap as its initialization lifecycle.

The existing demand-driven `WorldLoop` is injected as the Runtime's execution driver. Runtime activity transitions start or stop that driver; viewport inactivity suspends it, and activation resumes it. This deliberately reuses the existing loop instead of introducing a second requestAnimationFrame scheduler alongside it.

The Runtime initializes registered lifecycle stages in order, rolls back completed stages in reverse order if initialization fails, and destroys completed stages in reverse order when explicitly destroyed. The published-World bootstrap is registered as a lifecycle stage; its own subsystem construction still resides in `new-world.js`. Gateway connection disposal remains owned by the authenticated entry path. The legacy `KnowcraftTileWorld` modules remain implementation dependencies, not a parallel world authority.


## Runtime-owned client resource disposal (2027-01-02)

`ClientWorldRuntime.registerDisposer(id, dispose)` owns teardown callbacks for resources created during the legacy presentation composition. Disposers may be registered after Runtime initialization, execute once in reverse registration order, and may be asynchronous. Runtime destruction suspends the frame driver first, then disposes registered resources, destroys registered lifecycle stages, and finally destroys the driver and activity manager. Initialization rollback also executes registered disposers.

The active composition registers teardown for the base bot system and its dynamically created BotManagers, World Agent bridge, World Input global listeners, player-action coordinator subscription, modal-state subscription, viewport lifecycle observers/listeners and child dialogs/widgets, the zoom viewport render surface, performance sampling, active scan/mining work, and every direct `window.addEventListener` subscription in `new-world.js`. Those handlers are named and paired with Runtime disposers. Their disposer registrations are deliberately last, so reverse-order shutdown removes event entry points before tearing down the resources they call. Render ownership is also registered: the ground chunk cache cancels prefetch work and removes its visibility listener; each TileRenderer releases prepared-scene bitmap caches; and WorldRenderSurfaceManager releases per-viewport obstacle buffers, composed ground buffers, and owned UI canvases. It resets the primary canvas backing store but leaves the page-shell canvas element in the DOM. The published-world bootstrap now exposes an idempotent destroy operation and is destroyed by its Runtime lifecycle stage.


## Runtime-owned render resources (2027-01-02)

The Runtime now owns the render resources created by the authenticated world composition. `GroundChunkCache.destroy()` cancels pending idle/timeout prefetch, clears cached chunk canvases, and removes its `visibilitychange` subscription. `TileRenderer.destroy()` delegates to `BitmapCache.destroy()`, which releases all registered prepared-scene bitmap entries. `WorldRenderSurfaceManager.destroy()` unregisters every surface, releases obstacle and composed-ground backing stores, removes UI canvases it owns, restores any parent positioning it changed, and resets the primary canvas backing store without removing the page-shell DOM element. Individual zoom/secondary viewport destruction uses the same surface-manager cleanup path.

The Runtime registers these disposers before initialization. Shutdown suspends the existing WorldLoop first; resource disposal is idempotent and precedes lifecycle-stage destruction. The primary canvas element remains owned by the page shell, while its render backing store and all Runtime-created auxiliary surfaces are released. No tests, CI, or browser runtime checks were run.

## WorldBootstrap lifecycle ownership (2027-01-02)

`WorldBootstrap.create()` now returns `initialize()` and `destroy()`. The bootstrap retains ownership of the client TileMap, TileRenderer, building system, texture loader, entity registry, and its Region-loaded/unloaded event subscriptions. Destroy removes both subscriptions, releases the TileRenderer and building-system canvas caches, cancels pending texture/building image loads, clears the TileMap and TileRegistry, destroys the entity registry, and clears the published presentation references through the supplied setters. The page-shell canvas and outer viewport surface remain owned by WorldRenderSurfaceManager/Runtime, not by WorldBootstrap.

`ClientWorldRuntime` registers the bootstrap lifecycle with both initialize and destroy callbacks. Runtime initialization now records the active lifecycle before awaiting its initialize method, so a stage that fails partway through initialization is included in reverse-order rollback. This ensures resources created before an initialization error are released. `building-system.js` and `texture-loader.js` expose idempotent cancellation/teardown paths; pending building image requests share one owned promise per definition.

The bootstrap still does not own the Gateway connection or higher-level game composition in `new-world.js`; those remain separate lifecycle boundaries. No tests, CI, or browser runtime checks were run.

WorldBootstrap cancellation is connected to Runtime destruction: Runtime calls the active lifecycle's optional `cancel()` before waiting for its initialization promise. Bootstrap aborts its `AbortController`, and the Gateway snapshot wait plus pending player-sprite wait observe that signal. Texture and building image loaders also cancel their in-flight requests. Thus page/session teardown does not wait indefinitely for a snapshot or asset that has not arrived. The lifecycle's normal `destroy()` then runs after initialization settles; all cleanup methods are idempotent.