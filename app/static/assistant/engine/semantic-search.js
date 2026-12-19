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
    return String(entry.searchText || [...(entry.questions || []), ...(entry.keywords || []), entry.answer || ""].join(". "))
      .replace(/\\s+/g, " ").trim();
  }

  // Knowledge objects may be recreated for every question (for example, when
  // live skill progress is attached). Cache by the actual searchable content,
  // not by object identity, so unchanged entries are embedded only once.
  let indexedSignature = null;
  let indexPromise = null;
  const queryVectorCache = new Map();
  const MAX_QUERY_CACHE = 64;

  function knowledgeSignature(entries, texts) {
    return entries.map((entry, index) => String(entry.id || index) + ":" + texts[index]).join("\\n");
  }

  async function buildIndex(knowledge) {
    const entries = Array.isArray(knowledge?.entries) ? knowledge.entries : [];
    if (!entries.length) return [];
    const texts = entries.map(entryText);
    const signature = knowledgeSignature(entries, texts);
    if (indexedSignature === signature && indexPromise) return indexPromise;
    indexedSignature = signature;
    indexPromise = root.embedAssistantTexts(texts, "passage: ")
      .then(vectors => entries.map((entry, index) => ({ entry, vector: vectors[index] })))
      .catch(error => {
        if (indexedSignature === signature) {
          indexedSignature = null;
          indexPromise = null;
        }
        throw error;
      });
    return indexPromise;
  }

  async function embedQuery(question) {
    const key = String(question || "").toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/\\s+/g, " ").trim();
    if (queryVectorCache.has(key)) return queryVectorCache.get(key);
    const [vector] = await root.embedAssistantTexts([question], "query: ");
    queryVectorCache.set(key, vector);
    if (queryVectorCache.size > MAX_QUERY_CACHE) {
      queryVectorCache.delete(queryVectorCache.keys().next().value);
    }
    return vector;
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
    const queryVector = await embedQuery(cleanQuestion);
    const ranked = index.map(item => ({
      entry: item.entry,
      semanticScore: dot(queryVector, item.vector)
    })).sort((a, b) => b.semanticScore - a.semanticScore);

    const best = ranked[0];
    const second = ranked[1];
    if (!best) return null;
    const keywordResult = root.searchKnowledge(cleanQuestion, knowledge);
    const keywordScore = keywordResult?.score || 0;
    const keywordAgreement = keywordResult?.entry?.id === best.entry.id && keywordScore >= 0.25;
    const semanticMargin = second ? best.semanticScore - second.semanticScore : 1;

    // A strong lexical match may rescue a semantically close result, while a
    // semantic match remains useful when wording differs substantially.
    const normalizedSemantic = Math.max(0, Math.min(1, (best.semanticScore - 0.25) / 0.55));
    const lexicalBoost = keywordAgreement ? Math.min(0.22, keywordScore * 0.22) : 0;
    const score = Math.min(1, normalizedSemantic * 0.82 + lexicalBoost);

    if (queryTerms.length === 1 && (!keywordAgreement || semanticMargin < 0.025)) return null;
    if (!keywordAgreement && best.semanticScore < 0.62) return null;
    if (!keywordAgreement && semanticMargin < 0.025 && best.semanticScore < 0.72) return null;

    return {
      entry: best.entry, score, semanticScore: best.semanticScore, semanticMargin,
      keywordScore, keywordAgreement, method: "hybrid"
    };
  };

  root.semanticSearchReady = true;
})();
