(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const playerController = options.playerController;
    const isEnabled = typeof options.isEnabled === "function" ? options.isEnabled : () => false;
    const isZoomed = typeof options.isZoomed === "function" ? options.isZoomed : isEnabled;
    const isTypingTarget = typeof options.isTypingTarget === "function" ? options.isTypingTarget : () => false;
    const getMiningMode = typeof options.getMiningMode === "function" ? options.getMiningMode : () => "off";
    const toggleMiningMode = typeof options.toggleMiningMode === "function" ? options.toggleMiningMode : () => {};
    const onScanStart = typeof options.onScanStart === "function" ? options.onScanStart : () => {};
    const onScanEnd = typeof options.onScanEnd === "function" ? options.onScanEnd : () => {};
    const onReset = typeof options.onReset === "function" ? options.onReset : () => {};
    const onTypingStart = typeof options.onTypingStart === "function" ? options.onTypingStart : () => {};
    const onPlayerInput = typeof options.onPlayerInput === "function" ? options.onPlayerInput : () => {};

    if (!playerController) throw new TypeError("World input requires a player controller");

    function handleKeyDown(event) {
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) {
        onTypingStart();
        return;
      }
      if (!isEnabled()) return;

      if (event.code === "KeyZ") {
        event.preventDefault();
        if (!event.repeat) {
          if (getMiningMode() === "off") {
            onPlayerInput({ type: "mining", code: event.code });
            toggleMiningMode();
          } else {
            toggleMiningMode();
            onPlayerInput({ type: "mining", code: event.code });
          }
        }
        return;
      }

      if (event.code === "KeyE") {
        event.preventDefault();
        if (!event.repeat) onPlayerInput({ type: "scan", code: event.code });
        if (!event.repeat) onScanStart();
        return;
      }

      if (!playerController.movementKey(event)) return;
      event.preventDefault();
      if (!event.repeat) onPlayerInput({ type: "movement", code: event.code });
      if (getMiningMode() !== "off") return;
      playerController.handleKeyDown(event);
    }

    function handleKeyUp(event) {
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      if (!isZoomed()) return;
      if (event.code === "KeyZ") return;
      if (event.code === "KeyE") {
        onScanEnd();
        return;
      }
      // Mining freezes movement and clears pressed keys. Ignore late keyup events
      // from keys held before mining started, otherwise they can start tile snapping.
      if (getMiningMode() !== "off") return;
      playerController.handleKeyUp(event);
    }

    function reset(detail = {}) {
      onReset(detail);
    }

    function handleFocusIn(event) {
      if (isTypingTarget(event.target)) onTypingStart();
    }

    function handleWorldChange(event) {
      if (event.detail?.worldId !== "topdown-2d") reset({ reason: "world-change" });
    }

    function handleBlur() {
      reset({ reason: "window-blur", preserveMining: true });
    }

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", handleBlur);
    document.addEventListener("focusin", handleFocusIn, true);
    window.addEventListener("knowcraft:current-world-change", handleWorldChange);

    return {
      reset,
      destroy() {
        window.removeEventListener("keydown", handleKeyDown, true);
        window.removeEventListener("keyup", handleKeyUp, true);
        window.removeEventListener("blur", handleBlur);
        document.removeEventListener("focusin", handleFocusIn, true);
        window.removeEventListener("knowcraft:current-world-change", handleWorldChange);
      }
    };
  }

  namespace.WorldInput = Object.freeze({ create });
})();
