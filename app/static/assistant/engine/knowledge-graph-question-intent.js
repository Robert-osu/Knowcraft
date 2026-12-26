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
        
          function dotProduct(left, right) {
            let score = 0;
            for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
              score += left[index] * right[index];
            }
            return score;
          }
        
          async function loadQuestionIntentPrototypes(registry) {
            if (questionIntentPrototypesPromise) return questionIntentPrototypesPromise;
            questionIntentPrototypesPromise = (async () => {
              if (typeof embedAssistantTexts !== "function") {
                throw new Error("Локальная модель эмбеддингов недоступна.");
              }
              const intents = (registry?.questionIntents || []).filter(item => Array.isArray(item.examples) && item.examples.length);
              const examples = intents.flatMap(item => item.examples.map(example => ({ intent: item, example })));
              if (!examples.length) return [];
              const vectors = await embedAssistantTexts(examples.map(item => item.example), "passage: ");
              return examples.map((item, index) => ({ ...item, vector: vectors[index] }));
            })().catch(error => {
              questionIntentPrototypesPromise = null;
              throw error;
            });
            return questionIntentPrototypesPromise;
          }
        
          async function identifyQuestionIntent(question, registry, dialogueContext = "", timingContext = {}) {
            const query = normalizeQuestionText(question);
            if (!query) return { intent: null, score: 0, margin: 0, method: "empty-question" };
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
                const vectors = await embedAssistantTexts([contextualQuery], "query: ");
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
                var semanticAssessment = {
                  intent: null, score: best?.score || 0, margin,
                  method: "e5-question-intent-ambiguous",
                  candidateIntent: best?.intent?.id || null
                };
              }
            } catch (error) {
              reportWarning("[Knowcraft assistant] Semantic question intent unavailable:", error);
              reportDegraded(error, "semantic-question-intent");
            }
        
            // Exact phrase matching is a degraded fallback, not the primary classifier.
            const intents = (registry?.questionIntents || [])
              .map(intent => ({
                intent,
                match: (intent.patterns || [])
                  .map(pattern => normalizeQuestionText(pattern))
                  .filter(pattern => pattern && query.includes(pattern))
                  .sort((a, b) => b.length - a.length)[0] || ""
              }))
              .filter(item => item.match)
              .sort((a, b) => b.match.length - a.match.length);
            return intents.length
              ? { intent: intents[0].intent, score: 1, margin: 1, method: "exact-phrase-fallback" }
              : semanticAssessment || { intent: null, score: 0, margin: 0, method: "no-question-intent" };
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
