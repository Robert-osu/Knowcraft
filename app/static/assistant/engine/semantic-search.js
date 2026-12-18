(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MODEL_ID = "multilingual-e5-small";
  const MODEL_PATH = "/static/models/multilingual-e5-small/onnx/model_quantized.onnx";
  const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";
  const ONNX_RUNTIME_URL = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/+esm";
  const EMBEDDING_BATCH_SIZE = 4;

  let runtimePromise = null;
  let tokenizerPromise = null;
  let sessionPromise = null;
  let indexPromise = null;
  let indexedKnowledge = null;
  let inferenceQueue = Promise.resolve();

  async function loadRuntime() {
    if (!runtimePromise) {
      runtimePromise = import(ONNX_RUNTIME_URL).then(ort => {
        // Keep inference predictable on browsers with limited WASM threading.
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

  async function loadTokenizer() {
    if (!tokenizerPromise) {
      tokenizerPromise = import(TRANSFORMERS_URL).then(async transformers => {
        transformers.env.localModelPath = "/static/models/";
        transformers.env.allowLocalModels = true;
        transformers.env.allowRemoteModels = false;

        return transformers.AutoTokenizer.from_pretrained(MODEL_ID, {
          local_files_only: true
        });
      }).catch(error => {
        tokenizerPromise = null;
        throw error;
      });
    }
    return tokenizerPromise;
  }

  async function loadSession() {
    if (!sessionPromise) {
      sessionPromise = loadRuntime().then(ort =>
        ort.InferenceSession.create(MODEL_PATH, {
          executionProviders: ["wasm"]
        })
      ).catch(error => {
        sessionPromise = null;
        throw error;
      });
    }
    return sessionPromise;
  }

  function runInference(session, feeds) {
    const currentRun = inferenceQueue.then(() => session.run(feeds));
    inferenceQueue = currentRun.catch(() => undefined);
    return currentRun;
  }

  function createTokenTypeIds(ort, inputIds) {
    const dims = inputIds.dims;
    const size = dims.reduce((total, value) => total * value, 1);
    return new ort.Tensor("int64", new BigInt64Array(size), dims);
  }

  function meanPoolAndNormalize(output, attentionMask, batchSize, sequenceLength, hiddenSize) {
    const hidden = output.last_hidden_state.data;
    const mask = attentionMask?.data;
    const vectors = [];

    for (let batch = 0; batch < batchSize; batch += 1) {
      const vector = new Array(hiddenSize).fill(0);
      let tokenCount = 0;

      for (let token = 0; token < sequenceLength; token += 1) {
        const maskIndex = batch * sequenceLength + token;
        if (mask && Number(mask[maskIndex]) === 0) continue;

        tokenCount += 1;
        const offset = maskIndex * hiddenSize;
        for (let dimension = 0; dimension < hiddenSize; dimension += 1) {
          vector[dimension] += hidden[offset + dimension];
        }
      }

      const divisor = Math.max(1, tokenCount);
      let squaredNorm = 0;
      for (let dimension = 0; dimension < hiddenSize; dimension += 1) {
        vector[dimension] /= divisor;
        squaredNorm += vector[dimension] * vector[dimension];
      }

      const norm = Math.sqrt(squaredNorm) || 1;
      for (let dimension = 0; dimension < hiddenSize; dimension += 1) {
        vector[dimension] /= norm;
      }
      vectors.push(vector);
    }

    return vectors;
  }

  async function embedBatch(texts, prefix) {
    const [ort, tokenizer, session] = await Promise.all([
      loadRuntime(),
      loadTokenizer(),
      loadSession()
    ]);

    const inputs = texts.map(value => prefix + String(value || "").trim());
    const encoded = await tokenizer(inputs, {
      padding: true,
      truncation: true,
      max_length: 512
    });

    const inputIds = encoded.input_ids;
    const attentionMask = encoded.attention_mask;
    const tokenTypeIds = encoded.token_type_ids || createTokenTypeIds(ort, inputIds);
    const feeds = {
      input_ids: inputIds,
      attention_mask: attentionMask,
      token_type_ids: tokenTypeIds
    };

    const output = await runInference(session, feeds);
    const [batchSize, sequenceLength, hiddenSize] = output.last_hidden_state.dims;

    return meanPoolAndNormalize(
      output,
      attentionMask,
      batchSize,
      sequenceLength,
      hiddenSize
    );
  }

  async function embed(texts, prefix) {
    const vectors = [];
    for (let offset = 0; offset < texts.length; offset += EMBEDDING_BATCH_SIZE) {
      const batch = texts.slice(offset, offset + EMBEDDING_BATCH_SIZE);
      const batchVectors = await embedBatch(batch, prefix);
      vectors.push(...batchVectors);
    }
    return vectors;
  }

  function entryText(entry) {
    return [
      ...(entry.questions || []),
      ...(entry.keywords || []),
      entry.answer || ""
    ].join(". ");
  }

  async function buildIndex(knowledge) {
    if (indexedKnowledge === knowledge && indexPromise) return indexPromise;

    indexedKnowledge = knowledge;
    indexPromise = (async () => {
      const entries = Array.isArray(knowledge?.entries) ? knowledge.entries : [];
      if (!entries.length) return [];

      const vectors = await embed(entries.map(entryText), "passage: ");
      return entries.map((entry, index) => ({ entry, vector: vectors[index] }));
    })().catch(error => {
      if (indexedKnowledge === knowledge) {
        indexedKnowledge = null;
        indexPromise = null;
      }
      throw error;
    });

    return indexPromise;
  }

  function dot(a, b) {
    let score = 0;
    const length = Math.min(a.length, b.length);
    for (let index = 0; index < length; index += 1) {
      score += a[index] * b[index];
    }
    return score;
  }

  root.searchKnowledgeSemantically = async function searchKnowledgeSemantically(question, knowledge) {
    const cleanQuestion = String(question || "").trim();
    const queryTerms = cleanQuestion.toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .match(/[A-Za-zА-Яа-яЁё0-9]+/g) || [];

    // Very short fragments do not contain enough intent for semantic retrieval.
    if (cleanQuestion.replace(/[^A-Za-zА-Яа-яЁё0-9]/g, "").length < 3) return null;

    const index = await buildIndex(knowledge);
    if (!index.length) return null;

    const [queryVector] = await embed([cleanQuestion], "query: ");
    const ranked = index.map(item => ({
      entry: item.entry,
      semanticScore: dot(queryVector, item.vector)
    })).sort((a, b) => b.semanticScore - a.semanticScore);

    const best = ranked[0];
    const second = ranked[1];
    if (!best) return null;

    const keywordResult = root.searchKnowledge(cleanQuestion, knowledge);
    const keywordScore = keywordResult?.score || 0;
    const keywordAgreement = keywordResult?.entry?.id === best.entry.id && keywordScore >= 0.35;
    const semanticMargin = second ? best.semanticScore - second.semanticScore : 1;

    // One-word requests need direct keyword support; otherwise they are too ambiguous.
    if (queryTerms.length === 1 && (!keywordAgreement || semanticMargin < 0.04)) return null;

    // Do not force an answer when semantic similarity is weak or competing entries are nearly tied.
    if (!keywordAgreement && best.semanticScore < 0.62) return null;
    if (!keywordAgreement && semanticMargin < 0.025 && best.semanticScore < 0.72) return null;

    const normalizedSemantic = Math.max(0, Math.min(1, (best.semanticScore - 0.25) / 0.55));
    const score = keywordAgreement
      ? normalizedSemantic * 0.65 + keywordScore * 0.35
      : normalizedSemantic * 0.8;

    return {
      entry: best.entry,
      score,
      semanticScore: best.semanticScore,
      semanticMargin,
      keywordScore,
      keywordAgreement,
      method: "hybrid"
    };
  };

  root.semanticSearchReady = true;
})();