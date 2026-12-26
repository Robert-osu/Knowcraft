"use strict";

const MODEL_ID = "multilingual-e5-small";
const MODEL_PATH = "/static/models/multilingual-e5-small/onnx/model_quantized.onnx";
const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";
const ONNX_RUNTIME_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/+esm";
const BATCH_SIZE = 4;

let runtimePromise = null;
let tokenizerPromise = null;
let sessionPromise = null;
const taskQueue = [];
let queueRunning = false;
let activeTask = null;
const PRIORITY = { background: 0, interactive: 10 };

function loadRuntime(metrics) {
  if (!runtimePromise) {
    const startedAt = performance.now();
    runtimePromise = import(ONNX_RUNTIME_URL).then(ort => {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      metrics.runtimeLoadMs += performance.now() - startedAt;
      return ort;
    }).catch(error => {
      metrics.runtimeLoadMs += performance.now() - startedAt;
      runtimePromise = null;
      throw error;
    });
  }
  return runtimePromise;
}

function loadTokenizer(metrics) {
  if (!tokenizerPromise) {
    const startedAt = performance.now();
    tokenizerPromise = import(TRANSFORMERS_URL).then(async transformers => {
      transformers.env.localModelPath = "/static/models/";
      transformers.env.allowLocalModels = true;
      transformers.env.allowRemoteModels = false;
      return transformers.AutoTokenizer.from_pretrained(MODEL_ID, { local_files_only: true });
    }).then(tokenizer => {
      metrics.tokenizerLoadMs += performance.now() - startedAt;
      return tokenizer;
    }).catch(error => {
      metrics.tokenizerLoadMs += performance.now() - startedAt;
      tokenizerPromise = null;
      throw error;
    });
  }
  return tokenizerPromise;
}

function loadSession(metrics) {
  if (!sessionPromise) {
    const startedAt = performance.now();
    sessionPromise = loadRuntime(metrics).then(ort =>
      ort.InferenceSession.create(MODEL_PATH, { executionProviders: ["wasm"] })
    ).then(session => {
      metrics.sessionLoadMs += performance.now() - startedAt;
      return session;
    }).catch(error => {
      metrics.sessionLoadMs += performance.now() - startedAt;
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

async function embedBatch(texts, prefix, metrics) {
  const [ort, tokenizer, session] = await Promise.all([
    loadRuntime(metrics), loadTokenizer(metrics), loadSession(metrics)
  ]);
  let startedAt = performance.now();
  const encoded = await tokenizer(texts.map(value => prefix + String(value || "").trim()), {
    padding: true, truncation: true, max_length: 512
  });
  metrics.tokenizationMs += performance.now() - startedAt;
  const inputIds = encoded.input_ids;
  const attentionMask = encoded.attention_mask;
  const tokenTypeIds = encoded.token_type_ids || createTokenTypeIds(ort, inputIds);
  startedAt = performance.now();
  const output = await session.run({
    input_ids: inputIds,
    attention_mask: attentionMask,
    token_type_ids: tokenTypeIds
  });
  metrics.sessionRunMs += performance.now() - startedAt;
  metrics.batchCount += 1;
  startedAt = performance.now();
  const [batch, sequence, hidden] = output.last_hidden_state.dims;
  const vectors = meanPool(output, attentionMask, batch, sequence, hidden);
  metrics.postprocessMs += performance.now() - startedAt;
  return vectors;
}

function scheduleNextTask() {
  if (queueRunning) return;
  queueRunning = true;
  void (async () => {
    while (taskQueue.length) {
      taskQueue.sort((left, right) =>
        right.priority - left.priority || left.sequence - right.sequence
      );
      const task = taskQueue.shift();
      activeTask = task;
      try {
        if (!task.started) {
          task.started = true;
          task.metrics.queueWaitMs = Math.max(0, performance.now() - task.receivedAt);
        }
        const batch = task.texts.slice(task.offset, task.offset + BATCH_SIZE);
        task.vectors.push(...await embedBatch(batch, task.prefix, task.metrics));
        task.offset += batch.length;
        if (task.cancelled) {
          self.postMessage({ id: task.id, cancelled: true });
          activeTask = null;
          continue;
        }
        if (task.offset < task.texts.length) {
          taskQueue.push(task);
          activeTask = null;
          // Yield to the worker event loop so newly arrived interactive work
          // can enter the priority queue before the next background batch.
          await new Promise(resolve => setTimeout(resolve, 0));
          continue;
        }
        self.postMessage({
          id: task.id,
          vectors: task.vectors,
          diagnostics: {
            ...task.metrics,
            taskType: task.taskType,
            priority: task.priorityName
          }
        });
        activeTask = null;
      } catch (error) {
        if (task.cancelled) {
          self.postMessage({ id: task.id, cancelled: true });
          activeTask = null;
          continue;
        }
        self.postMessage({
          id: task.id,
          error: error?.message || "Ошибка фонового семантического анализа.",
          diagnostics: {
            ...task.metrics,
            taskType: task.taskType,
            priority: task.priorityName
          }
        });
        activeTask = null;
      }
    }
  })().finally(() => {
    queueRunning = false;
    if (taskQueue.length) scheduleNextTask();
  });
}

self.onmessage = event => {
  const payload = event.data || {};
  if (payload.type === "cancel") {
    const id = payload.id;
    const queuedIndex = taskQueue.findIndex(task => task.id === id);
    if (queuedIndex >= 0) {
      taskQueue.splice(queuedIndex, 1);
      self.postMessage({ id, cancelled: true });
    } else if (activeTask?.id === id) {
      activeTask.cancelled = true;
    }
    return;
  }
  const { id, texts, prefix, priority, taskType } = payload;
  if (!Number.isInteger(id) || !Array.isArray(texts)) return;
  if (!texts.length) {
    self.postMessage({ id, vectors: [], diagnostics: {
      textCount: 0, batchCount: 0, queueWaitMs: 0,
      runtimeLoadMs: 0, tokenizerLoadMs: 0, sessionLoadMs: 0,
      tokenizationMs: 0, sessionRunMs: 0, postprocessMs: 0,
      taskType: taskType || "unspecified", priority: priority || "interactive"
    }});
    return;
  }
  const priorityName = priority === "background" ? "background" : "interactive";
  taskQueue.push({
    id,
    texts,
    prefix: prefix || "query: ",
    taskType: typeof taskType === "string" ? taskType : "unspecified",
    priorityName,
    priority: PRIORITY[priorityName],
    sequence: id,
    receivedAt: performance.now(),
    started: false,
    offset: 0,
    vectors: [],
    metrics: {
      textCount: texts.length, batchCount: 0, queueWaitMs: 0,
      runtimeLoadMs: 0, tokenizerLoadMs: 0, sessionLoadMs: 0,
      tokenizationMs: 0, sessionRunMs: 0, postprocessMs: 0
    }
  });
  scheduleNextTask();
};

self.postMessage({ type: "ready" });
