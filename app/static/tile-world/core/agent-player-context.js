(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const getTileWorld = typeof options.getTileWorld === "function" ? options.getTileWorld : () => null;
    const getMiningMode = typeof options.getMiningMode === "function" ? options.getMiningMode : () => "off";
    const isScanning = typeof options.isScanning === "function" ? options.isScanning : () => false;
    const getAttributes = typeof options.getAttributes === "function" ? options.getAttributes : () => ({});
    const worldMapApi = namespace.AgentWorldMap;
    if (!worldMapApi) throw new Error("Agent world map must load before the player context");
    const worldMap = worldMapApi.create({
      getTileWorld,
      getTileId: options.getTileId,
      radius: options.mapRadius
    });

    function getSnapshot() {
      const player = getPlayer();
      const tileWorld = getTileWorld();
      const map = tileWorld?.map;
      if (!player || !map) return { ready: false };

      const tileWidth = Number(map.tileWidth) || 32;
      const tileHeight = Number(map.tileHeight) || tileWidth;
      const x = Number(player.x);
      const y = Number(player.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { ready: false };

      const rawAttributes = getAttributes();
      const attributes = {};
      if (rawAttributes && typeof rawAttributes === "object" && !Array.isArray(rawAttributes)) {
        for (const [key, value] of Object.entries(rawAttributes)) {
          if (typeof value === "number" && Number.isFinite(value)) attributes[key] = value;
          else if (typeof value === "string" || typeof value === "boolean" || value === null) attributes[key] = value;
        }
      }

      return {
        ready: true,
        player: {
          x: Math.round(x * 100) / 100,
          y: Math.round(y * 100) / 100,
          tileX: Math.floor(x / tileWidth),
          tileY: Math.floor(y / tileHeight),
          facingAngle: Number.isFinite(Number(player.facingAngle)) ? Number(player.facingAngle) : 0
        },
        world: {
          tileWidth,
          tileHeight,
          width: Number.isInteger(map.width) ? map.width : null,
          height: Number.isInteger(map.height) ? map.height : null,
          mapRevision: Number.isInteger(map.revision) ? map.revision : null,
          layers: typeof map.getLayers === "function" ? map.getLayers() : [],
          canNavigate: typeof tileWorld.navigation?.isTileWalkable === "function"
        },
        activity: {
          mining: String(getMiningMode() || "off"),
          scanning: Boolean(isScanning())
        },
        worldMap: worldMap.getSnapshot(
          Math.floor(x / tileWidth),
          Math.floor(y / tileHeight)
        ),
        attributes
      };
    }

    return Object.freeze({ getSnapshot });
  }

  namespace.AgentPlayerContext = Object.freeze({ create });
})();
