(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const WORKER_URL = "/static/assistant/engine/embedding-worker.js?v=embedding-worker-5-cancel-stale-tasks";
  let worker = null;
  let nextRequestId = 0;
  const pending = new Map();
  let dialogueIndexReadySignature = null;
  let dialogueIndexReady = null;
  let dialogueIndexRequestedRecords = null;
  let dialogueIndexPreparationPromise = null;

  root.resetEmbeddingDiagnostics = function resetEmbeddingDiagnostics() {
    root.__embeddingDiagnosticsEpoch = Number(root.__embeddingDiagnosticsEpoch || 0) + 1;
    root.__lastEmbeddingDiagnostics = null;
  };
  root.freezeEmbeddingDiagnostics = function freezeEmbeddingDiagnostics() {
    root.__embeddingDiagnosticsEpoch = Number(root.__embeddingDiagnosticsEpoch || 0) + 1;
  };

  function stopWorker(error) {
    if (worker) worker.terminate();
    worker = null;
    for (const request of pending.values()) {
      if (request.signal && request.abortHandler) request.signal.removeEventListener("abort", request.abortHandler);
      request.reject(error);
    }
    pending.clear();
  }

  function getWorker(priority = "interactive") {
    if (worker) return worker;
    if (typeof Worker !== "function") throw new Error("Web Worker не поддерживается браузером.");
    const workerStartedAt = performance.now();
    worker = new Worker(WORKER_URL, { type: "module", name: "knowcraft-assistant-embedding" });
    root.__embeddingWorkerStartupStartedAt = priority === "interactive"
      ? { startedAt: workerStartedAt, epoch: Number(root.__embeddingDiagnosticsEpoch || 0) }
      : null;
    worker.onmessage = event => {
      const payload = event.data || {};
      if (payload.type === "ready") {
        const startup = root.__embeddingWorkerStartupStartedAt;
        if (startup && startup.epoch === Number(root.__embeddingDiagnosticsEpoch || 0)) {
          const previous = root.__lastEmbeddingDiagnostics || {};
          root.__lastEmbeddingDiagnostics = {
            ...previous,
            workerStartupMs: Number(previous.workerStartupMs || 0)
              + Math.max(0, performance.now() - startup.startedAt)
          };
        }
        root.__embeddingWorkerStartupStartedAt = null;
        return;
      }
      const { id, vectors, error, diagnostics, cancelled } = payload;
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (request.signal && request.abortHandler) request.signal.removeEventListener("abort", request.abortHandler);
      if (diagnostics && !request.cancelled && request.priority === "interactive"
        && request.epoch === Number(root.__embeddingDiagnosticsEpoch || 0)) {
        const previous = root.__lastEmbeddingDiagnostics || {};
        const roundTripMs = Math.max(0, performance.now() - Number(request.sentAt || performance.now()));
        const taskDiagnostics = {
          taskId: id,
          taskType: request.taskType,
          priority: request.priority,
          mainThreadRoundTripMs: roundTripMs,
          ...diagnostics
        };
        const byTask = { ...(previous.byTask || {}), [String(id)]: taskDiagnostics };
        root.__lastEmbeddingDiagnostics = {
          workerStartupMs: Number(previous.workerStartupMs || 0),
          mainThreadRoundTripMs: Number(previous.mainThreadRoundTripMs || 0) + roundTripMs,
          requestCount: Number(previous.requestCount || 0) + 1,
          textCount: Number(previous.textCount || 0) + Number(diagnostics.textCount || 0),
          batchCount: Number(previous.batchCount || 0) + Number(diagnostics.batchCount || 0),
          queueWaitMs: Number(previous.queueWaitMs || 0) + Number(diagnostics.queueWaitMs || 0),
          runtimeLoadMs: Number(previous.runtimeLoadMs || 0) + Number(diagnostics.runtimeLoadMs || 0),
          tokenizerLoadMs: Number(previous.tokenizerLoadMs || 0) + Number(diagnostics.tokenizerLoadMs || 0),
          sessionLoadMs: Number(previous.sessionLoadMs || 0) + Number(diagnostics.sessionLoadMs || 0),
          tokenizationMs: Number(previous.tokenizationMs || 0) + Number(diagnostics.tokenizationMs || 0),
          sessionRunMs: Number(previous.sessionRunMs || 0) + Number(diagnostics.sessionRunMs || 0),
          postprocessMs: Number(previous.postprocessMs || 0) + Number(diagnostics.postprocessMs || 0),
          byTask
        };
      }
      if (cancelled || request.cancelled) request.reject(new DOMException("Embedding task was cancelled.", "AbortError"));
      else if (error) request.reject(new Error(error));
      else request.resolve(vectors);
    };
    worker.onerror = event => {
      const error = new Error(event.message || "Фоновый анализатор завершился с ошибкой.");
      stopWorker(error);
    };
    return worker;
  }

  root.embedAssistantTexts = function embedAssistantTexts(texts, prefix, options = {}) {
    const values = Array.isArray(texts) ? texts : [texts];
    if (!values.length) return Promise.resolve([]);
    const priority = options?.priority === "background" ? "background" : "interactive";
    const taskType = typeof options?.taskType === "string" ? options.taskType : "unspecified";
    return new Promise((resolve, reject) => {
      const id = ++nextRequestId;
      const request = {
        resolve, reject, sentAt: performance.now(), priority, taskType,
        epoch: Number(root.__embeddingDiagnosticsEpoch || 0),
        signal: options?.signal || null, cancelled: false, abortHandler: null
      };
      if (request.signal?.aborted) {
        reject(new DOMException("Embedding task was cancelled.", "AbortError"));
        return;
      }
      request.abortHandler = () => {
        request.cancelled = true;
        if (pending.get(id) !== request) return;
        pending.delete(id);
        try { worker?.postMessage({ type: "cancel", id }); } catch (_) {}
        reject(new DOMException("Embedding task was cancelled.", "AbortError"));
      };
      if (request.signal) request.signal.addEventListener("abort", request.abortHandler, { once: true });
      pending.set(id, request);
      try {
        getWorker(priority).postMessage({
          id, texts: values, prefix: prefix || "query: ", priority, taskType
        });
      } catch (error) {
        pending.delete(id);
        if (request.signal && request.abortHandler) request.signal.removeEventListener("abort", request.abortHandler);
        reject(error);
      }
    });
  };

  function getConceptMap(ontology) {
    return new Map((ontology?.concepts || []).map(concept => [concept.id, concept]));
  }

  function conceptLineage(id, conceptMap) {
    const result = [];
    const visited = new Set();
    let current = conceptMap.get(id);
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      result.push(current);
      current = current.parent ? conceptMap.get(current.parent) : null;
    }
    return result;
  }

  function normalizeConceptText(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^a-zа-я0-9]+/gi, " ").trim().replace(/\s+/g, " ");
  }

  function matchQueryConcepts(question, ontology) {
    const text = " " + normalizeConceptText(question) + " ";
    const matches = new Set();
    const concepts = ontology?.concepts || [];
    for (const concept of concepts) {
      const labels = [concept.name, ...(concept.aliases || [])];
      if (labels.some(label => {
        const normalized = normalizeConceptText(label);
        return normalized && text.includes(" " + normalized + " ");
      })) matches.add(concept.id);
    }
    return matches;
  }

  function entryConceptContext(entry, conceptMap) {
    const refs = Array.isArray(entry.concept_refs) ? entry.concept_refs : [];
    const concepts = [];
    const seen = new Set();
    for (const id of refs) {
      for (const concept of conceptLineage(id, conceptMap)) {
        if (seen.has(concept.id)) continue;
        seen.add(concept.id);
        concepts.push(concept);
      }
    }
    if (!concepts.length) return "";
    return concepts.map(concept => [
      concept.name,
      concept.type,
      concept.description || "",
      ...(concept.aliases || [])
    ].filter(Boolean).join(". ")).join(". ");
  }

  function entryTexts(entry, conceptMap) {
    const clean = value => String(value || "").replace(/\s+/g, " ").trim();
    const channels = [];
    for (const question of Array.isArray(entry.questions) ? entry.questions : []) {
      const text = clean(question);
      if (text) channels.push({ kind: "question", text, weight: 1 });
    }
    const keywords = clean((entry.keywords || []).join(". "));
    if (keywords) channels.push({ kind: "keywords", text: keywords, weight: 0.94 });
    // searchText is retrieval metadata only. A prepared answer is never a
    // semantic-search passage: changing or removing entry.answer must not
    // change which knowledge record is retrieved.
    const summary = entry.id === "assistant-current-runtime-state" ? "" : clean(entry.searchText || "");
    if (summary && !channels.some(channel => channel.text === summary)) {
      channels.push({ kind: "summary", text: summary, weight: 0.88 });
    }
    const conceptContext = clean(entryConceptContext(entry, conceptMap));
    if (conceptContext) channels.push({ kind: "concepts", text: conceptContext, weight: 0.92 });
    return channels;
  }

  // Knowledge objects may be recreated for every question (for example, when
  // live skill progress is attached). Cache by the actual searchable content,
  // not by object identity, so unchanged entries are embedded only once.
  let indexedSignature = null;
  let indexPromise = null;
  let indexGeneration = 0;
  let lastIndexCacheInfo = { status: "not-built", signature: null, entryCount: 0 };
  const queryVectorCache = new Map();
  const MAX_QUERY_CACHE = 64;

  // Persist immutable passage vectors across page reloads. The signature includes
  // every searchable field and ontology context, so stale vectors are never reused.
  const INDEX_DB_NAME = "knowcraft-assistant-search";
  const INDEX_STORE_NAME = "indexes";
  let indexDbPromise = null;

  function openIndexDb() {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    if (indexDbPromise) return indexDbPromise;
    indexDbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(INDEX_DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(INDEX_STORE_NAME)) {
          db.createObjectStore(INDEX_STORE_NAME, { keyPath: "signature" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Не удалось открыть кэш семантического поиска."));
      request.onblocked = () => reject(new Error("Открытие кэша семантического поиска заблокировано."));
    }).catch(error => {
      indexDbPromise = null;
      console.warn("[Knowcraft assistant] Persistent search cache unavailable:", error);
      return null;
    });
    return indexDbPromise;
  }

  async function readPersistedIndex(signature) {
    const db = await openIndexDb();
    if (!db) return { available: false, found: false, vectors: null };
    return new Promise(resolve => {
      try {
        const request = db.transaction(INDEX_STORE_NAME, "readonly")
          .objectStore(INDEX_STORE_NAME).get(signature);
        request.onsuccess = () => resolve({
          available: true,
          found: Boolean(request.result),
          vectors: request.result?.vectors || null
        });
        request.onerror = () => resolve({ available: false, found: false, vectors: null, error: "read-failed" });
      } catch (_) {
        resolve({ available: false, found: false, vectors: null, error: "read-failed" });
      }
    });
  }

  async function writePersistedIndex(signature, vectors) {
    const startedAt = performance.now();
    const db = await openIndexDb();
    if (!db) return { status: "unavailable", writeMs: 0 };
    const status = await new Promise(resolve => {
      try {
        const transaction = db.transaction(INDEX_STORE_NAME, "readwrite");
        transaction.objectStore(INDEX_STORE_NAME).put({ signature, vectors, savedAt: Date.now() });
        transaction.oncomplete = () => resolve("written");
        transaction.onerror = () => resolve("write-failed");
        transaction.onabort = () => resolve("write-failed");
      } catch (_) { resolve("write-failed"); }
    });
    return { status, writeMs: Math.round((performance.now() - startedAt) * 100) / 100 };
  }

  async function readPersistedIndexes(signatures) {
    const db = await openIndexDb();
    if (!db) return signatures.map(() => null);
    return new Promise(resolve => {
      try {
        const transaction = db.transaction(INDEX_STORE_NAME, "readonly");
        const store = transaction.objectStore(INDEX_STORE_NAME);
        const results = new Array(signatures.length).fill(null);
        signatures.forEach((signature, index) => {
          const request = store.get(signature);
          request.onsuccess = () => { results[index] = request.result?.vectors || null; };
        });
        transaction.oncomplete = () => resolve(results);
        transaction.onerror = () => resolve(results);
        transaction.onabort = () => resolve(results);
      } catch (_) {
        resolve(signatures.map(() => null));
      }
    });
  }

  async function writePersistedIndexes(entries) {
    const db = await openIndexDb();
    if (!db || !entries.length) return;
    await new Promise(resolve => {
      try {
        const transaction = db.transaction(INDEX_STORE_NAME, "readwrite");
        const store = transaction.objectStore(INDEX_STORE_NAME);
        entries.forEach(item => store.put({
          signature: item.signature, vectors: item.vectors, savedAt: Date.now()
        }));
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => resolve();
        transaction.onabort = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  }

  function knowledgeSignature(entries, channels) {
    return entries.map((entry, index) =>
      String(entry.id || index) + ":" + channels[index].map(channel => channel.kind + "=" + channel.text).join("|")
    ).join("\n");
  }

  function signatureFingerprint(signature) {
    let hash = 2166136261;
    for (let index = 0; index < signature.length; index += 1) {
      hash ^= signature.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  async function buildIndex(knowledge, ontology, options = {}) {
    const priority = options.priority === "background" ? "background" : "interactive";
    const entries = Array.isArray(knowledge?.entries) ? knowledge.entries : [];
    if (!entries.length) return [];
    const conceptMap = getConceptMap(ontology);
    const channels = entries.map(entry => entryTexts(entry, conceptMap));
    const signature = knowledgeSignature(entries, channels);
    const signatureId = signatureFingerprint(signature);
    if (indexedSignature === signature && indexPromise) {
      const cachedIndex = await indexPromise;
      lastIndexCacheInfo = {
        status: "memory-hit", signature: signatureId, entryCount: entries.length,
        vectorCount: cachedIndex.reduce((sum, item) => sum + item.vectors.length, 0),
        writeStatus: "not-needed"
      };
      const currentEntriesById = new Map(entries.map((entry, index) => [String(entry.id || index), entry]));
      return cachedIndex.map((item, index) => ({
        ...item,
        entry: currentEntriesById.get(String(item.entry?.id || index)) || item.entry
      }));
    }
    const previousSignature = indexedSignature;
    const invalidationReason = previousSignature
      ? (previousSignature === signature ? "same-signature-rebuild" : "signature-changed")
      : "initial-build";
    indexedSignature = signature;
    const generation = ++indexGeneration;
    lastIndexCacheInfo = { status: "checking-indexeddb", signature: signatureId, entryCount: entries.length, invalidationReason };

    const flattened = [];
    channels.forEach((entryChannels, entryIndex) => {
      entryChannels.forEach(channel => flattened.push({ entryIndex, ...channel }));
    });
    indexPromise = (async () => {
      const readStartedAt = performance.now();
      const persisted = await readPersistedIndex(signature);
      const readMs = Math.round((performance.now() - readStartedAt) * 100) / 100;
      const cachedVectors = persisted.vectors;
      const validCachedVectors = Array.isArray(cachedVectors) && cachedVectors.length === entries.length
        && cachedVectors.every((vectors, index) =>
          Array.isArray(vectors) && vectors.length === channels[index].length
          && vectors.every(item => Array.isArray(item.vector) && item.vector.length > 0));
      if (validCachedVectors) {
        lastIndexCacheInfo = {
          status: "indexeddb-hit", signature: signatureId, entryCount: entries.length,
          vectorCount: cachedVectors.reduce((sum, item) => sum + item.length, 0),
          readMs, writeMs: 0, writeStatus: "not-needed", invalidationReason: null
        };
        return entries.map((entry, index) => ({ entry, vectors: cachedVectors[index] }));
      }

      lastIndexCacheInfo = {
        status: !persisted.available ? "indexeddb-unavailable-built"
          : persisted.found ? "indexeddb-invalid-rebuilt" : "indexeddb-miss-built",
        signature: signatureId,
        entryCount: entries.length, vectorCount: 0, readMs, writeMs: 0,
        writeStatus: "pending", invalidationReason
      };
      // One logical worker task; the worker owns bounded batches and yields
      // between them so interactive query embeddings can pre-empt background work.
      const vectors = await root.embedAssistantTexts(
        flattened.map(item => item.text), "passage: ",
        { priority, taskType: "knowledge-search-index" }
      );
      const grouped = entries.map(entry => ({ entry, vectors: [] }));
      flattened.forEach((item, index) => {
        grouped[item.entryIndex].vectors.push({
          kind: item.kind,
          weight: item.weight,
          vector: vectors[index]
        });
      });
      // Never persist a superseded snapshot: a newer knowledge signature
      // may have arrived while this worker task was embedding its passages.
      const writeResult = generation === indexGeneration
        ? await writePersistedIndex(signature, grouped.map(item => item.vectors))
        : { status: "superseded", writeMs: 0 };
      if (generation === indexGeneration) {
        lastIndexCacheInfo = {
          ...lastIndexCacheInfo,
          vectorCount: vectors.length, writeMs: writeResult.writeMs, writeStatus: writeResult.status
        };
      }
      return grouped;
    })().catch(error => {
      if (generation === indexGeneration) {
        indexedSignature = null;
        indexPromise = null;
      }
      throw error;
    });
    return indexPromise;
  }

  async function embedQuery(question, taskType = "semantic-search-query", options = {}) {
    const key = String(question || "").toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/\s+/g, " ").trim();
    if (queryVectorCache.has(key)) return queryVectorCache.get(key);
    const [vector] = await root.embedAssistantTexts([question], "query: ", { priority: "interactive", taskType, signal: options.signal });
    queryVectorCache.set(key, vector);
    if (queryVectorCache.size > MAX_QUERY_CACHE) {
      queryVectorCache.delete(queryVectorCache.keys().next().value);
    }
    return vector;
  }

  let dialogueIndexSignature = null;
  let dialogueIndexPromise = null;

  function dialogueChannels(item) {
    const record = item?.semanticRecord || {};
    const message = record.message || {};
    const learning = record.learning || {};
    const meaning = message.meaning || learning.meaning || {};
    const sourceText = String(record.source?.text || message.source?.text || learning.text || "").trim();
    const entities = (meaning.entities || learning.entities || []).map(entity =>
      [entity?.name, entity?.lemma, entity?.type].filter(Boolean).join(" ")).filter(Boolean);
    const relations = (meaning.relations || learning.relations || []).map(relation =>
      [relation?.subject, relation?.predicate, relation?.object, relation?.polarity].filter(Boolean).join(" "));
    const roles = (record.analysis?.semanticRoles || learning.semanticRoles || []).map(role =>
      [role?.role, role?.lemma].filter(Boolean).join(" "));
    const items = (learning.items || []).map(entry =>
      [entry?.kind, typeof entry?.content === "string" ? entry.content : JSON.stringify(entry?.content ?? "")].filter(Boolean).join(": "));
    const revision = learning.revision || {};
    const semanticText = [
      learning.speechAct, record.analysis?.discourse?.speechAct,
      ...entities, ...relations, ...roles, ...items
    ].filter(Boolean).join(". ");
    const revisionText = [
      revision.kind, revision.targetText, revision.targetTurnId,
      revision.correctedText, learning.revision?.activeInterpretation
    ].filter(Boolean).join(". ");
    const channels = [];
    if (sourceText) channels.push({ kind: "utterance", text: sourceText, weight: 1 });
    if (semanticText) channels.push({ kind: "semantic", text: semanticText, weight: 0.96 });
    if (revisionText) channels.push({ kind: "revision", text: revisionText, weight: 0.94 });
    return channels;
  }

  async function buildDialogueIndex(records, options = {}) {
    const priority = options.priority === "interactive" ? "interactive" : "background";
    const isObsolete = typeof options.isObsolete === "function" ? options.isObsolete : () => false;
    const channels = records.map(dialogueChannels);
    const recordSignatures = records.map((record, index) =>
      "dialogue-record:" + signatureFingerprint(
        String(record.turnId || index) + ":" + channels[index].map(channel =>
          channel.kind + "=" + channel.text).join("|")
      )
    );
    const signature = recordSignatures.join("|");
    if (dialogueIndexSignature === signature && dialogueIndexPromise) {
      const cached = await dialogueIndexPromise;
      const current = new Map(records.map((record, index) => [String(record.turnId || index), record]));
      return cached.map((entry, index) => ({
        ...entry, record: current.get(String(entry.record?.turnId || index)) || entry.record
      }));
    }
    dialogueIndexSignature = signature;
    dialogueIndexPromise = (async () => {
      // Cache each immutable dialogue episode independently. Adding one new
      // turn therefore embeds only that turn, not the complete archive again.
      const persistedVectors = await readPersistedIndexes(recordSignatures);
      const grouped = records.map((record, index) => {
        const cached = persistedVectors[index];
        const valid = Array.isArray(cached) && cached.length === channels[index].length
          && cached.every(item => Array.isArray(item.vector) && item.vector.length > 0);
        return {
          record,
          signature: recordSignatures[index],
          vectors: valid ? cached : [],
          needsEmbedding: !valid
        };
      });
      const flattened = [];
      grouped.forEach((item, recordIndex) => {
        if (!item.needsEmbedding) return;
        channels[recordIndex].forEach(channel => flattened.push({ recordIndex, ...channel }));
      });
      const embedded = [];
      for (let offset = 0; offset < flattened.length; offset += 4) {
        const batch = flattened.slice(offset, offset + 4);
        if (isObsolete()) return null;
        embedded.push(...await root.embedAssistantTexts(batch.map(item => item.text), "passage: ", { priority, taskType: "dialogue-memory-index" }));
        if (isObsolete()) return null;
        if (offset + 4 < flattened.length) await root.workScheduler?.yield?.();
      }
      flattened.forEach((item, index) => grouped[item.recordIndex].vectors.push({
        kind: item.kind, weight: item.weight, vector: embedded[index]
      }));
      if (isObsolete()) return null;
      await writePersistedIndexes(grouped.filter(item => item.needsEmbedding).map(item => ({
        signature: item.signature, vectors: item.vectors
      })));
      return grouped.map(({ record, vectors }) => ({ record, vectors }));
    })().then(result => {
      if (result && dialogueIndexSignature === signature) {
        dialogueIndexReadySignature = signature;
        dialogueIndexReady = result;
      } else if (!result && dialogueIndexSignature === signature) {
        dialogueIndexSignature = null;
        dialogueIndexPromise = null;
      }
      return result;
    }).catch(error => {
      if (dialogueIndexSignature === signature) {
        dialogueIndexSignature = null;
        dialogueIndexPromise = null;
      }
      throw error;
    });
    return dialogueIndexPromise;
  }

  root.prepareDialogueMemoryIndex = function prepareDialogueMemoryIndex(records) {
    dialogueIndexRequestedRecords = Array.isArray(records)
      ? records.filter(record => dialogueChannels(record).length) : [];
    if (dialogueIndexPreparationPromise) return dialogueIndexPreparationPromise;
    dialogueIndexPreparationPromise = (async () => {
      while (dialogueIndexRequestedRecords) {
        const snapshot = dialogueIndexRequestedRecords;
        dialogueIndexRequestedRecords = null;
        const snapshotSignature = snapshot.map((record, index) => {
          const channels = dialogueChannels(record);
          return "dialogue-record:" + signatureFingerprint(String(record.turnId || index) + ":"
            + channels.map(channel => channel.kind + "=" + channel.text).join("|"));
        }).join("|");
        if (snapshotSignature === dialogueIndexReadySignature) continue;
        await buildDialogueIndex(snapshot, {
          priority: "background",
          isObsolete: () => dialogueIndexRequestedRecords !== null
        });
      }
    })().finally(() => { dialogueIndexPreparationPromise = null; });
    return dialogueIndexPreparationPromise;
  };

  root.searchDialogueSemantically = async function searchDialogueSemantically(question, records, options = {}) {
    const query = String(question || "").trim();
    if (query.replace(/[^A-Za-zА-Яа-яЁё0-9]/g, "").length < 3) return [];
    const entries = Array.isArray(records) ? records.filter(item => dialogueChannels(item).length) : [];
    if (!entries.length || typeof root.embedAssistantTexts !== "function") return [];
    const recordSignature = entries.map((record, index) => {
      const channels = dialogueChannels(record);
      return "dialogue-record:" + signatureFingerprint(String(record.turnId || index) + ":"
        + channels.map(channel => channel.kind + "=" + channel.text).join("|"));
    }).join("|");
    if (recordSignature !== dialogueIndexReadySignature || !Array.isArray(dialogueIndexReady)) return [];
    const currentRecords = new Map(entries.map((record, index) => [String(record.turnId || index), record]));
    const index = dialogueIndexReady.map((item, index) => ({
      ...item, record: currentRecords.get(String(item.record?.turnId || index)) || item.record
    }));
    const queryVector = await embedQuery(query, "dialogue-memory-query", { signal: options.signal });
    return index.map(item => {
      const scores = item.vectors.map(channel => ({
        kind: channel.kind,
        score: dot(queryVector, channel.vector) * channel.weight
      })).sort((a, b) => b.score - a.score);
      return {
        turnId: String(item.record.turnId || ""),
        score: scores[0]?.score || 0,
        matchedChannel: scores[0]?.kind || "none"
      };
    }).filter(item => item.turnId && item.score >= 0.38)
      .sort((a, b) => b.score - a.score)
      .slice(0, 24);
  };

  function dot(a, b) {
    let score = 0;
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) score += a[index] * b[index];
    return score;
  }

  // Allow the assistant to build the immutable vector index before the first user query.
  // buildIndex shares its in-flight promise with normal searches, so warm-up never duplicates work.
  root.prepareKnowledgeSearch = async function prepareKnowledgeSearch(knowledge, options = {}) {
    const ontology = await root.loadGameOntology();
    return buildIndex(knowledge, ontology, { ...options, priority: "background" });
  };

  root.searchKnowledgeSemantically = async function searchKnowledgeSemantically(question, knowledge) {
    const searchStartedAt = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
    const timingsMs = {};
    const now = () => typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
    const mark = (name, startedAt) => { timingsMs[name] = Math.round((now() - startedAt) * 100) / 100; };
    const cleanQuestion = String(question || "").trim();
    const queryTerms = cleanQuestion.toLocaleLowerCase("ru").replace(/ё/g, "е")
      .match(/[A-Za-zА-Яа-яЁё0-9]+/g) || [];
    if (cleanQuestion.replace(/[^A-Za-zА-Яа-яЁё0-9]/g, "").length < 3) return null;

    let stageStartedAt = now();
    const ontology = await root.loadGameOntology();
    mark("ontologyLoad", stageStartedAt);
    const conceptMap = getConceptMap(ontology);
    const matchedConcepts = matchQueryConcepts(cleanQuestion, ontology);
    const expandedConcepts = new Set(matchedConcepts);
    for (const id of matchedConcepts) {
      for (const ancestor of conceptLineage(id, conceptMap)) expandedConcepts.add(ancestor.id);
    }
    // Queue the interactive query before awaiting a background index build.
    stageStartedAt = now();
    const queryEmbeddingPromise = embedQuery(cleanQuestion, "knowledge-search-query")
      .then(vector => ({ vector }), error => ({ error }));
    const index = await buildIndex(knowledge, ontology);
    mark("knowledgeIndexBuild", stageStartedAt);
    timingsMs.indexCache = { ...lastIndexCacheInfo };
    root.__lastKnowledgeIndexDiagnostics = { ...timingsMs.indexCache };
    if (!index.length) return null;
    stageStartedAt = now();
    const queryEmbeddingResult = await queryEmbeddingPromise;
    if (queryEmbeddingResult.error) throw queryEmbeddingResult.error;
    const queryVector = queryEmbeddingResult.vector;
    mark("queryEmbedding", stageStartedAt);
    stageStartedAt = now();
    const ranked = index.map(item => {
      const channelScores = item.vectors.map(channel => ({
        kind: channel.kind,
        score: dot(queryVector, channel.vector) * channel.weight
      })).sort((a, b) => b.score - a.score);
      const linkedConcepts = new Set(item.entry.concept_refs || []);
      let conceptAgreement = false;
      for (const id of linkedConcepts) {
        if (expandedConcepts.has(id)) {
          conceptAgreement = true;
          break;
        }
      }
      return {
        entry: item.entry,
        semanticScore: channelScores[0]?.score || 0,
        matchedChannel: channelScores[0]?.kind || "none",
        conceptAgreement,
        rankScore: (channelScores[0]?.score || 0) + (conceptAgreement ? 0.06 : 0),
        channelScores
      };
    }).sort((a, b) => b.rankScore - a.rankScore);

    const best = ranked[0];
    const second = ranked[1];
    if (!best) return null;
    const keywordResult = root.searchKnowledge(cleanQuestion, knowledge);
    const keywordScore = keywordResult?.score || 0;

    const keywordAgreement = keywordResult?.entry?.id === best.entry.id && keywordScore >= 0.25;
    const semanticMargin = second ? best.rankScore - second.rankScore : 1;

    // A near-exact lexical match is stronger evidence than a tiny semantic
    // embedding difference between unrelated knowledge entries.
    if (keywordResult?.entry && keywordScore >= 0.78 && keywordResult.entry.id !== best.entry.id) {
      mark("rankingAndHybridScoring", stageStartedAt);
      timingsMs.total = Math.round((now() - searchStartedAt) * 100) / 100;
      return {
        entry: keywordResult.entry,
        score: keywordScore,
        semanticScore: best.semanticScore,
        semanticMargin,
        keywordScore,
        keywordAgreement: true,
        conceptAgreement: false,
        matchedConcepts: [...matchedConcepts],
        method: "hybrid-ontology-keyword-override",
        timingsMs
      };
    }

    // A strong lexical match may rescue a semantically close result, while a
    // semantic match remains useful when wording differs substantially.
    const normalizedSemantic = Math.max(0, Math.min(1, (best.semanticScore - 0.25) / 0.55));
    const lexicalBoost = keywordAgreement ? Math.min(0.22, keywordScore * 0.22) : 0;
    // Ontology agreement rewards entries linked to the exact concept or its
    // descendants/ancestors without overriding a weak semantic match.
    const conceptBoost = best.conceptAgreement ? 0.12 : 0;
    const score = Math.min(1, normalizedSemantic * 0.76 + lexicalBoost + conceptBoost);
    mark("rankingAndHybridScoring", stageStartedAt);
    timingsMs.total = Math.round((now() - searchStartedAt) * 100) / 100;

    if (queryTerms.length === 1 && !keywordAgreement && !best.conceptAgreement) return null;
    if (queryTerms.length === 1 && semanticMargin < 0.025 && !best.conceptAgreement) return null;
    if (!keywordAgreement && !best.conceptAgreement && best.semanticScore < 0.62) return null;
    if (!keywordAgreement && !best.conceptAgreement && semanticMargin < 0.025 && best.semanticScore < 0.72) return null;

    return {
      entry: best.entry, score, semanticScore: best.semanticScore, semanticMargin,
      keywordScore, keywordAgreement, conceptAgreement: best.conceptAgreement, matchedConcepts: [...matchedConcepts],
      method: "hybrid-ontology", timingsMs
    };
  };

  root.semanticSearchReady = true;
})();
