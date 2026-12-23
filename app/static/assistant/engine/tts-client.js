(() => {
  "use strict";

  const namespace = window.KnowcraftTTS || (window.KnowcraftTTS = {});
  let activeAudio = null;
  let activeUrl = null;
  let activeController = null;
  let sequence = 0;
  let progressRaf = 0;
  let speechActivityId = null;
  let speechActivityPromise = null;
  let lastProgressMilestone = 0;
  async function startSpeechActivity(text) {
    const awareness = window.KnowcraftAssistant?.agentAwareness;
    if (!awareness?.startActivity) return null;
    speechActivityPromise = awareness.startActivity({
      action_type: "speech-output", initiator: "assistant",
      goal: "Озвучить сформированный ответ Комплекса.",
      context: { text_length: String(text || "").trim().length,
        dialogue_activity_id: window.KnowcraftAssistant?.conversationMemory?.getCurrentActivityId?.() || null },
      provenance: { channel: "dialogue", source_type: "assistant-speech" }
    }).then(activity => { speechActivityId = activity.id; return activity.id; })
      .catch(error => { console.warn("[Knowcraft TTS] Activity start failed:", error); return null; });
    return speechActivityPromise;
  }
  async function recordSpeechActivity(eventType, payload = {}) {
    const awareness = window.KnowcraftAssistant?.agentAwareness;
    const id = speechActivityId || (speechActivityPromise ? await speechActivityPromise : null);
    if (!id || !awareness?.recordActivityEvent) return;
    const terminal = ["completed", "failed", "cancelled"].includes(eventType);
    await awareness.recordActivityEvent(id, eventType, payload).catch(error => {
      console.warn("[Knowcraft TTS] Activity event failed:", error);
    });
    if (terminal && speechActivityId === id) { speechActivityId = null; speechActivityPromise = null; }
  }

  function dispatch(name, detail = {}) {
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-speech-" + name, { detail }));
    if (name === "start") recordSpeechActivity("playback-started", { status: "running" });
    else if (name === "progress") {
      const milestone = Math.floor((Number(detail.progress) || 0) * 4) / 4;
      if (milestone >= 0.25 && milestone > lastProgressMilestone) {
        lastProgressMilestone = milestone;
        recordSpeechActivity("playback-progress", { progress: { milestone, current_time: detail.currentTime || 0, duration: detail.duration || 0 } });
      }
    } else if (name === "end") {
      const cancelled = detail.cancelled === true;
      const failed = Boolean(detail.error);
      recordSpeechActivity(cancelled ? "cancelled" : failed ? "failed" : "completed", {
        status: cancelled ? "cancelled" : failed ? "failed" : "completed",
        result: { playback_finished: !cancelled && !failed }, error: detail.error || ""
      });
    }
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
    if (speechActivityId || speechActivityPromise) dispatch("end", { cancelled: true });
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
    lastProgressMilestone = 0;
    startSpeechActivity(text);
    const controller = new AbortController();
    activeController = controller;
    try {
      await recordSpeechActivity("synthesis-requested", { progress: { text_length: String(text || "").trim().length } });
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