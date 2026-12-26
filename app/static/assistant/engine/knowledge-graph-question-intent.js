/*
 * Семантическое определение question intent для graph retrieval.
 * Использует локальные embedding prototypes и exact-phrase fallback,
 * не является отдельным командным intent classifier.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createKnowledgeGraphQuestionIntent({embedAssistantTexts,reportDegraded,reportWarning=()=>{}}={}) {
    if(typeof embedAssistantTexts!=="function"||typeof reportDegraded!=="function"||typeof reportWarning!=="function") {
      throw new Error("Knowledge graph question intent dependencies are incomplete.");
    }

          function normalizeQuestionText(value) {
            return String(value || "").toLocaleLowerCase("ru").replace(/ё/gu, "е")
              .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/gu, " ").trim();
          }
        
          let questionIntentPrototypesPromise = null;
          let questionIntentPrototypeSignature = null;
          const PROTOTYPE_CACHE_DB = "knowcraft-assistant-question-intents";
          const PROTOTYPE_CACHE_STORE = "prototypes";
          const PROTOTYPE_CACHE_VERSION = 1;
          let prototypeCacheDbPromise = null;

          function dotProduct(left, right) {
            let score = 0;
            for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
              score += left[index] * right[index];
            }
            return score;
          }

          function fingerprint(value) {
            let hash = 2166136261;
            for (let index = 0; index < value.length; index += 1) {
              hash ^= value.charCodeAt(index);
              hash = Math.imul(hash, 16777619);
            }
            return (hash >>> 0).toString(16).padStart(8, "0");
          }

          function getPrototypeDefinition(registry) {
            const intents = (registry?.questionIntents || []).filter(item =>
              Array.isArray(item.examples) && item.examples.length);
            const examples = intents.flatMap(item => item.examples.map(example => ({
              intentId: item.id, example: String(example)
            })));
            const signatureSource = JSON.stringify({
              version: PROTOTYPE_CACHE_VERSION,
              intents: intents.map(item => ({
                id: item.id,
                examples: item.examples,
                patterns: item.patterns || [],
                preferredMeanings: item.preferredMeanings || [],
                preferredRoles: item.preferredRoles || []
              }))
            });
            return { intents, examples, signature: "v" + PROTOTYPE_CACHE_VERSION + ":" + fingerprint(signatureSource) };
          }

          function openPrototypeCache() {
            if (typeof indexedDB === "undefined") return Promise.resolve(null);
            if (prototypeCacheDbPromise) return prototypeCacheDbPromise;
            prototypeCacheDbPromise = new Promise((resolve, reject) => {
              const request = indexedDB.open(PROTOTYPE_CACHE_DB, 1);
              request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(PROTOTYPE_CACHE_STORE)) {
                  db.createObjectStore(PROTOTYPE_CACHE_STORE, { keyPath: "signature" });
                }
              };
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error || new Error("Question intent cache unavailable."));
              request.onblocked = () => reject(new Error("Question intent cache is blocked."));
            }).catch(error => {
              prototypeCacheDbPromise = null;
              reportWarning("[Knowcraft assistant] Question intent cache unavailable:", error);
              return null;
            });
            return prototypeCacheDbPromise;
          }

          async function readPrototypeCache(signature, expectedCount) {
            const db = await openPrototypeCache();
            if (!db) return null;
            return new Promise(resolve => {
              try {
                const request = db.transaction(PROTOTYPE_CACHE_STORE, "readonly")
                  .objectStore(PROTOTYPE_CACHE_STORE).get(signature);
                request.onsuccess = () => {
                  const vectors = request.result?.vectors;
                  resolve(Array.isArray(vectors) && vectors.length === expectedCount
                    && vectors.every(item => Array.isArray(item.vector) && item.vector.length > 0)
                    ? vectors : null);
                };
                request.onerror = () => resolve(null);
              } catch (_) {
                resolve(null);
              }
            });
          }

          async function writePrototypeCache(signature, vectors) {
            const db = await openPrototypeCache();
            if (!db) return;
            await new Promise(resolve => {
              try {
                const transaction = db.transaction(PROTOTYPE_CACHE_STORE, "readwrite");
                transaction.objectStore(PROTOTYPE_CACHE_STORE).put({
                  signature, vectors, savedAt: Date.now()
                });
                transaction.oncomplete = () => resolve();
                transaction.onerror = () => resolve();
                transaction.onabort = () => resolve();
              } catch (_) {
                resolve();
              }
            });
          }

          function matchExactQuestionIntent(query, registry) {
            const paddedQuery = " " + query + " ";
            const matches = (registry?.questionIntents || []).flatMap(intent =>
              (intent.patterns || []).map(pattern => ({
                intent, pattern: normalizeQuestionText(pattern)
              })).filter(item => item.pattern && paddedQuery.includes(" " + item.pattern + " "))
            ).sort((left, right) => right.pattern.length - left.pattern.length);
            if (!matches.length) return null;
            const longest = matches[0].pattern.length;
            const winners = matches.filter(item => item.pattern.length === longest);
            const winnerIds = new Set(winners.map(item => item.intent.id));
            if (winnerIds.size !== 1) return null;
            return {
              intent: winners[0].intent,
              score: 1,
              margin: 1,
              method: "exact-question-pattern",
              matchedPattern: winners[0].pattern
            };
          }

          async function loadQuestionIntentPrototypes(registry) {
            const definition = getPrototypeDefinition(registry);
            if (questionIntentPrototypesPromise && questionIntentPrototypeSignature === definition.signature) {
              return questionIntentPrototypesPromise;
            }
            questionIntentPrototypeSignature = definition.signature;
            questionIntentPrototypesPromise = (async () => {
              if (!definition.examples.length) return [];
              const cached = await readPrototypeCache(definition.signature, definition.examples.length);
              if (cached) {
                return cached.map((item, index) => ({
                  intent: definition.intents.find(intent => intent.id === item.intentId),
                  example: definition.examples[index].example,
                  vector: item.vector
                })).filter(item => item.intent);
              }
              const vectors = await embedAssistantTexts(
                definition.examples.map(item => item.example), "passage: ", { priority: "background", taskType: "question-intent-prototypes" }
              );
              const stored = definition.examples.map((item, index) => ({
                intentId: item.intentId, vector: vectors[index]
              }));
              await writePrototypeCache(definition.signature, stored);
              return definition.examples.map((item, index) => ({
                intent: definition.intents.find(intent => intent.id === item.intentId),
                example: item.example,
                vector: vectors[index]
              })).filter(item => item.intent);
            })().catch(error => {
              questionIntentPrototypesPromise = null;
              questionIntentPrototypeSignature = null;
              throw error;
            });
            return questionIntentPrototypesPromise;
          }

          async function identifyQuestionIntent(question, registry, dialogueContext = "", timingContext = {}) {
            const query = normalizeQuestionText(question);
            if (!query) return { intent: null, score: 0, margin: 0, method: "empty-question" };

            // Deterministic registry patterns are the fast path. Embeddings are
            // reserved for questions that cannot be resolved unambiguously.
            const exactMatch = matchExactQuestionIntent(query, registry);
            if (exactMatch) {
              // Warm the semantic fallback without making this answer wait.
              // The worker marks prototype generation as background and yields
              // between batches to interactive embedding requests.
              void loadQuestionIntentPrototypes(registry).catch(error => {
                reportWarning("[Knowcraft assistant] Question intent prototype warm-up failed:", error);
                reportDegraded(error, "semantic-question-intent-warmup");
              });
              return exactMatch;
            }

            let semanticAssessment = null;
            try {
              const prototypeStartedAt = typeof timingContext.monotonicNow === "function"
                ? timingContext.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
              const prototypes = await loadQuestionIntentPrototypes(registry);
              if (typeof timingContext.recordStageTiming === "function") {
                timingContext.recordStageTiming("questionIntentPrototypes", prototypeStartedAt);
              }
              if (prototypes.length) {
                const contextualQuery = dialogueContext
                  ? String(question) + " Контекст предыдущего диалога: " + String(dialogueContext)
                  : String(question);
                const queryEmbeddingStartedAt = typeof timingContext.monotonicNow === "function"
                  ? timingContext.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
                const vectors = await embedAssistantTexts([contextualQuery], "query: ", {
                  priority: "interactive", taskType: "question-intent-query"
                });
                if (typeof timingContext.recordStageTiming === "function") {
                  timingContext.recordStageTiming("questionIntentQueryEmbedding", queryEmbeddingStartedAt);
                }
                const ranked = (registry.questionIntents || []).map(intent => {
                  const scores = prototypes.filter(item => item.intent.id === intent.id)
                    .map(item => dotProduct(vectors[0], item.vector)).sort((a, b) => b - a);
                  return {
                    intent,
                    score: scores.length ? scores[0] * 0.8 + (scores[1] || 0) * 0.2 : 0
                  };
                }).sort((a, b) => b.score - a.score);
                const best = ranked[0];
                const second = ranked[1];
                const margin = best && second ? best.score - second.score : best?.score || 0;
                if (best && best.score >= 0.56 && margin >= 0.025) {
                  return { intent: best.intent, score: best.score, margin, method: "e5-question-intent", secondScore: second?.score ?? null };
                }
                semanticAssessment = {
                  intent: null, score: best?.score || 0, margin,
                  method: "e5-question-intent-ambiguous",
                  candidateIntent: best?.intent?.id || null
                };
              }
            } catch (error) {
              reportWarning("[Knowcraft assistant] Semantic question intent unavailable:", error);
              reportDegraded(error, "semantic-question-intent");
            }

            return semanticAssessment || {
              intent: null, score: 0, margin: 0, method: "no-question-intent"
            };
          }

                    function scoreFactForIntent(fact, intent, registry) {
            if (!intent) return 0;
            const definition = registry?.relations?.[fact.predicate] || {};
            const focus = new Set(definition.questionFocus || []);
            const meanings = new Set(intent.preferredMeanings || []);
            const roles = new Set(intent.preferredRoles || []);
            let score = 0;
            if (focus.has(intent.id)) score += 5;
            if (meanings.has(definition.meaning)) score += 4;
            if (roles.has(definition.subjectRole)) score += 2;
            if (roles.has(definition.objectRole)) score += 3;
            return score;
          }
        
          async function selectFactsForQuestion(question, facts, registry, dialogueContext = "", timingContext = {}) {
            const startedAt = typeof timingContext.monotonicNow === "function"
              ? timingContext.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
            let classification;
            try {
              classification = await identifyQuestionIntent(question, registry, dialogueContext, timingContext);
            } finally {
              if (typeof timingContext.recordStageTiming === "function") {
                timingContext.recordStageTiming("semanticQuestionIntent", startedAt);
              }
            }
            const intent = classification.intent;
            if (!intent) {
              return { ...classification, facts: [], scores: [] };
            }
            const scored = facts.map(fact => ({
              fact,
              score: scoreFactForIntent(fact, intent, registry)
            }));
            const maximum = Math.max(0, ...scored.map(item => item.score));
            if (!maximum) return { ...classification, facts: [], scores: [] };
            const selected = scored.filter(item => item.score >= Math.max(3, maximum - 1));
            return {
              ...classification,
              facts: selected.map(item => item.fact),
              scores: selected.map(item => item.score)
            };
          }

    return Object.freeze({normalizeQuestionText,dotProduct,loadQuestionIntentPrototypes,identifyQuestionIntent,scoreFactForIntent,selectFactsForQuestion});
  }
  root.KnowledgeGraphQuestionIntent=Object.freeze({create:createKnowledgeGraphQuestionIntent});
})();
