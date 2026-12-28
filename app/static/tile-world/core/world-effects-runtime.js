(() => {
  "use strict";

  function create(options = {}) {
    const trailParticles = options.trailParticles;
    const scanRipples = options.scanRipples;
    const miningEffects = options.miningEffects;
    const trailLifetime = Math.max(0, Number(options.trailLifetime) || 0);
    const spawnEffectLifetime = Math.max(0, Number(options.spawnEffectLifetime) || 0);
    const scanLifetime = Math.max(0, Number(options.scanLifetime) || 0);
    const miningEffectLifetime = Math.max(0, Number(options.miningEffectLifetime) || 0);
    const getSpawnEffect = typeof options.getSpawnEffect === "function" ? options.getSpawnEffect : () => null;
    const setSpawnEffect = typeof options.setSpawnEffect === "function" ? options.setSpawnEffect : () => {};
    const updateScan = typeof options.updateScan === "function" ? options.updateScan : () => {};

    if (!Array.isArray(trailParticles) || !Array.isArray(scanRipples) || !Array.isArray(miningEffects)) {
      throw new TypeError("World effects runtime requires the world effect collections");
    }

    function update(delta, effectDelta) {
      let expiredEffects = false;
      for (let i = trailParticles.length - 1; i >= 0; i -= 1) {
        trailParticles[i].age += effectDelta;
        if (trailParticles[i].age >= trailLifetime) {
          trailParticles.splice(i, 1);
          expiredEffects = true;
        }
      }

      const spawnEffect = getSpawnEffect();
      if (spawnEffect) {
        spawnEffect.age += effectDelta;
        if (spawnEffect.age >= spawnEffectLifetime) {
          setSpawnEffect(null);
          expiredEffects = true;
        }
      }

      // Preserve the original simulation order: scan state advances after the
      // spawn pulse and before its visual ripples and mining effects.
      updateScan(delta);

      for (let i = scanRipples.length - 1; i >= 0; i -= 1) {
        scanRipples[i].age += effectDelta;
        if (scanRipples[i].age >= scanLifetime) {
          scanRipples.splice(i, 1);
          expiredEffects = true;
        }
      }

      for (let i = miningEffects.length - 1; i >= 0; i -= 1) {
        const effect = miningEffects[i];
        effect.age += effectDelta;
        // Preserve the existing redraw behavior while a mining effect is active.
        expiredEffects = true;
        if (effect.age >= miningEffectLifetime) {
          const onComplete = effect.onComplete;
          effect.onComplete = null;
          miningEffects.splice(i, 1);
          onComplete?.();
          expiredEffects = true;
        }
      }
      return expiredEffects;
    }

    return Object.freeze({ update });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.WorldEffectsRuntime = Object.freeze({ create });
})();
