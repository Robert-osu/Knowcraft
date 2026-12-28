(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  const durationsSeconds = Object.freeze({
    cell: 2,
    territory: 10
  });

  function getDurationSeconds(operation) {
    const duration = durationsSeconds[String(operation || "")];
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new RangeError("Unknown world scan operation: " + operation);
    }
    return duration;
  }

  namespace.WorldScanSkill = Object.freeze({ getDurationSeconds });
})();
