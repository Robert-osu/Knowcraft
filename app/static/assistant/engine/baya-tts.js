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

  async function initialize() {
    await loadRuntime();
    return { runtime: "onnxruntime-web", version: "1.21.0" };
  }

  namespace.initialize = initialize;
  namespace.loadModel = loadModel;
  namespace.getLoadedModels = () => Array.from(sessions.keys());
  namespace.modelFiles = MODEL_FILES;
})();