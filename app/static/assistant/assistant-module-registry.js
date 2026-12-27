(() => {
  "use strict";

  // Единственный источник порядка загрузки модулей Комплекса.
  // Порядок регистрации скриптов не подменяет runtime-контракты между ними.
  const modules = [
    ["work-scheduler", "engine/work-scheduler.js?v=work-scheduler-1", "runtime"],
    ["compound-query", "engine/compound-query.js?v=compound-query-6", "language"],
    ["morphology-lexicon", "engine/morphology-lexicon.js?v=morphology-lexicon-10-preposition-lexical-coverage", "language"],
    ["morphology-nominal", "engine/morphology-nominal.js?v=morphology-nominal-1", "language"],
    ["morphology-verbs", "engine/morphology-verbs.js?v=morphology-verbs-1", "language"],
    ["morphology-form-generator", "engine/morphology-form-generator.js?v=morphology-form-generator-2", "language"],
    ["morphology-word-analysis", "engine/morphology-word-analysis.js?v=morphology-word-analysis-4-surface-scoped-preposition-government", "language"],
    ["morphology-text-analysis", "engine/morphology-text-analysis.js?v=morphology-text-analysis-2-cooperative", "language"],
    ["morphology-engine", "engine/morphology-engine.js?v=lexicon-103-grammar-backed-preposition-coverage", "language"],
    ["russian-grammar-core", "engine/grammar/russian-grammar-core.js?v=russian-grammar-core-4-agent-local-categories", "grammar"],
    ["russian-grammar-verb-derivatives", "engine/grammar/russian-verb-derivatives.js?v=russian-verb-derivatives-6", "grammar"],
    ["russian-verb-phrases", "engine/grammar/russian-verb-phrases.js?v=agent-vp-coordinate-name-2", "grammar"],
    ["russian-sentence-constructions", "engine/grammar/russian-sentence-constructions.js?v=imperative-conjvp-2", "grammar"],
    ["russian-grammar-names", "engine/grammar/russian-names.js?v=russian-names-1", "grammar"],
    ["russian-grammar-nominals", "engine/grammar/russian-nominals.js?v=russian-nominals-11-shared-relative-agreement", "grammar"],
    ["russian-grammar-adjectives", "engine/grammar/russian-adjectives.js?v=russian-adjectives-5", "grammar"],
    ["russian-grammar-adverbials", "engine/grammar/russian-adverbials.js?v=russian-adverbials-6-spatial-semantic-roles", "grammar"],
    ["russian-grammar-utterances", "engine/grammar/russian-utterances.js?v=russian-utterances-1", "grammar"],
    ["russian-grammar-numerals", "engine/grammar/russian-numerals.js?v=russian-numerals-4-coordinate-preposition", "grammar"],
    ["russian-grammar-clauses", "engine/grammar/russian-clauses.js?v=russian-clauses-1", "grammar"],
    ["russian-coordination", "engine/grammar/russian-coordination.js?v=russian-coordination-3-list-vp", "grammar"],
    ["russian-grammar-verbs", "engine/grammar/russian-verbs.js?v=alternative-valency-4-explicit-mining-objects", "grammar"],
    ["russian-interrogative-relative", "engine/grammar/russian-interrogative-relative.js?v=russian-interrogative-relative-7-morphology-owned-wh-forms", "grammar"],
    ["russian-grammar-structural", "engine/grammar/russian-structural.js?v=russian-structural-1", "grammar"],
    ["russian-np-realization", "engine/grammar/russian-np-realization.js?v=russian-np-realization-3-unified-relative-modifiers", "grammar"],
    ["russian-grammar", "engine/russian-grammar.js?v=russian-c28-verb-valency-export", "grammar"],
    ["gf-rgl-adapter", "engine/gf-rgl-adapter.js?v=160-agent-location-3", "grammar"],
    ["syntax-verb-realizer", "engine/syntax-verb-realizer.js?v=syntax-verb-realizer-agent-arguments-3-vp-output-trace", "grammar"],
    ["syntax-phrase-realizer", "engine/syntax-phrase-realizer.js?v=syntax-phrase-realizer-4", "grammar"],
    ["syntax-structure-realizer", "engine/syntax-structure-realizer.js?v=syntax-structure-realizer-3-coordinate-fix", "grammar"],
    ["syntax-generator", "engine/syntax-generator.js?v=syntax-structure-realizer-3-coordinate-fix", "grammar"],
    ["utterance-concept-realizer", "engine/utterance-concept-realizer.js?v=utterance-concept-realizer-3-plural-agreement-trace-v2-plural-agreement-trace", "dialogue"],
    ["utterance-relation-realizer", "engine/utterance-relation-realizer.js?v=utterance-relation-realizer-2-granular-diagnostics", "dialogue"],
    ["utterance-proposition-realizer", "engine/utterance-proposition-realizer.js?v=utterance-proposition-realizer-12-nominal-realization-trace-vp-output-trace", "dialogue"],
    ["utterance-communicative-realizer", "engine/utterance-communicative-realizer.js?v=utterance-communicative-realizer-6-mixed-discourse-completeness", "dialogue"],
    ["utterance-planner", "engine/utterance-planner.js?v=utterance-planner-4-contract-policy-forwarding", "dialogue"],
    ["communicative-proof-tree", "engine/communicative-proof-tree.js?v=communicative-proof-tree-3-preserve-entity-grammar", "dialogue"],
    ["communicative-knowledge-response", "engine/communicative-knowledge-response.js?v=communicative-knowledge-response-11-no-epistemic-admission", "dialogue"],
    ["social-communication-model", "engine/social-communication-model.js?v=social-communication-model-9-response-act-decoupled", "dialogue"],
    ["social-situation-model", "engine/social-situation-model.js?v=social-situation-model-3-sequence-progress", "dialogue"],
    ["communicative-content-planner", "engine/communicative-content-planner.js?v=communicative-content-planner-27-resource-noun-grammar-agreement", "dialogue"],
    ["typo-lexicon", "engine/typo-lexicon.js?v=typo-lexicon-4-single-length-policy", "input"],
    ["typo-candidate-ranking", "engine/typo-candidate-ranking.js?v=typo-candidate-ranking-5-centralized-phrase-scoring", "input"],
    ["typo-correction", "engine/typo-correction.js?v=typo-correction-5-beam-orchestration-only", "input"],
    ["ontology-loader", "engine/ontology-loader.js?v=ontology-loader-1", "knowledge"],
    ["knowledge-schema", "engine/knowledge-schema.js?v=knowledge-schema-16-explicit-unknown-provenance", "knowledge"],
    ["semantic-message", "engine/semantic-message.js?v=semantic-message-5-book-provenance-aliases", "semantic"],
    ["communicative-response-plan", "engine/communicative-response-plan.js?v=communicative-response-plan-10-user-claim-policy", "dialogue"],
    ["logic-language", "engine/logic-language.js?v=logic-language-2", "reasoning"],
    ["confidence", "engine/confidence.js?v=assistant-engine-2", "semantic"],
    ["keyword-search", "engine/keyword-search.js?v=assistant-engine-4", "knowledge"],
    ["semantic-search", "engine/semantic-search.js?v=semantic-search-24-stable-runtime-background-index", "knowledge"],
    ["syntax-phrase-builder", "engine/syntax-phrase-builder.js?v=numeric-lattice-name-marker-3-bounded-adjunct-expansion", "grammar"],
    ["syntax-question-parser", "engine/syntax-question-parser.js?v=syntax-question-parser-11-purpose-adjunct", "grammar"],
    ["syntax-relative-clause-parser", "engine/syntax-relative-clause-parser.js?v=syntax-relative-clause-parser-8-no-static-wh-pronouns", "grammar"],
    ["syntax-clause-composition", "engine/syntax-clause-composition.js?v=syntax-clause-composition-3-preserve-clause-alternatives", "grammar"],
    ["syntax-clause-parser", "engine/syntax-clause-parser.js?v=syntax-clause-parser-3-prepositional-wh-readings", "grammar"],
    ["syntax-sentence-parser", "engine/syntax-sentence-parser.js?v=agent-imperative-typed-3", "grammar"],
    ["syntax-parser", "engine/syntax-parser.js?v=numeric-lattice-2", "grammar"],
    ["semantic-intent-resolver", "engine/semantic-intent-resolver.js?v=8-transitive-game-object-resolution", "semantic"],
    ["semantic-causal-claims", "engine/semantic-causal-claims.js?v=semantic-causal-claims-2", "semantic"],
    ["semantic-parse-resolution", "engine/semantic-parse-resolution.js?v=semantic-parse-resolution-5-coordinated-predicate-signatures", "semantic"],
    ["semantic-lexical-construction", "engine/semantic-lexical-construction.js?v=semantic-lexical-construction-2", "semantic"],
    ["semantic-syntax-integration", "engine/semantic-syntax-integration.js?v=semantic-syntax-integration-4-per-predicate-valency", "semantic"],
    ["semantic-dialogue-intents", "engine/semantic-dialogue-intents.js?v=semantic-dialogue-intents-6-general-grammar-routing", "semantic"],
    ["semantic-discourse-analysis", "engine/semantic-discourse-analysis.js?v=semantic-discourse-analysis-5-reuse-shared-dialogue-context", "semantic"],
    ["semantic-dialogue-resolution", "engine/semantic-dialogue-resolution.js?v=semantic-dialogue-resolution-7-chain-aware-followups", "semantic"],
    ["semantic-message-builder", "engine/semantic-message-builder.js?v=semantic-message-builder-6-action-sequence-outcomes", "semantic"],
    ["conversation-memory", "engine/conversation-memory.js?v=conversation-memory-13-exclude-current-turn-background-index", "dialogue"],
    ["speech-style-learning", "engine/speech-style-learning.js?v=speech-style-learning-2-console-batch", "dialogue"],
    ["agent-awareness", "engine/agent-awareness.js?v=agent-awareness-shared-game-learning-5-stable-runtime-index", "knowledge"],
    ["semantic-core", "engine/semantic-core.js?v=semantic-pipeline-62-semantic-dialogue-chain-context", "semantic"],
    ["thought-method-registry", "engine/thought-method-registry.js?v=thought-method-registry-6-hypothesis-verification", "reasoning"],
    ["thought-evaluation", "engine/thought-evaluation.js?v=thought-evaluation-1", "reasoning"],
    ["knowledge-consolidation", "engine/knowledge-consolidation.js?v=knowledge-consolidation-1", "knowledge"],
    ["thought-process", "engine/thought-process.js?v=thought-process-9-cooperative", "reasoning"],
    ["book-learning", "engine/book-learning.js?v=book-learning-11-low-load", "knowledge"],
    ["intent-dispatcher", "engine/intent-dispatcher.js?v=compound-actions-3-extensible-action-validation", "routing"],
    ["fact-inference", "engine/fact-inference.js?v=fact-inference-1", "reasoning"],
    ["logic-engine", "engine/logic-engine.js?v=logic-engine-1", "reasoning"],
    ["knowledge-graph-retrieval", "engine/knowledge-graph-retrieval.js?v=knowledge-graph-retrieval-7-query-network-parse-timings", "knowledge"],
    ["knowledge-graph-question-intent", "engine/knowledge-graph-question-intent.js?v=knowledge-graph-question-intent-6-token-boundary-matching", "knowledge"],
    ["knowledge-graph-evidence", "engine/knowledge-graph-evidence.js?v=knowledge-graph-evidence-1", "knowledge"],
    ["knowledge-graph-argumentation", "engine/knowledge-graph-argumentation.js?v=knowledge-graph-argumentation-1", "knowledge"],
    ["knowledge-graph-answer-builder", "engine/knowledge-graph-answer-builder.js?v=knowledge-graph-answer-builder-13-answer-builder-timings", "knowledge"],
    ["knowledge-graph-reasoning", "engine/knowledge-graph-reasoning.js?v=knowledge-graph-answer-builder-2", "knowledge"],
    ["knowledge-verification", "engine/knowledge-verification.js?v=knowledge-verification-3-ignore-nongraph-facts", "knowledge"],
    ["knowledge-answer-validation", "engine/knowledge-answer-validation.js?v=knowledge-answer-validation-1", "knowledge"],
    ["knowledge-answer-search", "engine/knowledge-answer-search.js?v=knowledge-answer-search-14-complete-search-accounting", "knowledge"],
    ["knowledge-answer-realization", "engine/knowledge-answer-realization.js?v=knowledge-answer-realization-21-proof-deferred-typed-realization", "knowledge"],
    ["knowledge-answer-pipeline", "engine/knowledge-answer-pipeline.js?v=knowledge-answer-pipeline-4-no-legacy-atom-realizer", "knowledge"],
    ["knowledge-research", "engine/knowledge-research.js?v=knowledge-research-1", "knowledge"],
    ["knowledge-logic", "engine/knowledge-logic.js?v=knowledge-logic-1", "knowledge"],
    ["fact-assertion-planner", "engine/fact-assertion-planner.js?v=fact-assertion-planner-1", "response"],
    ["fact-knowledge-answer", "engine/fact-knowledge-answer.js?v=fact-knowledge-answer-8-status-independent-entry-answers", "response"],
    ["fact-realizer", "engine/fact-realizer.js?v=fact-realizer-4-source-attributed-entry-realization", "response"],
    ["knowledge-gap-analysis", "engine/knowledge-gap-analysis.js?v=knowledge-gap-analysis-2-bounded", "response"],
    ["conversational-response-generator", "engine/conversational-response-generator.js?v=knowledge-gap-analysis-1", "response"],
    ["response-realizer", "engine/response-realizer.js?v=response-realizer-2-atomic-proof-integrity", "knowledge"],
    ["knowledge-graph-curation", "engine/knowledge-graph-curation.js?v=knowledge-graph-curation-1", "knowledge"],
    ["knowledge-service", "engine/knowledge-service.js?v=source-lineage-graph-12-live-runtime-cache", "knowledge"],
    ["response-epistemic-analysis", "engine/response-epistemic-analysis.js?v=response-epistemic-analysis-2-canonical-rule-source", "response"],
    ["response-argumentation-analysis", "engine/response-argumentation-analysis.js?v=response-argumentation-analysis-1", "response"],
    ["response-planner", "engine/response-planner.js?v=response-planner-18-no-evidence-admission", "response"],
    ["dialogue-knowledge", "engine/dialogue-knowledge.js?v=dialogue-knowledge-6-append-only-semantic-revisions", "dialogue"],
    ["command-executor", "engine/command-executor.js?v=command-executor-response-contract-8-copy-np-realization-trace-copy-vp-output-trace", "execution"],
    ["tts-client", "engine/tts-client.js?v=server-tts-empty-guard-5", "speech"],
    ["assistant-action-bindings", "assistant-action-bindings.js?v=action-bindings-7-copy-realization-details", "integration"],
    ["assistant-knowledge-response-handler", "assistant-knowledge-response-handler.js?v=knowledge-response-handler-31-search-residual-timing", "integration"],
    ["assistant-discourse-handler", "assistant-discourse-handler.js?v=discourse-handler-8-communicative-trace", "integration"],
    ["assistant-conversation-turn-runtime", "assistant-conversation-turn-runtime.js?v=dialogue-routing-14-copy-diagnostic-trace", "runtime"],
    ["assistant-session-coordinator", "assistant-session-coordinator.js?v=assistant-session-coordinator-26-copy-np-realization-trace-copy-communicative-planner-details", "runtime"],
    ["assistant-bootstrap", "assistant.js?v=assistant-session-coordinator-2", "bootstrap"]
  ].map(([id, path, layer], order) => ({
    id,
    src: "/static/assistant/" + path,
    layer,
    order
  }));

  const requiredApis = [
    "workScheduler", "semanticMessage", "knowledgeService", "agentAwareness", "semanticCore", "intentDispatcher",
    "responsePlanner", "factRealizer", "responseRealizer", "conversationalResponseGenerator", "communicativeResponsePlan",
    "utterancePlanner", "socialCommunicationModel", "socialSituationModel", "communicativeContentPlanner", "syntaxGenerator", "russianGrammar", "speechStyleLearning", "createDiagnosticReporter",
    "createTurnController", "createVerificationDialogue", "createIntentBindings",
    "createActionBindings", "createDiscourseHandler", "createKnowledgeResponseHandler",
    "createConversationTurnRuntime", "createAssistantSessionCoordinator",
    "morphologyEngine", "syntaxParser", "gfRglAdapter", "conversationMemory", "dialogueKnowledge", "speechStyleLearning", "commandExecutor", "bookLearning", "thoughtProcess", "knowledgeGraphCuration"
  ];

  // Эти скрипты входят в систему, но имеют собственный жизненный цикл загрузки.
  const deferredModules = [
    {
      id: "embedding-worker",
      src: "/static/assistant/engine/embedding-worker.js",
      owner: "semantic-search.js",
      loading: "по требованию при запуске семантического поиска"
    },
  ];

  const dataAssets = [
    "frequency-dictionary-ru.txt",
    "game-concepts.json",
    "gf-rgl-coverage.json",
    "gf-rgl-inventory.json",
    "knowledge-base.json",
    "logical-rules.json",
    "relation-semantics.json",
    "russian-noun-valency.json",
    "russian-verb-valency.json",
    "social-communication-rules-ru.json",
    "typo-correction-cases-ru.json",
    "typo-dictionary-ru.json"
  ].map(name => "/static/assistant/knowledge/" + name);

  function validateManifest() {
    const ids = new Set();
    const orders = new Set();
    const sources = new Set();
    for (const module of modules) {
      if (!module.id || ids.has(module.id)) throw new Error("Duplicate or empty assistant module id: " + module.id);
      if (!Number.isInteger(module.order) || orders.has(module.order)) {
        throw new Error("Invalid or duplicate assistant module order: " + module.id);
      }
      if (!module.src || sources.has(module.src)) throw new Error("Invalid or duplicate assistant module source: " + module.id);
      ids.add(module.id);
      orders.add(module.order);
      sources.add(module.src);
    }
    if (orders.size !== modules.length) throw new Error("Assistant module order is incomplete.");
    const positions = new Map(modules.map((module, index) => [module.id, index]));
    const dependencies = [
      ["russian-grammar", "gf-rgl-adapter"],
      ["morphology-engine", "semantic-core"],
      ["gf-rgl-adapter", "semantic-core"],
      ["syntax-parser", "semantic-core"],
      ["semantic-message", "semantic-core"],
      ["semantic-lexical-construction", "semantic-core"],
      ["semantic-syntax-integration", "semantic-core"],
      ["semantic-dialogue-resolution", "semantic-core"],
      ["semantic-discourse-analysis", "semantic-core"],
      ["semantic-dialogue-intents", "semantic-core"],
      ["semantic-message-builder", "semantic-core"],
      ["conversation-memory", "agent-awareness"],
      ["agent-awareness", "knowledge-service"],
      ["semantic-core", "thought-method-registry"],
      ["thought-method-registry", "thought-evaluation"],
      ["thought-evaluation", "knowledge-consolidation"],
      ["knowledge-consolidation", "thought-process"],
      ["thought-process", "book-learning"],
      ["knowledge-graph-curation", "knowledge-service"],
      ["conversation-memory", "speech-style-learning"],
      ["speech-style-learning", "semantic-core"],
      ["social-communication-model", "social-situation-model"],
      ["social-situation-model", "communicative-content-planner"],
      ["communicative-response-plan", "response-planner"],
      ["communicative-response-plan", "assistant-discourse-handler"],
      ["communicative-response-plan", "assistant-knowledge-response-handler"],
      ["communicative-response-plan", "assistant-conversation-turn-runtime"]
    ];
    for (const [dependency, consumer] of dependencies) {
      if (!positions.has(dependency) || !positions.has(consumer) || positions.get(dependency) >= positions.get(consumer)) {
        throw new Error("Assistant module dependency order is invalid: " + dependency + " must load before " + consumer + ".");
      }
    }
  }

  function getLoadPlan() {
    validateManifest();
    return modules.slice().sort((a, b) => a.order - b.order).map(module => module.src);
  }

  function validateRuntime(assistant) {
    const missing = requiredApis.filter(name => !assistant?.[name]);
    if (typeof assistant?.syntaxParser?.parse !== "function") missing.push("syntaxParser.parse");
    for (const method of ["submitSemanticRecord", "submitBehaviorRule", "loadBehaviorRules"]) {
      if (typeof assistant?.dialogueKnowledge?.[method] !== "function") {
        missing.push("dialogueKnowledge." + method);
      }
    }
    for (const method of ["beginGoalPlan", "updateGoalPlanStep", "finishGoalPlan", "getGoalPlan", "reconcileGoalPlan"]) {
      if (typeof assistant?.conversationMemory?.[method] !== "function") {
        missing.push("conversationMemory." + method);
      }
    }
    for (const method of ["startActivity", "recordActivityEvent", "listActivities"]) {
      if (typeof assistant?.agentAwareness?.[method] !== "function") {
        missing.push("agentAwareness." + method);
      }
    }

    // Validate consumer-facing methods, not only the presence of module objects.
    const methodContracts = [
      ["communicativeContentPlanner", ["planKnowledgeGapClarification", "planKnowledgeResponseContract"]],
      ["utterancePlanner", ["realizeResponseContract", "realizeCommunicativePlan", "realizePropositionTree"]],
      ["communicativeResponsePlan", ["create", "createV2", "toV2", "validate", "validateV2", "recordDecision", "recordRealization", "recordOutcome", "recordDelivery"]],
      ["responseRealizer", ["realizeLogicalProof"]],
      ["CommunicativeProofTree", ["selectedProofChildren", "collectProofClaims", "buildTypedProofTree"]],
      ["KnowledgeAnswerRealization", ["create"]]
    ];
    for (const [moduleName, methods] of methodContracts) {
      for (const method of methods) {
        if (typeof assistant?.[moduleName]?.[method] !== "function") {
          missing.push(moduleName + "." + method);
        }
      }
    }
    if (typeof assistant?.createKnowledgeAnswerPipeline !== "function") {
      missing.push("createKnowledgeAnswerPipeline");
    }
    return [...new Set(missing)];
  }

  window.KnowcraftAssistantModuleRegistry = Object.freeze({
    getLoadPlan,
    validateRuntime,
    getManifest: () => modules.map(module => ({ ...module })),
    getDeferredModules: () => deferredModules.map(module => ({ ...module })),
    getDataAssets: () => dataAssets.slice()
  });
})();