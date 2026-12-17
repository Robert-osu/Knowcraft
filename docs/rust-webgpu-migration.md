# Rust + WebGPU renderer migration

Status: isolated WebGPU prototype implemented; production Canvas 2D renderer remains authoritative.

## Goals

- Introduce a Rust/WASM renderer using WebGPU without changing gameplay simulation.
- Preserve the current visual output: terrain variation, rock/crystal silhouettes, depth ordering, shadows, mining updates, camera behavior, and standalone/expanded viewports.
- Keep the existing Canvas 2D path as a runtime fallback until the new renderer passes visual and performance comparisons.
- Reduce CPU-side per-frame work and draw-call overhead; do not assume that WebGPU or Rust automatically improves the project's DRAW metric.

## Current rendering boundary

The current world is driven by `app/static/new-world.js`. It owns the player/world interaction, viewport lifecycle, camera/zoom, multiple render surfaces, compositing layers, and terrain chunk cache. The main world canvas and obstacle back/front/UI layers currently use Canvas 2D contexts.

`app/static/tile-world/core/tile-renderer.js` prepares and draws tile-world scene content, including depth-sorted drawables, rock clusters, shadow groups, and bounded bitmap caches. Its scene preparation/cache logic should be audited before choosing what is duplicated or replaced in Rust.

The first integration must not move gameplay state, collision rules, mining, persistence, or input handling into Rust.

## Target architecture

1. JavaScript remains the owner of gameplay state and the public viewport lifecycle.
2. A narrow adapter converts world changes into renderer commands/data.
3. Rust/WASM owns renderer-side scene preparation: chunk visibility, geometry generation, batching, and GPU resource bookkeeping.
4. WebGPU owns GPU rendering through persistent buffers, textures, and WGSL pipelines.
5. JavaScript owns UI overlays and fallback selection. Canvas 2D remains available when WebGPU is unavailable or initialization fails.

Avoid sending a complete world snapshot every frame. Prefer initial chunk uploads plus incremental create/update/remove messages and camera/viewport uniforms.

## Proposed module layout

```text
app/rust-renderer/
  Cargo.toml
  src/
    lib.rs
    renderer.rs
    scene.rs
    chunks.rs
    geometry.rs
    batching.rs
    shadows.rs
    gpu/
      mod.rs
      resources.rs
      pipelines.rs
    shaders/
      world.wgsl
  README.md
```

The module is not scaffolded yet. Dependency versions and the WASM build toolchain will be selected when the minimal WebGPU proof-of-concept is implemented, rather than adding unused dependencies during architecture preparation.

## JavaScript/WASM interface proposal

Expose a small, versioned API rather than sharing internal Rust structures:

- `createRenderer(canvas, options) -> Promise<RendererHandle>`
- `resize(width, height, pixelRatio)`
- `setCamera(camera)`
- `upsertChunk(chunkId, revision, packedTileData)`
- `removeChunk(chunkId)`
- `upsertEntities(revision, packedEntityData)`
- `removeEntities(entityIds)`
- `render(frameInfo)`
- `destroy()`

This is a conceptual contract, not implemented API. Payloads should use typed arrays / packed numeric records where practical. Avoid per-tile JS-to-WASM calls and avoid allocating fresh large arrays on every frame. The adapter should batch changes.

## Migration stages and acceptance gates

### 0. Architecture preparation (this branch's first task)
- Inspect current entry points and rendering responsibilities.
- Create an isolated experiment branch from `feature/gameplay`.
- Record the JS/Rust boundary and fallback requirements.
- Do not alter the current Canvas renderer.

Acceptance: branch exists; this document describes the integration boundary; no gameplay/rendering behavior changes.

### 1. Minimal WebGPU proof of concept
- Add a minimal Rust crate and WASM build.
- Request a WebGPU adapter/device and configure the supplied canvas.
- Render a simple test primitive using a WGSL pipeline.
- Report initialization failures cleanly and leave the Canvas 2D renderer untouched.
- Verify build output and browser feature detection.

Acceptance: a dedicated test page or opt-in flag displays the primitive through WebGPU; normal game still uses Canvas 2D.

### 2. Terrain prototype
- Define a compact terrain/chunk format.
- Upload static chunk geometry once and retain GPU buffers.
- Update only changed chunks.
- Handle viewport resize, camera movement, DPR limits, and chunk-edge seams.

Acceptance: terrain prototype visually matches the reference scene and does not re-upload unchanged chunks each frame.

### 3. Rocks and crystals
- Port cluster geometry and depth ordering.
- Add viewport/chunk culling and batch compatible drawables.
- Support mining/removal as incremental updates.

Acceptance: no missing/overlapping objects; ordering matches Canvas reference; mining updates without rebuilding the whole scene.

### 4. Shadows
- Port shadow geometry or texture generation based on measured suitability.
- Keep spatial chunking and partial invalidation.
- Preserve shadow alignment and compositing order.

Acceptance: shadow comparison passes at several camera positions and zoom levels.

### 5. Character and effects
- Port character sprite/quad composition and effects incrementally.
- Keep movement, collision, mining state, and animation timing in JavaScript initially.

Acceptance: gameplay behavior is unchanged and render output matches the reference.

### 6. Integration and optimization
- Reduce bridge traffic with batched incremental updates.
- Reuse GPU buffers and staging resources.
- Measure CPU time, GPU time, draw calls, memory, and project DRAW using identical scenes.
- Test context/device loss and fallback behavior.

Acceptance: measurable improvement in the bottleneck without visual or gameplay regression.

### 7. Default renderer decision
Only make WebGPU the default after parity, performance, and fallback gates pass. Keep Canvas 2D available until then.

## Performance and correctness rules

- DRAW remains the project's primary user-facing comparison metric; also collect CPU/GPU timings and draw-call counts to explain changes.
- Compare the same seed/coordinates, viewport dimensions, zoom, DPR, and visible entities.
- Do not claim a performance win from synthetic geometry tests alone.
- Do not reduce visual quality, remove shadows, or change terrain generation just to improve a benchmark.
- Keep resource budgets bounded and explicitly release GPU buffers/textures when chunks or renderer instances are destroyed.
- Support browsers without WebGPU through the existing Canvas 2D implementation.

## Initial inspection notes

- `new-world.js` currently owns multiple Canvas 2D render surfaces and per-viewport compositing buffers.
- It already uses an adaptive pixel ratio and bounded ground chunk cache; those limits should inform GPU texture/buffer budgets.
- `tile-renderer.js` already has bounded bitmap caches, depth-aware drawable ordering, and spatially chunked shadow handling. These behaviors are compatibility requirements, not implementation details to discard.
- The HTML currently loads the Canvas renderer scripts directly. The WebGPU adapter should be introduced as an opt-in path only after the minimal proof-of-concept exists.

## Implementation status (2026-12-17)

### Completed in the experiment branch

- Created the isolated `app/rust-renderer` Rust crate using `wasm-bindgen` and `wgpu 24`.
- Added a WebGPU canvas surface, adapter/device initialization, WGSL pipeline, render pass, and explicit error propagation.
- Added a standalone test page at `/static/rust-renderer-test.html`; the production game does not load or initialize this module.
- Added a revision-aware CPU chunk cache and a packed terrain mesh format.
- The test renderer now accepts packed 32×32 tile data and a real RGBA atlas, creates UV-mapped terrain geometry, uploads the atlas as a GPU texture, and samples it in a single textured terrain pass.
- Added a GitHub Actions WASM-target compile check.

### Still required before game integration

- Confirm the WASM compile check is green and build the wasm-pack package.
- Connect the real TileMap adapter to the live game chunk cache and stream changed/visible chunks into a persistent renderer instance.
- Add viewport resize/DPR handling and persistent GPU buffer updates.
- Port depth-sorted rock/crystal drawables and their mining invalidation.
- Port spatially chunked shadow geometry/textures and front/back compositing.
- Port character/effects, then add device-loss handling and a real Canvas fallback selection path.
- Compare the exact same in-game scenes and DRAW metric before considering WebGPU as the default.

The current test page is a technical proof of the GPU path, not a game renderer. No production rendering code has been changed and no performance improvement is claimed.

## Renderer implementation progress

- The WebGPU terrain pipeline now uses an explicit camera uniform instead of hard-coded clip-space conversion in the shader.
- Added a JavaScript adapter for the existing `KnowcraftTileWorld.TileMap`. It exports 32×32 ground chunks as compact four-byte tile records and computes a per-chunk fingerprint so unrelated map edits do not invalidate every chunk.
- The adapter recognizes `earth`, `stone-cliff`, and `crystal-cluster`. It emits compact `[local_x, local_y, tile_kind, flags]` byte records and packs the real definitions into an RGBA texture atlas with UV rectangles; Rust validates and decodes the ABI before generating textured chunk geometry.
- The WASM `start(canvas_id, tile_records)` API now accepts a `Uint8Array` from JavaScript. The standalone test page sends a 32×32 byte-packed chunk through this API.
- The game loads the lightweight JS TileMap adapter before `new-world.js`; it does not yet initialize the Rust renderer or change `/game` rendering.
- `/game` now exposes a read-only bridge to the live TileMap: it lazily builds/caches the real texture atlas and exports ground chunks using the same deterministic `tileIdFor` generator as the Canvas renderer. This does not start WebGPU or alter the existing render loop.
- Added an opt-in diagnostic preview to the ordinary game route: open `/game?rust-preview=1` to render a moving 3×3 window of live 32×32 ground chunks in a separate WebGPU canvas. It follows the player, uploads only chunks whose revisions changed, and drops chunks outside the window. It leaves the production Canvas 2D world, controls, and UI untouched; normal `/game` has no preview panel or extra render loop.
- CI run 10 confirmed the initial WASM target build after fixing the `wgpu 24` `request_device` call. Run 16 confirmed the camera uniform pipeline; run 25 confirmed the texture upload and atlas sampling compile for WASM. Node adapter tests passed in runs 29, 32, and 42. The browser-only surface code is gated to WASM; native Rust unit tests passed in run 42. The persistent renderer's WASM compile also passed in runs 38 and 42. A new build covering the packed tile-data ABI is queued.

### Integration constraint

The production game obtains a 2D context from its existing canvas during startup. A canvas cannot later be switched from a 2D context to WebGPU. Therefore integration into `/game` must introduce a separate WebGPU canvas/surface and deliberately coordinate compositing with the existing UI and world layers; simply changing the context request would break the game. Do not enable the new renderer as the default until the Rust renderer can consume real tile data and reproduce the current terrain, obstacle depth ordering, shadows, and character layers.

### Texture atlas milestone

- The source textures are taken from the existing world entity registry: earth atlas, stone cliff texture, and crystal cluster SVG.
- The JS adapter now packs those three definitions into one RGBA atlas and exports normalized UV rectangles.
- Each 32×32 chunk record includes the deterministic variation flags generated from world coordinates (quarter-turn and horizontal flip).
- Rust validates atlas dimensions and pixel-buffer length, uploads the RGBA atlas to a WebGPU texture, and samples it in the world shader using nearest-neighbor filtering.
- Added a long-lived `WebGpuRenderer` WASM class: WebGPU device, surface, pipeline, camera uniform, texture atlas, and per-chunk vertex buffers survive across calls. `upsertChunk` skips unchanged revisions, `removeChunk` releases chunks, and rendering culls chunks outside the viewport. GPU chunk storage is capped at 256 entries with least-recently-used eviction.
- Chunk geometry now carries UVs instead of placeholder material colors. The standalone test page builds a test map from the real world entity definitions and passes its atlas and chunk to WASM.

This milestone establishes the real-texture data path. The persistent renderer now has a bounded GPU chunk cache, but the live game bridge is not yet wired to its update/render calls. Rock depth ordering, shadows, character/UI compositing, and device-loss recovery remain future work.
