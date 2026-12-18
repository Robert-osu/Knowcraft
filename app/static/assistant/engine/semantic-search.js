(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MODEL_ID = "multilingual-e5-small";
  const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2";
  let extractorPromise = null;
  let indexPromise = null;
  let indexedKnowledge = null;

  async function loadExtractor() {
    if (!extractorPromise) {
      extractorPromise = import(TRANSFORMERS_URL)
        .then(({ pipeline, env }) => {
          env.localModelPath = "/static/models/";
          env.allowLocalModels = true;
          env.allowRemoteModels = false;
          return pipeline("feature-extraction", MODEL_ID, {
            dtype: "q8"
          });
        })
        .catch(error => {
          extractorPromise = null;
          throw error;
        });
    }
    return extractorPromise;
  }

  function toVector(output, index = 0) {
    const data = output.tolist();
    const vector = Array.isArray(data[0]?.[0]) ? data[index][0] : data[index];
    return vector;
  }

  async function embed(texts, prefix) {
    const extractor = await loadExtractor();
    const inputs = texts.map(value => prefix + String(value || "").trim());
    const output = await extractor(inputs, {
      pooling: "mean",
      normalize: true
    });
    return inputs.map((_, index) => toVector(output, index));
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
    for (let index = 0; index < length; index += 1) score += a[index] * b[index];
    return score;
  }

  root.searchKnowledgeSemantically = async function searchKnowledgeSemantically(question, knowledge) {
    const [queryVector, index] = await Promise.all([
      embed([question], "query: ").then(vectors => vectors[0]),
      buildIndex(knowledge)
    ]);
    let best = null;
    for (const item of index) {
      const semanticScore = dot(queryVector, item.vector);
      if (!best || semanticScore > best.semanticScore) {
        best = { entry: item.entry, semanticScore };
      }
    }
    if (!best) return null;

    const keywordResult = root.searchKnowledge(question, knowledge);
    const keywordScore = keywordResult?.score || 0;
    const normalizedSemantic = Math.max(0, Math.min(1, (best.semanticScore - 0.25) / 0.55));
    const score = keywordResult?.entry?.id === best.entry.id
      ? normalizedSemantic * 0.65 + keywordScore * 0.35
      : normalizedSemantic * 0.8 + keywordScore * 0.2;

    return {
      entry: best.entry,
      score,
      semanticScore: best.semanticScore,
      keywordScore,
      method: "hybrid"
    };
  };

  root.semanticSearchReady = true;
})();
