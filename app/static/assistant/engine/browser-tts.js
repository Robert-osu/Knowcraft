(() => {
  "use strict";

  const namespace = window.KnowcraftTTS || (window.KnowcraftTTS = {});
  let activeUtterance = null;
  let sequence = 0;

  function dispatch(name, detail = {}) {
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-speech-" + name, { detail }));
  }

  function stop() {
    sequence += 1;
    activeUtterance = null;
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    dispatch("end", { cancelled: true });
  }

  function speak(text) {
    stop();
    const current = sequence;
    const value = String(text || "").trim();
    if (!value) return;
    if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
      dispatch("end", { error: "Браузер не поддерживает синтез речи." });
      return;
    }

    const utterance = new SpeechSynthesisUtterance(value);
    utterance.lang = "ru-RU";
    const voices = window.speechSynthesis.getVoices();
    const russianVoice = voices.find(voice => /^ru(?:-|$)/i.test(voice.lang));
    if (russianVoice) utterance.voice = russianVoice;
    activeUtterance = utterance;

    utterance.onstart = () => {
      if (current === sequence) dispatch("start");
    };
    utterance.onend = () => {
      if (current !== sequence) return;
      activeUtterance = null;
      dispatch("end");
    };
    utterance.onerror = event => {
      if (current !== sequence) return;
      activeUtterance = null;
      console.error("[Knowcraft TTS] Ошибка синтеза речи:", event.error);
      dispatch("end", { error: event.error || "Не удалось произнести ответ." });
    };

    window.speechSynthesis.speak(utterance);
  }

  namespace.speak = speak;
  namespace.stop = stop;
  window.addEventListener("knowcraft:assistant-message", event => {
    if (event.detail?.visible === false) { stop(); return; }
    if (typeof event.detail?.text === "string") speak(event.detail.text);
  });
})();
