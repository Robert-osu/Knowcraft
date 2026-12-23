(() => {
  "use strict";

  const namespace = window.KnowcraftAssistantPresentation ||
    (window.KnowcraftAssistantPresentation = {});

  function create(options = {}) {
    const modules = window.KnowcraftAssistantPresentationModules;
    if (!modules?.createTextAnimation || !modules?.createCharacterAnimation) {
      throw new Error("Assistant presentation animation modules are incomplete.");
    }

    const isVisible = options.isVisible;
    const text = modules.createTextAnimation({
      element: options.textElement,
      typingInterval: options.typingInterval,
      isVisible
    });
    const character = modules.createCharacterAnimation({
      sprite: options.spriteElement,
      frameCount: options.frameCount,
      columns: options.columns,
      duration: options.duration,
      isVisible
    });

    let speechActive = false;
    let destroyed = false;

    function handleMessage(event) {
      if (typeof event.detail?.text === "string") {
        text.setText(event.detail.text);
        speechActive = false;
        character.stop();
        character.setFrame(0);
        if (event.detail.visible === false) {
          text.clear();
          character.stop();
        }
      } else if (event.detail?.visible === false) {
        stop();
      }
    }

    function handleSpeechStart() {
      speechActive = true;
      character.start();
    }

    function handleSpeechProgress(event) {
      const progress = Number(event.detail?.progress);
      if (speechActive && Number.isFinite(progress)) text.setProgress(progress);
    }

    function handleSpeechEnd(event) {
      speechActive = false;
      if (event.detail?.cancelled) {
        text.stop();
        character.stop();
        return;
      }
      if (event.detail?.error) {
        character.start();
        text.startTyping();
        return;
      }
      text.finish();
      character.stop();
    }

    function handleAnimationToggle(event) {
      if (typeof event.detail?.enabled === "boolean") character.setEnabled(event.detail.enabled);
    }

    function stop() {
      speechActive = false;
      text.stop();
      character.stop();
    }

    function clear() {
      stop();
      text.clear();
    }

    function sync() {
      text.sync();
      character.sync();
    }

    function destroy() {
      if (destroyed) return;
      destroyed = true;
      window.removeEventListener("knowcraft:assistant-message", handleMessage);
      window.removeEventListener("knowcraft:assistant-speech-start", handleSpeechStart);
      window.removeEventListener("knowcraft:assistant-speech-progress", handleSpeechProgress);
      window.removeEventListener("knowcraft:assistant-speech-end", handleSpeechEnd);
      window.removeEventListener("knowcraft:assistant-animation", handleAnimationToggle);
      clear();
      character.destroy();
    }

    window.addEventListener("knowcraft:assistant-message", handleMessage);
    window.addEventListener("knowcraft:assistant-speech-start", handleSpeechStart);
    window.addEventListener("knowcraft:assistant-speech-progress", handleSpeechProgress);
    window.addEventListener("knowcraft:assistant-speech-end", handleSpeechEnd);
    window.addEventListener("knowcraft:assistant-animation", handleAnimationToggle);

    return Object.freeze({
      stop,
      clear,
      sync,
      setFrame: character.setFrame,
      setAnimationEnabled: character.setEnabled,
      getText: text.getText,
      destroy
    });
  }

  namespace.create = create;
})();