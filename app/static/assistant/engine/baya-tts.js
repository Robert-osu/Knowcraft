(() => {
  "use strict";

  const namespace = window.KnowcraftBayaTTS || (window.KnowcraftBayaTTS = {});
  const RUNTIME_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/+esm";
  const MODEL_BASE = "/static/models/baya/onnx/";
  const MODEL_FILES = Object.freeze({
    duration: "baya_duration.onnx",
    pitch: "baya_pitch.onnx",
    conditioning: "baya_conditioning.onnx",
    length: "baya_length.onnx",
    tacotron: "baya_tacotron.onnx",
    decoder: "baya_decoder.onnx",
    vocoder: "baya_vocoder.onnx"
  });

  let runtimePromise = null;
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
        ort.InferenceSession.create(MODEL_BASE + file, {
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

  // Match torch.round: halfway values are rounded to the nearest even integer.
  function roundToEven(value) {
    const lower = Math.floor(value);
    const fraction = value - lower;
    if (fraction < 0.5) return lower;
    if (fraction > 0.5) return lower + 1;
    return lower % 2 === 0 ? lower : lower + 1;
  }

  function applyDurationFixes(values) {
    if (!values.length) return values;
    values[0] = Math.min(values[0], 5);       // cap_sos(dur_hat, 5)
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

  async function initialize() {
    await loadRuntime();
    return { runtime: "onnxruntime-web", version: "1.21.0" };
  }

  namespace.initialize = initialize;
  namespace.loadModel = loadModel;
  namespace.postprocessDurations = postprocessDurations;
  namespace.getLoadedModels = () => Array.from(sessions.keys());
  namespace.modelFiles = MODEL_FILES;
})();