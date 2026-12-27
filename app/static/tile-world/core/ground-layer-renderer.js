(() => {
  "use strict";

  function create(options = {}) {
    const createCanvas = options.createCanvas;
    const releaseCanvas = options.releaseCanvas;
    const drawChunkRegion = options.drawChunkRegion;
    const groundColor = options.groundColor || "#5b3b28";
    const pixelBudget = Math.max(1, Number(options.pixelBudget) || 8000000);
    if (typeof createCanvas !== "function" || typeof releaseCanvas !== "function" ||
        typeof drawChunkRegion !== "function") return null;

    function rebuild(state, config) {
      const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
      const profiler = window.KnowcraftWorldProfiler;
      const rebuildStartedAt = clock();
      const { width, height, ratio, playerX, playerY, tileSize } = config;
      const bufferWidth = Math.max(1, Math.ceil(width * 3));
      const bufferHeight = Math.max(1, Math.ceil(height * 3));
      const worldLeft = Math.floor((playerX - bufferWidth / 2) / tileSize) * tileSize;
      const worldTop = Math.floor((playerY - bufferHeight / 2) / tileSize) * tileSize;
      const scale = Math.min(ratio, Math.sqrt(pixelBudget / (bufferWidth * bufferHeight)));
      const pixelWidth = Math.ceil(bufferWidth * scale);
      const pixelHeight = Math.ceil(bufferHeight * scale);
      const setupStartedAt = clock();
      const buffer = createCanvas();
      buffer.width = pixelWidth;
      buffer.height = pixelHeight;
      const bufferContext = buffer.getContext("2d", { alpha: false });
      if (!bufferContext) return false;
      bufferContext.setTransform(scale, 0, 0, scale, 0, 0);
      profiler?.record("render.ground-buffer-setup", clock() - setupStartedAt, {
        pixelWidth, pixelHeight, scale
      });

      const previousBuffer = state.buffer;
      const previousBounds = state.bounds;
      const canExtend = previousBuffer && previousBounds &&
        Math.abs(state.scale - scale) < 0.001 &&
        previousBuffer.width === pixelWidth && previousBuffer.height === pixelHeight;
      const bounds = { left: worldLeft, top: worldTop, width: bufferWidth, height: bufferHeight };
      const overlapLeft = canExtend ? Math.max(worldLeft, previousBounds.left) : worldLeft;
      const overlapTop = canExtend ? Math.max(worldTop, previousBounds.top) : worldTop;
      const overlapRight = canExtend
        ? Math.min(worldLeft + bufferWidth, previousBounds.left + previousBounds.width) : worldLeft;
      const overlapBottom = canExtend
        ? Math.min(worldTop + bufferHeight, previousBounds.top + previousBounds.height) : worldTop;
      const hasOverlap = canExtend && overlapRight > overlapLeft && overlapBottom > overlapTop;

      if (hasOverlap) {
        const copyStartedAt = clock();
        const offsetX = Math.round((previousBounds.left - worldLeft) * scale);
        const offsetY = Math.round((previousBounds.top - worldTop) * scale);
        bufferContext.drawImage(previousBuffer, offsetX, offsetY);
        profiler?.record("render.ground-overlap-copy", clock() - copyStartedAt, {
          overlapWidth: overlapRight - overlapLeft, overlapHeight: overlapBottom - overlapTop
        });
      }

      const exposed = hasOverlap ? [
        ...(overlapTop > worldTop ? [{ x: worldLeft, y: worldTop, width: bufferWidth, height: overlapTop - worldTop }] : []),
        ...(overlapBottom < worldTop + bufferHeight ? [{ x: worldLeft, y: overlapBottom, width: bufferWidth, height: worldTop + bufferHeight - overlapBottom }] : []),
        ...(overlapLeft > worldLeft ? [{ x: worldLeft, y: overlapTop, width: overlapLeft - worldLeft, height: overlapBottom - overlapTop }] : []),
        ...(overlapRight < worldLeft + bufferWidth ? [{ x: overlapRight, y: overlapTop, width: worldLeft + bufferWidth - overlapRight, height: overlapBottom - overlapTop }] : [])
      ] : [{ x: worldLeft, y: worldTop, width: bufferWidth, height: bufferHeight }];

      const exposedStartedAt = clock();
      let exposedArea = 0;
      const baseFillStartedAt = clock();
      bufferContext.fillStyle = groundColor;
      for (const region of exposed) {
        exposedArea += region.width * region.height;
        bufferContext.fillRect(
          region.x - worldLeft, region.y - worldTop, region.width, region.height
        );
      }
      profiler?.record("render.ground-exposed-base-fill", clock() - baseFillStartedAt, {
        regions: exposed.length, exposedArea
      });
      for (const region of exposed) {
        bufferContext.save();
        bufferContext.beginPath();
        bufferContext.rect(region.x - worldLeft, region.y - worldTop, region.width, region.height);
        bufferContext.clip();
        drawChunkRegion(bufferContext, region, worldLeft, worldTop, scale);
        bufferContext.restore();
      }
      profiler?.record("render.ground-exposed-regions", clock() - exposedStartedAt, {
        regions: exposed.length, exposedArea, fullArea: bufferWidth * bufferHeight
      });
      if (previousBuffer && previousBuffer !== buffer) releaseCanvas(previousBuffer);
      state.buffer = buffer;
      state.bounds = bounds;
      state.scale = scale;
      profiler?.record("render.ground-layer-rebuild", clock() - rebuildStartedAt, {
        pixelWidth, pixelHeight, hasOverlap, exposedRegions: exposed.length,
        exposedArea, fullArea: bufferWidth * bufferHeight
      });
      profiler?.gauge("render.ground-rebuild-exposed-regions", exposed.length);
      profiler?.gauge("render.ground-rebuild-exposed-percent",
        bufferWidth * bufferHeight > 0 ? exposedArea / (bufferWidth * bufferHeight) * 100 : 0);
      return true;
    }

    function update(state, config) {
      const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
      const startedAt = clock();
      const expectedScale = Math.min(config.ratio,
        Math.sqrt(pixelBudget / (config.width * 3 * config.height * 3)));
      const bounds = state.bounds;
      const needsRebuild = !state.buffer || !bounds || Math.abs(state.scale - expectedScale) > 0.001 ||
        config.worldLeft < bounds.left || config.worldTop < bounds.top ||
        config.worldLeft + config.width > bounds.left + bounds.width ||
        config.worldTop + config.height > bounds.top + bounds.height;
      if (needsRebuild) rebuild(state, config);
      const profiler = window.KnowcraftWorldProfiler;
      profiler?.record("render.ground-layer-update", clock() - startedAt, {
        needsRebuild, hasBuffer: Boolean(state.buffer), expectedScale
      });
      return Boolean(state.buffer && state.bounds);
    }

    function draw(context, state, worldLeft, worldTop, viewWidth, viewHeight) {
      if (!context || !state.buffer || !state.bounds) return false;
      const bounds = state.bounds;
      // Crop in buffer pixels, then map the intersection back to world units.
      // The buffer may have a fractional raster scale and rounded dimensions.
      const left = Math.max(worldLeft, bounds.left);
      const top = Math.max(worldTop, bounds.top);
      const right = Math.min(worldLeft + viewWidth, bounds.left + bounds.width);
      const bottom = Math.min(worldTop + viewHeight, bounds.top + bounds.height);
      if (!(right > left && bottom > top)) return false;
      const scaleX = state.buffer.width / bounds.width;
      const scaleY = state.buffer.height / bounds.height;
      const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
      context.drawImage(state.buffer,
        (left - bounds.left) * scaleX, (top - bounds.top) * scaleY,
        (right - left) * scaleX, (bottom - top) * scaleY,
        left - worldLeft, top - worldTop, right - left, bottom - top);
      const profiler = window.KnowcraftWorldProfiler;
      profiler?.record("render.ground-layer-draw", 
        (typeof performance !== "undefined" ? performance.now() : Date.now()) - startedAt, {
          sourcePixels: (right - left) * scaleX * (bottom - top) * scaleY,
          destinationArea: (right - left) * (bottom - top)
        });
      return true;
    }

    return Object.freeze({ update, draw, rebuild });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.GroundLayerRenderer = Object.freeze({ create });
})();
