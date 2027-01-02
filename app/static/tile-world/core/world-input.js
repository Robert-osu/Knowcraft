(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const playerController = options.playerController;
    const gameEvents = namespace.GameEvents;
    const worldSessionId = String(options.worldSessionId || "tile-world:unknown");
    const isEnabled = typeof options.isEnabled === "function" ? options.isEnabled : () => false;
    const isZoomed = typeof options.isZoomed === "function" ? options.isZoomed : isEnabled;
    const isTypingTarget = typeof options.isTypingTarget === "function" ? options.isTypingTarget : () => false;
    const getMiningMode = typeof options.getMiningMode === "function" ? options.getMiningMode : () => "off";
    const toggleMiningMode = typeof options.toggleMiningMode === "function" ? options.toggleMiningMode : () => {};
    const onScanStart = typeof options.onScanStart === "function" ? options.onScanStart : () => {};
    const onScanEnd = typeof options.onScanEnd === "function" ? options.onScanEnd : () => {};
    const onTerritoryScanStart = typeof options.onTerritoryScanStart === "function" ? options.onTerritoryScanStart : () => {};
    const onTerritoryScanEnd = typeof options.onTerritoryScanEnd === "function" ? options.onTerritoryScanEnd : () => {};
    const isTerritoryScanning = typeof options.isTerritoryScanning === "function" ? options.isTerritoryScanning : () => false;
    const getInteraction = typeof options.getInteraction === "function" ? options.getInteraction : () => null;
    const onInteract = typeof options.onInteract === "function" ? options.onInteract : () => {};
    const onReset = typeof options.onReset === "function" ? options.onReset : () => {};
    const onTypingStart = typeof options.onTypingStart === "function" ? options.onTypingStart : () => {};
    const onPlayerInput = typeof options.onPlayerInput === "function" ? options.onPlayerInput : () => {};
    const onMovementIntent = typeof options.onMovementIntent === "function"
      ? options.onMovementIntent : () => {};

    function publishPlayerInput(detail) {
      gameEvents?.publish?.("player.input.received", {
        worldSessionId,
        type: detail.type,
        code: detail.code,
        ...(detail.buildingId ? { buildingId: String(detail.buildingId) } : {})
      });
      return onPlayerInput(detail);
    }

    if (!playerController) throw new TypeError("World input requires a player controller");

    // Keep physical player keys separately: interrupting an autonomous task clears
    // the shared movement set, but must not discard keys the player is holding.
    const manualKeys = new Set();
    const keyCodeFor = key => ({ w: "KeyW", a: "KeyA", s: "KeyS", d: "KeyD" })[key];

    function restoreManualMovement() {
      for (const key of manualKeys) {
        playerController.handleKeyDown({ code: keyCodeFor(key), key });
      }
    }

    function handleKeyDown(event) {
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) {
        manualKeys.clear();
        onTerritoryScanEnd();
        onTypingStart();
        return;
      }
      if (!isEnabled()) return;
      if (isTerritoryScanning()) {
        event.preventDefault();
        return;
      }

      if (event.code === "KeyY") {
        const interaction = getInteraction();
        if (!interaction || event.repeat) return;
        event.preventDefault();
        publishPlayerInput({ type: "interaction", code: event.code, buildingId: interaction.buildingId });
        onInteract(interaction);
        return;
      }

      if (event.code === "KeyZ") {
        event.preventDefault();
        if (!event.repeat) {
          const wasMining = getMiningMode() !== "off";
          // Always give player input priority over an autonomous task. The
          // interruption is synchronous up to the actual world-state shutdown.
          publishPlayerInput({ type: "mining", code: event.code });
          // If an agent task was mining, interruption already forced mining
          // off; do not accidentally start a new manual mining cycle. Manual
          // mining without an agent task keeps its graceful toggle.
          if (!wasMining || getMiningMode() !== "off") toggleMiningMode();
        }
        return;
      }

      if (event.code === "KeyE") {
        event.preventDefault();
        if (!event.repeat) publishPlayerInput({ type: "scan", code: event.code });
        if (!event.repeat) onScanStart();
        return;
      }

      if (event.code === "KeyT") {
        event.preventDefault();
        if (!event.repeat && !isTerritoryScanning()) {
          const interruption = publishPlayerInput({ type: "scan_territory", code: event.code });
          onTerritoryScanStart(interruption);
        }
        return;
      }

      if (isTerritoryScanning()) return;
      const key = playerController.movementKey(event);
      if (!key) return;
      window.KnowcraftWorldProfiler?.event?.("player.movement-keydown", { code: event.code, repeat: Boolean(event.repeat), miningMode: getMiningMode(), visibility: document.visibilityState });
      event.preventDefault();
      manualKeys.add(key);
      if (!event.repeat) {
        const interruption = publishPlayerInput({ type: "movement", code: event.code });
        // If the assistant was mining, cancellation must finish the normal
        // mining shutdown/cooldown before player movement is restored. Keep the
        // physical key pending; keyup removes it before this promise resolves.
        if (getMiningMode() !== "off") {
          if (interruption && typeof interruption.then === "function") {
            interruption.then(() => {
              if (getMiningMode() === "off") {
                restoreManualMovement();
                for (const heldKey of manualKeys) {
                  onMovementIntent(heldKey, { repeat: false, code: keyCodeFor(heldKey) });
                }
              }
            }).catch(error => {
              console.error("[KnowcraftWorldInput] Could not finish agent interruption", error);
            });
          }
          return;
        }
      }
      if (getMiningMode() !== "off") return;
      // Server-authoritative worlds receive direction-only intents on the initial
      // keydown and browser key-repeat cadence; the client never advances position.
      onMovementIntent(key, { repeat: Boolean(event.repeat), code: event.code });
      // Legacy process-local worlds still use the existing local movement controller.
      restoreManualMovement();
    }

    function handleKeyUp(event) {
      if (event.code === "KeyT") {
        onTerritoryScanEnd();
        return;
      }
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      if (!isZoomed()) return;
      if (event.code === "KeyZ") return;
      if (event.code === "KeyE") {
        onScanEnd();
        return;
      }
      // Mining freezes movement and clears pressed keys. Ignore late keyup events
      // from keys held before mining started, otherwise they can start tile snapping.
      const key = playerController.movementKey(event);
      if (key) {
        window.KnowcraftWorldProfiler?.event?.("player.movement-keyup", { code: event.code, miningMode: getMiningMode(), visibility: document.visibilityState });
        manualKeys.delete(key);
      }
      if (getMiningMode() !== "off") return;
      playerController.handleKeyUp(event);
    }

    function reset(detail = {}) {
      window.KnowcraftWorldProfiler?.event?.("player.input-reset", {
        reason: detail?.reason || "unspecified",
        preserveMining: Boolean(detail?.preserveMining),
        heldKeys: Array.from(manualKeys)
      });
      manualKeys.clear();
      onTerritoryScanEnd();
      onReset(detail);
    }

    function handleFocusIn(event) {
      if (isTypingTarget(event.target)) {
        manualKeys.clear();
        onTypingStart();
      }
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
