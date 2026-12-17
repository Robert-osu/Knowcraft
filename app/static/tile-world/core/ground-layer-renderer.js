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
      const { width, height, ratio, playerX, playerY, tileSize } = config;
      const bufferWidth = Math.max(1, Math.ceil(width * 3));
      const bufferHeight = Math.max(1, Math.ceil(height * 3));
      const worldLeft = Math.floor((playerX - bufferWidth / 2) / tileSize) * tileSize;
      const worldTop = Math.floor((playerY - bufferHeight / 2) / tileSize) * tileSize;
      const scale = Math.min(ratio, Math.sqrt(pixelBudget / (bufferWidth * bufferHeight)));
      const pixelWidth = Math.ceil(bufferWidth * scale);
      const pixelHeight = Math.ceil(bufferHeight * scale);
      const buffer = createCanvas();
      buffer.width = pixelWidth;
      buffer.height = pixelHeight;
      const bufferContext = buffer.getContext("2d", { alpha: false });
      if (!bufferContext) return false;
      bufferContext.setTransform(scale, 0, 0, scale, 0, 0);
      bufferContext.fillStyle = groundColor;
      bufferContext.fillRect(0, 0, bufferWidth, bufferHeight);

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
        const offsetX = Math.round((previousBounds.left - worldLeft) * scale);
        const offsetY = Math.round((previousBounds.top - worldTop) * scale);
        bufferContext.drawImage(previousBuffer, offsetX, offsetY);
      }

      const exposed = hasOverlap ? [
        ...(overlapTop > worldTop ? [{ x: worldLeft, y: worldTop, width: bufferWidth, height: overlapTop - worldTop }] : []),
        ...(overlapBottom < worldTop + bufferHeight ? [{ x: worldLeft, y: overlapBottom, width: bufferWidth, height: worldTop + bufferHeight - overlapBottom }] : []),
        ...(overlapLeft > worldLeft ? [{ x: worldLeft, y: overlapTop, width: overlapLeft - worldLeft, height: overlapBottom - overlapTop }] : []),
        ...(overlapRight < worldLeft + bufferWidth ? [{ x: overlapRight, y: overlapTop, width: worldLeft + bufferWidth - overlapRight, height: overlapBottom - overlapTop }] : [])
      ] : [{ x: worldLeft, y: worldTop, width: bufferWidth, height: bufferHeight }];

      for (const region of exposed) {
        bufferContext.save();
        bufferContext.beginPath();
        bufferContext.rect(region.x - worldLeft, region.y - worldTop, region.width, region.height);
        bufferContext.clip();
        drawChunkRegion(bufferContext, region, worldLeft, worldTop, scale);
        bufferContext.restore();
      }
      if (previousBuffer && previousBuffer !== buffer) releaseCanvas(previousBuffer);
      state.buffer = buffer;
      state.bounds = bounds;
      state.scale = scale;
      return true;
    }

    function update(state, config) {
      const expectedScale = Math.min(config.ratio,
        Math.sqrt(pixelBudget / (config.width * 3 * config.height * 3)));
      const bounds = state.bounds;
      const needsRebuild = !state.buffer || !bounds || Math.abs(state.scale - expectedScale) > 0.001 ||
        config.worldLeft < bounds.left || config.worldTop < bounds.top ||
        config.worldLeft + config.width > bounds.left + bounds.width ||
        config.worldTop + config.height > bounds.top + bounds.height;
      if (needsRebuild) rebuild(state, config);
      return Boolean(state.buffer && state.bounds);
    }

    function draw(context, state, worldLeft, worldTop) {
      if (!context || !state.buffer || !state.bounds) return false;
      context.drawImage(state.buffer, state.bounds.left - worldLeft, state.bounds.top - worldTop,
        state.bounds.width, state.bounds.height);
      return true;
    }

    return Object.freeze({ update, draw, rebuild });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.GroundLayerRenderer = Object.freeze({ create });
})();
