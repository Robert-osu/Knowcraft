(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const WORKER_URL = "/static/assistant/engine/embedding-worker.js";
  let worker = null;
  let nextRequestId = 0;
  const pending = new Map();

  function stopWorker(error) {
    if (worker) worker.terminate();
    worker = null;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  }

  function getWorker() {
    if (worker) return worker;
    if (typeof Worker !== "function") throw new Error("Web Worker не поддерживается браузером.");
    worker = new Worker(WORKER_URL, { type: "module", name: "knowcraft-assistant-embedding" });
    worker.onmessage = event => {
      const { id, vectors, error } = event.data || {};
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (error) request.reject(new Error(error));
      else request.resolve(vectors);
    };
    worker.onerror = event => {
      const error = new Error(event.message || "Фоновый анализатор завершился с ошибкой.");
      stopWorker(error);
    };
    return worker;
  }

  root.embedAssistantTexts = function embedAssistantTexts(texts, prefix) {
    const values = Array.isArray(texts) ? texts : [texts];
    if (!values.length) return Promise.resolve([]);
    return new Promise((resolve, reject) => {
      const id = ++nextRequestId;
      pending.set(id, { resolve, reject });
      try {
        getWorker().postMessage({ id, texts: values, prefix: prefix || "query: " });
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  };

  function entryText(entry) {
    return [...(entry.questions || []), ...(entry.keywords || []), entry.answer || ""].join(". ");
  }

  let indexedKnowledge = null;
  let indexPromise = null;

  async function buildIndex(knowledge) {
    if (indexedKnowledge === knowledge && indexPromise) return indexPromise;
    indexedKnowledge = knowledge;
    indexPromise = (async () => {
      const entries = Array.isArray(knowledge?.entries) ? knowledge.entries : [];
      if (!entries.length) return [];
      const vectors = await root.embedAssistantTexts(entries.map(entryText), "passage: ");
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
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) score += a[index] * b[index];
    return score;
  }

  root.searchKnowledgeSemantically = async function searchKnowledgeSemantically(question, knowledge) {
    const cleanQuestion = String(question || "").trim();
    const queryTerms = cleanQuestion.toLocaleLowerCase("ru").replace(/ё/g, "е")
      .match(/[A-Za-zА-Яа-яЁё0-9]+/g) || [];
    if (cleanQuestion.replace(/[^A-Za-zА-Яа-яЁё0-9]/g, "").length < 3) return null;

    const index = await buildIndex(knowledge);
    if (!index.length) return null;
    const [queryVector] = await root.embedAssistantTexts([cleanQuestion], "query: ");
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

    if (queryTerms.length === 1 && (!keywordAgreement || semanticMargin < 0.04)) return null;
    if (!keywordAgreement && best.semanticScore < 0.62) return null;
    if (!keywordAgreement && semanticMargin < 0.025 && best.semanticScore < 0.72) return null;

    const normalizedSemantic = Math.max(0, Math.min(1, (best.semanticScore - 0.25) / 0.55));
    const score = keywordAgreement
      ? normalizedSemantic * 0.65 + keywordScore * 0.35
      : normalizedSemantic * 0.8;
    return {
      entry: best.entry, score, semanticScore: best.semanticScore, semanticMargin,
      keywordScore, keywordAgreement, method: "hybrid"
    };
  };

  root.semanticSearchReady = true;
})();
