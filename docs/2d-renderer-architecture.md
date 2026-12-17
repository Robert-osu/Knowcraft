# 2D Game Renderer Architecture

This document describes the current 2D game runtime and the boundaries introduced during the modularization work. It is intentionally an implementation map, not a claim that the renderer has already been fully decomposed.

## Runtime entry points

- `app/static/index.html` loads the shared application and embedded island/game runtime.
- `app/static/game.html` loads the standalone full-screen game.
- `app/static/game-entry.js` loads standalone game dependencies in sequence, then starts `new-world.js`.
- Both entry points must load the same tile-world core modules before `new-world.js` or `tile-renderer.js`.

## Current module boundaries

### World data and rules

- `tile-definition.js`: immutable tile definitions.
- `tile-registry.js`: tile-definition lookup.
- `tile-map.js`: layered tile storage and map revision.
- `tile-navigation.js`: walkability rules over map layers.
- `tile-variation-generator.js`: deterministic texture orientation/flip variation.
- `tile-distribution.js`: deterministic world content distribution (earth, cliffs, crystals) from integer world coordinates.
- `world-durability.js`: mining hit points, stable per-tile maximum durability, and chunk-indexed lookup for visible durability bars.
- `ground-chunk-cache.js`: terrain chunk canvases, pixel-budgeted LRU retention, and tile-to-chunk invalidation. It receives canvas creation and terrain rendering callbacks; it does not own world state.
- `ground-layer-renderer.js`: per-viewport ground-buffer rebuild/extension, overlap preservation, exposed-region redraw, and terrain-buffer compositing. It receives the chunk drawing callback and explicit per-surface state; it does not own camera, player, or world data.
- `obstacle-layer-renderer.js`: clears and prepares the back/front obstacle canvases in one tile-renderer pass, applies the crystal filter and player depth split, and composites each side at the caller-selected point around player drawing.

The data/rule modules in this section do not draw to a canvas. The cache and layer-renderer modules are rendering infrastructure and receive their viewport/canvas state explicitly.

### Rendering

- `bitmap-cache.js`: renderer-wide pixel budget, LRU eviction, and disposal of cached offscreen canvases.
- `tile-renderer.js`: scene preparation, tile/prop drawing, rock clusters, shadows, drawable bitmap variants, and culling. Depth partition policy is coordinated by `obstacle-layer-renderer.js` through the renderer depth-split interface.

The bitmap cache is deliberately separate from rendering algorithms. It owns cache lifecycle and memory accounting; the renderer decides what should be cached.

### World coordinator (still being decomposed)

- `new-world.js` currently coordinates viewport surfaces, camera/zoom, ground chunk caching, render ordering, obstacle compositing, movement, mining actions and effect lifetimes, UI, resize observers, and host integration. Mining visuals are delegated to `mining-effects-renderer.js`; strike resolution and durability mutation are delegated to `mining-action.js`. Mining mode transitions and strike scheduling remain in `new-world.js` for the next extraction step.
- It calls `tile-renderer.js` for the static ground layer and the dynamic obstacle layer.
- The standalone `/game` route and the embedded island share this world coordinator, but each viewport owns its own compositing surfaces.

## Important rendering paths

1. Ground chunks are rasterized into reusable chunk canvases. The ground pass excludes cliff and crystal definitions and skips elevated content.
2. Obstacles are rendered separately into back/front canvases. The player depth split determines which side of the player a drawable belongs on.
3. The ground chunk cache in `ground-chunk-cache.js`, ground viewport buffer in `ground-layer-renderer.js`, and bitmap cache in `tile-renderer.js` serve different purposes. Do not merge or remove either without measuring cache hit rates and memory use.
4. Mining edits invalidate the affected ground chunk through `ground-chunk-cache.js` and increment the obstacle scene revision. Unrelated chunks and prepared scenes should remain reusable.

## Invariants for future refactoring

- Preserve deterministic tile distribution and texture variation.
- Keep world-data modules independent of DOM/canvas APIs.
- Keep rendering modules independent of movement and mining input handling.
- Keep the bitmap cache's global pixel budget and canvas disposal behavior.
- Preserve back/front depth compositing and the current ground/obstacle pass order.
- A structural extraction must not silently change draw order, filtering, chunk dimensions, cache keys, or pixel budgets.
- Performance comparisons must use the same world coordinates, viewport dimensions, zoom, and movement state.

## Next decomposition boundaries

The next safe candidates are orchestration boundaries in `new-world.js`:

1. Viewport/render-surface lifecycle.
2. Mining interaction/effects.
3. Obstacle-layer rendering and depth compositing.
4. Mining interaction/effects.
5. Movement and input lifecycle.
6. UI/metrics drawing.

Each extraction should use an explicit factory/API and receive dependencies as arguments. Avoid introducing more global mutable state or duplicating caches.

## Verification status

The extracted pure/state modules and both cache managers have been checked with syntax validation and focused behavior checks. Ground chunk cache hit behavior, pixel-budget eviction, tile invalidation, and clearing were exercised in isolation. Ground-layer buffer creation, cache reuse, viewport compositing, and exposed-region callback behavior were also exercised with a fake canvas context. Tile distribution was compared with the previous inline implementation over 251,001 integer coordinates with no mismatches. Durability indexing and bitmap-cache eviction/disposal were exercised in isolation.

A browser runtime/visual regression test has not yet been performed. This work is structural; it does not claim to have fixed the reported performance regression or established new DRAW timings.
