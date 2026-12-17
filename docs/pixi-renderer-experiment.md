# PixiJS renderer experiment

Branch: `experiment/pixijs-renderer`

## Run

Open the application normally with the query parameter `?pixi=1`, for example:

`http://localhost:8000/?pixi=1`

Remove the parameter to use the existing Canvas2D path. Hard-refresh after switching.

The experiment is opt-in and does not change the default renderer.

## What is being tested

- The existing world generation and tile data remain unchanged.
- The existing Canvas2D chunk cache still builds the ground texture.
- PixiJS 8 uploads that cached ground buffer as a texture and composites it on a WebGL canvas.
- The existing Canvas2D canvas continues to draw trails, scan/mining effects, the robot, and the back/front obstacle layers.
- If PixiJS fails to load or initialize, the ground falls back to the existing Canvas2D drawImage path.

## Important limitation

This is a first-stage compositor test, not a full scene migration. Rock grouping, shadow generation, and depth splitting are still performed by the existing tile renderer on Canvas2D. This experiment only determines whether moving the cached ground compositing to GPU helps or hurts on the target machine. It does not yet prove that PixiJS will accelerate the connected-rock and shadow workload.

## Compare

On the same world, viewport size, and movement route, compare:

- `FPS`
- `DRAW`
- `OBS` cache/preparation/shadow/draw timings

Test once without `?pixi=1`, then with it. Allow a few seconds after loading for PixiJS to initialize. Browser testing is still required; do not merge this experiment based only on syntax checks.
