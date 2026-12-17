(() => {
  "use strict";

  let canvas = document.getElementById("sidebar-world-canvas");
  const holder = canvas?.closest(".sidebar-island");
  if (!canvas || !holder) return;

  const IS_STANDALONE_GAME = window.location.pathname === "/game";
  const STORAGE_KEY = "knowcraft-current-world";
  const ZOOM_STORAGE_KEY = "knowcraft-topdown-2d-expanded";
  const DIRECTION_STORAGE_KEY = "knowcraft-topdown-2d-direction";
  const GROUND_COLOR = "#5b3b28";
  const TILE_SIZE = 32;
  let context = canvas.getContext("2d", { alpha: true });
  let obstacleBackCanvas = document.createElement("canvas");
  let obstacleFrontCanvas = document.createElement("canvas");
  let obstacleBackContext = obstacleBackCanvas.getContext("2d", { alpha: true });
  let obstacleFrontContext = obstacleFrontCanvas.getContext("2d", { alpha: true });
  let uiCanvas = document.createElement("canvas");
  uiCanvas.className = "sidebar-world-ui-canvas";
  uiCanvas.setAttribute("aria-hidden", "true");
  const originalNextSibling = canvas.nextSibling;
  holder.insertBefore(uiCanvas, originalNextSibling);
  let uiContext = uiCanvas.getContext("2d", { alpha: true });
  // Render surfaces are destinations only. World data, simulation and terrain
  // chunk cache are shared; each viewport owns its compositing canvases.
  const renderSurfaces = new WeakMap();
  // Keep iterable references so terrain edits invalidate every viewport's
  // composed ground buffer, not only whichever surface is active right now.
  const renderSurfaceSet = new Set();
  const primaryRenderSurface = {
    canvas, context, obstacleBackCanvas, obstacleFrontCanvas,
    obstacleBackContext, obstacleFrontContext, uiCanvas, uiContext,
    ownsUiCanvas: false, groundBuffer: null, groundBufferBounds: null, groundBufferScale: 1
  };
  renderSurfaces.set(canvas, primaryRenderSurface);
  renderSurfaceSet.add(primaryRenderSurface);

  function createRenderSurface(targetCanvas, options = {}) {
    if (!(targetCanvas instanceof HTMLCanvasElement)) throw new TypeError("A target HTMLCanvasElement is required");
    const cached = renderSurfaces.get(targetCanvas);
    if (cached) return cached;
    const backCanvas = document.createElement("canvas");
    const frontCanvas = document.createElement("canvas");
    const backContext = backCanvas.getContext("2d", { alpha: true });
    const frontContext = frontCanvas.getContext("2d", { alpha: true });
    const suppliedUiCanvas = options.uiCanvas instanceof HTMLCanvasElement ? options.uiCanvas : null;
    const nextUiCanvas = options.uiCanvas === false ? null : suppliedUiCanvas || document.createElement("canvas");
    const ownsUiCanvas = Boolean(nextUiCanvas && !suppliedUiCanvas);
    const nextUiContext = nextUiCanvas?.getContext("2d", { alpha: true }) || null;
    const parent = targetCanvas.parentElement;
    const ownsParentPosition = Boolean(ownsUiCanvas && parent && getComputedStyle(parent).position === "static");
    const originalParentPosition = ownsParentPosition ? parent.style.position : null;
    if (ownsParentPosition) parent.style.position = "relative";
    if (ownsUiCanvas) {
      nextUiCanvas.className = "sidebar-world-ui-canvas";
      nextUiCanvas.setAttribute("aria-hidden", "true");
      targetCanvas.insertAdjacentElement("afterend", nextUiCanvas);
    }
    const surface = {
      canvas: targetCanvas, context: targetCanvas.getContext("2d", { alpha: true }),
      obstacleBackCanvas: backCanvas, obstacleFrontCanvas: frontCanvas,
      obstacleBackContext: backContext, obstacleFrontContext: frontContext,
      uiCanvas: nextUiCanvas, uiContext: nextUiContext, ownsUiCanvas,
      parent, ownsParentPosition, originalParentPosition,
      groundBuffer: null, groundBufferBounds: null, groundBufferScale: 1
    };
    if (!surface.context || !backContext || !frontContext) {
      if (ownsUiCanvas) nextUiCanvas?.remove();
      throw new Error("Could not create all canvas rendering contexts");
    }
    renderSurfaces.set(targetCanvas, surface);
    renderSurfaceSet.add(surface);
    return surface;
  }

  function withRenderSurface(surface, callback) {
    const previous = {
      canvas, context, obstacleBackCanvas, obstacleFrontCanvas,
      obstacleBackContext, obstacleFrontContext, uiCanvas, uiContext,
      groundBuffer, groundBufferBounds, groundBufferScale
    };
    canvas = surface.canvas;
    context = surface.context;
    obstacleBackCanvas = surface.obstacleBackCanvas;
    obstacleFrontCanvas = surface.obstacleFrontCanvas;
    obstacleBackContext = surface.obstacleBackContext;
    obstacleFrontContext = surface.obstacleFrontContext;
    uiCanvas = surface.uiCanvas;
    uiContext = surface.uiContext;
    groundBuffer = surface.groundBuffer;
    groundBufferBounds = surface.groundBufferBounds;
    groundBufferScale = surface.groundBufferScale;
    try {
      return callback();
    } finally {
      surface.groundBuffer = groundBuffer;
      surface.groundBufferBounds = groundBufferBounds;
      surface.groundBufferScale = groundBufferScale;
      canvas = previous.canvas;
      context = previous.context;
      obstacleBackCanvas = previous.obstacleBackCanvas;
      obstacleFrontCanvas = previous.obstacleFrontCanvas;
      obstacleBackContext = previous.obstacleBackContext;
      obstacleFrontContext = previous.obstacleFrontContext;
      uiCanvas = previous.uiCanvas;
      uiContext = previous.uiContext;
      groundBuffer = previous.groundBuffer;
      groundBufferBounds = previous.groundBufferBounds;
      groundBufferScale = previous.groundBufferScale;
    }
  }

  const MAX_VIEWPORT_LAYER_PIXELS = 8000000;

  function getViewportPixelRatio(width, height, requestedRatio) {
    const deviceRatio = Number.isFinite(requestedRatio) && requestedRatio > 0
      ? requestedRatio : window.devicePixelRatio || 1;
    const pixelBudgetRatio = Math.sqrt(MAX_VIEWPORT_LAYER_PIXELS /
      Math.max(1, width * height));
    // The standalone game is the performance-critical full-screen route.
    // A 1.5x backing store keeps the image sharp while reducing raster work
    // substantially on high-DPI displays; the embedded preview keeps its
    // previous quality cap.
    const maxDeviceRatio = IS_STANDALONE_GAME ? 1.5 : 2;
    return Math.min(deviceRatio, maxDeviceRatio, pixelBudgetRatio);
  }

  function renderViewport(surface, options = {}) {
    if (!surface?.canvas || !surface.context) return false;
    const rect = surface.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(Number(options.width) || rect.width));
    const height = Math.max(1, Math.floor(Number(options.height) || rect.height));
    const requestedRatio = Number(options.pixelRatio);
    const ratio = getViewportPixelRatio(width, height, requestedRatio);
    const pixelWidth = Math.max(1, Math.round(width * ratio));
    const pixelHeight = Math.max(1, Math.round(height * ratio));
    let backingStoreChanged = surface.renderScale !== ratio;
    for (const layerCanvas of [surface.canvas, surface.obstacleBackCanvas, surface.obstacleFrontCanvas, surface.uiCanvas]) {
      if (layerCanvas && (layerCanvas.width !== pixelWidth || layerCanvas.height !== pixelHeight)) {
        layerCanvas.width = pixelWidth;
        layerCanvas.height = pixelHeight;
        backingStoreChanged = true;
      }
    }
    // Resizing a canvas resets its context state. On ordinary movement frames,
    // keep the existing transform instead of reapplying it to every layer.
    if (backingStoreChanged) {
      for (const layerContext of [surface.context, surface.obstacleBackContext, surface.obstacleFrontContext, surface.uiContext]) {
        layerContext?.setTransform(ratio, 0, 0, ratio, 0, 0);
      }
      surface.renderScale = ratio;
    }
    return withRenderSurface(surface, () => {
      const startedAt = performance.now();
      drawGround(width, height);
      if (uiContext) drawUI(width, height);
      const visibleCanvas = zoomed && zoomCanvas ? zoomCanvas : canvas;
      if (surface.canvas === visibleCanvas) {
        renderSampleDuration += performance.now() - startedAt;
        renderSampleFrames += 1;
      }
      return true;
    });
  }

  function renderViewportUI(surface) {
    if (!surface?.uiCanvas || !surface.uiContext) return false;
    const rect = surface.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const ratio = getViewportPixelRatio(width, height);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    const backingStoreChanged = surface.uiCanvas.width !== pixelWidth ||
      surface.uiCanvas.height !== pixelHeight || surface.uiRenderScale !== ratio;
    if (surface.uiCanvas.width !== pixelWidth || surface.uiCanvas.height !== pixelHeight) {
      surface.uiCanvas.width = pixelWidth;
      surface.uiCanvas.height = pixelHeight;
    }
    if (backingStoreChanged) {
      surface.uiContext.setTransform(ratio, 0, 0, ratio, 0, 0);
      surface.uiRenderScale = ratio;
    }
    return withRenderSurface(surface, () => drawUI(width, height));
  }

  function createViewport(targetCanvas, options = {}) {
    const surface = createRenderSurface(targetCanvas, options);
    return Object.freeze({
      canvas: surface.canvas, uiCanvas: surface.uiCanvas,
      render: renderOptions => renderViewport(surface, renderOptions || {}),
      renderUI: () => renderViewportUI(surface),
      destroy: () => {
        if (surface.ownsUiCanvas) surface.uiCanvas?.remove();
        if (surface.ownsParentPosition && surface.parent?.style.position === "relative") {
          surface.parent.style.position = surface.originalParentPosition;
        }
        releaseCanvas(surface.groundBuffer);
        surface.groundBuffer = null;
        surface.groundBufferBounds = null;
        renderSurfaceSet.delete(surface);
        renderSurfaces.delete(surface.canvas);
      }
    });
  }

  function renderTo(targetCanvas, options = {}) {
    return createViewport(targetCanvas, options).render(options);
  }

  let activeViewport = holder;
  let overlay = null;
  let gameFrame = null;
  let zoomCanvas = null;
  let zoomViewport = null;
  let zoomed = false;
  let resizeObserver = null;
  let hostResizeObserver = null;
  let tileWorld = null;
  let rustPreviewRenderer = null;
  let rustPreviewStatus = null;
  let rustPreviewLastMapRevision = -1;
  let rustPreviewCenterX = null;
  let rustPreviewCenterY = null;
  let rustPreviewChunkKeys = new Set();
  // Changes only when a rock/crystal obstacle is mined or otherwise edited.
  let obstacleSceneRevision = 0;
  let lastObstacleRenderStats = null;
  let groundBuffer = null;
  let groundBufferBounds = null;
  let groundBufferScale = 1;
  let explorerImage = null;
  let savedFacingAngle = 0;
  try {
    const storedAngle = Number(localStorage.getItem(DIRECTION_STORAGE_KEY));
    if (Number.isFinite(storedAngle)) savedFacingAngle = storedAngle;
  } catch (_) { /* Storage may be unavailable. */ }
  const player = { x: TILE_SIZE / 2, y: TILE_SIZE / 2, facingAngle: savedFacingAngle };
  const pressedKeys = new Set();
  const MOVE_SPEED = 150;
  let movementFrame = 0;
  let previousFrameTime = 0;
  let fpsTimer = 0;
  let fpsLastSample = 0;
  let fpsSampleFrames = 0;
  let currentFps = 0;
  let renderSampleFrames = 0;
  let renderSampleDuration = 0;
  let renderFps = 0;
  let renderTimeMs = 0;
  let renderSampleHasFrames = false;

  // Sample with a low-frequency timer. A dedicated RAF sampler would itself
  // keep scheduling frames while the world is idle, hiding the true idle cost.
  function samplePerformance() {
    if (modalPaused || !isActive()) {
      fpsLastSample = 0;
      fpsSampleFrames = 0;
      renderSampleFrames = 0;
      renderSampleDuration = 0;
      renderSampleHasFrames = false;
      currentFps = 0;
      renderFps = 0;
      renderTimeMs = 0;
      return;
    }
    const timestamp = performance.now();
    if (!fpsLastSample) fpsLastSample = timestamp;
    const elapsed = timestamp - fpsLastSample;
    if (elapsed < 500) return;
    currentFps = Math.round(fpsSampleFrames * 1000 / elapsed);
    renderFps = Math.round(renderSampleFrames * 1000 / elapsed);
    renderTimeMs = renderSampleFrames ? renderSampleDuration / renderSampleFrames : 0;
    renderSampleHasFrames = renderSampleFrames > 0;
    fpsLastSample = timestamp;
    fpsSampleFrames = 0;
    renderSampleFrames = 0;
    renderSampleDuration = 0;
    if (zoomed && zoomViewport) zoomViewport.renderUI();
    else resizeUI();
  }

  function startFpsCounter() {
    if (!fpsTimer && !modalPaused && isActive()) {
      fpsLastSample = performance.now();
      fpsSampleFrames = 0;
      fpsTimer = window.setInterval(samplePerformance, 500);
    }
  }

  function stopFpsCounter() {
    if (fpsTimer) window.clearInterval(fpsTimer);
    fpsTimer = 0;
    fpsLastSample = 0;
    fpsSampleFrames = 0;
    currentFps = 0;
    renderFps = 0;
    renderTimeMs = 0;
    renderSampleFrames = 0;
    renderSampleDuration = 0;
    renderSampleHasFrames = false;
  }
  let modalPaused = false;
  let movementPhase = 0;
  let settling = false;
  let settleTargetX = 0;
  let settleTargetY = 0;
  let lastMoveDx = 0;
  let lastMoveDy = 1;
  let collisionReturn = null;
  let collisionBlockedDirection = null;
  let trailClock = 0;
  const trailParticles = [];
  const TRAIL_LIFETIME = 0.48;
  const scanRipples = [];
  const miningEffects = [];
  const MINING_INTERVAL = 3;
  const MINING_TRANSITION_DURATION = 3;
  let miningMode = "off";
  let miningTransitionEndsAt = 0;
  let miningTransitionDuration = MINING_TRANSITION_DURATION;
  let nextMiningAt = 0;
  const entityDurability = new Map();
  const entityDurabilityChunks = new Map();
  const DURABILITY_CHUNK_TILES = 16;
  const flashlightOverlayCache = new Map();
  const entityMaxDurability = new Map();

  function setEntityDurability(key, hitPoints) {
    entityDurability.set(key, hitPoints);
    const [tileX, tileY] = key.split(":").map(Number);
    const chunkKey = Math.floor(tileX / DURABILITY_CHUNK_TILES) + ":" +
      Math.floor(tileY / DURABILITY_CHUNK_TILES);
    let chunk = entityDurabilityChunks.get(chunkKey);
    if (!chunk) {
      chunk = new Set();
      entityDurabilityChunks.set(chunkKey, chunk);
    }
    chunk.add(key);
  }

  function deleteEntityDurability(key) {
    entityDurability.delete(key);
    const [tileX, tileY] = key.split(":").map(Number);
    const chunkKey = Math.floor(tileX / DURABILITY_CHUNK_TILES) + ":" +
      Math.floor(tileY / DURABILITY_CHUNK_TILES);
    const chunk = entityDurabilityChunks.get(chunkKey);
    if (!chunk) return;
    chunk.delete(key);
    if (!chunk.size) entityDurabilityChunks.delete(chunkKey);
  }

  function getTileMaxDurability(tileX, tileY, entityId, entity) {
    const key = `${tileX}:${tileY}`;
    if (entityMaxDurability.has(key)) return entityMaxDurability.get(key);
    const min = entityId === "crystal-cluster" ? 3
      : entityId === "stone-cliff" ? 5
      : 0;
    const max = entityId === "crystal-cluster" ? 100
      : entityId === "stone-cliff" ? 200
      : Math.max(0, Number(entity?.properties?.durability) || 0);
    const value = min + Math.floor(Math.random() * (max - min + 1));
    entityMaxDurability.set(key, value);
    return value;
  }
  const MINING_EFFECT_LIFETIME = 0.72;
  const SCAN_LIFETIME = 0.62;
  const SCAN_COUNT = 5;
  const SCAN_INTERVAL = SCAN_LIFETIME / SCAN_COUNT;
  const SCAN_DURATION = 2.0;
  let scanHeld = false;
  let scanClock = 0;
  let scanProgress = 0;
  let scanTarget = null;
  let inspectedEntity = null;
  let inspectTimeout = 0;

  function isActive() {
    if (IS_STANDALONE_GAME) return true;
    try { return localStorage.getItem(STORAGE_KEY) !== "island-3d"; }
    catch (_) { return true; }
  }

  function tileIdFor(x, y) {
    if (!Number.isInteger(x) || !Number.isInteger(y)) return "earth";
    // Stable coordinate hash: a light scatter of rock outcrops, identical
    // after moving around the world or reopening the page.
    let hash = Math.imul(x ^ 0x9e3779b9, 0x85ebca6b);
    hash ^= Math.imul(y ^ 0xc2b2ae35, 0x27d4eb2f);
    hash ^= hash >>> 15;
    hash = Math.imul(hash, 0x2c1b3c6d);
    hash ^= hash >>> 12;
    const roll = (hash >>> 0) % 1000;
    if (roll < 140) return "stone-cliff";
    if (roll < 190) return "crystal-cluster";
    return "earth";
  }

  const GROUND_CHUNK_TILES = 32;
  const GROUND_CHUNK_SIZE = GROUND_CHUNK_TILES * TILE_SIZE;
  // Keep the shared terrain cache bounded by actual backing-store pixels,
  // not by chunk count (one large chunk can cost several MiB).
  const GROUND_CHUNK_CACHE_PIXEL_BUDGET = 8000000;
  const groundChunkCache = new Map();
  let groundChunkCachePixels = 0;
  let groundChunkUseClock = 0;

  function releaseCanvas(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  function removeGroundChunkCacheEntry(key) {
    const entry = groundChunkCache.get(key);
    if (!entry) return;
    groundChunkCachePixels = Math.max(0,
      groundChunkCachePixels - entry.canvas.width * entry.canvas.height);
    groundChunkCache.delete(key);
    releaseCanvas(entry.canvas);
  }

  function groundChunkKey(chunkX, chunkY, scale) {
    return `${chunkX},${chunkY}:${scale.toFixed(3)}`;
  }

  function getGroundChunk(chunkX, chunkY, scale) {
    const key = groundChunkKey(chunkX, chunkY, scale);
    const cached = groundChunkCache.get(key);
    if (cached) {
      cached.lastUsed = ++groundChunkUseClock;
      return cached.canvas;
    }

    const worldLeft = chunkX * GROUND_CHUNK_SIZE;
    const worldTop = chunkY * GROUND_CHUNK_SIZE;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(GROUND_CHUNK_SIZE * scale));
    canvas.height = Math.max(1, Math.ceil(GROUND_CHUNK_SIZE * scale));
    const chunkContext = canvas.getContext("2d", { alpha: false });
    if (!chunkContext) return null;

    chunkContext.setTransform(scale, 0, 0, scale, 0, 0);
    chunkContext.fillStyle = GROUND_COLOR;
    chunkContext.fillRect(0, 0, GROUND_CHUNK_SIZE, GROUND_CHUNK_SIZE);

    // Each chunk owns its terrain render. Neighboring chunks remain reusable
    // when the camera moves or a different chunk becomes dirty.
    ensureVisibleTiles(GROUND_CHUNK_SIZE, GROUND_CHUNK_SIZE, worldLeft, worldTop);
    tileWorld.renderer.render(chunkContext, tileWorld.map, tileWorld.registry, {
      width: GROUND_CHUNK_SIZE,
      height: GROUND_CHUNK_SIZE,
      worldX: worldLeft,
      worldY: worldTop,
      defaultTileId: "earth",
      variationProvider: tileWorld.variationProvider,
      tileFilter: definition => definition.id !== "stone-cliff" && definition.id !== "crystal-cluster",
      skipElevated: true,
      clearBackground: false
    });

    const pixelCount = canvas.width * canvas.height;
    // Oversized chunks are still usable for this draw, but are not retained.
    if (pixelCount <= GROUND_CHUNK_CACHE_PIXEL_BUDGET) {
      groundChunkCache.set(key, { canvas, lastUsed: ++groundChunkUseClock });
      groundChunkCachePixels += pixelCount;
      while (groundChunkCachePixels > GROUND_CHUNK_CACHE_PIXEL_BUDGET) {
        let oldestKey = null;
        let oldestUse = Infinity;
        for (const [entryKey, entry] of groundChunkCache) {
          if (entry.lastUsed < oldestUse) {
            oldestUse = entry.lastUsed;
            oldestKey = entryKey;
          }
        }
        if (oldestKey === null) break;
        removeGroundChunkCacheEntry(oldestKey);
      }
    }
    return canvas;
  }

  function drawGroundChunkRegion(bufferContext, region, bufferWorldLeft, bufferWorldTop, scale) {
    const firstChunkX = Math.floor(region.x / GROUND_CHUNK_SIZE);
    const firstChunkY = Math.floor(region.y / GROUND_CHUNK_SIZE);
    const lastChunkX = Math.floor((region.x + region.width - 0.001) / GROUND_CHUNK_SIZE);
    const lastChunkY = Math.floor((region.y + region.height - 0.001) / GROUND_CHUNK_SIZE);

    for (let chunkY = firstChunkY; chunkY <= lastChunkY; chunkY += 1) {
      for (let chunkX = firstChunkX; chunkX <= lastChunkX; chunkX += 1) {
        const chunkCanvas = getGroundChunk(chunkX, chunkY, scale);
        if (!chunkCanvas) continue;
        // Adjacent chunks can land on fractional backing-store pixels when
        // the large viewport uses an adaptive render scale. Extend each opaque
        // edge by one physical pixel so rasterization cannot expose hairline gaps.
        const bleed = 1 / scale;
        bufferContext.drawImage(
          chunkCanvas,
          chunkX * GROUND_CHUNK_SIZE - bufferWorldLeft - bleed,
          chunkY * GROUND_CHUNK_SIZE - bufferWorldTop - bleed,
          GROUND_CHUNK_SIZE + bleed * 2,
          GROUND_CHUNK_SIZE + bleed * 2
        );
      }
    }
  }

  function invalidateGroundChunk(tileX, tileY) {
    const chunkX = Math.floor(tileX / GROUND_CHUNK_TILES);
    const chunkY = Math.floor(tileY / GROUND_CHUNK_TILES);
    const prefix = `${chunkX},${chunkY}:`;
    for (const key of [...groundChunkCache.keys()]) {
      if (key.startsWith(prefix)) removeGroundChunkCacheEntry(key);
    }
    // Recompose every viewport buffer from cached chunks on its next frame.
    // The compact canvas and expanded modal keep independent compositing
    // surfaces, so clearing only the currently active one leaves stale terrain.
    for (const surface of renderSurfaceSet) {
      releaseCanvas(surface.groundBuffer);
      surface.groundBuffer = null;
      surface.groundBufferBounds = null;
    }
    releaseCanvas(groundBuffer);
    groundBuffer = null;
    groundBufferBounds = null;
  }

  function ensureVisibleTiles(width, height, worldLeft, worldTop) {
    if (!tileWorld) return;
    const startX = Math.floor(worldLeft / TILE_SIZE) - 1;
    const startY = Math.floor(worldTop / TILE_SIZE) - 1;
    const endX = Math.ceil((worldLeft + width) / TILE_SIZE) + 1;
    const endY = Math.ceil((worldTop + height) / TILE_SIZE) + 1;
    let addedObstacle = false;
    for (let y = startY; y < endY; y += 1) {
      for (let x = startX; x < endX; x += 1) {
        if (!tileWorld.map.getTile(x, y, "ground")) {
          const tileId = tileIdFor(x, y);
          tileWorld.map.setTile(x, y, tileId, "ground");
          if (tileId === "stone-cliff" || tileId === "crystal-cluster") addedObstacle = true;
        }
      }
    }
    // The obstacle scene is cached independently of map.revision. Bump its
    // revision when newly explored cells introduce renderable obstacles, so
    // the next frame cannot keep a stale scene that omits those cells.
    if (addedObstacle) obstacleSceneRevision += 1;
  }

  function rebuildGroundBuffer(width, height, ratio) {
    const bufferWidth = Math.max(1, Math.ceil(width * 3));
    const bufferHeight = Math.max(1, Math.ceil(height * 3));
    const worldLeft = Math.floor((player.x - bufferWidth / 2) / TILE_SIZE) * TILE_SIZE;
    const worldTop = Math.floor((player.y - bufferHeight / 2) / TILE_SIZE) * TILE_SIZE;
    // Bound the offscreen cache memory on high-DPI, expanded viewports.
    const bufferScale = Math.min(ratio, Math.sqrt(8000000 / (bufferWidth * bufferHeight)));
    const pixelWidth = Math.ceil(bufferWidth * bufferScale);
    const pixelHeight = Math.ceil(bufferHeight * bufferScale);
    const buffer = document.createElement("canvas");
    buffer.width = pixelWidth;
    buffer.height = pixelHeight;
    const bufferContext = buffer.getContext("2d", { alpha: false });
    if (!bufferContext) return;
    bufferContext.setTransform(bufferScale, 0, 0, bufferScale, 0, 0);
    bufferContext.fillStyle = GROUND_COLOR;
    bufferContext.fillRect(0, 0, bufferWidth, bufferHeight);

    const previousBuffer = groundBuffer;
    const previousBounds = groundBufferBounds;
    const canExtend = previousBuffer && previousBounds &&
      Math.abs(groundBufferScale - bufferScale) < 0.001 &&
      previousBuffer.width === pixelWidth && previousBuffer.height === pixelHeight;
    const newBounds = { left: worldLeft, top: worldTop, width: bufferWidth, height: bufferHeight };
    const overlapLeft = canExtend ? Math.max(worldLeft, previousBounds.left) : worldLeft;
    const overlapTop = canExtend ? Math.max(worldTop, previousBounds.top) : worldTop;
    const overlapRight = canExtend
      ? Math.min(worldLeft + bufferWidth, previousBounds.left + previousBounds.width)
      : worldLeft;
    const overlapBottom = canExtend
      ? Math.min(worldTop + bufferHeight, previousBounds.top + previousBounds.height)
      : worldTop;
    const hasOverlap = canExtend && overlapRight > overlapLeft && overlapBottom > overlapTop;

    if (hasOverlap) {
      const offsetX = Math.round((previousBounds.left - worldLeft) * bufferScale);
      const offsetY = Math.round((previousBounds.top - worldTop) * bufferScale);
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
      bufferContext.rect(
        region.x - worldLeft,
        region.y - worldTop,
        region.width,
        region.height
      );
      bufferContext.clip();
      drawGroundChunkRegion(bufferContext, region, worldLeft, worldTop, bufferScale);
      bufferContext.restore();
    }

    // The old buffer has already been copied into the new one where regions
    // overlap, so its backing store can now be released immediately.
    if (previousBuffer && previousBuffer !== buffer) releaseCanvas(previousBuffer);
    groundBuffer = buffer;
    groundBufferBounds = newBounds;
    groundBufferScale = bufferScale;
  }

  function updateGroundLayer(width, height, worldLeft, worldTop) {
    const ratio = getViewportPixelRatio(width, height);
    const expectedScale = Math.min(ratio, Math.sqrt(8000000 / (width * 3 * height * 3)));
    const bounds = groundBufferBounds;
    const needsRebuild = !groundBuffer || !bounds || Math.abs(groundBufferScale - expectedScale) > 0.001 ||
      worldLeft < bounds.left || worldTop < bounds.top ||
      worldLeft + width > bounds.left + bounds.width ||
      worldTop + height > bounds.top + bounds.height;

    if (needsRebuild) rebuildGroundBuffer(width, height, ratio);
    return Boolean(groundBuffer && groundBufferBounds);
  }

  function drawGround(width, height) {
    if (!context) return;
    context.clearRect(0, 0, width, height);
    if (!tileWorld) {
      context.fillStyle = GROUND_COLOR;
      context.fillRect(0, 0, width, height);
      return;
    }
    const worldLeft = player.x - width / 2;
    const worldTop = player.y - height / 2;
    if (updateGroundLayer(width, height, worldLeft, worldTop)) {
      // Compose the cached terrain directly into the same viewport canvas as
      // obstacles and the robot. The viewport never owns a separate ground
      // bitmap or a second DOM canvas to restore after modal reparenting.
      context.drawImage(
        groundBuffer,
        groundBufferBounds.left - worldLeft,
        groundBufferBounds.top - worldTop,
        groundBufferBounds.width,
        groundBufferBounds.height
      );
    }
    const renderOptions = {
      width,
      height,
      worldX: worldLeft,
      worldY: worldTop,
      defaultTileId: "earth",
      variationProvider: tileWorld.variationProvider,
      sceneCacheRevision: obstacleSceneRevision
    };

    // Draw the ground first, then sort rock outcrops by their lower contact
    // edge relative to the explorer. Rocks farther up the screen stay behind
    // the player; rocks farther down the screen are drawn in front.
    // The immutable base terrain is composited from its cached zero layer.
    // Only the camera crop changes while the explorer moves.
    // Robot effects belong to the ground layer: obstacles must occlude them.
    drawTrail(width, height);
    drawScan(width, height, false);

    // Draw obstacles dynamically so the renderer can preserve connected rock
    // clusters and their exact depth ordering relative to the explorer.
    for (const layerContext of [obstacleBackContext, obstacleFrontContext]) {
      layerContext?.clearRect(0, 0, width, height);
    }
    const obstacleRenderResult = tileWorld.renderer.render(obstacleBackContext, tileWorld.map, tileWorld.registry, {
      ...renderOptions,
      clearBackground: false,
      deferredOverlays: [],
      flushDeferredOverlays: true,
      tileFilter: definition => definition.id === "crystal-cluster",
      sceneCacheKey: "topdown-obstacles-v1",
      depthSplit: {
        frontContext: obstacleFrontContext,
        splitY: player.y
      }
    });
    lastObstacleRenderStats = obstacleRenderResult?.stats || null;
    context.drawImage(obstacleBackCanvas, 0, 0, width, height);

    if (explorerImage?.complete && explorerImage.naturalWidth > 0) {
      const size = TILE_SIZE;
      const centerX = width / 2;
      const centerY = height / 2;

      context.save();
      const walking = (pressedKeys.size > 0 || settling) && isActive();
      const bob = walking ? Math.sin(movementPhase * 2) * 1.15 : 0;
      const gait = walking ? Math.sin(movementPhase) * 0.045 : 0;
      const stretch = walking ? 1 + Math.sin(movementPhase * 2) * 0.025 : 1;
      context.translate(centerX, centerY + bob);
      context.rotate(player.facingAngle + gait);
      context.scale(stretch, 1 / stretch);
      context.drawImage(explorerImage, -size / 2, -size / 2, size, size);
      context.restore();
    }

    // The foreground layer was prepared during the same renderer pass.
    context.drawImage(obstacleFrontCanvas, 0, 0, width, height);

    // An upward scan travels from the near side of an obstacle toward its far
    // side, so its wave is drawn above rocks and crystals instead of being occluded.
    drawScan(width, height, true);

    // Mining lightning is deliberately drawn above every rock and crystal.
    drawMiningEffects(width, height);
    drawDurabilityBars(width, height);

    drawFlashlight(width, height);

    if (scanHeld && scanTarget && !inspectedEntity) {
      const progress = Math.min(1, scanProgress / SCAN_DURATION);
      const centerX = width / 2;
      const centerY = 64;
      context.save();
      context.fillStyle = "rgba(15, 20, 24, 0.9)";
      context.beginPath();
      context.arc(centerX, centerY, 29, 0, Math.PI * 2);
      context.fill();
      context.lineWidth = 4;
      context.strokeStyle = "rgba(140, 239, 255, 0.22)";
      context.beginPath();
      context.arc(centerX, centerY, 21, 0, Math.PI * 2);
      context.stroke();
      context.strokeStyle = "#8cefff";
      context.lineCap = "round";
      context.beginPath();
      context.arc(centerX, centerY, 21, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
      context.stroke();
      context.fillStyle = "#e8f7fa";
      context.font = "600 10px system-ui, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText("SCAN", centerX, centerY);
      context.fillStyle = "#c6d5da";
      context.font = "11px system-ui, sans-serif";
      context.fillText("Сканирование породы...", centerX, centerY + 43);
      context.restore();
    }

    if (inspectedEntity) {
      const panelWidth = Math.min(width - 32, 320);
      const panelX = (width - panelWidth) / 2;
      const panelY = 18;
      context.save();
      context.fillStyle = "rgba(15, 20, 24, 0.88)";
      context.beginPath();
      context.roundRect(panelX, panelY, panelWidth, 90, 10);
      context.fill();
      context.strokeStyle = "rgba(140, 239, 255, 0.55)";
      context.lineWidth = 1;
      context.stroke();
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = "#8cefff";
      context.font = "600 13px system-ui, sans-serif";
      context.fillText(`Перед тобой: ${inspectedEntity.name}`, width / 2, panelY + 15, panelWidth - 24);
      context.fillStyle = "#e8f7fa";
      context.font = "12px system-ui, sans-serif";
      context.fillText(`Клетка: X: ${inspectedEntity.tileX} · Y: ${inspectedEntity.tileY}`, width / 2, panelY + 34, panelWidth - 24);
      context.fillStyle = inspectedEntity.maxHitPoints
        ? (inspectedEntity.currentHitPoints <= 1 ? "#ff987f" : "#ffd15a")
        : "#c6d5da";
      context.font = "600 12px system-ui, sans-serif";
      const durabilityText = inspectedEntity.maxHitPoints
        ? `Прочность: ${inspectedEntity.currentHitPoints}/${inspectedEntity.maxHitPoints}`
        : "Прочность: не ограничена";
      context.fillText(durabilityText, width / 2, panelY + 53, panelWidth - 24);
      context.fillStyle = "#c6d5da";
      context.font = "11px system-ui, sans-serif";
      context.fillText(inspectedEntity.description, width / 2, panelY + 73, panelWidth - 24);
      context.restore();
    }
  }

  function drawFlashlight(width, height) {
    // The vignette is static for a given viewport size. Build it once on an
    // offscreen canvas instead of recreating a radial gradient every frame.
    const pixelRatio = Math.max(1, Number(context.getTransform?.().a) || 1);
    const pixelWidth = Math.max(1, Math.round(width * pixelRatio));
    const pixelHeight = Math.max(1, Math.round(height * pixelRatio));
    const cacheKey = pixelWidth + "x" + pixelHeight;
    let overlay = flashlightOverlayCache.get(cacheKey);
    if (!overlay) {
      const overlayCanvas = document.createElement("canvas");
      overlayCanvas.width = pixelWidth;
      overlayCanvas.height = pixelHeight;
      const overlayContext = overlayCanvas.getContext("2d", { alpha: true });
      if (!overlayContext) return;
      const centerX = width * pixelRatio / 2;
      const centerY = height * pixelRatio / 2;
      const innerRadius = Math.min(width, height) * pixelRatio * 0.19;
      const outerRadius = Math.max(width, height) * pixelRatio * 0.76;
      const vignette = overlayContext.createRadialGradient(
        centerX, centerY, innerRadius,
        centerX, centerY, outerRadius
      );
      vignette.addColorStop(0, "rgba(4, 7, 15, 0.02)");
      vignette.addColorStop(0.38, "rgba(4, 7, 15, 0.16)");
      vignette.addColorStop(0.72, "rgba(4, 7, 15, 0.48)");
      vignette.addColorStop(1, "rgba(4, 7, 15, 0.72)");
      overlayContext.fillStyle = vignette;
      overlayContext.fillRect(0, 0, pixelWidth, pixelHeight);
      overlay = overlayCanvas;
      flashlightOverlayCache.set(cacheKey, overlay);
      while (flashlightOverlayCache.size > 4) {
        flashlightOverlayCache.delete(flashlightOverlayCache.keys().next().value);
      }
    }
    context.save();
    context.globalCompositeOperation = "source-over";
    context.drawImage(overlay, 0, 0, width, height);
    context.restore();
  }

  function drawTrail(width, height) {
    if (!trailParticles.length) return;
    const worldLeft = player.x - width / 2;
    const worldTop = player.y - height / 2;
    const latest = trailParticles[trailParticles.length - 1];
    const sideX = -latest.dy;
    const sideY = latest.dx;
    const rearX = player.x - latest.dx * 15 - worldLeft;
    const rearY = player.y - latest.dy * 15 - worldTop;

    // Draw two continuous, wide trails from the robot's rear edges,
    // following the recorded path of its previous movement.
    context.save();
    context.strokeStyle = "#8cefff";
    context.lineWidth = 2.2;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.shadowColor = "#43dfff";
    context.shadowBlur = 6;

    for (const side of [-1, 1]) {
      context.beginPath();
      context.moveTo(rearX + sideX * side * 7, rearY + sideY * side * 7);
      for (let i = trailParticles.length - 1; i >= 0; i -= 1) {
        const particle = trailParticles[i];
        const spreadX = -particle.dy;
        const spreadY = particle.dx;
        const x = particle.x - worldLeft + spreadX * side * 7;
        const y = particle.y - worldTop + spreadY * side * 7;
        context.lineTo(x, y);
      }
      context.globalAlpha = 0.58;
      context.stroke();
    }
    context.restore();
  }

  function drawScan(width, height, aboveObstacles) {
    const worldLeft = player.x - width / 2;
    const worldTop = player.y - height / 2;
    for (const ripple of scanRipples) {
      const travelsOverObstacle = ripple.directionY < -0.25 || Math.abs(ripple.directionX) > 0.25;
      if (travelsOverObstacle !== aboveObstacles) continue;
      const progress = Math.min(ripple.age / SCAN_LIFETIME, 1);
      const radius = 3.5 + progress * 18;
      const alpha = (1 - progress) * 0.58;
      const lineWidth = 1.8 * (1 - progress) + 0.35;
      const travel = 31 * progress;
      const x = ripple.startX + ripple.directionX * travel - worldLeft;
      const y = ripple.startY + ripple.directionY * travel - worldTop;

      context.save();
      context.globalAlpha = alpha;
      context.strokeStyle = "#8cefff";
      context.lineWidth = lineWidth;
      context.shadowColor = "#43dfff";
      context.shadowBlur = 7 * (1 - progress);
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.stroke();

      context.globalAlpha = alpha * 0.42;
      context.shadowBlur = 0;
      context.lineWidth = Math.max(0.45, lineWidth * 0.55);
      context.beginPath();
      context.arc(x, y, radius * 0.72, 0, Math.PI * 2);
      context.stroke();
      context.restore();
    }
  }

  function emitScan() {
    // Emit the same expanding ring used by the movement trail,
    // positioned ahead of the robot and spaced along the next tile.
    const dx = -Math.sin(player.facingAngle);
    const dy = Math.cos(player.facingAngle);
    scanRipples.push({
      // Start beneath the robot so the wave emerges from under its body.
      startX: player.x,
      startY: player.y,
      directionX: dx,
      directionY: dy,
      age: 0,
      radius: 3.5
    });
    if (scanRipples.length > 12) scanRipples.shift();
  }

  function startMining() {
    const forwardX = -Math.sin(player.facingAngle);
    const forwardY = Math.cos(player.facingAngle);
    const directionX = Math.abs(forwardX) > 0.25 ? Math.sign(forwardX) : 0;
    const directionY = Math.abs(forwardY) > 0.25 ? Math.sign(forwardY) : 0;
    if (!directionX && !directionY) return;

    const tileX = Math.floor(player.x / TILE_SIZE) + directionX;
    const tileY = Math.floor(player.y / TILE_SIZE) + directionY;
    const targetX = tileX * TILE_SIZE + TILE_SIZE / 2;
    const targetY = tileY * TILE_SIZE + TILE_SIZE / 2;
    let breaks = false;
    let remainingHitPoints = null;
    let maxHitPoints = null;

    // Damage is applied only to mineable rocks and crystals. The strike
    // animation itself is always emitted, including when the tile is empty.
    if (tileWorld?.map && tileWorld?.entityRegistry) {
      const storedTile = tileWorld.map.getTile(tileX, tileY, "ground");
      const entityId = storedTile?.tileId || tileIdFor(tileX, tileY);
      const entity = tileWorld.entityRegistry.get(entityId);
      if (entity?.properties?.mineable && ["stone-cliff", "crystal-cluster"].includes(entityId)) {
        const durabilityKey = `${tileX}:${tileY}`;
        maxHitPoints = getTileMaxDurability(tileX, tileY, entityId, entity);
        const currentHitPoints = entityDurability.has(durabilityKey)
          ? entityDurability.get(durabilityKey)
          : maxHitPoints;
        remainingHitPoints = Math.max(0, currentHitPoints - 1);
        setEntityDurability(durabilityKey, remainingHitPoints);
        breaks = remainingHitPoints === 0;
        if (breaks) {
          tileWorld.map.setTile(tileX, tileY, "earth", "ground");
          obstacleSceneRevision += 1;
          // Only this terrain chunk becomes dirty. Other chunk bitmaps survive
          // and are reused when the viewport buffer is composed again.
          invalidateGroundChunk(tileX, tileY);
          deleteEntityDurability(durabilityKey);
          entityMaxDurability.delete(durabilityKey);
        }
      }
    }

    miningEffects.push({
      x: targetX,
      y: targetY,
      tileX,
      tileY,
      angle: player.facingAngle,
      age: 0,
      breaks,
      applied: false,
      remainingHitPoints,
      maxHitPoints,
      seed: (tileX * 73856093) ^ (tileY * 19349663)
    });
    if (miningEffects.length > 8) miningEffects.shift();
  }

  function drawMiningStatus(width, height) {
    if (miningMode === "off") return;
    const centerX = width / 2;
    const centerY = Math.max(42, height * 0.16);
    const radius = 17;
    const now = Date.now();
    const transitioning = miningMode === "preparing" || miningMode === "disabling";
    const transitionRemaining = Math.max(0, miningTransitionEndsAt - now);
    const strikeRemaining = Math.max(0, nextMiningAt - now);
    const progress = transitioning
      ? Math.max(0, Math.min(1, 1 - transitionRemaining / (miningTransitionDuration * 1000)))
      : miningMode === "active"
        ? Math.max(0, Math.min(1, 1 - strikeRemaining / (MINING_INTERVAL * 1000)))
        : 1;
    const labels = { preparing: "ПОДГОТОВКА", active: `УДАР ЧЕРЕЗ ${(strikeRemaining / 1000).toFixed(1)} С`, disabling: "ОТКЛЮЧЕНИЕ" };
    const glyphs = { preparing: "◷", active: "⛏", disabling: "⏻" };

    if (!uiContext) return;
    uiContext.save();
    uiContext.fillStyle = "rgba(15, 20, 24, 0.88)";
    uiContext.beginPath();
    uiContext.arc(centerX, centerY, 25, 0, Math.PI * 2);
    uiContext.fill();
    uiContext.lineWidth = 3;
    uiContext.strokeStyle = "rgba(255, 209, 90, 0.24)";
    uiContext.beginPath();
    uiContext.arc(centerX, centerY, radius, 0, Math.PI * 2);
    uiContext.stroke();
    uiContext.strokeStyle = "#ffd15a";
    uiContext.lineCap = "round";
    uiContext.beginPath();
    uiContext.arc(centerX, centerY, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
    uiContext.stroke();
    uiContext.fillStyle = "#ffd15a";
    if (miningMode === "preparing") {
      // Draw the preparation clock geometrically so its center does not depend
      // on the font's glyph metrics (the ◷ character is visually offset).
      uiContext.save();
      uiContext.translate(centerX, centerY);
      uiContext.lineWidth = 1.8;
      uiContext.lineCap = "round";
      uiContext.beginPath();
      uiContext.arc(0, 0, 6.5, 0, Math.PI * 2);
      uiContext.stroke();
      uiContext.beginPath();
      uiContext.moveTo(0, 0);
      uiContext.lineTo(0, -3.8);
      uiContext.moveTo(0, 0);
      uiContext.lineTo(3.2, 1.8);
      uiContext.stroke();
      uiContext.restore();
    } else {
      uiContext.font = "600 18px system-ui, sans-serif";
      uiContext.textAlign = "center";
      uiContext.textBaseline = "middle";
      uiContext.fillText(glyphs[miningMode], centerX, centerY);
    }
    uiContext.fillStyle = "#fff0c2";
    uiContext.font = "600 10px system-ui, sans-serif";
    uiContext.textAlign = "center";
    uiContext.textBaseline = "middle";
    uiContext.fillText(labels[miningMode], centerX, centerY + 37);
    uiContext.restore();
  }

  function drawDurabilityBars(width, height) {
    if (!entityDurability.size) return;
    const worldLeft = player.x - width / 2;
    const worldTop = player.y - height / 2;
    context.save();
    context.font = "600 9px system-ui, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";

    const minTileX = Math.floor((worldLeft - 24) / TILE_SIZE);
    const minTileY = Math.floor((worldTop - 32) / TILE_SIZE);
    const maxTileX = Math.ceil((worldLeft + width + 24) / TILE_SIZE);
    const maxTileY = Math.ceil((worldTop + height + 24) / TILE_SIZE);
    const minChunkX = Math.floor(minTileX / DURABILITY_CHUNK_TILES);
    const minChunkY = Math.floor(minTileY / DURABILITY_CHUNK_TILES);
    const maxChunkX = Math.floor(maxTileX / DURABILITY_CHUNK_TILES);
    const maxChunkY = Math.floor(maxTileY / DURABILITY_CHUNK_TILES);

    for (let chunkY = minChunkY; chunkY <= maxChunkY; chunkY += 1) {
      for (let chunkX = minChunkX; chunkX <= maxChunkX; chunkX += 1) {
        const keys = entityDurabilityChunks.get(chunkX + ":" + chunkY);
        if (!keys) continue;
        for (const key of keys) {
          const hitPoints = entityDurability.get(key);
          if (hitPoints <= 0) continue;
          const [tileX, tileY] = key.split(":").map(Number);
          if (tileX < minTileX || tileX > maxTileX || tileY < minTileY || tileY > maxTileY) continue;
          const centerX = tileX * TILE_SIZE + TILE_SIZE / 2 - worldLeft;
          const centerY = tileY * TILE_SIZE + TILE_SIZE / 2 - worldTop;
          const storedTile = tileWorld.map.getTile(tileX, tileY, "ground");
          const entityId = storedTile?.tileId || tileIdFor(tileX, tileY);
          const entity = tileWorld.entityRegistry.get(entityId);
          const maxHitPoints = getTileMaxDurability(tileX, tileY, entityId, entity);
          const barWidth = 24;
          const barX = centerX - barWidth / 2;
          const barY = centerY - 23;

          context.fillStyle = "rgba(12, 16, 20, 0.82)";
          context.fillRect(barX - 1, barY - 1, barWidth + 2, 5);
          context.fillStyle = hitPoints <= 1 ? "#ff765e" : "#ffd15a";
          context.fillRect(barX, barY, barWidth * hitPoints / maxHitPoints, 3);
        }
      }
    }
    context.restore();
  }

  function drawMiningEffects(width, height) {
    if (!miningEffects.length) return;
    const worldLeft = player.x - width / 2;
    const worldTop = player.y - height / 2;
    context.save();
    context.lineCap = "round";
    context.lineJoin = "round";

    for (const effect of miningEffects) {
      const progress = Math.min(effect.age / 0.34, 1);
      const fade = Math.max(0, 1 - effect.age / MINING_EFFECT_LIFETIME);
      const cx = effect.x - worldLeft;
      const cy = effect.y - worldTop;
      const reach = TILE_SIZE * (0.3 + progress * 0.42);

      // Orient the strike along the robot's facing direction.
      context.save();
      context.translate(cx, cy);
      context.rotate(effect.angle);

      for (let bolt = 0; bolt < 3; bolt += 1) {
        const side = bolt - 1;
        const startX = side * 7;
        const endX = side * 5 + Math.sin(effect.age * 42 + bolt * 2) * 4;
        const startY = -reach * 0.75;
        const endY = reach * 0.7;
        context.beginPath();
        context.moveTo(startX, startY);
        for (let step = 1; step < 6; step += 1) {
          const t = step / 6;
          const jitter = Math.sin(effect.age * 55 + bolt * 9 + step * 13) * (5 + progress * 3);
          context.lineTo(startX + (endX - startX) * t + jitter, startY + (endY - startY) * t);
        }
        context.lineTo(endX, endY);
        context.globalAlpha = fade * (0.72 + 0.28 * Math.sin(effect.age * 38 + bolt));
        context.strokeStyle = "#ffbd32";
        context.shadowColor = "#ff9d16";
        context.shadowBlur = 13;
        context.lineWidth = 3.2;
        context.stroke();
        context.shadowBlur = 0;
        context.strokeStyle = "#fff4b0";
        context.lineWidth = 1.05;
        context.stroke();
      }

      const burst = Math.min(effect.age / 0.12, 1);
      context.globalAlpha = fade;
      context.fillStyle = "#fff2a0";
      context.shadowColor = "#ffb51f";
      context.shadowBlur = 16;
      context.beginPath();
      context.arc(0, 0, 3 + Math.sin(effect.age * 45) * 1.5, 0, Math.PI * 2);
      context.fill();
      context.shadowBlur = 0;

      for (let shard = 0; shard < 9; shard += 1) {
        const shardAngle = (Math.PI * 2 * shard) / 9 + (effect.seed % 17) * 0.04;
        const distance = 5 + burst * 18 + (shard % 3) * 3;
        const sx = Math.cos(shardAngle) * distance;
        const sy = Math.sin(shardAngle) * distance;
        context.beginPath();
        context.moveTo(sx, sy);
        context.lineTo(sx - Math.cos(shardAngle) * 3, sy - Math.sin(shardAngle) * 3);
        context.strokeStyle = "#ffd34e";
        context.lineWidth = 1.8;
        context.globalAlpha = fade * (0.9 - burst * 0.25);
        context.stroke();
      }
      context.restore();
    }
    context.restore();
  }

  function emitTrail(dx, dy) {
    trailParticles.push({
      // Start just beyond the round rear edge of the robot.
      x: player.x - dx * 14,
      y: player.y - dy * 14,
      dx,
      dy,
      age: 0
    });
    if (trailParticles.length > 12) trailParticles.shift();
  }

  async function initializeRustPreview() {
    const bridge = window.KnowcraftGameRustBridge;
    if (!bridge) return;

    const panel = document.createElement("section");
    panel.id = "knowcraft-rust-preview";
    panel.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:100000;width:244px;padding:10px;border:1px solid rgba(148,163,184,.45);border-radius:10px;background:rgba(8,15,26,.94);color:#e8eef8;font:12px system-ui,sans-serif;pointer-events:none;box-shadow:0 8px 30px rgba(0,0,0,.35)";
    const heading = document.createElement("div");
    heading.textContent = "Rust + WebGPU preview";
    heading.style.cssText = "font-weight:700;margin-bottom:7px";
    const toolbar = document.createElement("div");
    toolbar.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px";
    const diagnosticsButton = document.createElement("button");
    diagnosticsButton.type = "button";
    diagnosticsButton.textContent = "Скопировать отчёт";
    diagnosticsButton.style.cssText = "pointer-events:auto;padding:5px 8px;border:1px solid rgba(148,163,184,.5);border-radius:6px;background:#1d3555;color:#e8eef8;font:600 11px system-ui,sans-serif;cursor:pointer";
    diagnosticsButton.addEventListener("click", async () => {
      const originalLabel = diagnosticsButton.textContent;
      try {
        const report = JSON.stringify(collectGameDiagnostics(), null, 2);
        await navigator.clipboard.writeText(report);
        diagnosticsButton.textContent = "Скопировано!";
      } catch (error) {
        diagnosticsButton.textContent = "Ошибка копирования";
        console.warn("[Knowcraft diagnostics] Clipboard copy failed:", error);
      }
      window.setTimeout(() => { diagnosticsButton.textContent = originalLabel; }, 1800);
    });
    toolbar.append(diagnosticsButton);
    const canvas = document.createElement("canvas");
    canvas.id = "knowcraft-rust-preview-canvas";
    canvas.width = 256;
    canvas.height = 256;
    canvas.style.cssText = "display:block;width:224px;height:224px;image-rendering:pixelated;background:#111b35;border-radius:5px";
    const status = document.createElement("div");
    rustPreviewStatus = status;
    status.textContent = "Подготовка текстур и WASM…";
    status.style.cssText = "margin-top:7px;line-height:1.4;color:#b9c8e8";
    panel.append(heading, toolbar, canvas, status);
    document.body.append(panel);

    if (!window.navigator?.gpu) {
      status.textContent = "WebGPU недоступен. Основная игра продолжает работать через Canvas 2D.";
      return;
    }

    try {
      const atlas = bridge.getTextureAtlas();
      const wasm = await import("/static/rust-renderer/pkg/rust_renderer.js");
      await wasm.default();
      rustPreviewRenderer = await wasm.WebGpuRenderer.create(
        canvas.id, atlas.pixels, atlas.width, atlas.height, atlas.rects
      );
      window.KnowcraftRustPreview = rustPreviewRenderer;
      renderRustPreviewFrame();
    } catch (error) {
      console.error("Knowcraft Rust preview failed:", error);
      status.textContent = "Ошибка Rust/WebGPU: " + (error?.message || String(error));
    }
  }

  async function initializeTileWorld() {
    const entityModule = await import("/static/worlds/2d/world-entities.js?v=world-entities-6");
    const entityRegistry = entityModule.createWorldEntityRegistry();
    const api = window.KnowcraftTileWorld;
    if (!api?.TextureLoader || !api?.TileDefinition || !api?.TileRegistry || !api?.TileMap || !api?.TileRenderer || !api?.TileVariationGenerator || !api?.TileNavigation) {
      throw new Error("Tile World Core modules are not available");
    }
    const loader = api.TextureLoader.createTextureLoader();
    const entityDefinitions = entityRegistry.list();
    const textureSources = [...new Set(entityDefinitions
      .map(entity => entity.texture?.src)
      .filter(Boolean))];
    const loadedTextures = new Map(await Promise.all(textureSources.map(async src => [
      src,
      await loader.load(src + "?v=entity-textures-1")
    ])));
    explorerImage = new Image();
    explorerImage.onload = resize;
    explorerImage.src = "/static/worlds/2d/characters/explorer.svg?v=explorer-topdown-1";
    const registry = api.TileRegistry.createRegistry();
    entityDefinitions.forEach(entity => {
      const source = entity.texture;
      if (!source) return;
      const texture = loadedTextures.get(source.src);
      registry.register(api.TileDefinition.create({
        id: entity.id,
        texture,
        sourceX: source.sourceX || 0,
        sourceY: source.sourceY || 0,
        width: source.width,
        height: source.height,
        repeat: source.repeat,
        appearance: entity.appearance
      }));
    });
    const map = api.TileMap.create({ tileWidth: TILE_SIZE, tileHeight: TILE_SIZE });
    // Keep the explorer on the original earth tile, away from scattered rock.
    map.setTile(0, 0, "earth", "ground");
    const navigation = api.TileNavigation.createNavigation({
      map,
      entityRegistry,
      defaultTileIdAt: tileIdFor
    });
    tileWorld = {
      map,
      registry,
      variationProvider: api.TileVariationGenerator.create({ seed: 20261216 }),
      renderer: api.TileRenderer.createRenderer({ background: GROUND_COLOR }),
      entityRegistry,
      navigation
    };

    // Expose read-only world data to the experimental Rust renderer without
    // changing the production Canvas 2D render path.
    const rustTileAdapter = window.KnowcraftRustTileAdapter;
    if (rustTileAdapter) {
      let rustTextureAtlas = null;
      window.KnowcraftGameRustBridge = Object.freeze({
        getTextureAtlas() {
          if (!rustTextureAtlas) rustTextureAtlas = rustTileAdapter.createTextureAtlas(tileWorld.registry);
          return rustTextureAtlas;
        },
        collectGroundChunk(chunkX, chunkY) {
          return rustTileAdapter.collectChunk(tileWorld.map, chunkX, chunkY, {
            layerName: "ground",
            defaultTileId: "earth",
            defaultTileIdAt: tileIdFor,
            seed: 20261216
          });
        },
        collectSceneChunk(chunkX, chunkY) {
          return rustTileAdapter.collectSceneChunk(tileWorld.map, chunkX, chunkY, {
            layerName: "ground",
            defaultTileId: "earth",
            defaultTileIdAt: tileIdFor,
            seed: 20261216
          });
        },
        getMapRevision() {
          return tileWorld.map.revision;
        }
      });
    }
    resize();
    if (new URLSearchParams(window.location.search).get("rust-preview") === "1") {
      void initializeRustPreview();
    }
  }

  function drawUI(width, height) {
    if (!uiContext) return;
    uiContext.clearRect(0, 0, width, height);
    uiContext.save();
    uiContext.font = "600 11px system-ui, sans-serif";
    uiContext.textAlign = "left";
    uiContext.textBaseline = "middle";
    const performanceMetrics = [
      { text: `LOOP: ${currentFps}`, color: currentFps >= 50 ? "#65e6a1" : currentFps >= 30 ? "#ffd166" : "#ff6b6b" },
      { text: `WORLD: ${renderFps}`, color: renderFps === 0 ? "#aab7c4" : renderFps >= 50 ? "#65e6a1" : renderFps >= 30 ? "#ffd166" : "#ff6b6b" },
      { text: `DRAW: ${renderTimeMs.toFixed(1)} ms`, color: !renderSampleHasFrames ? "#aab7c4" : renderTimeMs <= 8 ? "#65e6a1" : renderTimeMs <= 16.7 ? "#ffd166" : "#ff6b6b" },
      { text: lastObstacleRenderStats
          ? `OBS: ${lastObstacleRenderStats.cacheHit ? "SC" : "SB"} SH${lastObstacleRenderStats.shadowCacheHit ? "H" : "B"} DR${lastObstacleRenderStats.drawableCacheHit ? "H" : "B"} F${lastObstacleRenderStats.drawableFallbackItems || 0}/${lastObstacleRenderStats.shadowFallbackGroups || 0} P${lastObstacleRenderStats.prepareMs.toFixed(1)} S${lastObstacleRenderStats.shadowMs.toFixed(1)} D${lastObstacleRenderStats.drawableMs.toFixed(1)}`
          : "OBS: --", color: "#9ed8ff" }
    ];
    const metricGap = 12;
    const metricsWidth = performanceMetrics.reduce((total, metric) =>
      total + uiContext.measureText(metric.text).width, 0) + metricGap * (performanceMetrics.length - 1);
    uiContext.fillStyle = "rgba(8, 15, 22, 0.88)";
    uiContext.beginPath();
    uiContext.roundRect(7, 7, metricsWidth + 16, 23, 6);
    uiContext.fill();
    let metricX = 15;
    for (const metric of performanceMetrics) {
      uiContext.fillStyle = metric.color;
      uiContext.fillText(metric.text, metricX, 18.5);
      metricX += uiContext.measureText(metric.text).width + metricGap;
    }
    uiContext.restore();

    // Keep world coordinates on the independent UI canvas.
    const tileX = Math.floor(player.x / TILE_SIZE);
    const tileY = Math.floor(player.y / TILE_SIZE);
    const coordinateText = `${tileX}:${tileY}`;
    uiContext.save();
    uiContext.font = "600 12px system-ui, sans-serif";
    uiContext.textBaseline = "middle";
    const textWidth = uiContext.measureText(coordinateText).width;
    const panelX = 10;
    const panelY = height - 30;
    uiContext.fillStyle = "rgba(15, 20, 24, 0.72)";
    uiContext.beginPath();
    uiContext.roundRect(panelX, panelY, textWidth + 18, 20, 6);
    uiContext.fill();
    uiContext.fillStyle = "#e8f7fa";
    uiContext.fillText(coordinateText, panelX + 9, panelY + 10);
    uiContext.restore();

    drawMiningStatus(width, height);
  }

  function resizeUI() {
    if (!uiContext || !activeViewport) return;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const ratio = getViewportPixelRatio(width, height);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    let backingStoreChanged = primaryRenderSurface.uiRenderScale !== ratio;
    for (const layerCanvas of [obstacleBackCanvas, obstacleFrontCanvas, uiCanvas]) {
      if (layerCanvas.width !== pixelWidth || layerCanvas.height !== pixelHeight) {
        layerCanvas.width = pixelWidth;
        layerCanvas.height = pixelHeight;
        backingStoreChanged = true;
      }
    }
    if (backingStoreChanged) {
      if (obstacleBackContext) obstacleBackContext.setTransform(ratio, 0, 0, ratio, 0, 0);
      if (obstacleFrontContext) obstacleFrontContext.setTransform(ratio, 0, 0, ratio, 0, 0);
      uiContext.setTransform(ratio, 0, 0, ratio, 0, 0);
      primaryRenderSurface.uiRenderScale = ratio;
    }
    drawUI(width, height);
  }

  function renderRustPreviewFrame() {
    if (!rustPreviewRenderer) return;
    const bridge = window.KnowcraftGameRustBridge;
    if (!bridge) return;

    const centerX = Math.floor(player.x / GROUND_CHUNK_SIZE);
    const centerY = Math.floor(player.y / GROUND_CHUNK_SIZE);
    const mapRevision = bridge.getMapRevision();
    if (centerX !== rustPreviewCenterX || centerY !== rustPreviewCenterY ||
        mapRevision !== rustPreviewLastMapRevision) {
      const nextKeys = new Set();
      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          const chunkX = centerX + offsetX;
          const chunkY = centerY + offsetY;
          const key = chunkX + ":" + chunkY;
          const chunk = bridge.collectSceneChunk(chunkX, chunkY);
          rustPreviewRenderer.upsertSceneChunk(chunkX, chunkY, chunk.revision, chunk.records);
          nextKeys.add(key);
        }
      }
      for (const key of rustPreviewChunkKeys) {
        if (nextKeys.has(key)) continue;
        const [chunkX, chunkY] = key.split(":").map(Number);
        rustPreviewRenderer.removeChunk(chunkX, chunkY);
      }
      rustPreviewChunkKeys = nextKeys;
      rustPreviewCenterX = centerX;
      rustPreviewCenterY = centerY;
      rustPreviewLastMapRevision = mapRevision;
    }

    const viewSize = GROUND_CHUNK_SIZE * 3;
    rustPreviewRenderer.render(
      player.x - viewSize / 2,
      player.y - viewSize / 2,
      viewSize,
      viewSize
    );
    if (rustPreviewStatus) {
      rustPreviewStatus.textContent = "Центр " + centerX + ":" + centerY +
        " · GPU chunks: " + rustPreviewRenderer.chunkCount;
    }
  }

  function resize() {
    if (zoomed && zoomViewport) {
      zoomViewport.render();
      renderRustPreviewFrame();
      return;
    }
    if (!activeViewport || !primaryRenderSurface) return;
    renderViewport(primaryRenderSurface);
    renderRustPreviewFrame();
  }

  function isTypingTarget(target) {
    return target instanceof HTMLElement && (
      target.isContentEditable ||
      /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
    );
  }

  function freezeMovementForMining() {
    pressedKeys.clear();
    settling = false;
    collisionReturn = null;
  }

  function setMiningMode(nextMode) {
    if (nextMode !== "off") freezeMovementForMining();
    miningMode = nextMode;
    const now = Date.now();
    if (nextMode === "preparing" || nextMode === "disabling") {
      miningTransitionDuration = MINING_TRANSITION_DURATION;
      miningTransitionEndsAt = now + MINING_TRANSITION_DURATION * 1000;
    } else if (nextMode === "active") {
      miningTransitionEndsAt = 0;
      startMining();
      nextMiningAt = now + MINING_INTERVAL * 1000;
    } else {
      miningTransitionEndsAt = 0;
      nextMiningAt = 0;
    }
    startMovementLoop();
    resize();
  }

  function toggleMiningMode() {
    if (miningMode === "off") {
      setMiningMode("preparing");
    } else if (miningMode === "preparing") {
      const preparedSeconds = Math.max(0, Math.min(
        MINING_TRANSITION_DURATION,
        (Date.now() - (miningTransitionEndsAt - MINING_TRANSITION_DURATION * 1000)) / 1000
      ));
      if (preparedSeconds === 0) {
        stopMiningImmediately();
      } else {
        freezeMovementForMining();
        miningMode = "disabling";
        miningTransitionDuration = preparedSeconds;
        miningTransitionEndsAt = Date.now() + preparedSeconds * 1000;
        nextMiningAt = Number.POSITIVE_INFINITY;
        startMovementLoop();
        resize();
      }
    } else if (miningMode === "active") {
      setMiningMode("disabling");
    } else {
      setMiningMode("preparing");
    }
  }

  function stopMiningImmediately() {
    miningMode = "off";
    miningTransitionEndsAt = 0;
    miningTransitionDuration = MINING_TRANSITION_DURATION;
    nextMiningAt = 0;
    // Clear the previous mining status immediately; otherwise the canvas can
    // retain the last "disabling" frame after the mode has switched off.
    resize();
  }

  function stopMovementLoop() {
    if (movementFrame) cancelAnimationFrame(movementFrame);
    movementFrame = 0;
    previousFrameTime = 0;
  }

  function prepareTileSnap() {
    const centerFor = (position, direction) => {
      const tilePosition = (position - TILE_SIZE / 2) / TILE_SIZE;
      if (direction > 0.001) return (Math.floor(tilePosition) + 1) * TILE_SIZE + TILE_SIZE / 2;
      if (direction < -0.001) return (Math.ceil(tilePosition) - 1) * TILE_SIZE + TILE_SIZE / 2;
      return Math.round(tilePosition) * TILE_SIZE + TILE_SIZE / 2;
    };
    settleTargetX = centerFor(player.x, lastMoveDx);
    settleTargetY = centerFor(player.y, lastMoveDy);
    if (tileWorld?.navigation && !tileWorld.navigation.isTileWalkable(
      Math.floor(settleTargetX / TILE_SIZE), Math.floor(settleTargetY / TILE_SIZE)
    )) {
      settleTargetX = Math.floor(player.x / TILE_SIZE) * TILE_SIZE + TILE_SIZE / 2;
      settleTargetY = Math.floor(player.y / TILE_SIZE) * TILE_SIZE + TILE_SIZE / 2;
    }
    settling = Math.hypot(settleTargetX - player.x, settleTargetY - player.y) > 0.75;
    if (!settling) {
      player.x = settleTargetX;
      player.y = settleTargetY;
    }
  }

  function movementTick(timestamp) {
    movementFrame = 0;
    fpsSampleFrames += 1;
    if (modalPaused) {
      previousFrameTime = 0;
      return;
    }
    if (!isActive()) {
      trailParticles.length = 0;
      scanRipples.length = 0;
      collisionReturn = null;
      previousFrameTime = 0;
      return;
    }
    if (pressedKeys.size === 0 && !settling && !collisionReturn && !scanHeld && miningMode === "off" && trailParticles.length === 0 && scanRipples.length === 0 && miningEffects.length === 0) {
      previousFrameTime = 0;
      return;
    }
    const delta = previousFrameTime ? Math.min((timestamp - previousFrameTime) / 1000, 0.05) : 0;
    previousFrameTime = timestamp;
    const miningNow = Date.now();
    if ((miningMode === "preparing" || miningMode === "disabling") && miningNow >= miningTransitionEndsAt) {
      if (miningMode === "preparing") {
        miningMode = "active";
        miningTransitionEndsAt = 0;
        startMining();
        nextMiningAt = miningNow + MINING_INTERVAL * 1000;
      } else stopMiningImmediately();
    } else if (miningMode === "active" && miningNow >= nextMiningAt) {
      startMining();
      nextMiningAt = miningNow + MINING_INTERVAL * 1000;
    }
    let dx = 0;
    let dy = 0;
    if (pressedKeys.has("a")) dx -= 1;
    if (pressedKeys.has("d")) dx += 1;
    if (pressedKeys.has("w")) dy -= 1;
    if (pressedKeys.has("s")) dy += 1;

    let settleDistance = 0;
    const collisionReturning = Boolean(collisionReturn);
    const hasMovementInput = Boolean(dx || dy);
    if (collisionReturning) {
      dx = collisionReturn.x - player.x;
      dy = collisionReturn.y - player.y;
      settleDistance = Math.hypot(dx, dy);
    } else if (dx || dy) {
      const inputLength = Math.hypot(dx, dy);
      const inputX = dx / inputLength;
      const inputY = dy / inputLength;
      if (collisionBlockedDirection &&
          inputX * collisionBlockedDirection.x + inputY * collisionBlockedDirection.y > 0.98) {
        dx = 0;
        dy = 0;
      } else {
        collisionBlockedDirection = null;
      }
    } else {
      collisionBlockedDirection = null;
    }

    if (!collisionReturning && (dx || dy)) {
      settling = false;
      const inputLength = Math.hypot(dx, dy);
      lastMoveDx = dx / inputLength;
      lastMoveDy = dy / inputLength;
    } else if (!collisionReturning && !scanHeld && settling) {
      // Keep the snap target fixed: move forward into the next tile,
      // while correcting only the sideways offset toward its center.
      dx = settleTargetX - player.x;
      dy = settleTargetY - player.y;
      settleDistance = Math.hypot(dx, dy);
      if (settleDistance <= 0.75) {
        player.x = settleTargetX;
        player.y = settleTargetY;
        settling = false;
        dx = 0;
        dy = 0;
      }
    }

    let expiredEffects = false;
    for (let i = trailParticles.length - 1; i >= 0; i -= 1) {
      trailParticles[i].age += delta;
      if (trailParticles[i].age >= TRAIL_LIFETIME) {
        trailParticles.splice(i, 1);
        expiredEffects = true;
      }
    }
    if (scanHeld) {
      scanProgress = Math.min(SCAN_DURATION, scanProgress + delta);
      if (scanProgress >= SCAN_DURATION && scanTarget) {
        inspectedEntity = scanTarget;
        scanTarget = null;
        if (inspectTimeout) window.clearTimeout(inspectTimeout);
        inspectTimeout = window.setTimeout(() => {
          inspectedEntity = null;
          inspectTimeout = 0;
          resize();
        }, 3600);
      }
      scanClock += delta;
      while (scanClock >= SCAN_INTERVAL) {
        emitScan();
        scanClock -= SCAN_INTERVAL;
      }
    }
    for (let i = scanRipples.length - 1; i >= 0; i -= 1) {
      scanRipples[i].age += delta;
      if (scanRipples[i].age >= SCAN_LIFETIME) {
        scanRipples.splice(i, 1);
        expiredEffects = true;
      }
    }
    for (let i = miningEffects.length - 1; i >= 0; i -= 1) {
      const effect = miningEffects[i];
      effect.age += delta;
      expiredEffects = true;
      // The tile is removed as soon as its final hit point is consumed.
      // Keep the lightning and debris animation purely visual.
      if (effect.age >= MINING_EFFECT_LIFETIME) {
        miningEffects.splice(i, 1);
        expiredEffects = true;
      }
    }
    if (dx || dy) {
      const length = Math.hypot(dx, dy);
      dx /= length;
      dy /= length;
      movementPhase += delta * 11;
      const travel = collisionReturning
        ? Math.min(MOVE_SPEED * delta * 1.35, settleDistance)
        : settling
          ? Math.min(MOVE_SPEED * delta, settleDistance)
          : MOVE_SPEED * delta;
      const nextX = player.x + dx * travel;
      const nextY = player.y + dy * travel;

      if (collisionReturning) {
        // Recoil smoothly to the center of the tile without changing facing.
        player.x = nextX;
        player.y = nextY;
        if (travel >= settleDistance - 0.001) {
          player.x = collisionReturn.x;
          player.y = collisionReturn.y;
          collisionReturn = null;
        }
      } else {
        const nextTileX = Math.floor(nextX / TILE_SIZE);
        const nextTileY = Math.floor(nextY / TILE_SIZE);
        const currentTileX = Math.floor(player.x / TILE_SIZE);
        const currentTileY = Math.floor(player.y / TILE_SIZE);
        const entersAnotherTile = nextTileX !== currentTileX || nextTileY !== currentTileY;
        if (entersAnotherTile && tileWorld?.navigation &&
            !tileWorld.navigation.isTileWalkable(nextTileX, nextTileY)) {
          // Bump into the obstacle, then recoil to the center of this tile.
          // Keep the attempted direction latched until the player releases or changes it.
          const tileCenterX = currentTileX * TILE_SIZE + TILE_SIZE / 2;
          const tileCenterY = currentTileY * TILE_SIZE + TILE_SIZE / 2;
          // Preserve the last valid facing direction while recoiling from the obstacle.
          collisionBlockedDirection = { x: dx, y: dy };
          collisionReturn = { x: tileCenterX, y: tileCenterY };
          settling = false;
        } else {
          player.x = nextX;
          player.y = nextY;
          if (hasMovementInput) {
            player.facingAngle = Math.atan2(-dx, dy);
          }
        }
      }
      try { localStorage.setItem(DIRECTION_STORAGE_KEY, String(player.facingAngle)); }
      catch (_) { /* Storage may be unavailable. */ }
      trailClock += delta;
      while (trailClock >= 0.055) {
        emitTrail(dx, dy);
        trailClock -= 0.055;
      }
      if (!collisionReturning && settling && travel >= settleDistance) {
        player.x = settleTargetX;
        player.y = settleTargetY;
        settling = false;
      }
      resize();
    } else if (trailParticles.length || scanRipples.length || miningEffects.length || expiredEffects) {
      // World effects still require a world redraw; the mining indicator does not.
      resize();
    } else if (miningMode !== "off") {
      // Progress-only UI frames update the transparent overlay without repainting the world.
      resizeUI();
    }
    movementFrame = requestAnimationFrame(movementTick);
  }

  function startMovementLoop() {
    if (!modalPaused && !movementFrame && (pressedKeys.size || settling || collisionReturn || scanHeld || miningMode !== "off" || trailParticles.length || scanRipples.length || miningEffects.length) && isActive()) {
      movementFrame = requestAnimationFrame(movementTick);
    }
  }

  function inspectCurrentTile() {
    if (!tileWorld?.entityRegistry) return null;

    // The robot's forward vector follows the same angle convention as its sprite
    // and scan animation. Inspect the adjacent tile in that direction, including
    // diagonal neighbors when the robot is facing diagonally.
    const forwardX = -Math.sin(player.facingAngle);
    const forwardY = Math.cos(player.facingAngle);
    const directionX = Math.abs(forwardX) > 0.25 ? Math.sign(forwardX) : 0;
    const directionY = Math.abs(forwardY) > 0.25 ? Math.sign(forwardY) : 0;
    const tileX = Math.floor(player.x / TILE_SIZE) + directionX;
    const tileY = Math.floor(player.y / TILE_SIZE) + directionY;

    const storedTile = tileWorld.map.getTile(tileX, tileY, "ground");
    const entityId = typeof storedTile === "string"
      ? storedTile
      : storedTile?.id || storedTile?.tileId || tileIdFor(tileX, tileY);
    const entity = tileWorld.entityRegistry.get(entityId) || {
      name: "Неизвестная сущность",
      description: "Для этого участка мира пока нет описания."
    };
    const maxHitPoints = getTileMaxDurability(tileX, tileY, entityId, entity);
    const durabilityKey = `${tileX}:${tileY}`;
    const currentHitPoints = entityDurability.has(durabilityKey)
      ? entityDurability.get(durabilityKey)
      : maxHitPoints;
    return { ...entity, tileX, tileY, maxHitPoints, currentHitPoints };
  }

  function movementKey(event) {
    const codeMap = { KeyW: "w", KeyA: "a", KeyS: "s", KeyD: "d" };
    if (codeMap[event.code]) return codeMap[event.code];
    const key = String(event.key || "").toLowerCase();
    return ["w", "a", "s", "d"].includes(key) ? key : "";
  }

  // Capture at window level so the expanded overlay and its focused close button
  // cannot prevent the game from receiving movement keys. Use physical key codes
  // so WASD also works with non-English keyboard layouts.
  window.addEventListener("keydown", event => {
    if (!zoomed || !isActive() || isTypingTarget(event.target)) return;
    if (event.code === "KeyZ") {
      event.preventDefault();
      if (!event.repeat) toggleMiningMode();
      return;
    }
    if (event.code === "KeyE") {
      event.preventDefault();
      if (!event.repeat) {
        scanHeld = true;
        scanClock = 0;
        scanProgress = 0;
        inspectedEntity = null;
        scanTarget = inspectCurrentTile();
        if (inspectTimeout) {
          window.clearTimeout(inspectTimeout);
          inspectTimeout = 0;
        }
        emitScan();
        startMovementLoop();
      }
      return;
    }
    const key = movementKey(event);
    if (!key) return;
    event.preventDefault();
    if (miningMode !== "off") return;
    pressedKeys.add(key);
    // Turn immediately on input, even if the key is released before the next
    // animation frame or the attempted step is blocked by an obstacle.
    let facingX = 0;
    let facingY = 0;
    if (pressedKeys.has("a")) facingX -= 1;
    if (pressedKeys.has("d")) facingX += 1;
    if (pressedKeys.has("w")) facingY -= 1;
    if (pressedKeys.has("s")) facingY += 1;
    if (facingX || facingY) {
      const facingLength = Math.hypot(facingX, facingY);
      lastMoveDx = facingX / facingLength;
      lastMoveDy = facingY / facingLength;
      player.facingAngle = Math.atan2(-facingX, facingY);
      try { localStorage.setItem(DIRECTION_STORAGE_KEY, String(player.facingAngle)); }
      catch (_) { /* Storage may be unavailable. */ }
    }
    startMovementLoop();
  }, true);

  window.addEventListener("keyup", event => {
    if (!zoomed) return;
    if (event.code === "KeyZ") return;
    if (event.code === "KeyE") {
      scanHeld = false;
      scanClock = 0;
      scanProgress = 0;
      scanTarget = null;
      // Scanning is a visual action only; it must never move or snap the robot.
      startMovementLoop();
      return;
    }
    const key = movementKey(event);
    if (!key) return;
    pressedKeys.delete(key);
    if (!pressedKeys.size) {
      // A blocked direction must not remain latched after the player releases
      // all movement keys; otherwise the next attempt in that direction can
      // be rejected before the movement loop gets a chance to clear the latch.
      collisionBlockedDirection = null;
      prepareTileSnap();
      startMovementLoop();
    }
  }, true);

  window.addEventListener("blur", () => {
    pressedKeys.clear();
    settling = false;
    stopMiningImmediately();
    scanHeld = false;
    scanClock = 0;
    scanProgress = 0;
    scanTarget = null;
    stopMovementLoop();
  });

  window.addEventListener("knowcraft:current-world-change", event => {
    if (event.detail?.worldId !== "topdown-2d") {
      pressedKeys.clear();
      settling = false;
      stopMiningImmediately();
      scanHeld = false;
      scanClock = 0;
      scanProgress = 0;
      scanTarget = null;
      stopMovementLoop();
    }
  });

  function syncModalPause(open, detail = {}) {
    const modals = Array.isArray(detail.modals)
      ? detail.modals
      : (open && window.AppModalManager ? window.AppModalManager.getOpenModals() : []);
    const modalContent = gameFrame || canvas;
    const nextPaused = Boolean(open && (window.AppModalManager?.hasBlockingModal
      ? window.AppModalManager.hasBlockingModal(modalContent, modals)
      : modals.some(modal => modal !== modalContent && !modal.contains(modalContent))));
    if (nextPaused === modalPaused) return;
    modalPaused = nextPaused;
    if (modalPaused) {
      pressedKeys.clear();
      settling = false;
      collisionReturn = null;
      stopMiningImmediately();
      scanHeld = false;
      scanClock = 0;
      scanProgress = 0;
      scanTarget = null;
      trailParticles.length = 0;
      scanRipples.length = 0;
      miningEffects.length = 0;
      stopMovementLoop();
      stopFpsCounter();
    } else {
      previousFrameTime = 0;
      startFpsCounter();
    }
  }

  if (window.AppModalManager) {
    window.AppModalManager.subscribe(syncModalPause);
    syncModalPause(window.AppModalManager.isOpen());
  }

  function createOverlay() {
    overlay = document.createElement("div");
    overlay.className = "island-zoom-overlay";
    overlay.dataset.worldViewport = "topdown-2d";
    overlay.hidden = true;
    gameFrame = document.createElement("div");
    gameFrame.className = "island-game-frame";
    gameFrame.dataset.gameFrame = "topdown-2d";
    zoomCanvas = document.createElement("canvas");
    zoomCanvas.className = "island-viewport-canvas";
    zoomCanvas.setAttribute("aria-label", "Новый мир, увеличенный вид сверху");
    zoomViewport = createViewport(zoomCanvas);
    overlay.dataset.appModal = "";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "Новый мир");
    const close = document.createElement("button");
    close.className = "island-zoom-close";
    close.type = "button";
    close.setAttribute("aria-label", IS_STANDALONE_GAME ? "Вернуться на сайт" : "Закрыть мир");
    if (IS_STANDALONE_GAME) close.textContent = "↩";
    gameFrame.append(zoomCanvas, zoomViewport.uiCanvas);
    overlay.append(close, gameFrame);
    document.body.append(overlay);
    close.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      closeZoom();
    });
    overlay.addEventListener("pointerdown", event => {
      if (event.target === overlay) closeZoom();
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && zoomed) {
        event.preventDefault();
        closeZoom();
      }
    });
    if ("ResizeObserver" in window) {
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(overlay);
      resizeObserver.observe(gameFrame);
    }
  }

  function openZoom() {
    if (!overlay) createOverlay();
    zoomed = true;
    if (!IS_STANDALONE_GAME) {
      try { localStorage.setItem(ZOOM_STORAGE_KEY, "true"); } catch (_) { /* Storage may be unavailable. */ }
    }
    overlay.hidden = false;
    overlay.setAttribute("aria-modal", "true");
    // The compact canvas stays in its own host. The modal gets an independent
    // render surface backed by the same world state and shared tile/chunk data.
    activeViewport = gameFrame;
    if (window.AppModalManager) window.AppModalManager.open(overlay);
    document.body.classList.add("island-zoom-open");

    // The modal can be restored during startup while the page is still
    // applying its persisted layout. Redraw after the frame has a real size,
    // not only during the synchronous open call.
    resize();
    requestAnimationFrame(() => {
      if (!zoomed || !gameFrame?.isConnected) return;
      resize();
      requestAnimationFrame(() => {
        if (zoomed && gameFrame?.isConnected) resize();
      });
    });
    overlay.querySelector("button")?.focus();
  }

  function closeZoom() {
    if (IS_STANDALONE_GAME) {
      try { localStorage.removeItem(ZOOM_STORAGE_KEY); } catch (_) { /* Storage may be unavailable. */ }
      window.location.replace("/");
      return;
    }
    if (!zoomed || !overlay) return;

    // Hide the overlay first. Closing must remain visible even if canvas
    // reparenting, modal-manager notifications, or redraws fail afterwards.
    zoomed = false;
    try { localStorage.removeItem(ZOOM_STORAGE_KEY); } catch (_) { /* Storage may be unavailable. */ }
    overlay.hidden = true;
    overlay.classList.remove("is-open");
    overlay.removeAttribute("aria-modal");
    document.body.classList.remove("island-zoom-open");

    activeViewport = holder;

    // The manager notifies other systems; it must not be able to prevent
    // the overlay from closing if one of its subscribers throws.
    try {
      if (window.AppModalManager) window.AppModalManager.close(overlay);
    } catch (error) {
      console.error("[2D world] Modal manager close failed:", error);
    }

    pressedKeys.clear();
    settling = false;
    collisionReturn = null;
    miningMode = "off";
    miningTransitionEndsAt = 0;
    miningTransitionDuration = MINING_TRANSITION_DURATION;
    nextMiningAt = 0;
    scanHeld = false;
    scanClock = 0;
    scanProgress = 0;
    scanTarget = null;
    inspectedEntity = null;
    stopMovementLoop();

    // Redraw the compact viewport from the same world state. The modal's
    // independent canvas remains mounted and is not moved or resized.
    try {
      resize();
    } catch (error) {
      console.error("[2D world] Redraw after closing failed:", error);
    }
    holder.querySelector(".sidebar-island-expand")?.focus();
  }

  document.addEventListener("click", event => {
    const button = event.target instanceof Element
      ? event.target.closest(".sidebar-island-expand")
      : null;
    if (!button || !isActive()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openZoom();
  }, true);

  if ("ResizeObserver" in window) {
    hostResizeObserver = new ResizeObserver(resize);
    hostResizeObserver.observe(holder);
    const observer = new ResizeObserver(() => {
      if (!zoomed) resize();
    });
    observer.observe(holder);
  }
  window.addEventListener("resize", resize, { passive: true });

  function setProgrammerHost(host) {
    // The programmer initializes its host with null on page load. Do not
    // interpret that layout reset as a request to close the player's zoomed world.
    if (zoomed) {
      if (host instanceof HTMLElement) closeZoom();
      else {
        resize();
        return;
      }
    }
    const nextViewport = host instanceof HTMLElement ? host : holder;
    if (hostResizeObserver && activeViewport) hostResizeObserver.unobserve(activeViewport);
    activeViewport = nextViewport;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    if (nextViewport === holder) {
      holder.insertBefore(canvas, originalNextSibling);
      holder.insertBefore(uiCanvas, canvas.nextSibling);
    } else {
      nextViewport.append(canvas, uiCanvas);
    }
    if (hostResizeObserver) hostResizeObserver.observe(activeViewport);
    resize();
  }

  function collectGameDiagnostics() {
    const rect = canvas.getBoundingClientRect();
    const stats = lastObstacleRenderStats || {};
    return {
      capturedAt: new Date().toISOString(),
      route: window.location.pathname + window.location.search,
      rustPreview: {
        requested: new URLSearchParams(window.location.search).get("rust-preview") === "1",
        webGpuAvailable: Boolean(window.navigator?.gpu),
        status: document.querySelector("#knowcraft-rust-preview div:last-child")?.textContent || "preview panel not created",
        canvas: (() => {
          const previewCanvas = document.getElementById("knowcraft-rust-preview-canvas");
          return previewCanvas ? {
            width: previewCanvas.width,
            height: previewCanvas.height,
            cssWidth: Math.round(previewCanvas.getBoundingClientRect().width),
            cssHeight: Math.round(previewCanvas.getBoundingClientRect().height)
          } : null;
        })(),
        rendererReady: Boolean(window.KnowcraftRustPreview),
        rendererProperties: window.KnowcraftRustPreview
          ? Object.keys(window.KnowcraftRustPreview)
          : []
      },
      metrics: {
        loopFps: currentFps,
        worldFps: renderFps,
        drawMs: Number(renderTimeMs.toFixed(2)),
        sampleHasFrames: renderSampleHasFrames
      },
      obstacles: {
        sceneCacheHit: Boolean(stats.cacheHit),
        shadowCacheHit: Boolean(stats.shadowCacheHit),
        drawableCacheHit: Boolean(stats.drawableCacheHit),
        drawableFallbackItems: stats.drawableFallbackItems || 0,
        shadowFallbackGroups: stats.shadowFallbackGroups || 0,
        shadowBitmapCount: stats.shadowBitmapCount || 0,
        drawableBitmapCount: stats.drawableBitmapCount || 0,
        prepareMs: Number((stats.prepareMs || 0).toFixed(2)),
        shadowMs: Number((stats.shadowMs || 0).toFixed(2)),
        drawableMs: Number((stats.drawableMs || 0).toFixed(2)),
        clusters: stats.clusters || 0,
        shadowGroups: stats.shadowGroups || 0,
        drawables: stats.drawables || 0
      },
      viewport: {
        cssWidth: Math.round(rect.width),
        cssHeight: Math.round(rect.height),
        pixelWidth: canvas.width,
        pixelHeight: canvas.height,
        pixelRatio: rect.width ? Number((canvas.width / rect.width).toFixed(2)) : 0
      },
      playerTile: {
        x: Math.floor(player.x / TILE_SIZE),
        y: Math.floor(player.y / TILE_SIZE)
      }
    };
  }

  const diagnosticsButton = document.getElementById("game-copy-diagnostics");
  if (diagnosticsButton) {
    diagnosticsButton.addEventListener("click", async () => {
      const originalLabel = diagnosticsButton.textContent;
      try {
        const report = JSON.stringify(collectGameDiagnostics(), null, 2);
        await navigator.clipboard.writeText(report);
        diagnosticsButton.textContent = "Скопировано!";
      } catch (error) {
        diagnosticsButton.textContent = "Не удалось скопировать";
        console.warn("[Knowcraft diagnostics] Clipboard copy failed:", error);
      }
      window.setTimeout(() => { diagnosticsButton.textContent = originalLabel; }, 1800);
    });
  }

  window.DevRoadmapTopDownWorld = window.DevRoadmapTopDownWorld || {};
  window.DevRoadmapTopDownWorld.setProgrammerHost = setProgrammerHost;
  window.DevRoadmapTopDownWorld.createViewport = createViewport;
  window.DevRoadmapTopDownWorld.renderTo = renderTo;

  function shouldRestoreExpandedView() {
    if (IS_STANDALONE_GAME) return true;
    try { return localStorage.getItem(ZOOM_STORAGE_KEY) === "true"; }
    catch (_) { return false; }
  }

  function restoreExpandedView() {
    if (!shouldRestoreExpandedView() || !isActive() || zoomed) return;
    requestAnimationFrame(() => {
      // The selected world can be restored after this module initializes.
      // Re-check both conditions in the animation frame before opening.
      if (shouldRestoreExpandedView() && isActive() && !zoomed) openZoom();
    });
  }

  window.addEventListener("knowcraft:current-world-change", event => {
    const active = IS_STANDALONE_GAME || event.detail?.worldId === "topdown-2d";
    canvas.hidden = !active;
    uiCanvas.hidden = !active;
    if (zoomed && !active) closeZoom();
    if (active) {
      if (!zoomed) requestAnimationFrame(resize);
      startFpsCounter();
      restoreExpandedView();
    } else stopFpsCounter();
  });
  canvas.hidden = !isActive();
  uiCanvas.hidden = !isActive();
  holder.classList.toggle("is-2d-world", isActive());
  requestAnimationFrame(resize);
  startFpsCounter();

  // The selected world may be restored asynchronously by the application.
  // Try immediately, on world selection, and after the browser finishes restoring
  // the page (deferred scripts and layout initializers may run in between).
  restoreExpandedView();
  window.addEventListener("pageshow", restoreExpandedView);

  initializeTileWorld().catch(error => {
    console.warn("[TileWorld] Could not load 2D world textures:", error);
  });
})();