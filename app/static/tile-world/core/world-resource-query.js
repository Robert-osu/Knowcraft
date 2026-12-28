(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const getTileWorld = typeof options.getTileWorld === "function" ? options.getTileWorld : () => null;
    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const getVisibleCanvas = typeof options.getVisibleCanvas === "function" ? options.getVisibleCanvas : () => null;
    const tileSize = Number(options.tileSize) || 32;
    const tileIdFor = typeof options.tileIdFor === "function" ? options.tileIdFor : () => "earth";

    function getTileIdAt(x, y) {
      const tileWorld = getTileWorld();
      const map = tileWorld?.map;
      const registry = tileWorld?.entityRegistry;
      if (!map || !registry) return null;
      for (const layerName of ["resources", "ground"]) {
        for (let offsetY = 0; offsetY < 2; offsetY += 1) {
          for (let offsetX = 0; offsetX < 2; offsetX += 1) {
            const anchorX = x - offsetX, anchorY = y - offsetY;
            const stored = map.getTile(anchorX, anchorY, layerName);
            const id = stored?.tileId || (layerName === "ground" && !stored ? tileIdFor(anchorX, anchorY) : null);
            if (id !== "crystal-cluster" && id !== "stone-cliff") continue;
            const entity = registry.get(id);
            const footprint = entity?.appearance?.collisionFootprint || entity?.appearance?.footprint || { width: 1, height: 1 };
            const offset = entity?.appearance?.collisionOffset || { x: 0, y: 0 };
            const left = anchorX + (Number(offset.x) || 0), top = anchorY + (Number(offset.y) || 0);
            if (x < left || x >= left + footprint.width || y < top || y >= top + footprint.height) continue;
            const grid = entity?.appearance?.collisionGrid;
            if (Array.isArray(grid) && grid[y - top]?.[x - left] !== true) continue;
            return id;
          }
        }
      }
      return null;
    }

    function getResourceAtAnchor(target) {
      const map = getTileWorld()?.map;
      if (!map || !target || !Number.isInteger(target.x) || !Number.isInteger(target.y)) return null;
      const resourcesCell = map.getTile(target.x, target.y, "resources");
      const groundCell = map.getTile(target.x, target.y, "ground");
      const generatedId = tileIdFor(target.x, target.y);
      const selected = resourcesCell
        ? { tileId: resourcesCell.tileId, layerName: "resources", cell: resourcesCell, selectedSource: "resources-layer" }
        : groundCell
          ? { tileId: groundCell.tileId, layerName: "ground", cell: groundCell, selectedSource: "ground-layer" }
          : generatedId === "stone-cliff"
            ? { tileId: generatedId, layerName: "ground", cell: null, selectedSource: "procedural-ground" }
            : null;
      return selected ? {
        ...selected,
        revision: map.revision ?? null,
        resourcesTileId: resourcesCell?.tileId ?? null,
        groundTileId: groundCell?.tileId ?? null,
        generatedTileId: generatedId
      } : {
        tileId: null,
        layerName: null,
        cell: null,
        revision: map.revision ?? null,
        resourcesTileId: resourcesCell?.tileId ?? null,
        groundTileId: groundCell?.tileId ?? null,
        generatedTileId: generatedId,
        selectedSource: "empty"
      };
    }

    function getVisibleResourcesSnapshot() {
      const tileWorld = getTileWorld();
      const player = getPlayer();
      const visibleCanvas = getVisibleCanvas();
      if (!tileWorld?.map || !player || !visibleCanvas?.getBoundingClientRect) {
        return { ready: false, reason: "world-not-ready", scope: "viewport", counts: { rocks: 0, crystals: 0, total: 0 }, objects: [] };
      }
      const bounds = visibleCanvas.getBoundingClientRect();
      if (!(bounds.width > 0) || !(bounds.height > 0)) {
        return { ready: false, reason: "viewport-unavailable", scope: "viewport", counts: { rocks: 0, crystals: 0, total: 0 }, objects: [] };
      }
      // WorldSceneRenderer presents the simulation at half scale (2x canvas
      // scale), with the player kept at the center of the active viewport.
      const renderScale = 2;
      const halfWidth = bounds.width / (2 * renderScale);
      const halfHeight = bounds.height / (2 * renderScale);
      const left = Math.floor((player.x - halfWidth) / tileSize);
      const top = Math.floor((player.y - halfHeight) / tileSize);
      const right = Math.floor((player.x + halfWidth - 0.001) / tileSize);
      const bottom = Math.floor((player.y + halfHeight - 0.001) / tileSize);
      const objects = [];
      let rocks = 0, crystals = 0;
      for (let y = top; y <= bottom; y += 1) {
        for (let x = left; x <= right; x += 1) {
          const crystal = tileWorld.map.getTile(x, y, "resources");
          const stored = tileWorld.map.getTile(x, y, "ground");
          const groundId = stored?.tileId || tileIdFor(x, y);
          if (groundId === "stone-cliff") {
            rocks += 1;
            objects.push({ type: "rock", tileX: x, tileY: y });
          }
          if (crystal?.tileId === "crystal-cluster") {
            crystals += 1;
            objects.push({ type: "crystal", tileX: x, tileY: y });
          }
        }
      }
      return {
        ready: true,
        scope: "current-viewport",
        mapRevision: Number.isInteger(tileWorld.map.revision) ? tileWorld.map.revision : null,
        bounds: { left, top, right, bottom },
        counts: { rocks, crystals, total: rocks + crystals },
        objects
      };
    }

    return Object.freeze({ getTileIdAt, getResourceAtAnchor, getVisibleResourcesSnapshot });
  }

  namespace.WorldResourceQuery = Object.freeze({ create });
})();
