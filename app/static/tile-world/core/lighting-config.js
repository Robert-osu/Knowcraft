(() => {
  "use strict";

  // Sun position in screen coordinates:
  // 0° = right, 90° = bottom, 180° = left, 270° = top.
  // Increase clockwise. Shadows are cast in the opposite direction.
  let sunAngleDegrees = 0;

  function getShadowDirection() {
    const radians = sunAngleDegrees * Math.PI / 180;
    const clean = value => Math.abs(value) < 1e-10 ? 0 : value;
    return Object.freeze({
      x: clean(-Math.cos(radians)),
      y: clean(-Math.sin(radians))
    });
  }

  function setSunAngleDegrees(degrees) {
    const angle = Number(degrees);
    if (!Number.isFinite(angle)) {
      throw new TypeError("Sun angle must be a finite number of degrees");
    }
    sunAngleDegrees = ((angle % 360) + 360) % 360;
    return sunAngleDegrees;
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.Lighting = Object.freeze({
    get sunAngleDegrees() {
      return sunAngleDegrees;
    },
    setSunAngleDegrees,
    getShadowDirection
  });
})();
