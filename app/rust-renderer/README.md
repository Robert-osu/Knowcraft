# Knowcraft Rust + WebGPU renderer

This crate is an isolated proof of concept. It does not replace or initialize the production Canvas 2D renderer.

## Prerequisites

- Rust stable and the `wasm32-unknown-unknown` target
- `wasm-pack`
- A browser with WebGPU enabled

## Build

From the repository root:

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
cd app/rust-renderer
wasm-pack build --target web --release --out-dir ../static/rust-renderer/pkg
```

The generated package is intentionally not committed. Build it locally before opening the test page.

## Test

Run the application as usual and open:

`/static/rust-renderer-test.html`

The page checks WebGPU support, loads the actual world entity textures, builds an RGBA atlas and a deterministic 32×32 chunk, then creates a persistent `WebGpuRenderer` instance. The normal game remains on Canvas 2D. For an opt-in integration preview using the live game's TileMap, open `/game?rust-preview=1`; it streams a moving 3×3 window of live scene chunks into a small diagnostic canvas, including elevated rock surfaces, front faces, layered shadows, and crystal props. It updates only changed chunk revisions and does not replace the main scene or add a background render loop.

## Current scope

- WebGPU adapter/device initialization
- Canvas surface configuration
- WGSL shader, camera uniform and a real GPU render pass
- Revision-aware CPU chunk cache and generated terrain mesh
- Shared JS/WASM ground ABI: four bytes per tile (`local_x`, `local_y`, `tile_kind`, `flags`)
- Scene ABI: six bytes per tile, including elevation and the lower-neighbor elevation
- Real world texture atlas for earth, stone cliff, and crystal cluster
- UV-based tile geometry with deterministic quarter-turn and flip variations
- GPU texture upload and nearest-neighbor sampling
- Persistent WASM renderer instance with chunk upsert/removal
- Viewport culling and bounded 256-chunk LRU GPU cache
- Camera uniform and WGSL transform
- Validation of malformed chunk records before mesh generation
- Revision-aware GPU vertex-buffer upload and replacement for each chunk
- Separate persistent GPU buffers for ground, shadow, and drawable layers
- Elevated rock top geometry with native-scale atlas UVs and front-face geometry
- Crystal prop quads matching the current 56×60 world appearance
- Five-layer diagonal rock shadows with alpha blending
- Global ground → shadow → drawable submission, stable chunk ordering, and 64px overhang-aware culling
- Explicit error reporting in the test page

Still incomplete: exact visual parity for rock contour silhouettes, side-face gradients and crack details; grouping shadows exactly like the Canvas renderer; full camera/DPR synchronization; character and effects; device-loss recovery; and replacing the production Canvas world with WebGPU while retaining Canvas fallback. The current scene mesh is an experimental approximation and must be visually checked against the Canvas renderer before production activation.
