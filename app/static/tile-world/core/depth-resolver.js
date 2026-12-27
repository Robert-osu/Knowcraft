(() => {
  "use strict";

  function create(options = {}) {
    const getDepthValue = typeof options.getDepth === "function"
      ? options.getDepth
      : item => {
          const character = item?.character || item;
          const explicitDepth = Number(item?.depth ?? character?.depth ?? character?.sortY);
          if (Number.isFinite(explicitDepth)) return explicitDepth;
          const y = Number(character?.y);
          const offset = Number(item?.depthOffset ?? character?.depthOffset) || 0;
          return Number.isFinite(y) ? y + offset : 0;
        };

    function getDepth(item) {
      const value = Number(getDepthValue(item));
      return Number.isFinite(value) ? value : 0;
    }

    function compare(a, b) {
      const depthDifference = getDepth(a) - getDepth(b);
      if (depthDifference) return depthDifference;

      const orderA = Number(a?.renderOrder) || 0;
      const orderB = Number(b?.renderOrder) || 0;
      if (orderA !== orderB) return orderA - orderB;

      const idA = String(a?.id ?? "");
      const idB = String(b?.id ?? "");
      return idA < idB ? -1 : idA > idB ? 1 : 0;
    }

    function sort(items) {
      if (!Array.isArray(items)) return [];
      return items.slice().sort(compare);
    }

    function isBehind(a, b) {
      return getDepth(a) < getDepth(b);
    }

    return Object.freeze({ getDepth, compare, sort, isBehind });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.DepthResolver = Object.freeze({ create });
})();
