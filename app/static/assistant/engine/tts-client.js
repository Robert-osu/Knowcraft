(() => {
  "use strict";

  const namespace = window.KnowcraftTTS || (window.KnowcraftTTS = {});
  let activeAudio = null;
  let activeUrl = null;
  let activeController = null;
  let sequence = 0;
  let progressRaf = 0;
  let speech = null;
  const pendingSpeechClosures = new Map();

  function startSpeechActivity(text, purpose = "assistant-response", dialogueTurnId = null, dialogueEventId = null) {
    const awareness = window.KnowcraftAssistant?.agentAwareness;
    const session = { id: null, promise: null, terminal: false, terminalPending: false, terminalPromise: null, milestone: 0 };
    if (!awareness?.startActivity) return session;
    flushPendingSpeechClosures(awareness).catch(error => console.warn("[Knowcraft TTS] Pending activity closure retry failed:", error));
    session.promise = awareness.startActivity({
      action_type: "speech-output", initiator: "assistant",
      goal: "Озвучить сформированный ответ Комплекса.",
      context: { text_length: String(text ?? "").trim().length, purpose,
        dialogue_turn_id: dialogueTurnId || null,
        dialogue_event_id: dialogueEventId || null,
        dialogue_activity_id: window.KnowcraftAssistant?.conversationMemory?.getCurrentActivityId?.() || null },
      provenance: { channel: "dialogue", source_type: "assistant-speech" }
    }).then(activity => { session.id = activity.id; return activity.id; })
      .catch(error => { console.warn("[Knowcraft TTS] Activity start failed:", error); return null; });
    return session;
  }
  async function flushPendingSpeechClosures(awareness) {
    for (const [id, pending] of [...pendingSpeechClosures.entries()]) {
      try {
        await awareness.recordActivityEvent(id, pending.eventType, {
          ...pending.payload, event_id: "speech-terminal:" + id
        });
        pendingSpeechClosures.delete(id);
      } catch (error) {
        console.warn("[Knowcraft TTS] Pending activity closure failed:", error);
      }
    }
  }

  function recordSpeechActivity(session, eventType, payload = {}) {
    if (!session || session.terminal) return Promise.resolve();
    const terminal = ["completed", "failed", "cancelled"].includes(eventType);
    if (terminal) {
      if (session.terminalPromise) return session.terminalPromise;
      session.terminalPending = true;
      const awareness = window.KnowcraftAssistant?.agentAwareness;
      session.terminalPromise = Promise.resolve(session.promise).then(async id => {
        if (!id || !awareness?.recordActivityEvent) {
          session.terminal = true;
          return;
        }
        try {
          await awareness.recordActivityEvent(id, eventType, {
            ...payload, event_id: "speech-terminal:" + id
          });
          session.terminal = true;
        } catch (error) {
          pendingSpeechClosures.set(id, { eventType, payload });
          console.warn("[Knowcraft TTS] Activity terminal event failed:", error);
        }
      }).finally(() => { session.terminalPending = false; });
      return session.terminalPromise;
    }
    if (session.terminalPending) return session.terminalPromise || Promise.resolve();
    const awareness = window.KnowcraftAssistant?.agentAwareness;
    return Promise.resolve(session.promise).then(id => {
      if (id && awareness?.recordActivityEvent) return awareness.recordActivityEvent(id, eventType, payload);
    }).catch(error => console.warn("[Knowcraft TTS] Activity event failed:", error));
  }

  function dispatch(name, detail = {}) {
    const session = speech;
    const eventDetail = { ...detail, purpose: session?.purpose || "assistant-response",
      text: session?.text || "", dialogueEventId: session?.dialogueEventId || null,
      requestId: session?.requestId ?? null, performanceTime: performance.now() };
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-speech-" + name, { detail: eventDetail }));
    if (name === "start") recordSpeechActivity(session, "playback-started", { status: "running" });
    else if (name === "progress" && session) {
      const milestone = Math.floor((Number(detail.progress) || 0) * 4) / 4;
      if (milestone >= 0.25 && milestone > session.milestone) {
        session.milestone = milestone;
        recordSpeechActivity(session, "playback-progress", { progress: { milestone, current_time: detail.currentTime || 0, duration: detail.duration || 0 } });
      }
    } else if (name === "end") {
      const cancelled = detail.cancelled === true;
      const failed = Boolean(detail.error);
      recordSpeechActivity(session, cancelled ? "cancelled" : failed ? "failed" : "completed", {
        status: cancelled ? "cancelled" : failed ? "failed" : "completed",
        result: { playback_finished: !cancelled && !failed }, error: detail.error || ""
      });
      if (speech === session) speech = null;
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
    if (speech) dispatch("end", { cancelled: true });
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

  async function speak(text, options = {}) {
    const normalizedText = String(text ?? "").trim();
    if (!normalizedText) {
      console.warn("[Knowcraft TTS] Пустой текст пропущен; запрос синтеза не отправлен.");
      return;
    }
    stop();
    const current = sequence;
    speech = startSpeechActivity(normalizedText, options.purpose || "assistant-response",
      options.dialogueTurnId || null, options.dialogueEventId || null);
    speech.text = normalizedText;
    speech.dialogueEventId = options.dialogueEventId || null;
    speech.requestId = Number.isInteger(options.requestId) ? options.requestId : null;
    speech.purpose = options.purpose || "assistant-response";
    const controller = new AbortController();
    activeController = controller;
    try {
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-speech-synthesis-requested", {
        detail: { purpose: speech.purpose, textLength: normalizedText.length,
          dialogueEventId: speech.dialogueEventId || null, requestId: speech.requestId,
          performanceTime: performance.now() }
      }));
      // Activity persistence is telemetry: it must never delay or block audio synthesis.
      recordSpeechActivity(speech, "synthesis-requested", {
        progress: { text_length: normalizedText.length }
      });
      const response = await fetch("/api/tts/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: normalizedText }),
        signal: controller.signal
      });
      if (!response.ok) {
        let detail = "HTTP " + response.status;
        try {
          const payload = await response.json();
          const value = payload?.detail;
          if (typeof value === "string") detail = value;
          else if (Array.isArray(value)) {
            detail = value.map(item => {
              if (typeof item === "string") return item;
              const location = Array.isArray(item?.loc) ? item.loc.join(".") : "";
              const message = item?.msg || item?.message || JSON.stringify(item);
              return (location ? location + ": " : "") + message;
            }).join("; ");
          } else if (value && typeof value === "object") {
            detail = value.message || value.msg || JSON.stringify(value);
          }
          if (payload?.request_id) detail += " (request_id: " + payload.request_id + ")";
        } catch (_) {}
        throw new Error("TTS HTTP " + response.status + ": " + detail);
      }
      const blob = await response.blob();
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-speech-synthesis-completed", {
        detail: { purpose: speech.purpose, audioBytes: blob.size,
          dialogueEventId: speech.dialogueEventId || null, requestId: speech.requestId,
          performanceTime: performance.now() }
      }));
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
    if (typeof event.detail?.text === "string") speak(event.detail.text, {
      purpose: ["initial-greeting", "system-dialogue"].includes(event.detail?.diagnosticType)
        ? event.detail.diagnosticType : "assistant-response",
      dialogueTurnId: event.detail?.dialogueTurnId || null,
      dialogueEventId: event.detail?.dialogueEventId || null,
      requestId: Number.isInteger(event.detail?.requestId) ? event.detail.requestId : null
    });
  });
})();