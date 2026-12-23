(() => {
  "use strict";

  // Единственный источник порядка загрузки модулей Комплекса.
  // Порядок регистрации скриптов не подменяет runtime-контракты между ними.
  const modules = [
    ["compound-query", "engine/compound-query.js?v=compound-query-6", "language"],
    ["morphology-lexicon", "engine/morphology-lexicon.js?v=morphology-lexicon-1", "language"],
    ["morphology-nominal", "engine/morphology-nominal.js?v=morphology-nominal-1", "language"],
    ["morphology-verbs", "engine/morphology-verbs.js?v=morphology-verbs-1", "language"],
    ["morphology-form-generator", "engine/morphology-form-generator.js?v=morphology-form-generator-1", "language"],
    ["morphology-word-analysis", "engine/morphology-word-analysis.js?v=morphology-word-analysis-2", "language"],
    ["morphology-text-analysis", "engine/morphology-text-analysis.js?v=morphology-text-analysis-1", "language"],
    ["morphology-engine", "engine/morphology-engine.js?v=lexicon-99", "language"],
    ["russian-grammar-core", "engine/grammar/russian-grammar-core.js?v=russian-grammar-core-1", "grammar"],
    ["russian-grammar-verb-derivatives", "engine/grammar/russian-verb-derivatives.js?v=russian-verb-derivatives-6", "grammar"],
    ["russian-verb-phrases", "engine/grammar/russian-verb-phrases.js?v=russian-verb-phrases-2", "grammar"],
    ["russian-sentence-constructions", "engine/grammar/russian-sentence-constructions.js?v=russian-sentence-constructions-5", "grammar"],
    ["russian-grammar-names", "engine/grammar/russian-names.js?v=russian-names-1", "grammar"],
    ["russian-grammar-nominals", "engine/grammar/russian-nominals.js?v=russian-nominals-7", "grammar"],
    ["russian-grammar-adjectives", "engine/grammar/russian-adjectives.js?v=russian-adjectives-4", "grammar"],
    ["russian-grammar-adverbials", "engine/grammar/russian-adverbials.js?v=russian-adverbials-3", "grammar"],
    ["russian-grammar-utterances", "engine/grammar/russian-utterances.js?v=russian-utterances-1", "grammar"],
    ["russian-grammar-numerals", "engine/grammar/russian-numerals.js?v=russian-numerals-3", "grammar"],
    ["russian-grammar-clauses", "engine/grammar/russian-clauses.js?v=russian-clauses-1", "grammar"],
    ["russian-coordination", "engine/grammar/russian-coordination.js?v=russian-coordination-1", "grammar"],
    ["russian-grammar-verbs", "engine/grammar/russian-verbs.js?v=russian-verbs-3", "grammar"],
    ["russian-interrogative-relative", "engine/grammar/russian-interrogative-relative.js?v=russian-interrogative-relative-1", "grammar"],
    ["russian-grammar-structural", "engine/grammar/russian-structural.js?v=russian-structural-1", "grammar"],
    ["russian-np-realization", "engine/grammar/russian-np-realization.js?v=russian-np-realization-1", "grammar"],
    ["russian-grammar", "engine/russian-grammar.js?v=russian-c18-8-instrumental-means-1", "grammar"],
    ["gf-rgl-adapter", "engine/gf-rgl-adapter.js?v=155", "grammar"],
    ["syntax-verb-realizer", "engine/syntax-verb-realizer.js?v=syntax-verb-realizer-1", "grammar"],
    ["syntax-phrase-realizer", "engine/syntax-phrase-realizer.js?v=syntax-phrase-realizer-4", "grammar"],
    ["syntax-structure-realizer", "engine/syntax-structure-realizer.js?v=syntax-structure-realizer-1", "grammar"],
    ["syntax-generator", "engine/syntax-generator.js?v=syntax-structure-realizer-2", "grammar"],
    ["utterance-concept-realizer", "engine/utterance-concept-realizer.js?v=utterance-concept-realizer-1", "dialogue"],
    ["utterance-relation-realizer", "engine/utterance-relation-realizer.js?v=utterance-relation-realizer-1", "dialogue"],
    ["utterance-proposition-realizer", "engine/utterance-proposition-realizer.js?v=utterance-proposition-realizer-1", "dialogue"],
    ["utterance-communicative-realizer", "engine/utterance-communicative-realizer.js?v=utterance-communicative-realizer-1", "dialogue"],
    ["utterance-planner", "engine/utterance-planner.js?v=utterance-communicative-realizer-1", "dialogue"],
    ["communicative-proof-tree", "engine/communicative-proof-tree.js?v=communicative-proof-tree-1", "dialogue"],
    ["communicative-knowledge-response", "engine/communicative-knowledge-response.js?v=communicative-knowledge-response-1", "dialogue"],
    ["communicative-content-planner", "engine/communicative-content-planner.js?v=communicative-knowledge-response-1", "dialogue"],
    ["typo-lexicon", "engine/typo-lexicon.js?v=typo-lexicon-1", "input"],
    ["typo-candidate-ranking", "engine/typo-candidate-ranking.js?v=typo-candidate-ranking-3", "input"],
    ["typo-correction", "engine/typo-correction.js?v=typo-candidate-ranking-3", "input"],
    ["ontology-loader", "engine/ontology-loader.js?v=ontology-loader-1", "knowledge"],
    ["knowledge-schema", "engine/knowledge-schema.js?v=knowledge-schema-6", "knowledge"],
    ["semantic-message", "engine/semantic-message.js?v=semantic-message-2", "semantic"],
    ["logic-language", "engine/logic-language.js?v=logic-language-2", "reasoning"],
    ["confidence", "engine/confidence.js?v=assistant-engine-2", "semantic"],
    ["keyword-search", "engine/keyword-search.js?v=assistant-engine-4", "knowledge"],
    ["semantic-search", "engine/semantic-search.js?v=semantic-search-13", "knowledge"],
    ["syntax-phrase-builder", "engine/syntax-phrase-builder.js?v=syntax-phrase-builder-13-participle-coordination", "grammar"],
    ["syntax-question-parser", "engine/syntax-question-parser.js?v=syntax-question-parser-3", "grammar"],
    ["syntax-relative-clause-parser", "engine/syntax-relative-clause-parser.js?v=syntax-relative-clause-parser-1", "grammar"],
    ["syntax-clause-composition", "engine/syntax-clause-composition.js?v=syntax-clause-composition-3-nested-depth-nested-depth", "grammar"],
    ["syntax-clause-parser", "engine/syntax-clause-parser.js?v=syntax-clause-composition-3-nested-depth", "grammar"],
    ["syntax-sentence-parser", "engine/syntax-sentence-parser.js?v=syntax-sentence-parser-7", "grammar"],
    ["syntax-parser", "engine/syntax-parser.js?v=active-sentence-parser-13", "grammar"],
    ["semantic-intent-resolver", "engine/semantic-intent-resolver.js?v=semantic-intent-resolver-1", "semantic"],
    ["semantic-causal-claims", "engine/semantic-causal-claims.js?v=semantic-causal-claims-1", "semantic"],
    ["semantic-parse-resolution", "engine/semantic-parse-resolution.js?v=semantic-parse-resolution-1", "semantic"],
    ["semantic-lexical-construction", "engine/semantic-lexical-construction.js?v=semantic-lexical-construction-2", "semantic"],
    ["semantic-syntax-integration", "engine/semantic-syntax-integration.js?v=semantic-syntax-integration-2", "semantic"],
    ["semantic-discourse-analysis", "engine/semantic-discourse-analysis.js?v=semantic-discourse-analysis-1", "semantic"],
    ["semantic-dialogue-resolution", "engine/semantic-dialogue-resolution.js?v=semantic-dialogue-resolution-1", "semantic"],
    ["semantic-message-builder", "engine/semantic-message-builder.js?v=semantic-message-builder-1", "semantic"],
    ["conversation-memory", "engine/conversation-memory.js?v=conversation-memory-task-frame-1", "dialogue"],
    ["semantic-core", "engine/semantic-core.js?v=semantic-pipeline-47", "semantic"],
    ["intent-dispatcher", "engine/intent-dispatcher.js?v=compound-actions-1", "routing"],
    ["fact-inference", "engine/fact-inference.js?v=fact-inference-1", "reasoning"],
    ["logic-engine", "engine/logic-engine.js?v=logic-engine-1", "reasoning"],
    ["knowledge-graph-retrieval", "engine/knowledge-graph-retrieval.js?v=knowledge-graph-retrieval-1", "knowledge"],
    ["knowledge-graph-question-intent", "engine/knowledge-graph-question-intent.js?v=knowledge-graph-question-intent-2", "knowledge"],
    ["knowledge-graph-evidence", "engine/knowledge-graph-evidence.js?v=knowledge-graph-evidence-1", "knowledge"],
    ["knowledge-graph-argumentation", "engine/knowledge-graph-argumentation.js?v=knowledge-graph-argumentation-1", "knowledge"],
    ["knowledge-graph-answer-builder", "engine/knowledge-graph-answer-builder.js?v=knowledge-graph-answer-builder-1", "knowledge"],
    ["knowledge-graph-reasoning", "engine/knowledge-graph-reasoning.js?v=knowledge-graph-answer-builder-2", "knowledge"],
    ["knowledge-verification", "engine/knowledge-verification.js?v=knowledge-verification-1", "knowledge"],
    ["knowledge-answer-validation", "engine/knowledge-answer-validation.js?v=knowledge-answer-validation-1", "knowledge"],
    ["knowledge-answer-search", "engine/knowledge-answer-search.js?v=knowledge-answer-search-1", "knowledge"],
    ["knowledge-answer-realization", "engine/knowledge-answer-realization.js?v=knowledge-answer-realization-1", "knowledge"],
    ["knowledge-answer-pipeline", "engine/knowledge-answer-pipeline.js?v=knowledge-answer-realization-1", "knowledge"],
    ["knowledge-research", "engine/knowledge-research.js?v=knowledge-research-1", "knowledge"],
    ["knowledge-logic", "engine/knowledge-logic.js?v=knowledge-logic-1", "knowledge"],
    ["fact-assertion-planner", "engine/fact-assertion-planner.js?v=fact-assertion-planner-1", "response"],
    ["fact-knowledge-answer", "engine/fact-knowledge-answer.js?v=fact-knowledge-answer-1", "response"],
    ["fact-realizer", "engine/fact-realizer.js?v=fact-knowledge-answer-1", "response"],
    ["knowledge-gap-analysis", "engine/knowledge-gap-analysis.js?v=knowledge-gap-analysis-1", "response"],
    ["conversational-response-generator", "engine/conversational-response-generator.js?v=knowledge-gap-analysis-1", "response"],
    ["response-realizer", "engine/response-realizer.js?v=response-realizer-1", "response"],
    ["knowledge-service", "engine/knowledge-service.js?v=source-lineage-graph-3", "knowledge"],
    ["response-epistemic-analysis", "engine/response-epistemic-analysis.js?v=response-epistemic-analysis-1", "response"],
    ["response-argumentation-analysis", "engine/response-argumentation-analysis.js?v=response-argumentation-analysis-1", "response"],
    ["response-planner", "engine/response-planner.js?v=response-analysis-2", "response"],
    ["dialogue-knowledge", "engine/dialogue-knowledge.js?v=dialogue-knowledge-2", "dialogue"],
    ["command-executor", "engine/command-executor.js?v=action-state-2", "execution"],
    ["google-tts", "engine/google-tts.js?v=local-baya-tts-2", "speech"],
    ["assistant-action-bindings", "assistant-action-bindings.js?v=action-bindings-2", "integration"],
    ["assistant-knowledge-response-handler", "assistant-knowledge-response-handler.js?v=knowledge-response-3", "integration"],
    ["assistant-discourse-handler", "assistant-discourse-handler.js?v=discourse-handler-2", "integration"],
    ["assistant-conversation-turn-runtime", "assistant-conversation-turn-runtime.js?v=conversation-turn-runtime-4", "runtime"],
    ["assistant-session-coordinator", "assistant-session-coordinator.js?v=assistant-session-coordinator-5", "runtime"],
    ["assistant-bootstrap", "assistant.js?v=assistant-session-coordinator-2", "bootstrap"]
  ].map(([id, path, layer], order) => ({
    id,
    src: "/static/assistant/" + path,
    layer,
    order
  }));

  const requiredApis = [
    "semanticMessage", "knowledgeService", "semanticCore", "intentDispatcher",
    "responsePlanner", "factRealizer", "responseRealizer", "conversationalResponseGenerator",
    "utterancePlanner", "syntaxGenerator", "russianGrammar", "createDiagnosticReporter",
    "createTurnController", "createVerificationDialogue", "createIntentBindings",
    "createActionBindings", "createDiscourseHandler", "createKnowledgeResponseHandler",
    "createConversationTurnRuntime", "createAssistantSessionCoordinator",
    "morphologyEngine", "syntaxParser", "gfRglAdapter", "conversationMemory", "commandExecutor"
  ];

  // Эти скрипты входят в систему, но имеют собственный жизненный цикл загрузки.
  const deferredModules = [
    {
      id: "embedding-worker",
      src: "/static/assistant/engine/embedding-worker.js",
      owner: "semantic-search.js",
      loading: "по требованию при запуске семантического поиска"
    },
    {
      id: "intent-classifier",
      src: "/static/assistant/engine/intent-classifier.js",
      owner: null,
      loading: "исключён: определение намерения выполняет semantic-core"
    },
    {
      id: "command-router",
      src: "/static/assistant/engine/command-router.js",
      owner: null,
      loading: "исключён: маршрутизация выполняется intent-dispatcher"
    },
    {
      id: "dialog-manager",
      src: "/static/assistant/engine/dialog-manager.js",
      owner: null,
      loading: "не включён в основной порядок; публичный контракт и потребители требуют сверки"
    },
    {
      id: "response-style",
      src: "/static/assistant/engine/response-style.js",
      owner: null,
      loading: "не включён в основной порядок; публичный контракт и потребители требуют сверки"
    },
    {
      id: "response-variation",
      src: "/static/assistant/engine/response-variation.js",
      owner: null,
      loading: "не включён в основной порядок; публичный контракт и потребители требуют сверки"
    },
    {
      id: "baya-tts",
      src: "/static/assistant/engine/baya-tts.js",
      owner: null,
      loading: "не входит в основной порядок загрузки; статус интеграции требует отдельной сверки"
    },
    {
      id: "browser-tts",
      src: "/static/assistant/engine/browser-tts.js",
      owner: null,
      loading: "не входит в основной порядок загрузки; статус интеграции требует отдельной сверки"
    }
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
      ["semantic-message-builder", "semantic-core"],
      ["conversation-memory", "semantic-core"]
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
    return missing;
  }

  window.KnowcraftAssistantModuleRegistry = Object.freeze({
    getLoadPlan,
    validateRuntime,
    getManifest: () => modules.map(module => ({ ...module })),
    getDeferredModules: () => deferredModules.map(module => ({ ...module })),
    getDataAssets: () => dataAssets.slice()
  });
})();