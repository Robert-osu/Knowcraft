(() => {
  "use strict";

  const namespace = window.KnowcraftAssistantPresentationModules ||
    (window.KnowcraftAssistantPresentationModules = {});

  function create(options = {}) {
    const element = options.element;
    const typingInterval = Math.max(12, Number(options.typingInterval) || 36);
    const isVisible = typeof options.isVisible === "function" ? options.isVisible : () => true;
    if (!element) throw new TypeError("Assistant text animation requires a text element.");

    let characters = [];
    let animationFrame = 0;
    let lastTimestamp = null;
    let elapsed = 0;
    let typing = false;

    function stop() {
      typing = false;
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = 0;
      lastTimestamp = null;
      elapsed = 0;
    }

    function render(visibleCount) {
      const count = Math.max(0, Math.min(characters.length, visibleCount));
      element.textContent = characters.slice(0, count).join("");
      element.scrollTop = element.scrollHeight;
    }

    function setText(value) {
      stop();
      characters = Array.from(String(value ?? ""));
      render(0);
    }

    function setProgress(value) {
      const progress = Number(value);
      if (!Number.isFinite(progress)) return;
      render(Math.floor(characters.length * Math.max(0, Math.min(1, progress))));
    }

    function finish() {
      stop();
      render(characters.length);
    }

    function tick(timestamp) {
      animationFrame = 0;
      if (!typing) return;
      if (!isVisible()) {
        lastTimestamp = null;
        return;
      }

      if (lastTimestamp === null) lastTimestamp = timestamp;
      else {
        elapsed += Math.max(0, timestamp - lastTimestamp);
        lastTimestamp = timestamp;
      }

      const visibleCount = Math.floor(elapsed / typingInterval);
      render(visibleCount);
      if (visibleCount >= characters.length) {
        typing = false;
        lastTimestamp = null;
        return;
      }
      animationFrame = requestAnimationFrame(tick);
    }

    function sync() {
      if (!typing) return;
      if (!isVisible()) {
        if (animationFrame) cancelAnimationFrame(animationFrame);
        animationFrame = 0;
        lastTimestamp = null;
        return;
      }
      if (!animationFrame) animationFrame = requestAnimationFrame(tick);
    }

    function startTyping() {
      stop();
      if (!characters.length) {
        render(0);
        return;
      }
      typing = true;
      sync();
    }

    function clear() {
      stop();
      characters = [];
      element.textContent = "";
    }

    return Object.freeze({
      setText,
      setProgress,
      startTyping,
      finish,
      stop,
      sync,
      clear,
      getText: () => characters.join("")
    });
  }

  namespace.createTextAnimation = create;
})();