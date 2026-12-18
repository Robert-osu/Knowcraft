"use strict";

const MODEL_ID = "multilingual-e5-small";
const MODEL_PATH = "/static/models/multilingual-e5-small/onnx/model_quantized.onnx";
const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";
const ONNX_RUNTIME_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/+esm";
const BATCH_SIZE = 4;

let runtimePromise = null;
let tokenizerPromise = null;
let sessionPromise = null;
let queue = Promise.resolve();

function loadRuntime() {
  if (!runtimePromise) {
    runtimePromise = import(ONNX_RUNTIME_URL).then(ort => {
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

function loadTokenizer() {
  if (!tokenizerPromise) {
    tokenizerPromise = import(TRANSFORMERS_URL).then(async transformers => {
      transformers.env.localModelPath = "/static/models/";
      transformers.env.allowLocalModels = true;
      transformers.env.allowRemoteModels = false;
      return transformers.AutoTokenizer.from_pretrained(MODEL_ID, { local_files_only: true });
    }).catch(error => {
      tokenizerPromise = null;
      throw error;
    });
  }
  return tokenizerPromise;
}

function loadSession() {
  if (!sessionPromise) {
    sessionPromise = loadRuntime().then(ort =>
      ort.InferenceSession.create(MODEL_PATH, { executionProviders: ["wasm"] })
    ).catch(error => {
      sessionPromise = null;
      throw error;
    });
  }
  return sessionPromise;
}

function createTokenTypeIds(ort, inputIds) {
  const size = inputIds.dims.reduce((total, value) => total * value, 1);
  return new ort.Tensor("int64", new BigInt64Array(size), inputIds.dims);
}

function meanPool(output, mask, batchSize, sequenceLength, hiddenSize) {
  const hidden = output.last_hidden_state.data;
  const maskData = mask?.data;
  const vectors = [];
  for (let batch = 0; batch < batchSize; batch += 1) {
    const vector = new Array(hiddenSize).fill(0);
    let count = 0;
    for (let token = 0; token < sequenceLength; token += 1) {
      const maskIndex = batch * sequenceLength + token;
      if (maskData && Number(maskData[maskIndex]) === 0) continue;
      count += 1;
      const offset = maskIndex * hiddenSize;
      for (let dimension = 0; dimension < hiddenSize; dimension += 1) {
        vector[dimension] += hidden[offset + dimension];
      }
    }
    const divisor = Math.max(1, count);
    let normSquared = 0;
    for (let dimension = 0; dimension < hiddenSize; dimension += 1) {
      vector[dimension] /= divisor;
      normSquared += vector[dimension] * vector[dimension];
    }
    const norm = Math.sqrt(normSquared) || 1;
    for (let dimension = 0; dimension < hiddenSize; dimension += 1) vector[dimension] /= norm;
    vectors.push(vector);
  }
  return vectors;
}

async function embedBatch(texts, prefix) {
  const [ort, tokenizer, session] = await Promise.all([loadRuntime(), loadTokenizer(), loadSession()]);
  const encoded = await tokenizer(texts.map(value => prefix + String(value || "").trim()), {
    padding: true, truncation: true, max_length: 512
  });
  const inputIds = encoded.input_ids;
  const attentionMask = encoded.attention_mask;
  const tokenTypeIds = encoded.token_type_ids || createTokenTypeIds(ort, inputIds);
  const output = await session.run({
    input_ids: inputIds,
    attention_mask: attentionMask,
    token_type_ids: tokenTypeIds
  });
  const [batch, sequence, hidden] = output.last_hidden_state.dims;
  return meanPool(output, attentionMask, batch, sequence, hidden);
}

async function embed(texts, prefix) {
  const vectors = [];
  for (let offset = 0; offset < texts.length; offset += BATCH_SIZE) {
    vectors.push(...await embedBatch(texts.slice(offset, offset + BATCH_SIZE), prefix));
  }
  return vectors;
}

self.onmessage = event => {
  const { id, texts, prefix } = event.data || {};
  if (!Number.isInteger(id) || !Array.isArray(texts)) return;
  const task = queue.then(async () => {
    const vectors = await embed(texts, prefix || "query: ");
    self.postMessage({ id, vectors });
  }).catch(error => {
    self.postMessage({ id, error: error?.message || "Ошибка фонового семантического анализа." });
  });
  queue = task.catch(() => undefined);
};
