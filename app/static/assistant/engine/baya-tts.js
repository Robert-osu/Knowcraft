(() => {
  "use strict";

  const namespace = window.KnowcraftBayaTTS || (window.KnowcraftBayaTTS = {});
  const RUNTIME_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/+esm";
  const MODEL_BASE = "/static/models/baya/onnx/";
  const SAMPLE_RATE = 48000;
  const SPEAKER_ID = 1;
  const TYPE_ID = 1;
  const MODEL_FILES = Object.freeze({
    duration: "baya_duration.onnx",
    pitch: "baya_pitch.onnx",
    conditioning: "baya_conditioning.onnx",
    length: "baya_length.onnx",
    decoder: "baya_decoder.onnx",
    vocoder: "baya_vocoder.onnx"
  });
  const SYMBOL_IDS = (() => {
    const result = new Map([
      ["_", 0], ["~", 1], ["|", 2], ["!", 3], ["+", 4],
      [",", 5], ["-", 6], [".", 7], [":", 8], [";", 9], ["?", 10],
      ["–", 44], ["…", 45], [" ", 46]
    ]);
    const alphabet = "абвгдежзийклмнопрстуфхцчшщъыьэюяё";
    Array.from(alphabet).forEach((character, index) => result.set(character, index + 11));
    return result;
  })();
  const PUNCTUATION_IDS = new Set([3, 5, 6, 7, 8, 9, 10, 44, 45]);

  let runtimePromise = null;
  let audioContext = null;
  let activeSource = null;
  let speechSequence = 0;
  let synthesisStage = "idle";
  const sessions = new Map();

  function loadRuntime() {
    if (!runtimePromise) {
      runtimePromise = import(RUNTIME_URL).then(ort => {
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.proxy = false;
        return ort;
      }).catch(error => {
        runtimePromise = null;
        throw error;
      });
    }
    return runtimePromise;
  }

  async function loadModel(name) {
    const file = MODEL_FILES[name];
    if (!file) throw new Error("Неизвестная ONNX-модель Baya: " + name);
    if (!sessions.has(name)) {
      const pending = loadRuntime().then(ort =>
        ort.InferenceSession.create(MODEL_BASE + file + (name === "vocoder" ? "?v=baya-vocoder-2" : ""), {
          executionProviders: ["wasm"]
        })
      ).catch(error => {
        sessions.delete(name);
        throw error;
      });
      sessions.set(name, pending);
    }
    return sessions.get(name);
  }

  function roundToEven(value) {
    const lower = Math.floor(value);
    const fraction = value - lower;
    if (fraction < 0.5) return lower;
    if (fraction > 0.5) return lower + 1;
    return lower % 2 === 0 ? lower : lower + 1;
  }

  function applyDurationFixes(values) {
    if (!values.length) return values;
    values[0] = Math.min(values[0], 5);
    const last = values.length - 1;
    values[last] = Math.min(values[last], 7);
    if (values.length >= 2) values[last - 1] = 13;
    if (values.length >= 3) values[last - 2] = Math.min(values[last - 2], 13);
    return values;
  }

  function postprocessDurations(onnxDuration, durationRate) {
    const raw = Array.from(onnxDuration, Number);
    const rates = Array.from(durationRate, Number);
    if (raw.length !== rates.length || raw.length === 0) {
      throw new Error("Baya: длительности и duration_rate должны иметь одинаковую ненулевую длину.");
    }
    const durations = raw.map(value => {
      const exponential = Math.fround(Math.exp(Math.fround(value)));
      const shifted = Math.fround(exponential - 1);
      return Math.max(0, roundToEven(shifted));
    });
    applyDurationFixes(durations);
    for (let i = 0; i < durations.length; i += 1) {
      if (!Number.isFinite(rates[i]) || rates[i] <= 0) {
        throw new Error("Baya: duration_rate должен содержать положительные конечные значения.");
      }
      durations[i] = roundToEven(Math.fround(durations[i] / rates[i]));
    }
    applyDurationFixes(durations);
    return durations;
  }

  function tokenize(text) {
    const normalized = String(text ?? "")
      .toLowerCase()
      .replace(/[ё]/g, "ё")
      .replace(/[—−]/g, "–")
      .replace(/\.\.\./g, "…")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/[^а-яё+!,.\-:;?–… ]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const ids = [2];
    for (const character of Array.from(normalized)) {
      const id = SYMBOL_IDS.get(character);
      if (id !== undefined) ids.push(id);
    }
    while (ids.length > 1 && ids[ids.length - 1] === 46) ids.pop();
    if (ids.length === 1) return null;
    ids.push(1);
    return ids;
  }

  function makeTensor(ort, type, data, dims) {
    return new ort.Tensor(type, data, dims);
  }

  async function runModel(name, feeds) {
    synthesisStage = "load:" + name;
    const session = await loadModel(name);
    const expectedInputs = session.inputNames;
    const actualInputs = Object.keys(feeds);
    const missingInputs = expectedInputs.filter(input => !Object.prototype.hasOwnProperty.call(feeds, input));
    if (missingInputs.length) {
      throw new Error("Baya " + name + ": не переданы входы " + missingInputs.join(", ") + "; ожидаются " + expectedInputs.join(", "));
    }
    synthesisStage = "run:" + name;
    let result;
    try {
      result = await session.run(feeds);
    } catch (error) {
      const detail = error instanceof Error ? (error.stack || error.message) : String(error);
      throw new Error("Baya " + name + " (" + expectedInputs.join(", ") + "): " + detail);
    }
    const outputName = session.outputNames[0];
    if (!result[outputName]) throw new Error("Baya: модель " + name + " не вернула выход " + outputName);
    return result[outputName];
  }

  async function synthesize(text) {
    synthesisStage = "tokenize";
    const tokenIds = tokenize(text);
    if (!tokenIds) return null;
    synthesisStage = "runtime";
    const ort = await loadRuntime();
    const length = tokenIds.length;
    const tokens = makeTensor(ort, "int64", BigInt64Array.from(tokenIds, value => BigInt(value)), [1, length]);
    const speaker = makeTensor(ort, "int64", BigInt64Array.of(BigInt(SPEAKER_ID)), [1]);
    const typeIds = makeTensor(ort, "int64", BigInt64Array.of(BigInt(TYPE_ID)), [1, 1]);

    synthesisStage = "duration-postprocess";
    const durationOutput = await runModel("duration", {
      tokens, speaker, type_ids: typeIds
    });
    const durations = postprocessDurations(durationOutput.data, new Float32Array(length).fill(1));
    const durationTensor = makeTensor(ort, "float32", Float32Array.from(durations), [1, length]);
    synthesisStage = "pitch-postprocess";

    const pitchOutput = await runModel("pitch", {
      tokens, speaker, type_ids: typeIds
    });
    const pitchValues = Float32Array.from(pitchOutput.data);
    if (pitchValues.length !== length) {
      throw new Error("Baya: размер выхода Pitch не совпадает с числом токенов.");
    }
    const pitch = new Float32Array(pitchValues);
    for (let index = 0; index < length; index += 1) {
      if (PUNCTUATION_IDS.has(tokenIds[index])) pitch[index] = 0;
    }
    const pitchTensor = makeTensor(ort, "float32", pitch, [1, 1, length]);
    synthesisStage = "conditioning";

    const conditioned = await runModel("conditioning", {
      sequence: tokens,
      speaker_ids: speaker,
      pitch_hat: pitchTensor
    });
    const expanded = await runModel("length", {
      encoder_output: conditioned,
      durations: durationTensor
    });
    const mel = await runModel("decoder", { expanded });
    const audio = await runModel("vocoder", { mel });
    synthesisStage = "audio-validation";
    const samples = Float32Array.from(audio.data);
    if (!samples.length || !samples.every(Number.isFinite)) {
      throw new Error("Baya: вокодер вернул пустой или некорректный аудиосигнал.");
    }
    return samples;
  }

  function dispatchSpeechEvent(name, detail = {}) {
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-speech-" + name, { detail }));
  }

  function stopPlayback() {
    speechSequence += 1;
    if (activeSource) {
      try { activeSource.stop(); } catch (_) {}
      activeSource.disconnect();
      activeSource = null;
    }
    dispatchSpeechEvent("end", { cancelled: true });
  }

  async function speak(text) {
    stopPlayback();
    const sequence = speechSequence;
    dispatchSpeechEvent("start");
    try {
      const samples = await synthesize(text);
      if (!samples || sequence !== speechSequence) {
        if (sequence === speechSequence) dispatchSpeechEvent("end", { cancelled: true });
        return;
      }
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) throw new Error("Браузер не поддерживает Web Audio API.");
      if (!audioContext) audioContext = new AudioContextClass({ sampleRate: SAMPLE_RATE });
      await audioContext.resume();
      if (sequence !== speechSequence) return;

      const buffer = audioContext.createBuffer(1, samples.length, SAMPLE_RATE);
      buffer.copyToChannel(samples, 0);
      const source = audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(audioContext.destination);
      activeSource = source;
      source.onended = () => {
        if (activeSource === source) activeSource = null;
        if (sequence === speechSequence) dispatchSpeechEvent("end");
      };
      source.start();
    } catch (error) {
      if (sequence === speechSequence) {
        console.error("[Baya TTS] Не удалось озвучить ответ. Этап: " + synthesisStage, {
          error,
          errorType: typeof error,
          errorName: error?.name,
          errorMessage: error?.message,
          errorStack: error?.stack,
          stage: synthesisStage
        });
        window.KnowcraftAssistant?.reportDiagnosticWarning?.(error, { stage: "baya-tts-" + synthesisStage });
        dispatchSpeechEvent("end", { error: String(error?.message || error), stage: synthesisStage });
      }
    }
  }

  async function initialize() {
    await loadRuntime();
    return { runtime: "onnxruntime-web", version: "1.21.0" };
  }

  namespace.initialize = initialize;
  namespace.loadModel = loadModel;
  namespace.postprocessDurations = postprocessDurations;
  namespace.tokenize = tokenize;
  namespace.synthesize = synthesize;
  namespace.speak = speak;
  namespace.stop = stopPlayback;
  namespace.getLoadedModels = () => Array.from(sessions.keys());
  namespace.modelFiles = MODEL_FILES;

  window.addEventListener("knowcraft:assistant-message", event => {
    if (event.detail?.visible === false) {
      stopPlayback();
      return;
    }
    if (typeof event.detail?.text === "string") speak(event.detail.text);
  });
})();
