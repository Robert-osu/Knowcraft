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

The page checks WebGPU support, loads the generated WASM package, and asks Rust/wgpu to render a deterministic 32×32 terrain chunk. The main game remains on Canvas 2D.

## Current scope

- WebGPU adapter/device initialization
- Canvas surface configuration
- WGSL shader, camera uniform and a real GPU render pass
- Revision-aware CPU chunk cache and generated terrain mesh
- Shared JS/WASM chunk ABI: four bytes per tile (`local_x`, `local_y`, `tile_kind`, `flags`)
- Real world texture atlas for earth, stone cliff, and crystal cluster
- UV-based tile geometry with deterministic quarter-turn and flip variations
- GPU texture upload and nearest-neighbor sampling
- Persistent WASM renderer instance with chunk upsert/removal
- Viewport culling and bounded 256-chunk LRU GPU cache
- Camera uniform and WGSL transform
- Validation of malformed chunk records before mesh generation
- One-time vertex-buffer upload for the test chunk
- Explicit error reporting in the test page

Not implemented yet: continuously streaming visible/dirty TileMap chunks into the persistent renderer, entity/depth and shadow pipelines, full camera/DPR synchronization with the game, device-loss recovery, and replacing the production Canvas world with WebGPU while retaining Canvas fallback. These are subsequent migration steps and must be validated against the existing game scene before activation.
