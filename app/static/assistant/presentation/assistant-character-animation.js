(() => {
  "use strict";

  const namespace = window.KnowcraftAssistantPresentationModules ||
    (window.KnowcraftAssistantPresentationModules = {});

  function create(options = {}) {
    const sprite = options.sprite;
    const frameCount = Math.max(1, Number(options.frameCount) || 60);
    const columns = Math.max(1, Number(options.columns) || 6);
    const duration = Math.max(100, Number(options.duration) || 5000);
    const isVisible = typeof options.isVisible === "function" ? options.isVisible : () => true;
    if (!sprite) throw new TypeError("Assistant character animation requires a sprite element.");

    let enabled = false;
    let animationFrame = 0;
    let lastTimestamp = null;
    let elapsed = 0;

    function setFrame(frame) {
      const safeFrame = Math.max(0, Math.min(frameCount - 1, Math.floor(Number(frame) || 0)));
      const column = safeFrame % columns;
      const row = Math.floor(safeFrame / columns);
      const rowCount = Math.ceil(frameCount / columns);
      const x = (column / Math.max(1, columns - 1)) * 100;
      const y = (row / Math.max(1, rowCount - 1)) * 100;
      sprite.style.backgroundPosition = `${x}% ${y}%`;
    }

    function stop(showIdle = true) {
      enabled = false;
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = 0;
      lastTimestamp = null;
      elapsed = 0;
      if (showIdle) {
        setFrame(frameCount - 1);
        sprite.classList.add("is-paused");
      }
    }

    function tick(timestamp) {
      animationFrame = 0;
      if (!enabled || !isVisible()) {
        lastTimestamp = null;
        sprite.classList.add("is-paused");
        return;
      }

      if (lastTimestamp === null) lastTimestamp = timestamp;
      elapsed += Math.max(0, timestamp - lastTimestamp);
      lastTimestamp = timestamp;

      const progress = (elapsed % duration) / duration;
      setFrame(Math.floor(progress * frameCount));
      sprite.classList.remove("is-paused");
      animationFrame = requestAnimationFrame(tick);
    }

    function sync() {
      const shouldRun = enabled && isVisible();
      sprite.classList.toggle("is-paused", !shouldRun);
      if (!shouldRun) {
        if (animationFrame) cancelAnimationFrame(animationFrame);
        animationFrame = 0;
        lastTimestamp = null;
        return;
      }
      if (!animationFrame) animationFrame = requestAnimationFrame(tick);
    }

    function start() {
      enabled = true;
      sync();
    }

    function setEnabled(value) {
      if (value) start();
      else stop();
    }

    setFrame(frameCount - 1);

    return Object.freeze({
      start,
      stop,
      sync,
      setEnabled,
      setFrame,
      destroy: () => stop(false)
    });
  }

  namespace.createCharacterAnimation = create;
})();