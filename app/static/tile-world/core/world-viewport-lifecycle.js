(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const holder = options.holder;
    const canvas = options.canvas;
    const uiCanvas = options.uiCanvas;
    const originalNextSibling = options.originalNextSibling || null;
    const createViewport = options.createViewport;
    const resize = typeof options.resize === "function" ? options.resize : () => {};
    const isActive = typeof options.isActive === "function" ? options.isActive : () => true;
    const isReady = typeof options.isReady === "function" ? options.isReady : () => true;
    const onViewportReady = typeof options.onViewportReady === "function" ? options.onViewportReady : () => {};
    const onViewportError = typeof options.onViewportError === "function" ? options.onViewportError : () => {};
    const isStandalone = Boolean(options.isStandalone);
    const zoomStorageKey = options.zoomStorageKey || "";
    const onClose = typeof options.onClose === "function" ? options.onClose : () => {};
    const onZoomStateChange = typeof options.onZoomStateChange === "function" ? options.onZoomStateChange : () => {};
    const onActiveViewportChange = typeof options.onActiveViewportChange === "function" ? options.onActiveViewportChange : () => {};
    const onZoomViewportCreated = typeof options.onZoomViewportCreated === "function" ? options.onZoomViewportCreated : () => {};

    if (!holder || !canvas || !uiCanvas || typeof createViewport !== "function") {
      throw new TypeError("World viewport lifecycle requires holder, canvases and createViewport");
    }

    let overlay = null;
    let gameFrame = null;
    let zoomCanvas = null;
    let zoomViewport = null;
    let zoomed = false;
    let resizeObserver = null;
    let hostResizeObserver = null;
    let hostLayoutObserver = null;
    let activeViewport = holder;
    let skillsDialog = null;
    let achievementsDialog = null;
    const skillCards = [];

    let assistantWidget = null;
    let assistantDialogGroup = null;
    let assistantSprite = null;
    let assistantDialog = null;
    let assistantDialogText = null;
    let assistantThoughtPanel = null;
    let assistantThoughtList = null;
    let assistantThoughtToggle = null;
    let assistantThoughtPollTimer = 0;
    const assistantThoughtResultIds = new Set();
    let assistantChoices = null;
    let assistantPanelFrame = null;
    let assistantCloseButton = null;
    let assistantSpriteStyle = null;
    let assistantWorldActive = true;
    let assistantInteractionReady = window.KnowcraftAssistant?.ready === true;
    let assistantGreetingStarted = false;
    let assistantGreetingPendingSpeech = false;
    let assistantUserInteracted = false;
    let assistantFirstInteractionAt = null;
    let assistantInteractionReadyAt = assistantInteractionReady ? performance.now() : null;
    let assistantGreetingTimerScheduledAt = null;
    let assistantGreetingScheduleCount = 0;
    let assistantGreetingTimer = 0;
    let assistantPresentation = null;
    let assistantHolderPositionChanged = false;
    const assistantHolderOriginalPosition = holder.style.position;
    const assistantColumns = 6;
    const assistantFrameCount = 60;

    function renderAssistantFrame(frame) {
      assistantPresentation?.setFrame(frame);
    }

    function syncAssistantAnimation() {
      assistantPresentation?.sync();
    }

    function handleAssistantVisibilityChange() {
      syncAssistantAnimation();
      if (!document.hidden) scheduleInitialAssistantGreeting();
    }

    function setAssistantAnimationEnabled(enabled) {
      assistantPresentation?.setAnimationEnabled(Boolean(enabled));
    }

    function setAssistantMessage(message, visible = true) {
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-message", {
        detail: { text: String(message ?? ""), visible: Boolean(visible) }
      }));
    }

    function setAssistantDialogVisible(visible) {
      const isVisible = Boolean(visible);
      if (assistantDialogGroup) assistantDialogGroup.hidden = !isVisible;
      if (assistantSprite) assistantSprite.setAttribute("aria-expanded", String(isVisible));
    }

    function recordAssistantUiAction(action, text, details = {}) {
      const event = window.KnowcraftAssistant?.conversationMemory?.recordDialogueEvent?.({
        diagnosticKind: "user-action",
        trigger: "assistant-ui",
        action: { action, text, target: "assistant", source: "assistant-widget", details },
        assistantReady: assistantInteractionReady
      });
      if (!event) console.warn("[Knowcraft assistant] Dialogue event recorder is unavailable:", action);
      return event;
    }

    function dispatchAssistantSystemDialogue(text, trigger, userAction = null) {
      const message = String(text ?? "").trim();
      if (!message) return;
      const event = window.KnowcraftAssistant?.conversationMemory?.recordDialogueEvent?.({
        diagnosticKind: "system-dialogue",
        trigger,
        action: userAction ? {
          action: userAction.action,
          text: userAction.text || ("Выполнил действие интерфейса: " + userAction.action + "."),
          target: "assistant", source: "assistant-widget",
          details: userAction.details || {}
        } : null,
        reaction: { text: message, act: "offer" },
        assistantReady: assistantInteractionReady
      });
      if (!event) console.warn("[Knowcraft assistant] Dialogue event recorder is unavailable:", trigger);
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-message", {
        detail: {
          text: message, diagnosticType: "system-dialogue",
          dialogueTurnId: event?.reaction?.turnId || null,
          dialogueEventId: event?.eventId || null,
          userAction: event?.action || null
        }
      }));
    }

    function scheduleInitialAssistantGreeting() {
      if (!assistantInteractionReady || !assistantUserInteracted || assistantGreetingStarted || assistantGreetingTimer) return;
      assistantGreetingTimerScheduledAt = performance.now();
      assistantGreetingScheduleCount += 1;
      assistantGreetingTimer = window.setTimeout(() => {
        assistantGreetingTimer = 0;
        if (document.hidden) return;
        if (!assistantInteractionReady || !assistantUserInteracted || assistantGreetingStarted) return;
        assistantGreetingStarted = true;
        const greeting = "Привет! Я Комплекс. Мир уже готов, и я тоже. Можешь задать вопрос или попросить меня помочь с действием в игре.";
        const dispatchedAt = performance.now();
        const greetingTiming = {
          firstInteractionAt: assistantFirstInteractionAt,
          assistantReadyAt: assistantInteractionReadyAt,
          timerScheduledAt: assistantGreetingTimerScheduledAt,
          dispatchedAt,
          interactionToReadyMs: assistantFirstInteractionAt != null && assistantInteractionReadyAt != null
            ? Math.round(Math.max(0, assistantInteractionReadyAt - assistantFirstInteractionAt)) : null,
          readyToScheduleMs: assistantFirstInteractionAt != null && assistantGreetingTimerScheduledAt != null
            ? Math.round(Math.max(0, assistantGreetingTimerScheduledAt
              - Math.max(assistantFirstInteractionAt, assistantInteractionReadyAt ?? assistantFirstInteractionAt))) : null,
          scheduledWaitMs: assistantGreetingTimerScheduledAt != null
            ? Math.round(Math.max(0, dispatchedAt - assistantGreetingTimerScheduledAt)) : null,
          firstInteractionToDispatchMs: assistantFirstInteractionAt != null
            ? Math.round(Math.max(0, dispatchedAt - assistantFirstInteractionAt)) : null,
          scheduleCount: assistantGreetingScheduleCount
        };
        const event = window.KnowcraftAssistant?.conversationMemory?.recordDialogueEvent?.({
          diagnosticKind: "initial-greeting",
          trigger: "first-user-interaction",
          delayMs: 2000,
          greetingTiming,
          reaction: { text: greeting, act: "offer", onceKey: "initial-assistant-greeting" },
          assistantReady: assistantInteractionReady
        });
        assistantGreetingPendingSpeech = true;
        if (!event) console.warn("[Knowcraft assistant] Initial greeting could not be registered.");
        window.dispatchEvent(new CustomEvent("knowcraft:assistant-message", {
          detail: {
            text: greeting, deferVisibleUntilSpeech: true, diagnosticType: "initial-greeting",
            dialogueTurnId: event?.reaction?.turnId || null, dialogueEventId: event?.eventId || null
          }
        }));
      }, 2000);
    }

    function handleAssistantFirstInteraction(event) {
      if (assistantUserInteracted || event?.isTrusted !== true) return;
      if (event.type === "keydown" && (event.altKey || event.ctrlKey || event.metaKey)) return;
      assistantUserInteracted = true;
      assistantFirstInteractionAt = performance.now();
      document.removeEventListener("pointerdown", handleAssistantFirstInteraction, true);
      document.removeEventListener("keydown", handleAssistantFirstInteraction, true);
      scheduleInitialAssistantGreeting();
    }

    function setAssistantInteractionReady(ready) {
      const wasReady = assistantInteractionReady;
      assistantInteractionReady = Boolean(ready);
      if (assistantInteractionReady && !wasReady) assistantInteractionReadyAt = performance.now();
      if (assistantSprite) {
        assistantSprite.setAttribute("aria-disabled", String(!assistantInteractionReady));
        assistantSprite.tabIndex = assistantInteractionReady ? 0 : -1;
        assistantSprite.style.pointerEvents = assistantInteractionReady ? "auto" : "none";
        assistantSprite.style.cursor = assistantInteractionReady ? "pointer" : "wait";
      }
      scheduleInitialAssistantGreeting();
    }

    function setAssistantThinking(thinking) {
      if (!assistantDialogText) return;
      if (thinking) {
        assistantPresentation?.clear();
        assistantDialogText.classList.add("is-thinking");
        assistantDialogText.replaceChildren(document.createTextNode("Думаю"));
        const dots = document.createElement("span");
        dots.className = "knowcraft-assistant-thinking-dots";
        dots.setAttribute("aria-hidden", "true");
        for (let index = 0; index < 3; index += 1) {
          const dot = document.createElement("span");
          dot.textContent = "·";
          dot.style.animationDelay = (index * 180) + "ms";
          dots.append(dot);
        }
        assistantDialogText.append(dots);
        setAssistantDialogVisible(true);
        renderAssistantFrame(assistantFrameCount - 1);
        return;
      }
      const wasThinking = assistantDialogText.classList.contains("is-thinking");
      assistantDialogText.classList.remove("is-thinking");
      // A completed silent turn has no assistant-message event to replace
      // the temporary label. Remove only its text; keep the speech bubble and
      // the dialogue interface visible.
      if (wasThinking) assistantDialogText.textContent = "";
    }

    function handleAssistantThinking(event) {
      setAssistantThinking(event.detail?.thinking !== false);
    }

    function appendAssistantThoughtResult(item) {
      if (!item || !item.id || assistantThoughtResultIds.has(item.id) || !assistantThoughtList) return;
      assistantThoughtResultIds.add(item.id);
      const row = document.createElement("li");
      const heading = document.createElement("strong");
      heading.textContent = item.created_at || "Фоновая задача";
      const raw = document.createElement("pre");
      raw.className = "knowcraft-assistant-thought-raw";
      raw.textContent = JSON.stringify(item.result ?? item, null, 2);
      row.append(heading, raw);
      assistantThoughtList.append(row);
      while (assistantThoughtList.children.length > 10) assistantThoughtList.firstElementChild?.remove();
      assistantThoughtList.scrollTop = assistantThoughtList.scrollHeight;
      assistantThoughtPanel.hidden = false;
    }

    async function loadAssistantThoughtResults() {
      if (document.hidden || assistantWidget?.hidden || assistantDialogGroup?.hidden || !assistantWorldActive) return;
      try {
        const response = await fetch("/api/assistant/thought-results?limit=10", {
          credentials: "same-origin", headers: { Accept: "application/json" }
        });
        if (!response.ok) return;
        const payload = await response.json();
        for (const item of payload.results || []) appendAssistantThoughtResult(item);
      } catch (_) {
        // Retry on the next poll after transient network errors.
      }
    }

    function handleAssistantMessage(event) {
      if (typeof event.detail?.text === "string") {
        assistantDialogText?.classList.remove("is-thinking");
        // Keep the dialogue usable while the presentation bundle is still loading.
        if (!assistantPresentation && assistantDialogText) {
          assistantDialogText.textContent = event.detail.text;
        }
        if (event.detail.deferVisibleUntilSpeech === true) {
          // Keep the greeting hidden while the TTS service synthesizes audio.
          // The dialog opens only after the browser confirms actual playback.
          return;
        }
        setAssistantDialogVisible(event.detail.visible !== false && Boolean(event.detail.text.trim()));
      } else if (typeof event.detail?.visible === "boolean" && assistantDialogGroup) {
        setAssistantDialogVisible(event.detail.visible);
        if (!event.detail.visible) assistantPresentation?.stop();
      }
    }

    function buildAssistantSpriteAnimation() {
      const style = document.createElement("style");
      const keyframes = [];
      for (let frame = 0; frame < assistantFrameCount; frame += 1) {
        const column = frame % assistantColumns;
        const row = Math.floor(frame / assistantColumns);
        const position = (frame / assistantFrameCount) * 100;
        keyframes.push(
          `${position.toFixed(4)}% { background-position: ${(column / (assistantColumns - 1)) * 100}% ${(row / 9) * 100}%; }`
        );
      }
      keyframes.push("100% { background-position: 0% 0%; }");
      style.textContent = `
        @keyframes knowcraft-assistant-sprite {
          ${keyframes.join("\n")}
        }
        .knowcraft-assistant-sprite {
          width: 100%;
          height: 100%;
          background-image: url("/static/worlds/2d/ui/assistent/assistant-dialog-3.webp");
          background-repeat: no-repeat;
          background-size: 600% 1000%;
          transform: scaleX(-1);
          background-position: 0% 0%;
          pointer-events: auto;
          cursor: pointer;
        }
        .knowcraft-assistant-sprite:focus-visible {
          outline: 2px solid rgba(89, 229, 255, 0.9);
          outline-offset: -5px;
        }
        .knowcraft-assistant-sprite.is-paused { }
        .knowcraft-assistant-dialog-group {
          position: absolute;
          inset: 0;
          pointer-events: none;
        }
        .knowcraft-assistant-dialog-group[hidden] {
          display: none !important;
        }
        .knowcraft-assistant-dialog {
          position: absolute;
          right: calc(100% - 4px);
          bottom: 162px;
          width: calc(var(--assistant-panel-base, 280px) + 18px);
          min-height: 90px;
          padding: 4px 2px;
          box-sizing: border-box;
          color: #e8fbff;
          font: 500 15px/1.55 system-ui, sans-serif;
          letter-spacing: 0.01em;
          overflow-wrap: anywhere;
          pointer-events: none;
          filter: drop-shadow(0 0 5px rgba(0, 234, 255, 0.14));
        }
        .knowcraft-assistant-title {
          position: absolute;
          left: 50%;
          bottom: calc(100% + 8px);
          transform: translateX(-50%);
          display: flex;
          align-items: center;
          gap: 9px;
          color: #8ceeff;
          font: 600 15px/1.2 system-ui, sans-serif;
          letter-spacing: 0.045em;
          white-space: nowrap;
          text-shadow: 0 0 9px rgba(0, 234, 255, 0.28);
        }
        .knowcraft-assistant-title-icon {
          width: 23px;
          height: 23px;
          flex: 0 0 23px;
          color: #59e5ff;
          filter: drop-shadow(0 0 4px rgba(0, 234, 255, 0.32));
        }
        .knowcraft-assistant-panel-frame {
          position: absolute;
          z-index: 8;
          transform: translateY(-8px);
          pointer-events: none;
          left: calc(4px - var(--assistant-panel-base, 280px) - 34px);
          right: -16px;
          top: calc(100% - 280px);
          bottom: 22px;
          width: calc(var(--assistant-panel-base, 280px) + 50px);
          overflow: visible;
          color: rgba(89, 229, 255, 0.78);
          filter: drop-shadow(0 0 3px rgba(0, 234, 255, 0.12));
        }
        .knowcraft-assistant-panel-frame path {
          fill: none;
          stroke: currentColor;
          stroke-width: 2.7;
          vector-effect: non-scaling-stroke;
          stroke-linecap: square;
          stroke-linejoin: bevel;
        }
        .knowcraft-assistant-close {
          position: absolute;
          z-index: 10;
          top: 7px;
          left: -16px;
          right: auto;
          width: 25px;
          height: 25px;
          display: grid;
          place-items: center;
          padding: 0;
          border: 0;
          background: transparent;
          color: #baf8ff;
          font: 700 21px/1 system-ui, sans-serif;
          cursor: pointer;
          pointer-events: auto;
          text-shadow: 0 0 8px #00eaff, 0 0 14px #00eaff;
        }
        .knowcraft-assistant-close:hover {
          color: #fff;
          background: transparent;
          text-shadow: 0 0 10px #00eaff, 0 0 18px #00eaff;
        }
        .knowcraft-assistant-dialog::before {
          content: "";
          position: absolute;
          inset: 0;
          background: #59e5ff;
          clip-path: polygon(
            12px 0,
            calc(100% - 30px) 0,
            calc(100% - 18px) 12px,
            calc(100% - 18px) calc(62% - 18px),
            100% 62%,
            calc(100% - 18px) 62%,
            calc(100% - 18px) calc(100% - 12px),
            calc(100% - 30px) 100%,
            12px 100%,
            0 calc(100% - 12px),
            0 12px
          );
        }
        .knowcraft-assistant-choices {
          position: absolute;
          top: calc(100% - 154px);
          right: calc(100% - 4px);
          width: calc(var(--assistant-panel-base, 280px) + 18px);
          display: flex;
          flex-direction: column;
          gap: 7px;
          pointer-events: auto;
        }
        .knowcraft-assistant-input-form {
          position: relative;
          width: calc(100% - 24px);
          align-self: flex-start;
          pointer-events: auto;
        }
        .knowcraft-assistant-input {
          box-sizing: border-box;
          display: block;
          width: 100%;
          min-height: 38px;
          padding: 9px 43px 9px 13px;
          appearance: none;
          border: 1px solid rgba(89, 229, 255, 0.48);
          border-radius: 7px;
          outline: none;
          background: rgba(0, 18, 37, 0.78);
          color: rgba(232, 251, 255, 0.96);
          font: 500 12px/1.4 system-ui, sans-serif;
          letter-spacing: 0.01em;
          box-shadow: inset 0 0 12px rgba(0, 234, 255, 0.045);
          transition: background 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
        }
        .knowcraft-assistant-input::placeholder {
          color: rgba(190, 226, 235, 0.62);
        }
        .knowcraft-assistant-input:focus {
          border-color: rgba(89, 229, 255, 0.9);
          background: rgba(0, 28, 48, 0.9);
          box-shadow: inset 0 0 12px rgba(0, 234, 255, 0.07), 0 0 8px rgba(0, 234, 255, 0.12);
        }
        .knowcraft-assistant-input-submit {
          position: absolute;
          top: 3px;
          right: 3px;
          width: 32px;
          height: 32px;
          display: grid;
          place-items: center;
          padding: 0;
          border: 0;
          border-radius: 5px;
          background: rgba(0, 112, 139, 0.36);
          color: #a9f4ff;
          font: 600 17px/1 system-ui, sans-serif;
          cursor: pointer;
          transition: background 140ms ease, color 140ms ease;
        }
        .knowcraft-assistant-input-submit:hover {
          background: rgba(0, 160, 190, 0.48);
          color: #fff;
        }
        .knowcraft-assistant-input-submit:focus-visible {
          outline: 1px solid #59e5ff;
          outline-offset: 1px;
        }
        .knowcraft-assistant-choice {
          box-sizing: border-box;
          min-height: 34px;
          width: 66.6667%;
          align-self: flex-start;
          padding: 7px 16px;
          cursor: pointer;
          appearance: none;
          border: 1px solid rgba(89, 229, 255, 0.42);
          border-radius: 999px;
          background: rgba(0, 18, 37, 0.78);
          color: rgba(232, 251, 255, 0.92);
          font: 500 12px/1.35 system-ui, sans-serif;
          letter-spacing: 0.015em;
          text-align: left;
          box-shadow: inset 0 0 12px rgba(0, 234, 255, 0.045);
          transition: background 140ms ease, border-color 140ms ease, transform 140ms ease;
        }
        .knowcraft-assistant-choice:hover {
          border-color: rgba(89, 229, 255, 0.9);
          background: rgba(0, 48, 72, 0.92);
        }
        .knowcraft-assistant-choice:active {
          transform: translateX(2px) scale(0.985);
          background: rgba(0, 70, 96, 0.94);
        }
        .knowcraft-assistant-choice:focus-visible {
          outline: 1px solid #59e5ff;
          outline-offset: 2px;
        }
        .knowcraft-assistant-choice:nth-child(2) {
          background: rgba(0, 25, 48, 0.72);
        }
        .knowcraft-assistant-copy-context {
          box-sizing: border-box;
          min-height: 30px;
          width: 66.6667%;
          align-self: flex-start;
          padding: 6px 12px;
          border: 1px solid rgba(89, 229, 255, 0.24);
          border-radius: 6px;
          background: rgba(0, 8, 20, 0.58);
          color: rgba(170, 226, 237, 0.78);
          font: 500 11px/1.3 system-ui, sans-serif;
          text-align: left;
          cursor: pointer;
          pointer-events: auto;
        }
        .knowcraft-assistant-copy-context:hover {
          border-color: rgba(89, 229, 255, 0.72);
          color: #d9fbff;
          background: rgba(0, 42, 62, 0.82);
        }
        .knowcraft-assistant-copy-context:focus-visible {
          outline: 1px solid #59e5ff;
          outline-offset: 2px;
        }
        .knowcraft-assistant-dialog-text {
          position: absolute;
          z-index: 1;
          inset: 1px;
          box-sizing: border-box;
          display: block;
          padding: 6px 37px 22px 19px;
          overflow-x: hidden;
          overflow-y: auto;
          scrollbar-width: none;
          -ms-overflow-style: none;
          background: rgba(0, 8, 20, 0.94);
          clip-path: polygon(
            11px 0,
            calc(100% - 30px) 0,
            calc(100% - 19px) 11px,
            calc(100% - 19px) calc(62% - 17px),
            calc(100% - 3px) calc(62% - 1px),
            calc(100% - 19px) calc(62% - 1px),
            calc(100% - 19px) calc(100% - 11px),
            calc(100% - 30px) 100%,
            11px 100%,
            0 calc(100% - 11px),
            0 11px
          );
        }
        .knowcraft-assistant-dialog-text::-webkit-scrollbar {
          display: none;
        }
        .knowcraft-assistant-dialog-text.is-thinking {
          display: flex;
          align-items: center;
          gap: 2px;
          color: #a9f4ff;
          font-style: italic;
          letter-spacing: 0.035em;
        }
        .knowcraft-assistant-thinking-dots {
          display: inline-flex;
          align-items: center;
          gap: 1px;
          padding-left: 2px;
        }
        .knowcraft-assistant-thinking-dots span {
          opacity: 0.25;
          animation: knowcraft-assistant-thinking-pulse 900ms ease-in-out infinite;
        }
        .knowcraft-assistant-laziness-toggle {
          box-sizing: border-box;
          width: 66.6667%;
          align-self: flex-start;
          min-height: 30px;
          padding: 6px 12px;
          border: 1px solid rgba(89, 229, 255, 0.24);
          border-radius: 6px;
          background: rgba(0, 8, 20, 0.58);
          color: rgba(170, 226, 237, 0.86);
          font: 500 11px/1.3 system-ui, sans-serif;
          text-align: left;
          cursor: pointer;
          pointer-events: auto;
        }
        .knowcraft-assistant-laziness-toggle:hover {
          border-color: rgba(89, 229, 255, 0.72);
          color: #d9fbff;
        }
        .knowcraft-assistant-laziness-panel {
          box-sizing: border-box;
          width: 82%;
          align-self: flex-start;
          padding: 9px 11px;
          border: 1px solid rgba(89, 229, 255, 0.3);
          border-radius: 7px;
          background: rgba(0, 8, 20, 0.94);
          color: #baf5ff;
          font: 11px/1.4 system-ui, sans-serif;
          pointer-events: auto;
        }
        .knowcraft-assistant-laziness-panel[hidden] { display: none !important; }
        .knowcraft-assistant-laziness-header {
          display: flex;
          justify-content: space-between;
          gap: 10px;
          margin-bottom: 6px;
        }
        .knowcraft-assistant-laziness-range {
          display: block;
          width: 100%;
          accent-color: #59e5ff;
          cursor: pointer;
        }
        .knowcraft-assistant-thought-panel {
          position: absolute;
          z-index: 12;
          right: 2px;
          bottom: calc(100% - 8px);
          width: min(320px, 82vw);
          max-height: 184px;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          border: 1px solid rgba(89, 229, 255, .38);
          border-radius: 8px;
          background: rgba(0, 8, 20, .96);
          color: #d9f8ff;
          box-shadow: 0 0 16px rgba(0, 210, 255, .10);
          pointer-events: auto;
          font: 11px/1.35 system-ui, sans-serif;
        }
        .knowcraft-assistant-thought-panel[hidden] { display: none !important; }
        .knowcraft-assistant-thought-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 7px 9px;
          border-bottom: 1px solid rgba(89, 229, 255, .2);
          color: #59e5ff;
          font-weight: 700;
          letter-spacing: .035em;
        }
        .knowcraft-assistant-thought-toggle {
          padding: 1px 5px;
          border: 0;
          background: transparent;
          color: #a9f4ff;
          cursor: pointer;
          font: inherit;
        }
        .knowcraft-assistant-thought-list {
          display: flex;
          flex-direction: column;
          gap: 7px;
          margin: 0;
          padding: 8px 10px 9px 24px;
          overflow: auto;
          scrollbar-width: thin;
          scrollbar-color: rgba(89, 229, 255, .45) transparent;
        }
        .knowcraft-assistant-thought-list li { padding-left: 1px; }
        .knowcraft-assistant-thought-list strong {
          display: block;
          margin-bottom: 1px;
          color: #80eaff;
          font-size: 10px;
          font-weight: 700;
        }
        .knowcraft-assistant-thought-list span {
          display: block;
          color: rgba(220, 244, 250, .82);
        }
        .knowcraft-assistant-thought-raw {
          margin: 3px 0 0;
          padding: 7px;
          max-height: 180px;
          overflow: auto;
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          border-left: 1px solid rgba(89, 229, 255, .35);
          color: rgba(220, 244, 250, .86);
          background: rgba(0, 18, 37, .52);
          font: 10px/1.4 ui-monospace, monospace;
        }
        @keyframes knowcraft-assistant-thinking-pulse {
          0%, 60%, 100% { opacity: 0.25; transform: translateY(0); }
          30% { opacity: 1; transform: translateY(-2px); }
        }

      `;
      document.head.append(style);
      return style;
    }

    function initializeAssistantPresentation() {
      if (assistantPresentation || !assistantWidget) return Boolean(assistantPresentation);
      const createPresentation = window.KnowcraftAssistantPresentation?.create;
      if (typeof createPresentation !== "function") return false;
      assistantPresentation = createPresentation({
        textElement: assistantDialogText,
        spriteElement: assistantSprite,
        frameCount: assistantFrameCount,
        columns: assistantColumns,
        duration: 5000,
        typingInterval: 36,
        isVisible: () => Boolean(assistantWidget && !assistantWidget.hidden && !document.hidden && assistantWorldActive)
      });
      syncAssistantAnimation();
      return true;
    }

    function createAssistantWidget() {
      if (getComputedStyle(holder).position === "static") {
        holder.style.position = "relative";
        assistantHolderPositionChanged = true;
      }
      assistantWidget = document.createElement("div");
      assistantWidget.className = "knowcraft-assistant-widget";
      // Keep UI interaction separate from the world and its global input handlers.
      // In particular, a choice must not also be treated as a world click.
      for (const type of ["pointerdown", "pointerup", "click", "dblclick"]) {
        assistantWidget.addEventListener(type, event => event.stopPropagation());
      }
      assistantWidget.setAttribute("aria-label", "Виртуальная помощница");
      assistantDialogGroup = document.createElement("div");
      assistantDialogGroup.className = "knowcraft-assistant-dialog-group";
      assistantDialogGroup.setAttribute("role", "group");
      assistantDialogGroup.setAttribute("aria-label", "Диалог с виртуальным помощником");
      assistantWidget.style.cssText = [
        "position:absolute",
        "right:18px",
        "bottom:18px",
        "z-index:7",
        "width:276px",
        "--assistant-panel-base:280px",
        "aspect-ratio:1",
        "pointer-events:none",
        "overflow:visible",
        "background-color:transparent !important"
      ].join(";");

      assistantSpriteStyle = buildAssistantSpriteAnimation();
      assistantSprite = document.createElement("div");
      assistantSprite.className = "knowcraft-assistant-sprite";
      assistantSprite.setAttribute("role", "button");
      assistantSprite.setAttribute("tabindex", assistantInteractionReady ? "0" : "-1");
      assistantSprite.setAttribute("aria-label", "Открыть диалог с виртуальным помощником");
      assistantSprite.setAttribute("aria-expanded", "false");
      assistantSprite.setAttribute("aria-disabled", String(!assistantInteractionReady));
      assistantSprite.style.backgroundColor = "transparent";
      assistantSprite.style.pointerEvents = assistantInteractionReady ? "auto" : "none";
      assistantSprite.style.cursor = assistantInteractionReady ? "pointer" : "wait";
      const openAssistantDialog = () => {
        if (!assistantInteractionReady || !assistantDialogGroup || !assistantDialogGroup.hidden) return;
        // The first click is the activation gesture for the delayed initial greeting.
        if (assistantGreetingTimer && !assistantGreetingStarted) return;
        dispatchAssistantSystemDialogue("Привет! Я рядом, если понадобится помощь.", "assistant-dialog-open",
          { action: "open-assistant-dialog", text: "Открыл диалог с Комплексом." });
      };
      assistantSprite.addEventListener("click", openAssistantDialog);
      assistantSprite.addEventListener("keydown", (event) => {
        if (!assistantInteractionReady || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        openAssistantDialog();
      });

      assistantDialog = document.createElement("div");
      assistantDialog.className = "knowcraft-assistant-dialog";
      assistantDialog.setAttribute("role", "status");
      assistantDialog.setAttribute("aria-live", "polite");
      const assistantTitle = document.createElement("div");
      assistantTitle.className = "knowcraft-assistant-title";
      const assistantTitleIcon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      assistantTitleIcon.setAttribute("class", "knowcraft-assistant-title-icon");
      assistantTitleIcon.setAttribute("viewBox", "0 0 24 24");
      assistantTitleIcon.setAttribute("fill", "none");
      assistantTitleIcon.setAttribute("stroke", "currentColor");
      assistantTitleIcon.setAttribute("stroke-width", "1.7");
      assistantTitleIcon.setAttribute("stroke-linecap", "round");
      assistantTitleIcon.setAttribute("stroke-linejoin", "round");
      const robotHead = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      robotHead.setAttribute("x", "4");
      robotHead.setAttribute("y", "7");
      robotHead.setAttribute("width", "16");
      robotHead.setAttribute("height", "13");
      robotHead.setAttribute("rx", "3");
      const robotAntenna = document.createElementNS("http://www.w3.org/2000/svg", "path");
      robotAntenna.setAttribute("d", "M12 3v4m-2-1h4M8 12h.01M16 12h.01M9 16h6");
      assistantTitleIcon.append(robotHead, robotAntenna);
      const assistantTitleLabel = document.createElement("span");
      assistantTitleLabel.textContent = "Виртуальный помощник";
      assistantTitle.append(assistantTitleIcon, assistantTitleLabel);

      assistantDialogText = document.createElement("span");
      assistantDialogText.className = "knowcraft-assistant-dialog-text";
      assistantDialogText.textContent = "";
      assistantDialog.append(assistantTitle, assistantDialogText);

      assistantChoices = document.createElement("div");
      assistantChoices.className = "knowcraft-assistant-choices";
      const assistantInputForm = document.createElement("form");
      assistantInputForm.className = "knowcraft-assistant-input-form";
      assistantInputForm.setAttribute("role", "search");
      const assistantInput = document.createElement("input");
      assistantInput.type = "text";
      assistantInput.className = "knowcraft-assistant-input";
      assistantInput.name = "question";
      assistantInput.placeholder = "Задай свой вопрос…";
      assistantInput.setAttribute("aria-label", "Задать вопрос виртуальному помощнику");
      assistantInput.autocomplete = "off";
      const assistantInputSubmit = document.createElement("button");
      assistantInputSubmit.type = "submit";
      assistantInputSubmit.className = "knowcraft-assistant-input-submit";
      assistantInputSubmit.textContent = "➤";
      assistantInputSubmit.setAttribute("aria-label", "Отправить вопрос");
      assistantInputForm.append(assistantInput, assistantInputSubmit);
      const setAssistantInputState = (state, message = "") => {
        const ready = state === "ready";
        assistantInput.disabled = !ready;
        assistantInputSubmit.disabled = !ready;
        assistantInput.placeholder = ready ? "Задай свой вопрос…" : message || "Комплекс загружается…";
        assistantInputForm.setAttribute("aria-busy", ready ? "false" : "true");
        assistantInputForm.dataset.assistantState = state;
      };
      const assistantStartupError = window.KnowcraftAssistantInitializationError || "";
      setAssistantInputState(
        assistantStartupError ? "error"
          : window.KnowcraftAssistant?.ready === true ? "ready" : "loading",
        assistantStartupError || ""
      );
      if (assistantStartupError) assistantInput.title = assistantStartupError;
      window.addEventListener("knowcraft:assistant-initialization-delayed", () => {
        if (window.KnowcraftAssistant?.ready === true) return;
        setAssistantInputState("loading", "Подготовка Комплекса занимает больше времени…");
        assistantInput.title = "Игровой мир уже доступен. Чат включится после завершения обязательной подготовки Комплекса.";
      });
      window.addEventListener("knowcraft:assistant-ready", () => {
        setAssistantInputState("ready");
        assistantInput.title = "";
      });
      window.addEventListener("knowcraft:assistant-initialization-error", event => {
        setAssistantInputState("error", "Комплекс не загрузился — обнови страницу");
        assistantInput.title = String(event.detail?.message || "Ошибка запуска Комплекса");
      });
      assistantInputForm.addEventListener("submit", (event) => {
        event.preventDefault();
        const question = assistantInput.value.trim();
        if (!question) return;
        setAssistantThinking(true);
        window.dispatchEvent(new CustomEvent("knowcraft:assistant-query", {
          detail: {
            text: question,
            submittedAt: typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()
          }
        }));
        assistantInput.value = "";
      });
      assistantChoices.append(assistantInputForm);

      const assistantChoiceOptions = [
        { id: "repeat", label: "Повтори" }
      ];
      assistantChoiceOptions.forEach((option, index) => {
        const choice = document.createElement("button");
        choice.type = "button";
        choice.className = "knowcraft-assistant-choice";
        choice.textContent = option.label;
        choice.addEventListener("click", () => {
          if (option.id === "repeat") {
            // The initial greeting may not have been stored yet.
            // Repeating an empty message must never hide the dialog.
            const previousMessage = assistantPresentation?.getText?.().trim() || "";
            dispatchAssistantSystemDialogue(
              previousMessage || "Привет! Я рядом, если понадобится помощь.",
              "repeat-button",
              { action: "repeat-assistant-speech", text: "Попросил Комплекс повторить последнюю реплику." }
            );
            return;
          }
          const replies = {
            "more-details": "Конечно! Я могу объяснить, как всё устроено, и показать важные детали. С чего начнём?",
            help: "Давай разберёмся вместе. Опиши, что именно вызывает вопросы, и я помогу найти решение.",
          };
          dispatchAssistantSystemDialogue(
            replies[option.id] || "Я здесь, если понадобится помощь.",
            "quick-reply:" + option.id,
            { action: "assistant-quick-reply:" + option.id, text: "Выбрал готовый ответ: " + option.label + "." }
          );
          window.dispatchEvent(new CustomEvent("knowcraft:assistant-choice", {
            detail: { id: option.id, label: option.label, index }
          }));
        });
        assistantChoices.append(choice);
      });

      const copyContextButton = document.createElement("button");
      copyContextButton.type = "button";
      copyContextButton.className = "knowcraft-assistant-copy-context";
      copyContextButton.textContent = "Скопировать контекст ответа";
      copyContextButton.setAttribute("aria-label", "Скопировать диагностический контекст последнего ответа");
      copyContextButton.title = "Скопировать последние вопросы, ответ и этапы обработки Комплексом";
      copyContextButton.addEventListener("click", async () => {
        const report = window.KnowcraftAssistant?.getDiagnosticReport?.();
        if (!report) {
          copyContextButton.textContent = "Контекст недоступен";
          return;
        }
        try {
          if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(report);
          } else {
            const temporary = document.createElement("textarea");
            temporary.value = report;
            temporary.setAttribute("readonly", "");
            temporary.style.position = "fixed";
            temporary.style.opacity = "0";
            document.body.append(temporary);
            temporary.select();
            const copied = document.execCommand("copy");
            temporary.remove();
            if (!copied) throw new Error("Clipboard copy was rejected");
          }
          copyContextButton.textContent = "Контекст скопирован";
          recordAssistantUiAction("copy-diagnostic-context", "Скопировал диагностический контекст Комплекса.");
        } catch (error) {
          console.warn("[Knowcraft assistant] Could not copy diagnostic context:", error);
          copyContextButton.textContent = "Не удалось скопировать";
        }
        window.setTimeout(() => {
          copyContextButton.textContent = "Скопировать контекст ответа";
        }, 1800);
      });
      assistantChoices.append(copyContextButton);

      const lazinessToggle = document.createElement("button");
      lazinessToggle.type = "button";
      lazinessToggle.className = "knowcraft-assistant-laziness-toggle";
      lazinessToggle.setAttribute("aria-expanded", "false");
      const lazinessPanel = document.createElement("div");
      lazinessPanel.className = "knowcraft-assistant-laziness-panel";
      lazinessPanel.hidden = true;
      const lazinessHeader = document.createElement("div");
      lazinessHeader.className = "knowcraft-assistant-laziness-header";
      const lazinessLabel = document.createElement("label");
      lazinessLabel.textContent = "Лень Комплекса";
      const lazinessValue = document.createElement("output");
      const lazinessRange = document.createElement("input");
      lazinessRange.type = "range";
      lazinessRange.className = "knowcraft-assistant-laziness-range";
      lazinessRange.min = "0";
      lazinessRange.max = "100";
      lazinessRange.step = "1";
      lazinessRange.setAttribute("aria-label", "Уровень лени Комплекса от 0 до 100");
      lazinessLabel.htmlFor = "knowcraft-assistant-laziness";
      lazinessRange.id = "knowcraft-assistant-laziness";
      const responseStyle = window.KnowcraftAssistant?.responseStyle;
      const initialLaziness = responseStyle?.getLevel?.() ?? 65;
      lazinessRange.value = String(initialLaziness);
      lazinessValue.value = String(initialLaziness);
      lazinessValue.textContent = String(initialLaziness);
      lazinessHeader.append(lazinessLabel, lazinessValue);
      lazinessPanel.append(lazinessHeader, lazinessRange);
      lazinessToggle.textContent = "Лень: " + initialLaziness + "/100";
      lazinessToggle.addEventListener("click", () => {
        lazinessPanel.hidden = !lazinessPanel.hidden;
        lazinessToggle.setAttribute("aria-expanded", String(!lazinessPanel.hidden));
        recordAssistantUiAction(
          lazinessPanel.hidden ? "close-response-style-settings" : "open-response-style-settings",
          lazinessPanel.hidden ? "Закрыл настройки стиля ответа Комплекса." : "Открыл настройки стиля ответа Комплекса."
        );
      });
      lazinessRange.addEventListener("input", () => {
        const level = Number(lazinessRange.value);
        const savedLevel = responseStyle?.setLevel?.(level) ?? level;
        lazinessValue.value = String(savedLevel);
        lazinessValue.textContent = String(savedLevel);
        lazinessToggle.textContent = "Лень: " + savedLevel + "/100";
      });
      lazinessRange.addEventListener("change", () => {
        recordAssistantUiAction("change-response-style-level", "Изменил уровень лени Комплекса.",
          { level: Number(lazinessRange.value) });
      });
      assistantChoices.append(lazinessToggle, lazinessPanel);

      assistantPanelFrame = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      assistantPanelFrame.setAttribute("class", "knowcraft-assistant-panel-frame");
      assistantPanelFrame.setAttribute("viewBox", "0 0 100 100");
      assistantPanelFrame.setAttribute("preserveAspectRatio", "none");
      assistantPanelFrame.setAttribute("aria-hidden", "true");
      const assistantPanelOutline = document.createElementNS("http://www.w3.org/2000/svg", "path");
      assistantPanelOutline.setAttribute("d", "M 99 16 L 94 21 M 99 16 V 6 L 94 1 H 43 L 41 -1 H 6 L 1 4 V 73.5 L 6 78.5 H 68.7 L 70.3 76.9");
      assistantPanelFrame.append(assistantPanelOutline);
      const assistantPanelBreakAccent = document.createElementNS("http://www.w3.org/2000/svg", "path");
      assistantPanelBreakAccent.setAttribute("d", "M 69.5 77.7 L 70.3 76.9");
      assistantPanelBreakAccent.setAttribute("fill", "none");
      assistantPanelBreakAccent.setAttribute("stroke", "currentColor");
      assistantPanelBreakAccent.setAttribute("stroke-width", "5.5");
      assistantPanelBreakAccent.setAttribute("stroke-linecap", "square");
      assistantPanelBreakAccent.setAttribute("vector-effect", "non-scaling-stroke");
      assistantPanelFrame.append(assistantPanelBreakAccent);

      assistantCloseButton = document.createElement("button");
      assistantCloseButton.type = "button";
      assistantCloseButton.className = "knowcraft-assistant-close";
      assistantCloseButton.textContent = "×";
      assistantCloseButton.setAttribute("aria-label", "Закрыть диалог с помощником");
      assistantCloseButton.title = "Закрыть диалог";
      assistantCloseButton.addEventListener("click", () => {
        // Stop first so cancellation is attached to the speech event being closed.
        window.KnowcraftTTS?.stop?.();
        recordAssistantUiAction("close-assistant-dialog", "Закрыл диалог с Комплексом.");
        assistantGreetingPendingSpeech = false;
        setAssistantDialogVisible(false);
        assistantPresentation?.stop();
        if (assistantThoughtPollTimer) window.clearInterval(assistantThoughtPollTimer);
        assistantThoughtPollTimer = 0;
        renderAssistantFrame(assistantFrameCount - 1);
        syncAssistantAnimation();
      });

      assistantDialogGroup.append(assistantPanelFrame, assistantCloseButton, assistantDialog, assistantChoices);
      assistantThoughtPanel = document.createElement("section");
      assistantThoughtPanel.className = "knowcraft-assistant-thought-panel";
      assistantThoughtPanel.setAttribute("aria-label", "Краткий журнал обработки Комплекса");
      const thoughtHeader = document.createElement("div");
      thoughtHeader.className = "knowcraft-assistant-thought-header";
      const thoughtTitle = document.createElement("span");
      thoughtTitle.textContent = "РЕЗУЛЬТАТЫ ФОНОВОЙ РАБОТЫ";
      assistantThoughtToggle = document.createElement("button");
      assistantThoughtToggle.type = "button";
      assistantThoughtToggle.className = "knowcraft-assistant-thought-toggle";
      assistantThoughtToggle.textContent = "Скрыть";
      assistantThoughtToggle.setAttribute("aria-expanded", "true");
      assistantThoughtList = document.createElement("ol");
      assistantThoughtList.className = "knowcraft-assistant-thought-list";
      const initialThought = document.createElement("li");
      initialThought.textContent = "Ожидаю результаты фоновых задач.";
      assistantThoughtList.append(initialThought);
      assistantThoughtToggle.addEventListener("click", () => {
        const collapsed = !assistantThoughtList.hidden;
        assistantThoughtList.hidden = collapsed;
        assistantThoughtToggle.textContent = collapsed ? "Показать" : "Скрыть";
        assistantThoughtToggle.setAttribute("aria-expanded", String(!collapsed));
      });
      thoughtHeader.append(thoughtTitle, assistantThoughtToggle);
      assistantThoughtPanel.append(thoughtHeader, assistantThoughtList);
      assistantWidget.append(assistantThoughtPanel, assistantDialogGroup, assistantSprite);
      assistantDialogGroup.hidden = true;

      assistantWorldActive = isActive();
      assistantWidget.hidden = !assistantWorldActive;
      holder.append(assistantWidget);
      // The game viewport is created before the assistant's background bundle.
      // Attach the coordinator when that bundle announces readiness; never block
      // or abort world creation because presentation assets are still loading.
      window.addEventListener("knowcraft:assistant-presentation-ready", initializeAssistantPresentation);
      initializeAssistantPresentation();
      document.addEventListener("pointerdown", handleAssistantFirstInteraction, { capture: true, passive: true });
      document.addEventListener("keydown", handleAssistantFirstInteraction, true);
      document.addEventListener("visibilitychange", handleAssistantVisibilityChange);
      window.addEventListener("knowcraft:assistant-message", handleAssistantMessage);
      window.addEventListener("knowcraft:assistant-thinking", handleAssistantThinking);
      window.addEventListener("knowcraft:assistant-ready", () => setAssistantInteractionReady(true));
      window.addEventListener("knowcraft:assistant-initialization-error", () => setAssistantInteractionReady(false));
      window.addEventListener("knowcraft:assistant-speech-start", () => {
        if (!assistantGreetingPendingSpeech) return;
        assistantGreetingPendingSpeech = false;
        setAssistantDialogVisible(true);
      });
      window.addEventListener("knowcraft:assistant-speech-end", event => {
        if (!assistantGreetingPendingSpeech || !event.detail?.error) return;
        // If synthesis or playback fails, still expose the written greeting.
        assistantGreetingPendingSpeech = false;
        setAssistantDialogVisible(true);
      });
      setAssistantInteractionReady(window.KnowcraftAssistant?.ready === true);
      loadAssistantThoughtResults();
      assistantThoughtPollTimer = window.setInterval(loadAssistantThoughtResults, 60000);
    }

    function moveAssistantWidget(parent) {
      if (assistantWidget && parent && assistantWidget.parentElement !== parent) {
        parent.append(assistantWidget);
        syncAssistantAnimation();
      }
    }

    function setZoomed(value) {
      zoomed = Boolean(value);
      onZoomStateChange(zoomed);
    }

    function shouldRestoreExpandedView() {
      if (isStandalone) return true;
      try { return localStorage.getItem(zoomStorageKey) === "true"; }
      catch (_) { return false; }
    }

    function closeSkillsDialog() {
      if (!skillsDialog || skillsDialog.hidden) return;
      if (window.AppModalManager) window.AppModalManager.close(skillsDialog);
      else {
        skillsDialog.classList.remove("is-open");
        skillsDialog.hidden = true;
      }
      skillsDialog.querySelector(".island-skills-dialog-close")?.blur();
    }

    function openSkillsDialog() {
      if (!skillsDialog) return;
      if (window.AppModalManager) window.AppModalManager.open(skillsDialog);
      else {
        skillsDialog.hidden = false;
        skillsDialog.classList.add("is-open");
        skillsDialog.setAttribute("aria-modal", "true");
      }
      loadSkillProgress();
      skillsDialog.querySelector(".island-skills-dialog-close")?.focus();
    }

    function closeAchievementsDialog() {
      if (!achievementsDialog || achievementsDialog.hidden) return;
      if (window.AppModalManager) window.AppModalManager.close(achievementsDialog);
      else {
        achievementsDialog.classList.remove("is-open");
        achievementsDialog.hidden = true;
      }
      achievementsDialog.querySelector(".island-skills-dialog-close")?.blur();
    }

    function openAchievementsDialog() {
      if (!achievementsDialog) return;
      if (window.AppModalManager) window.AppModalManager.open(achievementsDialog);
      else {
        achievementsDialog.hidden = false;
        achievementsDialog.classList.add("is-open");
        achievementsDialog.setAttribute("aria-modal", "true");
      }
      loadAchievements();
      achievementsDialog.querySelector(".island-skills-dialog-close")?.focus();
    }

    async function loadAchievements() {
      const body = achievementsDialog?.querySelector(".island-skills-dialog-body");
      if (!body) return;
      body.replaceChildren();
      const loading = document.createElement("p");
      loading.className = "island-achievements-message";
      loading.textContent = "Загрузка достижений…";
      body.append(loading);
      try {
        const response = await fetch("/api/game/achievements");
        if (!response.ok) throw new Error("Не удалось загрузить достижения");
        const result = await response.json();
        if (result.character) {
          window.dispatchEvent(new CustomEvent("knowcraft:character-progress-updated", {
            detail: result.character
          }));
        }
        const achievements = Array.isArray(result.achievements) ? result.achievements : [];
        body.replaceChildren();
        if (!achievements.length) {
          const empty = document.createElement("p");
          empty.className = "island-achievements-message";
          empty.textContent = "Пока нет доступных достижений.";
          body.append(empty);
          return;
        }
        for (const achievement of achievements) {
          if (achievement.hidden && !achievement.unlocked) continue;
          const card = document.createElement("article");
          card.className = "island-achievement-card";
          if (achievement.unlocked) card.classList.add("is-unlocked");
          const details = document.createElement("div");
          details.className = "island-achievement-details";
          const title = document.createElement("h3");
          title.className = "island-achievement-title";
          title.textContent = achievement.name || "Достижение";
          const description = document.createElement("p");
          description.className = "island-achievement-description";
          description.textContent = achievement.description || "";
          const reward = document.createElement("p");
          reward.className = "island-achievement-reward";
          const rewardXp = Number(achievement.reward_xp) || 0;
          reward.textContent = rewardXp > 0
            ? (achievement.reward_awarded ? "Награда: +" + rewardXp + " XP · начислено" : "Награда: +" + rewardXp + " XP · ожидает")
            : "";

          const footer = document.createElement("div");
          footer.className = "island-achievement-footer";
          const status = document.createElement("span");
          status.className = "island-achievement-status";
          status.textContent = achievement.unlocked ? "✓ Выполнено" : "○ Не выполнено";
          const progress = document.createElement("span");
          progress.className = "island-achievement-progress";
          const current = Math.max(0, Number(achievement.progress) || 0);
          const target = Math.max(1, Number(achievement.progress_target) || 1);
          progress.textContent = current + " / " + target;
          footer.append(status, progress);
          details.append(title, description);
          if (reward.textContent) details.append(reward);
          details.append(footer);
          card.append(details);
          body.append(card);
        }
      } catch (error) {
        body.replaceChildren();
        const message = document.createElement("p");
        message.className = "island-achievements-message";
        message.textContent = error.message || "Ошибка загрузки достижений";
        body.append(message);
      }
    }

    function setSkillProgress(card, data) {
      const progress = Math.max(0, Math.min(100, Number(data.progress_percent) || 0));
      card.progress.setAttribute("aria-valuenow", String(progress));
      card.progressValue.textContent = `${Math.floor(progress)}%`;
      card.level.textContent = `Уровень ${Math.max(1, Math.floor(Number(data.level) || 1))}`;
      card.xp.textContent = `${data.current_xp ?? 0} / ${data.required_xp ?? 0} XP`;
      card.progressFill.style.width = `${progress}%`;
      card.levelInput.value = String(data.level ?? 1);
      card.xpInput.value = String(data.current_xp ?? 0);
    }

    async function loadSkillProgress() {
      await Promise.all(skillCards.map(async card => {
        card.status.textContent = "Загрузка…";
        try {
          const response = await fetch(`/api/game/skills/${encodeURIComponent(card.id)}`);
          if (!response.ok) throw new Error("Не удалось загрузить навык");
          setSkillProgress(card, await response.json());
          card.status.textContent = "";
        } catch (error) {
          card.status.textContent = error.message || "Ошибка загрузки";
        }
      }));
    }

    async function saveSkillProgress(card) {
      const level = Number(card.levelInput.value);
      const currentXp = Number(card.xpInput.value);
      if (!Number.isInteger(level) || level < 1 || !Number.isInteger(currentXp) || currentXp < 0) {
        card.status.textContent = "Укажите целый положительный уровень и неотрицательный опыт.";
        return;
      }
      card.status.textContent = "Сохранение…";
      try {
        const response = await fetch(`/api/game/skills/${encodeURIComponent(card.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ level, current_xp: currentXp })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "Не удалось сохранить навык");
        setSkillProgress(card, data);
        if (card.id === "rock_destruction" && Number.isFinite(Number(data.power))) {
          window.dispatchEvent(new CustomEvent("knowcraft:robot-attributes-updated", {
            detail: { attributes: { power: Number(data.power) } }
          }));
        }
        card.status.textContent = "Прогресс сохранён";
        card.editor.hidden = true;
        card.editButton.textContent = "Изменить";
      } catch (error) {
        card.status.textContent = error.message || "Ошибка сохранения";
      }
    }

    function createSkillsDialog() {
      skillsDialog = document.createElement("section");
      skillsDialog.className = "island-skills-dialog";
      skillsDialog.hidden = true;
      skillsDialog.dataset.appModal = "";
      skillsDialog.setAttribute("role", "dialog");
      skillsDialog.setAttribute("aria-modal", "true");
      skillsDialog.setAttribute("aria-label", "Развитие навыков");
      skillsDialog.tabIndex = -1;

      const panel = document.createElement("div");
      panel.className = "island-skills-dialog-panel";

      const heading = document.createElement("h2");
      heading.className = "island-skills-dialog-title";
      heading.textContent = "Развитие навыков";

      const close = document.createElement("button");
      close.className = "island-skills-dialog-close";
      close.type = "button";
      close.setAttribute("aria-label", "Закрыть окно навыков");
      close.addEventListener("click", closeSkillsDialog);

      const body = document.createElement("div");
      body.className = "island-skills-dialog-body";

      const definitions = [
        {
          id: "rock_destruction",
          name: "Разрушение породы",
          description: "Повышает мощность робота — силу воздействия на объекты и окружающий мир.",
          icon: "skill-dig.png"
        },
        {
          id: "movement",
          name: "Передвижение",
          description: "Повышает скорость перемещения робота по игровому миру.",
          icon: "skill-speed.png"
        },
        {
          id: "cargo",
          name: "Грузоподъёмность",
          description: "Увеличивает количество ресурсов, которое робот может переносить.",
          icon: "skill-cargo.png"
        },
        {
          id: "defence",
          name: "Защита",
          description: "Повышает устойчивость робота к получаемому урону.",
          icon: "skill-defence.png"
        },
        {
          id: "repair",
          name: "Ремонт",
          description: "Улучшает восстановление прочности и обслуживание робота.",
          icon: "skill-repair.png"
        },
        {
          id: "environmental_resistance",
          name: "Защита от окружающей среды",
          description: "Повышает устойчивость робота к неблагоприятным условиям мира.",
          icon: "skill-defence-env.png"
        }
      ];

      for (const definition of definitions) {
        const cardElement = document.createElement("article");
        cardElement.className = "island-skill-card";
        cardElement.setAttribute("aria-label", `Навык: ${definition.name}`);

        const icon = document.createElement("img");
        icon.className = "island-skill-card-icon";
        icon.src = `/static/worlds/2d/ui/skill-icons/${definition.icon}`;
        icon.alt = "";
        icon.draggable = false;

        const details = document.createElement("div");
        details.className = "island-skill-card-details";

        const title = document.createElement("h3");
        title.className = "island-skill-card-title";
        title.textContent = definition.name;

        const description = document.createElement("p");
        description.className = "island-skill-card-description";
        description.textContent = definition.description;

        const progressHeader = document.createElement("div");
        progressHeader.className = "island-skill-card-progress-header";

        const level = document.createElement("span");
        level.className = "island-skill-card-level";
        level.textContent = "Уровень 1";

        const progressValue = document.createElement("span");
        progressValue.className = "island-skill-card-progress-value";
        progressValue.textContent = "0%";
        progressHeader.append(level, progressValue);

        const progress = document.createElement("div");
        progress.className = "island-skill-card-progress";
        progress.setAttribute("role", "progressbar");
        progress.setAttribute("aria-label", `Прогресс навыка «${definition.name}»`);
        progress.setAttribute("aria-valuemin", "0");
        progress.setAttribute("aria-valuemax", "100");
        progress.setAttribute("aria-valuenow", "0");

        const progressFill = document.createElement("div");
        progressFill.className = "island-skill-card-progress-fill";
        progress.append(progressFill);

        const xp = document.createElement("span");
        xp.className = "island-skill-card-xp";
        xp.textContent = "0 / 100 XP";

        const editButton = document.createElement("button");
        editButton.className = "island-skill-card-edit";
        editButton.type = "button";
        editButton.textContent = "Изменить";

        const editor = document.createElement("form");
        editor.className = "island-skill-card-editor";
        editor.hidden = true;

        const levelLabel = document.createElement("label");
        levelLabel.textContent = "Текущий уровень";
        const levelInput = document.createElement("input");
        levelInput.type = "number";
        levelInput.min = "1";
        levelInput.step = "1";
        levelLabel.append(levelInput);

        const xpLabel = document.createElement("label");
        xpLabel.textContent = "Накопленный опыт текущего уровня";
        const xpInput = document.createElement("input");
        xpInput.type = "number";
        xpInput.min = "0";
        xpInput.step = "1";
        xpLabel.append(xpInput);

        const saveButton = document.createElement("button");
        saveButton.className = "island-skill-card-save";
        saveButton.type = "submit";
        saveButton.textContent = "Сохранить";

        const status = document.createElement("p");
        status.className = "island-skill-card-editor-status";
        editor.append(levelLabel, xpLabel, saveButton, status);

        const card = {
          ...definition,
          progress,
          progressFill,
          progressValue,
          level,
          xp,
          levelInput,
          xpInput,
          editor,
          editButton,
          status
        };
        skillCards.push(card);

        editButton.addEventListener("click", () => {
          editor.hidden = !editor.hidden;
          editButton.textContent = editor.hidden ? "Изменить" : "Отмена";
          if (!editor.hidden) levelInput.focus();
        });
        editor.addEventListener("submit", event => {
          event.preventDefault();
          saveSkillProgress(card);
        });

        details.append(title, description, progressHeader, progress, xp, editButton, editor);
        cardElement.append(icon, details);
        body.append(cardElement);
      }

      panel.append(heading, body, close);
      skillsDialog.append(panel);
      gameFrame.append(skillsDialog);

      skillsDialog.addEventListener("pointerdown", event => {
        if (event.target === skillsDialog) closeSkillsDialog();
      });
      skillsDialog.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeSkillsDialog();
        }
      });
    }

    function createAchievementsDialog() {
      achievementsDialog = document.createElement("section");
      achievementsDialog.className = "island-skills-dialog island-achievements-dialog";
      achievementsDialog.hidden = true;
      achievementsDialog.dataset.appModal = "";
      achievementsDialog.setAttribute("role", "dialog");
      achievementsDialog.setAttribute("aria-modal", "true");
      achievementsDialog.setAttribute("aria-label", "Достижения");
      achievementsDialog.tabIndex = -1;

      const panel = document.createElement("div");
      panel.className = "island-skills-dialog-panel";
      const heading = document.createElement("h2");
      heading.className = "island-skills-dialog-title";
      heading.textContent = "Достижения";
      const close = document.createElement("button");
      close.className = "island-skills-dialog-close";
      close.type = "button";
      close.setAttribute("aria-label", "Закрыть окно достижений");
      close.addEventListener("click", closeAchievementsDialog);
      const body = document.createElement("div");
      body.className = "island-skills-dialog-body";
      panel.append(heading, body, close);
      achievementsDialog.append(panel);
      gameFrame.append(achievementsDialog);
      achievementsDialog.addEventListener("pointerdown", event => {
        if (event.target === achievementsDialog) closeAchievementsDialog();
      });
      achievementsDialog.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          closeAchievementsDialog();
        }
      });
    }
    function createOverlay() {
      overlay = document.createElement("div");
      overlay.className = "island-zoom-overlay";
      overlay.dataset.worldViewport = "topdown-2d";
      overlay.hidden = true;

      gameFrame = document.createElement("div");
      gameFrame.className = "island-game-frame";
      gameFrame.dataset.gameFrame = "topdown-2d";

      zoomCanvas = document.createElement("canvas");
      zoomCanvas.className = "island-viewport-canvas";
      zoomCanvas.setAttribute("aria-label", "Новый мир, увеличенный вид сверху");
      zoomViewport = createViewport(zoomCanvas);
      onZoomViewportCreated(zoomCanvas, zoomViewport);

      overlay.dataset.appModal = "";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "Новый мир");

      const close = document.createElement("button");
      close.className = "island-zoom-close";
      close.type = "button";
      close.setAttribute("aria-label", "Закрыть мир");
      // The standalone game has no website exit control.
      close.hidden = isStandalone;

      const actionButtons = document.createElement("div");
      actionButtons.className = "island-game-action-buttons";
      const skillsButton = document.createElement("button");
      skillsButton.className = "island-skills-button";
      skillsButton.type = "button";
      skillsButton.setAttribute("aria-label", "Развитие навыков");
      const skillsIcon = document.createElement("img");
      skillsIcon.src = "/static/worlds/2d/ui/skills.png";
      skillsIcon.alt = "";
      skillsIcon.draggable = false;
      skillsButton.append(skillsIcon);

      const achievementsButton = document.createElement("button");
      achievementsButton.className = "island-achievements-button";
      achievementsButton.type = "button";
      achievementsButton.setAttribute("aria-label", "Достижения");
      const emptyButtonImage = document.createElement("img");
      emptyButtonImage.src = "/static/worlds/2d/ui/button-empty.png";
      emptyButtonImage.alt = "";
      emptyButtonImage.draggable = false;
      const achievementIcon = document.createElement("span");
      achievementIcon.className = "island-achievements-button-icon";
      achievementIcon.setAttribute("aria-hidden", "true");
      achievementIcon.textContent = "★";
      achievementsButton.append(emptyButtonImage, achievementIcon);

      actionButtons.append(achievementsButton, skillsButton);
      gameFrame.append(zoomCanvas, zoomViewport.uiCanvas, actionButtons);
      moveAssistantWidget(gameFrame);
      createSkillsDialog();
      createAchievementsDialog();
      overlay.append(close, gameFrame);
      document.body.append(overlay);

      skillsButton.addEventListener("click", openSkillsDialog);
      achievementsButton.addEventListener("click", openAchievementsDialog);
      close.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        closeZoom();
      });
      overlay.addEventListener("pointerdown", event => {
        if (event.target === overlay) closeZoom();
      });
      document.addEventListener("keydown", handleEscape);

      if ("ResizeObserver" in window) {
        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(overlay);
        resizeObserver.observe(gameFrame);
      }
    }

    function handleEscape(event) {
      if (event.key === "Escape" && skillsDialog && !skillsDialog.hidden) {
        event.preventDefault();
        closeSkillsDialog();
        return;
      }
      if (event.key === "Escape" && achievementsDialog && !achievementsDialog.hidden) {
        event.preventDefault();
        closeAchievementsDialog();
        return;
      }
      if (event.key === "Escape" && zoomed) {
        event.preventDefault();
        // Escape must not navigate away from the standalone game.
        if (isStandalone) return;
        closeZoom();
      }
    }

    function openZoom() {
      if (!isReady()) return false;
      if (!overlay) createOverlay();
      setZoomed(true);
      if (!isStandalone) {
        try { localStorage.setItem(zoomStorageKey, "true"); } catch (_) { /* Storage may be unavailable. */ }
      }
      overlay.hidden = false;
      overlay.setAttribute("aria-modal", "true");
      activeViewport = gameFrame;
      onActiveViewportChange(activeViewport);
      if (window.AppModalManager) window.AppModalManager.open(overlay);
      document.body.classList.add("island-zoom-open");

      try {
        resize();
      } catch (error) {
        onViewportError(error);
        return false;
      }
      requestAnimationFrame(() => {
        if (!zoomed || !gameFrame?.isConnected) return;
        try {
          resize();
          requestAnimationFrame(() => {
            if (!zoomed || !gameFrame?.isConnected) return;
            try {
              if (resize() === false) {
                onViewportError(new Error("Не удалось отрисовать первый кадр игрового мира."));
                return;
              }
              onViewportReady();
            } catch (error) {
              onViewportError(error);
            }
          });
        } catch (error) {
          onViewportError(error);
        }
      });
      overlay.querySelector("button")?.focus();
    }

    function closeZoom() {
      if (isStandalone) {
        try { localStorage.removeItem(zoomStorageKey); } catch (_) { /* Storage may be unavailable. */ }
        window.location.replace("/");
        return;
      }
      if (!zoomed || !overlay) return;

      closeSkillsDialog();
      closeAchievementsDialog();
      setZoomed(false);
      try { localStorage.removeItem(zoomStorageKey); } catch (_) { /* Storage may be unavailable. */ }
      overlay.hidden = true;
      overlay.classList.remove("is-open");
      overlay.removeAttribute("aria-modal");
      document.body.classList.remove("island-zoom-open");

      activeViewport = holder;
      moveAssistantWidget(holder);
      onActiveViewportChange(activeViewport);

      try {
        if (window.AppModalManager) window.AppModalManager.close(overlay);
      } catch (error) {
        console.error("[2D world] Modal manager close failed:", error);
      }

      onClose();
      try {
        resize();
      } catch (error) {
        console.error("[2D world] Redraw after closing failed:", error);
      }
      holder.querySelector(".sidebar-island-expand")?.focus();
    }

    function handleExpandClick(event) {
      const button = event.target instanceof Element
        ? event.target.closest(".sidebar-island-expand")
        : null;
      if (!button || !isActive()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openZoom();
    }

    function setProgrammerHost(host) {
      if (zoomed) {
        if (host instanceof HTMLElement) closeZoom();
        else {
          resize();
          return;
        }
      }
      const nextViewport = host instanceof HTMLElement ? host : holder;
      if (hostResizeObserver && activeViewport) hostResizeObserver.unobserve(activeViewport);
      activeViewport = nextViewport;
      onActiveViewportChange(activeViewport);
      canvas.style.display = "block";
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      if (nextViewport === holder) {
        holder.insertBefore(canvas, originalNextSibling);
        holder.insertBefore(uiCanvas, canvas.nextSibling);
      } else {
        nextViewport.append(canvas, uiCanvas);
      }
      if (hostResizeObserver) hostResizeObserver.observe(activeViewport);
      resize();
    }

    function restoreExpandedView() {
      if (!isReady() || !shouldRestoreExpandedView() || !isActive() || zoomed) return;
      requestAnimationFrame(() => {
        if (isReady() && shouldRestoreExpandedView() && isActive() && !zoomed) openZoom();
      });
    }

    function handleWorldChange(event) {
      const active = isStandalone || event.detail?.worldId === "topdown-2d";
      assistantWorldActive = active;
      if (assistantWidget) assistantWidget.hidden = !active;
      syncAssistantAnimation();
      canvas.hidden = !active;
      uiCanvas.hidden = !active;
      if (zoomed && !active) closeZoom();
      return { active, zoomed };
    }

    createAssistantWidget();
    document.addEventListener("click", handleExpandClick, true);
    if ("ResizeObserver" in window) {
      hostResizeObserver = new ResizeObserver(resize);
      hostResizeObserver.observe(holder);
      hostLayoutObserver = new ResizeObserver(() => {
        if (!zoomed) resize();
      });
      hostLayoutObserver.observe(holder);
    }
    window.addEventListener("resize", resize, { passive: true });
    window.addEventListener("pageshow", restoreExpandedView);

    return {
      open: openZoom,
      close: closeZoom,
      isZoomed: () => zoomed,
      getGameFrame: () => gameFrame,
      getActiveViewport: () => activeViewport,
      setSkillProgress,
      setAssistantAnimationEnabled,
      setAssistantMessage,
      setProgrammerHost,
      restoreExpandedView,
      handleWorldChange,
      destroy() {
        document.removeEventListener("click", handleExpandClick, true);
        document.removeEventListener("keydown", handleEscape);
        document.removeEventListener("visibilitychange", handleAssistantVisibilityChange);
        document.removeEventListener("pointerdown", handleAssistantFirstInteraction, true);
        document.removeEventListener("keydown", handleAssistantFirstInteraction, true);
        if (assistantGreetingTimer) window.clearTimeout(assistantGreetingTimer);
        assistantGreetingTimer = 0;
        window.removeEventListener("knowcraft:assistant-message", handleAssistantMessage);
        window.removeEventListener("knowcraft:assistant-presentation-ready", initializeAssistantPresentation);
        if (assistantThoughtPollTimer) window.clearInterval(assistantThoughtPollTimer);
        assistantThoughtPollTimer = 0;
        assistantPresentation?.destroy();
        assistantPresentation = null;
        assistantWidget?.remove();
        assistantSpriteStyle?.remove();
        if (assistantHolderPositionChanged && holder.style.position === "relative") {
          holder.style.position = assistantHolderOriginalPosition;
        }
        window.removeEventListener("resize", resize);
        window.removeEventListener("pageshow", restoreExpandedView);
        resizeObserver?.disconnect();
        hostResizeObserver?.disconnect();
        hostLayoutObserver?.disconnect();
        overlay?.remove();
      }
    };
  }

  namespace.WorldViewportLifecycle = Object.freeze({ create });
})();