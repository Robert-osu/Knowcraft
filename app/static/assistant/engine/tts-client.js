(() => {
  "use strict";

  const namespace = window.KnowcraftTTS || (window.KnowcraftTTS = {});
  let activeAudio = null;
  let activeUrl = null;
  let activeController = null;
  let sequence = 0;
  let progressRaf = 0;

  function dispatch(name, detail = {}) {
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-speech-" + name, { detail }));
  }

  function stopProgressUpdates() {
    if (progressRaf) cancelAnimationFrame(progressRaf);
    progressRaf = 0;
  }

  function releaseAudio() {
    stopProgressUpdates();
    if (activeAudio) {
      activeAudio.pause();
      activeAudio.removeAttribute("src");
      activeAudio.load();
      activeAudio = null;
    }
    if (activeUrl) {
      URL.revokeObjectURL(activeUrl);
      activeUrl = null;
    }
  }

  function stop() {
    sequence += 1;
    if (activeController) { activeController.abort(); activeController = null; }
    releaseAudio();
    dispatch("end", { cancelled: true });
  }

  function startProgressUpdates(audio, current) {
    stopProgressUpdates();
    const update = () => {
      progressRaf = 0;
      if (current !== sequence || activeAudio !== audio || audio.paused || audio.ended) return;
      const duration = Number(audio.duration);
      if (Number.isFinite(duration) && duration > 0) {
        const currentTime = Math.min(duration, Math.max(0, Number(audio.currentTime) || 0));
        dispatch("progress", { progress: currentTime / duration, currentTime, duration });
      }
      progressRaf = requestAnimationFrame(update);
    };
    update();
  }

  async function speak(text) {
    stop();
    const current = sequence;
    const controller = new AbortController();
    activeController = controller;
    try {
      const response = await fetch("/api/tts/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: String(text || "").trim() }),
        signal: controller.signal
      });
      if (!response.ok) {
        let detail = "HTTP " + response.status;
        try { const payload = await response.json(); if (payload && payload.detail) detail = payload.detail; } catch (_) {}
        throw new Error(detail);
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error("Сервер вернул пустое аудио.");
      if (current !== sequence) return;
      activeUrl = URL.createObjectURL(blob);
      const audio = new Audio(activeUrl);
      activeAudio = audio;
      audio.preload = "auto";
      let speechStarted = false;
      audio.onplaying = () => {
        if (current !== sequence) return;
        if (!speechStarted) {
          speechStarted = true;
          dispatch("start");
        }
        startProgressUpdates(audio, current);
      };
      audio.onpause = () => stopProgressUpdates();
      audio.onended = () => {
        if (current !== sequence) return;
        releaseAudio();
        activeController = null;
        dispatch("end");
      };
      audio.onerror = () => {
        if (current !== sequence) return;
        releaseAudio();
        activeController = null;
        dispatch("end", { error: "Браузер не смог воспроизвести аудио." });
      };
      await audio.play();
      if (current === sequence) activeController = null;
    } catch (error) {
      if (current !== sequence || error?.name === "AbortError") return;
      activeController = null;
      releaseAudio();
      console.error("[Knowcraft TTS] Не удалось озвучить ответ:", error);
      window.KnowcraftAssistant?.reportDiagnosticWarning?.(error, { stage: "tts-playback" });
      dispatch("end", { error: String(error?.message || error) });
    }
  }

  namespace.speak = speak;
  namespace.stop = stop;
  window.addEventListener("knowcraft:assistant-message", event => {
    if (event.detail?.visible === false) { stop(); return; }
    if (typeof event.detail?.text === "string") speak(event.detail.text);
  });
})();