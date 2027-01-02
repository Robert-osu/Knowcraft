// Building placement and per-tile collision.
// The building texture is rendered as one transparent PNG overlay above terrain
// and below the player. Coordinates and dimensions are expressed in world tiles.
export function createBuildingSystem({ tileSize, onReady, definitions: suppliedDefinitions, placements: suppliedPlacements, groupDefinitions: suppliedGroupDefinitions, groupPlacements: suppliedGroupPlacements } = {}) {
  const defaultDefinitions = {
    headquarters: {
      id: "headquarters",
      name: "Штаб",
      src: "/static/worlds/2d/headquarters/Isometric Sci-Fi Command Base-Photoroom.png",
      width: 6,
      height: 5,
      visualWidth: 8,
      // Integer tile used as the building's map/label center, independent of spawn points.
      centerPoint: { x: 3, y: 2 },
      // Direction comes from the shared sun angle; these values control only
      // the headquarters' shadow shape and strength.
      shadow: { opacity: 0.24, length: 0.28, flatten: 0.72, blur: 1.5, cropBottom: 0.37 },
      // Local tile coordinates (x = column, y = row) reserved for robot spawning.
      spawnPoints: [
        { x: 2, y: 3 },
        { x: 3, y: 3 }
      ],
      // Rows correspond to Y, columns to X. false cells remain walkable.
      collisionGrid: [
        [false, false, true,  true,  false, false],
        [true,  true,  true,  true,  true,  true ],
        [true,  true,  true,  true,  true,  true ],
        [false, false, false, false, false, false],
        [false, false, false, false, false, false]
      ],
      // true cells are composited after the robot; false cells stay behind it.
      // This is independent from collisionGrid: visual overlap never blocks movement.
      occlusionGrid: [
        [true,  true,  true,  true,  true,  true ],
        [true,  true,  true,  true,  true,  true ],
        [false, false, false, false, false, false],
        [false, false, false, false, false, false],
        [false, false, false, false, false, false]
      ]
    },
    terminal: {
      id: "terminal",
      name: "Терминал",
      src: "/static/worlds/2d/headquarters/terminal.png",
      // The logical footprint is 4x4, while the artwork remains 3x3.
      width: 4,
      height: 4,
      visualWidth: 3,
      // Keep the 3x3 artwork at its previous world position inside the larger footprint.
      visualOffsetX: 19 / 60,
      visualOffsetY: -0.5,
      // Reuse the shared sun-driven cast shadow; it falls opposite the light direction.
      shadow: { opacity: 0.34, length: 0.42, flatten: 0.58, blur: 2.0, cropBottom: 0.5 },
      // One vertical column of three animation frames.
      animation: { frames: 3, frameDurationMs: 1050 },
      // Collision is defined per tile; true cells below are blocked.
      collisionGrid: [
        [false, false, false, false],
        [false, true, true, false],
        [false, true, false, false],
        [false, false, false, false]
      ],
      // The open tile at local (2, 2) is the terminal entrance interaction point.
      interactionPoints: [
        { x: 2, y: 2, prompt: "Нажмите [Y], чтобы войти" }
      ],
      // The visible upper two rows stay in front of the robot.
      occlusionGrid: [
        [true, true, true, true],
        [true, true, true, true],
        [false, false, false, false],
        [false, false, false, false]
      ]
    }
  };

  const definitions = Object.freeze({ ...defaultDefinitions, ...(suppliedDefinitions || {}) });
  const defaultGroupDefinitions = {
    starting_base: {
      id: "starting_base",
      name: "Стартовая база",
      anchor: "headquarters",
      members: [
        { buildingId: "headquarters", offset: { x: 0, y: 0 } },
        { buildingId: "terminal", offset: { x: -3, y: 2 } }
      ]
    }
  };
  const groupDefinitions = {
    ...defaultGroupDefinitions,
    ...(suppliedGroupDefinitions || {})
  };
  const resolvedGroupPlacements = [];
  const groupInstances = [];
  for (const groupPlacement of suppliedGroupPlacements || []) {
    const group = groupDefinitions[groupPlacement.id];
    if (!group) throw new Error("Unknown building group: " + groupPlacement.id);
    if (!Number.isInteger(groupPlacement.x) || !Number.isInteger(groupPlacement.y)) {
      throw new TypeError("Building group anchor coordinates must be integer tile coordinates: " + groupPlacement.id);
    }
    if (!Array.isArray(group.members) || group.members.length === 0) {
      throw new TypeError("Building group must contain at least one member: " + groupPlacement.id);
    }
    const memberIds = new Set();
    const members = group.members.map(member => {
      const buildingId = String(member?.buildingId || "");
      const offset = member?.offset;
      if (!definitions[buildingId]) throw new Error("Unknown building in group " + group.id + ": " + buildingId);
      if (memberIds.has(buildingId)) throw new TypeError("Duplicate building in group " + group.id + ": " + buildingId);
      memberIds.add(buildingId);
      if (!Number.isInteger(offset?.x) || !Number.isInteger(offset?.y)) {
        throw new TypeError("Building group offsets must be integer tile coordinates: " + group.id + "/" + buildingId);
      }
      return Object.freeze({ buildingId, offset: Object.freeze({ x: offset.x, y: offset.y }) });
    });
    if (!memberIds.has(group.anchor)) {
      throw new TypeError("Building group anchor must be one of its members: " + group.id);
    }
    const anchorMember = members.find(member => member.buildingId === group.anchor);
    if (anchorMember.offset.x !== 0 || anchorMember.offset.y !== 0) {
      throw new TypeError("Building group anchor must have a zero offset: " + group.id);
    }
    const groupInstance = Object.freeze({
      id: group.id,
      name: group.name || group.id,
      anchor: group.anchor,
      x: groupPlacement.x,
      y: groupPlacement.y,
      ownerId: groupPlacement.ownerId ?? group.ownerId ?? null,
      controllerId: groupPlacement.controllerId ?? group.controllerId ?? null,
      controlMode: groupPlacement.controlMode ?? group.controlMode ?? "independent",
      members: Object.freeze(members)
    });
    groupInstances.push(groupInstance);
    for (const member of members) {
      resolvedGroupPlacements.push({
        id: member.buildingId,
        x: groupPlacement.x + member.offset.x,
        y: groupPlacement.y + member.offset.y,
        groupId: group.id,
        groupAnchor: group.anchor,
        offset: member.offset
      });
    }
  }
  const standalonePlacements = suppliedPlacements ||
    (suppliedGroupPlacements ? [] : [{ id: "headquarters", x: -3, y: -6 }]);
  const allPlacements = [...standalonePlacements, ...resolvedGroupPlacements];
  function createBuildingInstance(placement) {
    const definition = definitions[placement.id];
    if (!definition) throw new Error("Unknown building definition: " + placement.id);
    const width = Number(definition.width), height = Number(definition.height);
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
      throw new TypeError("Building width and height must be positive tile counts: " + placement.id);
    }
    for (const gridName of ["collisionGrid", "occlusionGrid"]) {
      const grid = definition[gridName];
      if (!Array.isArray(grid) || grid.length !== height ||
        grid.some(row => !Array.isArray(row) || row.length !== width ||
          row.some(cell => typeof cell !== "boolean"))) {
        throw new TypeError("Building " + gridName + " must be a " + width + "x" + height + " boolean grid: " + placement.id);
      }
    }
    if (!Number.isInteger(placement.x) || !Number.isInteger(placement.y)) {
      throw new TypeError("Building placement coordinates must be integer tile coordinates");
    }
    // Prefer a real robot interaction location over a geometric building center:
    // the terminal uses its entrance, other buildings use their first spawn point.
    const operationalCenter = definition.interactionPoints?.[0] || definition.spawnPoints?.[0];
    const centerPoint = definition.centerPoint || operationalCenter || {
      x: Math.floor(width / 2),
      y: Math.floor(height / 2)
    };
    if (!Number.isInteger(centerPoint.x) || !Number.isInteger(centerPoint.y) ||
        centerPoint.x < 0 || centerPoint.y < 0 ||
        centerPoint.x >= width || centerPoint.y >= height) {
      throw new TypeError("Building centerPoint must reference an integer tile inside the building footprint: " + placement.id);
    }
    const spawnPoints = definition.spawnPoints || [];
    if (!Array.isArray(spawnPoints) || spawnPoints.some(point =>
      !Number.isInteger(point?.x) || !Number.isInteger(point?.y) ||
      point.x < 0 || point.y < 0 || point.x >= width || point.y >= height ||
      definition.collisionGrid[point.y][point.x]
    )) {
      throw new TypeError("Building spawnPoints must reference walkable tiles inside the building footprint: " + placement.id);
    }
    const interactionPoints = definition.interactionPoints || [];
    if (!Array.isArray(interactionPoints) || interactionPoints.some(point =>
      !Number.isInteger(point?.x) || !Number.isInteger(point?.y) ||
      point.x < 0 || point.y < 0 || point.x >= width || point.y >= height ||
      definition.collisionGrid[point.y][point.x] || typeof point.prompt !== "string"
    )) {
      throw new TypeError("Building interactionPoints must reference walkable tiles inside the building footprint: " + placement.id);
    }
    return Object.freeze({
      definition, x: placement.x, y: placement.y,
      centerPoint: Object.freeze({ x: centerPoint.x, y: centerPoint.y }),
      groupId: placement.groupId || null,
      groupAnchor: placement.groupAnchor || null,
      offset: placement.offset ? Object.freeze({ ...placement.offset }) : null
    });
  }

  const instances = allPlacements.map(createBuildingInstance);

  const images = new Map();
  const imagePromises = new Map();
  const pendingImageRejectors = new Map();
  let destroyed = false;
  const shadowMasks = new Map();
  const buildingShadowBitmaps = new Map();
  const imageReadyPromises = [];
  const lighting = globalThis?.KnowcraftTileWorld?.Lighting || null;
  const profiler = globalThis?.KnowcraftWorldProfiler || null;
  const assetDiagnostics = {
    preparations: 0, prepareMs: 0, prepareMaxMs: 0, frameMetricsReads: 0, frameMetricsReadMisses: 0,
    frameMetricsBuilds: 0, frameMetricsBuildMs: 0, frameMetricsHits: 0, frameMetricsMisses: 0,
    shadowMaskBuilds: 0, shadowMaskBuildMs: 0, shadowMaskHits: 0, shadowMaskMisses: 0,
    shadowBitmapBuilds: 0, shadowBitmapBuildMs: 0, shadowBitmapHits: 0, shadowBitmapMisses: 0
  };
  function getAssetDiagnostics() {
    return { ...assetDiagnostics, shadowMasks: shadowMasks.size,
      shadowBitmaps: buildingShadowBitmaps.size, frameMetrics: spriteFrameMetrics.size };
  }
  function publishAssetDiagnostics() {
    if (profiler?.enabled) profiler.gauge(
      "render.building-assets", assetDiagnostics.prepareMs, getAssetDiagnostics()
    );
  }

  function getShadowMask(id, image, frame) {
    const frameKey = id + ":" + frame.sy;
    if (shadowMasks.has(frameKey)) { assetDiagnostics.shadowMaskHits += 1; return shadowMasks.get(frameKey); }
    assetDiagnostics.shadowMaskMisses += 1;
    const buildStartedAt = performance.now();
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(frame.sw));
    canvas.height = Math.max(1, Math.ceil(frame.sh));
    const maskContext = canvas.getContext("2d");
    if (!maskContext) return null;
    // Build the mask from the current sprite-sheet frame only. Using the whole
    // sheet would stack every animation pose into several separate silhouettes.
    maskContext.drawImage(
      image,
      frame.sx, frame.sy, frame.sw, frame.sh,
      0, 0, canvas.width, canvas.height
    );
    maskContext.globalCompositeOperation = "source-in";
    maskContext.fillStyle = "#111820";
    maskContext.fillRect(0, 0, canvas.width, canvas.height);
    const cropBottom = Math.max(0, Math.min(0.5, Number(definitions[id]?.shadow?.cropBottom) || 0));
    if (cropBottom > 0) {
      maskContext.clearRect(0, canvas.height * (1 - cropBottom), canvas.width, canvas.height * cropBottom);
    }
    shadowMasks.set(frameKey, canvas);
    assetDiagnostics.shadowMaskBuilds += 1;
    assetDiagnostics.shadowMaskBuildMs += performance.now() - buildStartedAt;
    return canvas;
  }

  function getBuildingShadowBitmap(building, mask, w, h, frame, direction, allowBuild = true) {
    const settings = building.definition.shadow;
    const flatten = Math.max(0.05, Math.min(1, Number(settings.flatten) || 0.22));
    const blur = Math.max(0, Number(settings.blur) || 0);
    const cacheKey = [
      building.definition.id,
      frame.sy,
      w.toFixed(2),
      h.toFixed(2),
      flatten.toFixed(3),
      blur.toFixed(2),
      direction.x.toFixed(5),
      direction.y.toFixed(5)
    ].join(":");
    const cached = buildingShadowBitmaps.get(cacheKey);
    if (cached?.canvas?.width > 0 && cached.canvas.height > 0) {
      assetDiagnostics.shadowBitmapHits += 1;
      cached.lastUsed = typeof performance !== "undefined" ? performance.now() : Date.now();
        return cached;
    }
    assetDiagnostics.shadowBitmapMisses += 1;
    if (!allowBuild) return null;
    const buildStartedAt = performance.now();

    // Bake the directional transform and blur once per sprite frame/light direction.
    // The live render path then performs only one drawImage per building shadow.
    const padding = Math.ceil(blur * 3 + 2);
    const pixelWidth = Math.max(1, Math.ceil(w + padding * 2));
    const pixelHeight = Math.max(1, Math.ceil(h * flatten + padding * 2));
    const canvas = document.createElement("canvas");
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    const bitmapContext = canvas.getContext("2d");
    if (!bitmapContext) return null;
    bitmapContext.save();
    bitmapContext.translate(padding, padding);
    bitmapContext.scale(1, flatten);
    bitmapContext.filter = blur > 0 ? `blur(${blur}px)` : "none";
    bitmapContext.drawImage(mask, 0, 0, w, h);
    bitmapContext.restore();

    const entry = {
      canvas,
      padding,
      flatten,
      lastUsed: typeof performance !== "undefined" ? performance.now() : Date.now()
    };
    if (buildingShadowBitmaps.size >= 12) {
      let oldestKey = null;
      let oldestEntry = null;
      for (const [key, value] of buildingShadowBitmaps) {
        if (!oldestEntry || value.lastUsed < oldestEntry.lastUsed) {
          oldestKey = key;
          oldestEntry = value;
        }
      }
      if (oldestKey !== null) {
        oldestEntry.canvas.width = 0;
        oldestEntry.canvas.height = 0;
        buildingShadowBitmaps.delete(oldestKey);
      }
    }
    buildingShadowBitmaps.set(cacheKey, entry);
    assetDiagnostics.shadowBitmapBuilds += 1;
    assetDiagnostics.shadowBitmapBuildMs += performance.now() - buildStartedAt;

    return entry;
  }

  function drawBuildingShadow(context, building, image, x, y, w, h, baseY, frame) {
    const settings = building.definition.shadow;
    if (!settings || !lighting || typeof lighting.getShadowDirection !== "function") return;
    const mask = shadowMasks.get(building.definition.id + ":" + frame.sy);
    if (!mask) return;
    const direction = lighting.getShadowDirection();
    const length = w * (Number(settings.length) || 0);
    const bitmap = getBuildingShadowBitmap(building, mask, w, h, frame, direction, false);
    if (!bitmap) return;
    const startedAt = profiler?.enabled ? performance.now() : 0;
    context.save();
    context.globalCompositeOperation = "source-over";
    context.globalAlpha = Math.max(0, Math.min(1, Number(settings.opacity) || 0));
    context.filter = "none";
    context.drawImage(
      bitmap.canvas,
      x + direction.x * length - bitmap.padding,
      baseY + direction.y * length * 0.55 - h * bitmap.flatten - bitmap.padding
    );
    context.restore();
    if (profiler?.enabled) profiler.record("render.building-shadow-cache-draw",
      performance.now() - startedAt, {
        buildingId: building.definition.id,
        cacheEntries: buildingShadowBitmaps.size
      });
  }
  const spriteFrameMetrics = new Map();

  function prepareSpriteFrameMetrics(building, image, frameIndex, frameHeight) {
    const key = building.definition.id + ":" + frameIndex;
    if (spriteFrameMetrics.has(key)) { assetDiagnostics.frameMetricsHits += 1; return spriteFrameMetrics.get(key); }
    assetDiagnostics.frameMetricsMisses += 1;
    const buildStartedAt = performance.now();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = Math.ceil(frameHeight);
    const frameContext = canvas.getContext("2d", { willReadFrequently: true });
    let metrics = { bottomRatio: 1 };
    if (frameContext) {
      frameContext.drawImage(
        image,
        0, frameIndex * frameHeight, image.naturalWidth, frameHeight,
        0, 0, canvas.width, canvas.height
      );
      const pixels = frameContext.getImageData(0, 0, canvas.width, canvas.height).data;
      let bottom = -1;
      for (let row = canvas.height - 1; row >= 0 && bottom < 0; row -= 1) {
        for (let column = 0; column < canvas.width; column += 1) {
          if (pixels[(row * canvas.width + column) * 4 + 3] > 0) {
            bottom = row;
            break;
          }
        }
      }
      metrics = { bottomRatio: bottom < 0 ? 1 : (bottom + 1) / canvas.height };
    }
    spriteFrameMetrics.set(key, metrics);
    assetDiagnostics.frameMetricsBuilds += 1;
    assetDiagnostics.frameMetricsBuildMs += performance.now() - buildStartedAt;
    return metrics;
  }

  function getSpriteFrame(building, image) {
    const animation = building.definition.animation;
    const frames = Math.max(1, Math.floor(Number(animation?.frames) || 1));
    const frameHeight = image.naturalHeight / frames;
    const frameDurationMs = Math.max(1, Number(animation?.frameDurationMs) || 500);
    const frameIndex = frames === 1
      ? 0
      : Math.floor(performance.now() / frameDurationMs) % frames;
    const metrics = frames > 1
      ? spriteFrameMetrics.get(building.definition.id + ":" + frameIndex)
      : null;
    if (frames > 1) {
      assetDiagnostics.frameMetricsReads += 1;
      if (!metrics) assetDiagnostics.frameMetricsReadMisses += 1;
    }
    return {
      sx: 0,
      sy: frameIndex * frameHeight,
      sw: image.naturalWidth,
      sh: frameHeight,
      bottomRatio: metrics?.bottomRatio ?? 1
    };
  }

  function prepareBuildingAssets(definition, image) {
    const prepareStartedAt = performance.now();
    const building = instances.find(item => item.definition.id === definition.id);
    const frameCount = Math.max(1, Math.floor(Number(definition.animation?.frames) || 1));
    const frameHeight = image.naturalHeight / frameCount;
    const width = (Number(definition.visualWidth) || definition.width) * tileSize;
    const height = width * frameHeight / image.naturalWidth;
    const direction = lighting?.getShadowDirection?.() || null;

    for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
      const frame = {
        sx: 0,
        sy: frameIndex * frameHeight,
        sw: image.naturalWidth,
        sh: frameHeight,
        bottomRatio: 1
      };
      if (frameCount > 1 && building) {
        frame.bottomRatio = prepareSpriteFrameMetrics(building, image, frameIndex, frameHeight).bottomRatio;
      }
      if (!definition.shadow) continue;
      const mask = getShadowMask(definition.id, image, frame);
      if (mask && building && direction) {
        getBuildingShadowBitmap(building, mask, width, height, frame, direction);
      }
    }
    const prepareDuration = performance.now() - prepareStartedAt;
    assetDiagnostics.preparations += 1;
    assetDiagnostics.prepareMs += prepareDuration;
    assetDiagnostics.prepareMaxMs = Math.max(assetDiagnostics.prepareMaxMs, prepareDuration);
  }
  function drawBuildingSprite(context, image, building, x, y, w, h, frame) {
    const currentFrame = frame || getSpriteFrame(building, image);
    // Keep the opaque bottom edge on the building's fixed world baseline.
    const alignedY = y + h * (1 - currentFrame.bottomRatio);
    context.drawImage(
      image,
      currentFrame.sx, currentFrame.sy, currentFrame.sw, currentFrame.sh,
      x, alignedY, w, h
    );
  }
  function ensureBuildingImage(definition) {
    if (destroyed) return Promise.reject(new Error("Building system is destroyed"));
    if (images.has(definition.id)) {
      const existing = images.get(definition.id);
      if (existing.complete && existing.naturalWidth > 0) return Promise.resolve(existing);
      return imagePromises.get(definition.id) || Promise.reject(
        new Error("Building texture is already loading without an owned promise: " + definition.id)
      );
    }
    const image = new Image();
    const imageReady = new Promise((resolve, reject) => {
      pendingImageRejectors.set(definition.id, reject);
      image.onload = () => {
        pendingImageRejectors.delete(definition.id);
        if (destroyed) { reject(new Error("Building system was destroyed")); return; }
        try {
          prepareBuildingAssets(definition, image);
          if (!destroyed) onReady?.();
          resolve(image);
        } catch (error) {
          images.delete(definition.id);
          reject(error);
        }
      };
      image.onerror = () => {
        pendingImageRejectors.delete(definition.id);
        images.delete(definition.id);
        reject(new Error("Не удалось загрузить текстуру здания: " + definition.src));
      };
    });
    images.set(definition.id, image);
    imagePromises.set(definition.id, imageReady);
    imageReady.finally(() => imagePromises.delete(definition.id)).catch(() => {});
    image.src = definition.src;
    return imageReady;
  }

  for (const { definition } of instances) {
    if (images.has(definition.id)) continue;
    const imageReady = ensureBuildingImage(definition);
    imageReadyPromises.push(imageReady);
  }

  function validateGroupDefinition(group) {
    if (!group || typeof group !== "object") throw new TypeError("A building group definition is required");
    const groupId = String(group.id || "").trim();
    if (!groupId) throw new TypeError("Building group id is required");
    if (!Array.isArray(group.members) || group.members.length === 0) {
      throw new TypeError("Building group must contain at least one member: " + groupId);
    }
    const memberIds = new Set();
    const members = group.members.map(member => {
      const buildingId = String(member?.buildingId || "");
      const offset = member?.offset;
      if (!definitions[buildingId]) throw new Error("Unknown building in group " + groupId + ": " + buildingId);
      if (memberIds.has(buildingId)) throw new TypeError("Duplicate building in group " + groupId + ": " + buildingId);
      memberIds.add(buildingId);
      if (!Number.isInteger(offset?.x) || !Number.isInteger(offset?.y)) {
        throw new TypeError("Building group offsets must be integer tile coordinates: " + groupId + "/" + buildingId);
      }
      return Object.freeze({ buildingId, offset: Object.freeze({ x: offset.x, y: offset.y }) });
    });
    if (!memberIds.has(group.anchor)) throw new TypeError("Building group anchor must be one of its members: " + groupId);
    const anchorMember = members.find(member => member.buildingId === group.anchor);
    if (anchorMember.offset.x !== 0 || anchorMember.offset.y !== 0) {
      throw new TypeError("Building group anchor must have a zero offset: " + groupId);
    }
    return Object.freeze({
      id: groupId,
      name: group.name || groupId,
      anchor: group.anchor,
      ownerId: group.ownerId ?? null,
      controllerId: group.controllerId ?? null,
      controlMode: group.controlMode ?? "independent",
      members: Object.freeze(members)
    });
  }

  // Building artwork footprints may overlap intentionally. Only two cells
  // that are both marked blocked in their own collision grids conflict.
  function buildingsHaveCollisionOverlap(left, right) {
    const leftGrid = left.definition.collisionGrid;
    const rightGrid = right.definition.collisionGrid;
    for (let localY = 0; localY < left.definition.height; localY += 1) {
      for (let localX = 0; localX < left.definition.width; localX += 1) {
        if (!leftGrid[localY][localX]) continue;
        const worldX = left.x + localX;
        const worldY = left.y + localY;
        const rightX = worldX - right.x;
        const rightY = worldY - right.y;
        if (
          rightX >= 0 && rightY >= 0 &&
          rightX < right.definition.width && rightY < right.definition.height &&
          rightGrid[rightY][rightX]
        ) return true;
      }
    }
    return false;
  }

  function overlapsExisting(candidate, ignoredGroupId = null) {
    return instances.some(existing => {
      if (ignoredGroupId && existing.groupId === ignoredGroupId) return false;
      return buildingsHaveCollisionOverlap(candidate, existing);
    });
  }

  async function placeGroup(groupPlacement, suppliedGroupDefinition = null) {
    if (destroyed) throw new Error("Building system is destroyed");
    if (!groupPlacement || typeof groupPlacement !== "object") {
      throw new TypeError("A building group placement is required");
    }
    const groupId = String(groupPlacement.id || "").trim();
    if (!groupId) throw new TypeError("Building group placement id is required");
    if (groupInstances.some(group => group.id === groupId)) {
      throw new Error("Building group is already placed: " + groupId);
    }
    if (!Number.isInteger(groupPlacement.x) || !Number.isInteger(groupPlacement.y)) {
      throw new TypeError("Building group anchor coordinates must be integer tile coordinates: " + groupId);
    }
    const sourceGroup = suppliedGroupDefinition || groupDefinitions[groupId];
    if (!sourceGroup) throw new Error("Unknown building group: " + groupId);
    const group = validateGroupDefinition({ ...sourceGroup, id: groupId });
    const groupInstance = Object.freeze({
      ...group,
      x: groupPlacement.x,
      y: groupPlacement.y,
      ownerId: groupPlacement.ownerId ?? group.ownerId,
      controllerId: groupPlacement.controllerId ?? group.controllerId,
      controlMode: groupPlacement.controlMode ?? group.controlMode
    });
    const additions = group.members.map(member => createBuildingInstance({
      id: member.buildingId,
      x: groupPlacement.x + member.offset.x,
      y: groupPlacement.y + member.offset.y,
      groupId,
      groupAnchor: group.anchor,
      offset: member.offset
    }));
    const proposed = [];
    for (const candidate of additions) {
      if (overlapsExisting(candidate) ||
          proposed.some(other => buildingsHaveCollisionOverlap(candidate, other))) {
        throw new Error("Building group overlaps an existing building: " + groupId);
      }
      proposed.push(candidate);
    }

    await Promise.all(additions.map(item => ensureBuildingImage(item.definition)));
    if (destroyed) throw new Error("Building system was destroyed during placement");
    // Commit only after validation and all textures are ready; a failed placement
    // never leaves a partially registered base or a half-visible building group.
    if (groupInstances.some(item => item.id === groupId) || additions.some(candidate => overlapsExisting(candidate))) {
      throw new Error("Building placement changed while textures were loading: " + groupId);
    }
    groupDefinitions[groupId] = group;
    groupInstances.push(groupInstance);
    instances.push(...additions);
    onReady?.();
    return getGroup(groupId);
  }

  function removeGroup(groupId) {
    const key = String(groupId || "").trim();
    const index = groupInstances.findIndex(group => group.id === key);
    if (index < 0) return null;
    const [removed] = groupInstances.splice(index, 1);
    for (let i = instances.length - 1; i >= 0; i -= 1) {
      if (instances[i].groupId === key) instances.splice(i, 1);
    }
    onReady?.();
    return {
      id: removed.id,
      name: removed.name,
      anchor: removed.anchor,
      x: removed.x,
      y: removed.y,
      ownerId: removed.ownerId,
      controllerId: removed.controllerId,
      controlMode: removed.controlMode
    };
  }

  function at(x, y) {
    return instances.find(b => x >= b.x && y >= b.y &&
      x < b.x + b.definition.width && y < b.y + b.definition.height) || null;
  }

  function isBlocked(x, y) {
    // More than one building may cover a tile geometrically. A blocked cell
    // in any building remains blocked even if another overlapping footprint
    // marks that same tile as walkable.
    return instances.some(building => {
      const localX = x - building.x;
      const localY = y - building.y;
      return localX >= 0 && localY >= 0 &&
        localX < building.definition.width &&
        localY < building.definition.height &&
        building.definition.collisionGrid[localY][localX];
    });
  }

  function getInteractionAt(x, y) {
    for (const building of instances) {
      const point = (building.definition.interactionPoints || []).find(item => {
        const pointX = building.x + item.x;
        const pointY = building.y + item.y;
        // Interaction is available only on the explicitly configured entrance tile.
        return x === pointX && y === pointY;
      });
      if (!point) continue;
      return {
        buildingId: building.definition.id,
        buildingName: building.definition.name,
        groupId: building.groupId,
        x: building.x + point.x,
        y: building.y + point.y,
        prompt: point.prompt
      };
    }
    return null;
  }

  function getInteractionPoints(buildingId = null, groupId = null) {
    return instances
      .filter(building =>
        (!buildingId || building.definition.id === buildingId) &&
        (!groupId || building.groupId === groupId)
      )
      .flatMap(building => (building.definition.interactionPoints || []).map(point => ({
        buildingId: building.definition.id,
        groupId: building.groupId,
        x: building.x + point.x,
        y: building.y + point.y
      })));
  }

  // Clearance is measured from the nearest tile of the building footprint.
  // A circular radius keeps procedural rocks/crystals away from the structure.
  function isWithinClearance(x, y, radius = 3) {
    const clearance = Math.max(0, Number(radius) || 0);
    return instances.some(b => {
      const right = b.x + b.definition.width - 1;
      const bottom = b.y + b.definition.height - 1;
      const dx = x < b.x ? b.x - x : x > right ? x - right : 0;
      const dy = y < b.y ? b.y - y : y > bottom ? y - bottom : 0;
      return dx * dx + dy * dy <= clearance * clearance;
    });
  }

  function getSpawnPoints(buildingId = null, groupId = null) {
    return instances
      .filter(building =>
        (!buildingId || building.definition.id === buildingId) &&
        (!groupId || building.groupId === groupId)
      )
      .flatMap(building => (building.definition.spawnPoints || []).map(point => ({
        buildingId: building.definition.id,
        groupId: building.groupId,
        x: building.x + point.x,
        y: building.y + point.y
      })));
  }

  // Select an available spawn tile without coupling allocation to a specific
  // character type. Callers register the character before requesting another.
  function getRandomAvailableSpawnPoint(buildingId, isOccupied = () => false, random = Math.random, groupId = null) {
    if (typeof isOccupied !== "function") throw new TypeError("Spawn occupancy check must be a function");
    if (typeof random !== "function") throw new TypeError("Spawn random source must be a function");
    const available = getSpawnPoints(buildingId, groupId).filter(point => !isOccupied({ ...point }));
    if (!available.length) return null;
    const value = Number(random());
    if (!Number.isFinite(value) || value < 0 || value >= 1) {
      throw new RangeError("Spawn random source must return a number in [0, 1)");
    }
    return { ...available[Math.floor(value * available.length)] };
  }

  function getGroup(groupId) {
    const group = groupInstances.find(item => item.id === groupId);
    if (!group) return null;
    return {
      id: group.id,
      name: group.name,
      anchor: group.anchor,
      x: group.x,
      y: group.y,
      ownerId: group.ownerId,
      controllerId: group.controllerId,
      controlMode: group.controlMode,
      members: group.members.map(member => {
        const building = instances.find(item => item.groupId === group.id && item.definition.id === member.buildingId);
        return {
          buildingId: member.buildingId,
          x: building?.x ?? group.x + member.offset.x,
          y: building?.y ?? group.y + member.offset.y,
          offset: { ...member.offset }
        };
      })
    };
  }

  function getRenderCommands(options = {}) {
    publishAssetDiagnostics();
    const { worldX = 0, worldY = 0, width = Infinity, height = Infinity } = options;
    const commands = [];
    for (const b of instances) {
      const d = b.definition, image = images.get(d.id);
      if (!image?.complete || !image.naturalWidth) continue;
      const w = (Number(d.visualWidth) || d.width) * tileSize;
      const frameCount = Math.max(1, Math.floor(Number(d.animation?.frames) || 1));
      const frameSourceHeight = image.naturalHeight / frameCount;
      const h = w * frameSourceHeight / image.naturalWidth;
      const x = (b.x + d.width / 2) * tileSize - w / 2 +
        (Number(d.visualOffsetX) || 0) * tileSize - worldX;
      const baseY = (b.y + d.height) * tileSize +
        (Number(d.visualOffsetY) || 0) * tileSize;
      const y = baseY - h;
      const frame = getSpriteFrame(b, image);
      const alignedWorldY = y + h * (1 - frame.bottomRatio);
      const spriteTop = alignedWorldY;
      const spriteBottom = baseY;
      if (x + w < 0 || x > width || spriteBottom < worldY || spriteTop > worldY + height) continue;

      const shadowDirection = lighting?.getShadowDirection?.() || { x: 0, y: 0 };
      if (d.shadow && lighting?.getShadowDirection) {
        const shadowDepth = baseY + shadowDirection.y *
          (w * (Number(d.shadow.length) || 0) * 0.55);
        commands.push({
          id: "building-shadow:" + d.id + ":" + b.x + ":" + b.y,
          profileName: "render.command.building-shadow",
          profileDetails: { buildingId: d.id },
          depth: shadowDepth,
          renderOrder: -20,
          draw: context => drawBuildingShadow(context, b, image,
            x, y - worldY, w, h, baseY - worldY, frame)
        });
      }

      // The complete artwork is the rear building layer. It must never be
      // re-sliced into arbitrary screen rows: those strips were all inserted
      // into the painter queue and could cover a character outside the
      // building's explicitly configured occlusion area.
      commands.push({
        id: "building-body:" + d.id + ":" + b.x + ":" + b.y,
        profileName: "render.command.building-body",
        profileDetails: { buildingId: d.id },
        depth: -1000000000 + baseY,
        renderOrder: -10,
        draw: context => drawBuildingSprite(context, image, b,
          x, y - worldY, w, h, frame)
      });

      // Only the contiguous, fully occluding rows form the foreground cap.
      // This preserves the building definitions' occlusionGrid contract:
      // false rows stay behind characters; true upper rows may cover them.
      const grid = d.occlusionGrid || [];
      let foregroundRows = 0;
      while (foregroundRows < grid.length &&
        Array.isArray(grid[foregroundRows]) &&
        grid[foregroundRows].length > 0 &&
        grid[foregroundRows].every(Boolean)) {
        foregroundRows += 1;
      }
      if (foregroundRows > 0) {
        const foregroundBottom = (b.y + foregroundRows) * tileSize;
        const capTop = spriteTop;
        const capBottom = Math.min(spriteBottom, foregroundBottom);
        const screenTop = capTop - worldY;
        const screenBottom = capBottom - worldY;
        if (screenBottom > screenTop && screenBottom >= 0 && screenTop <= height) {
          commands.push({
            id: "building-foreground-cap:" + d.id + ":" + b.x + ":" + b.y,
            profileName: "render.command.building-foreground",
            profileDetails: { buildingId: d.id },
            depth: foregroundBottom,
            renderOrder: 10,
            draw: context => {
              context.save();
              context.beginPath();
              context.rect(x, screenTop, w, screenBottom - screenTop);
              context.clip();
              drawBuildingSprite(context, image, b,
                x, y - worldY, w, h, frame);
              context.restore();
            }
          });
        }
      }
    }
    return commands;
  }

  function draw(context, options) {
    publishAssetDiagnostics();
    const { worldX, worldY, width, height, front } = options;
    for (const b of instances) {
      const d = b.definition, image = images.get(d.id);
      if (!image?.complete || !image.naturalWidth) continue;
      const w = (Number(d.visualWidth) || d.width) * tileSize;
      const frameCount = Math.max(1, Math.floor(Number(d.animation?.frames) || 1));
      const frameSourceHeight = image.naturalHeight / frameCount;
      const h = w * frameSourceHeight / image.naturalWidth;
      const x = (b.x + d.width / 2) * tileSize - w / 2 +
        (Number(d.visualOffsetX) || 0) * tileSize - worldX;
      const baseY = (b.y + d.height) * tileSize +
        (Number(d.visualOffsetY) || 0) * tileSize - worldY;
      const y = baseY - h;
      const frame = getSpriteFrame(b, image);
      const spriteY = y + h * (1 - frame.bottomRatio);
      if (x + w < 0 || spriteY + h < 0 || x > width || spriteY > height) continue;

      // Draw the cast shadow in the foreground pass when requested. This lets
      // the shadow fall across the player instead of being hidden behind it.
      if (front && options.drawShadow) {
        drawBuildingShadow(context, b, image, x, y, w, h, baseY, frame);
      }

      // The full transparent sprite belongs to the terrain pass. The rows
      // marked in occlusionGrid are then redrawn as a foreground cap, so the
      // roof/upper structure stays in front of the player and other world art.
      context.save();
      context.globalCompositeOperation = "source-over";
      context.globalAlpha = 1;
      context.filter = "none";
      context.shadowColor = "transparent";
      context.shadowBlur = 0;
      context.shadowOffsetX = 0;
      context.shadowOffsetY = 0;
      if (front) {
        const grid = d.occlusionGrid;
        let foregroundRows = 0;
        while (foregroundRows < grid.length && grid[foregroundRows].every(Boolean)) {
          foregroundRows += 1;
        }
        if (foregroundRows > 0) {
          const foregroundBottom = (b.y + foregroundRows) * tileSize - worldY;
          // Preserve the complete width of the foreground cap. The upper
          // building section must overlap the player all the way to both edges.
          context.beginPath();
          const bottomInset = h * 0.10;
          context.rect(
            x,
            spriteY,
            w,
            Math.max(0, foregroundBottom - spriteY - bottomInset)
          );
          context.clip();
          drawBuildingSprite(context, image, b, x, y, w, h, frame);
        }
      } else {
        drawBuildingSprite(context, image, b, x, y, w, h, frame);
      }
      context.restore();
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const image of images.values()) {
      image.onload = null;
      image.onerror = null;
      image.src = "";
    }
    const error = new Error("Building system was destroyed");
    for (const reject of pendingImageRejectors.values()) reject(error);
    pendingImageRejectors.clear();
    images.clear();
    imagePromises.clear();
    for (const canvas of shadowMasks.values()) { canvas.width = 0; canvas.height = 0; }
    for (const entry of buildingShadowBitmaps.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    shadowMasks.clear();
    buildingShadowBitmaps.clear();
    spriteFrameMetrics.clear();
    instances.length = 0;
    groupInstances.length = 0;
  }

  return Object.freeze({
    ready: Promise.all(imageReadyPromises),
    getDiagnostics: getAssetDiagnostics,
    hasAnimation: () => instances.some(({ definition }) =>
      Math.max(1, Math.floor(Number(definition.animation?.frames) || 1)) > 1
    ),
    at,
    isBlocked,
    getInteractionAt,
    getInteractionPoints,
    isWithinClearance,
    getSpawnPoints,
    getRandomAvailableSpawnPoint,
    placeGroup,
    removeGroup,
    getGroup,
    listGroups: () => groupInstances.map(group => ({
      id: group.id,
      name: group.name,
      anchor: group.anchor,
      x: group.x,
      y: group.y,
      ownerId: group.ownerId,
      controllerId: group.controllerId,
      controlMode: group.controlMode,
      members: group.members.map(member => ({
        buildingId: member.buildingId,
        x: group.x + member.offset.x,
        y: group.y + member.offset.y,
        offset: { ...member.offset }
      }))
    })),
    draw,
    destroy,
    getRenderCommands,
    list: () => instances.map(b => ({
      id: b.definition.id,
      groupId: b.groupId,
      groupAnchor: b.groupAnchor,
      offset: b.offset ? { ...b.offset } : null,
      x: b.x,
      y: b.y,
      width: b.definition.width,
      height: b.definition.height,
      centerPoint: {
        x: b.x + b.centerPoint.x,
        y: b.y + b.centerPoint.y
      },
      collisionGrid: b.definition.collisionGrid.map(row => row.slice()),
      occlusionGrid: b.definition.occlusionGrid.map(row => row.slice()),
      spawnPoints: (b.definition.spawnPoints || []).map(point => ({
        buildingId: b.definition.id,
        x: b.x + point.x,
        y: b.y + point.y
      }))
    }))
  });
}
