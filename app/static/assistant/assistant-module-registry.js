(() => {
  "use strict";

  const modules = [
    { id: "compound-query", src: "/static/assistant/engine/compound-query.js?v=compound-query-6", layer: "language-foundation", dependsOn: [] },
    { id: "morphology-engine", src: "/static/assistant/engine/morphology-engine.js?v=lexicon-92", layer: "language-foundation", dependsOn: ["compound-query"] },
    { id: "russian-grammar", src: "/static/assistant/engine/russian-grammar.js?v=causal-valency-2", layer: "grammar", dependsOn: [] },
    { id: "syntax-generator", src: "/static/assistant/engine/syntax-generator.js?v=syntax-generator-49", layer: "grammar", dependsOn: ["russian-grammar"] },
    { id: "utterance-planner", src: "/static/assistant/engine/utterance-planner.js?v=dialogue-planning-1", layer: "dialogue-planning", dependsOn: ["syntax-generator"] },
    { id: "communicative-content-planner", src: "/static/assistant/engine/communicative-content-planner.js?v=dialogue-planning-1", layer: "dialogue-planning", dependsOn: ["utterance-planner"] },
    { id: "typo-correction", src: "/static/assistant/engine/typo-correction.js?v=typo-correction-41", layer: "input", dependsOn: [] },
    { id: "ontology-loader", src: "/static/assistant/engine/ontology-loader.js?v=ontology-loader-1", layer: "knowledge", dependsOn: [] },
    { id: "knowledge-schema", src: "/static/assistant/engine/knowledge-schema.js?v=knowledge-schema-6", layer: "knowledge", dependsOn: ["ontology-loader"] },
    { id: "semantic-message", src: "/static/assistant/engine/semantic-message.js?v=semantic-message-2", layer: "semantic", dependsOn: ["knowledge-schema"] },
    { id: "logic-language", src: "/static/assistant/engine/logic-language.js?v=logic-language-2", layer: "reasoning", dependsOn: [] },
    { id: "confidence", src: "/static/assistant/engine/confidence.js?v=assistant-engine-2", layer: "semantic", dependsOn: [] },
    { id: "keyword-search", src: "/static/assistant/engine/keyword-search.js?v=assistant-engine-4", layer: "knowledge", dependsOn: [] },
    { id: "semantic-search", src: "/static/assistant/engine/semantic-search.js?v=semantic-search-13", layer: "knowledge", dependsOn: ["keyword-search", "knowledge-schema"] },
    { id: "syntax-parser", src: "/static/assistant/engine/syntax-parser.js?v=active-sentence-parser-5", layer: "grammar", dependsOn: ["morphology-engine", "russian-grammar", "syntax-generator"] },
    { id: "semantic-core", src: "/static/assistant/engine/semantic-core.js?v=semantic-pipeline-35", layer: "semantic", dependsOn: ["syntax-parser", "semantic-message", "semantic-search", "confidence"] },
    { id: "intent-dispatcher", src: "/static/assistant/engine/intent-dispatcher.js?v=compound-actions-1", layer: "routing", dependsOn: ["semantic-core"] },
    { id: "fact-inference", src: "/static/assistant/engine/fact-inference.js?v=fact-inference-1", layer: "reasoning", dependsOn: ["semantic-core", "logic-language"] },
    { id: "logic-engine", src: "/static/assistant/engine/logic-engine.js?v=logic-engine-1", layer: "reasoning", dependsOn: ["fact-inference"] },
    { id: "fact-realizer", src: "/static/assistant/engine/fact-realizer.js?v=concept-comparison-removed-1", layer: "response", dependsOn: ["fact-inference", "russian-grammar"] },
    { id: "conversational-response-generator", src: "/static/assistant/engine/conversational-response-generator.js?v=semantic-integration-3", layer: "response", dependsOn: ["semantic-core", "fact-realizer"] },
    { id: "response-realizer", src: "/static/assistant/engine/response-realizer.js?v=response-realizer-1", layer: "response", dependsOn: ["syntax-generator", "russian-grammar"] },
    { id: "knowledge-service", src: "/static/assistant/engine/knowledge-service.js?v=source-lineage-graph-3", layer: "knowledge", dependsOn: ["ontology-loader", "knowledge-schema", "semantic-search", "fact-inference", "logic-engine"] },
    { id: "response-planner", src: "/static/assistant/engine/response-planner.js?v=epistemic-separation-2", layer: "response", dependsOn: ["knowledge-service", "fact-realizer", "response-realizer"] },
    { id: "dialogue-knowledge", src: "/static/assistant/engine/dialogue-knowledge.js?v=dialogue-knowledge-2", layer: "dialogue", dependsOn: ["knowledge-service"] },
    { id: "conversation-memory", src: "/static/assistant/engine/conversation-memory.js?v=conversation-memory-task-frame-1", layer: "dialogue", dependsOn: ["semantic-message", "dialogue-knowledge"] },
    { id: "command-executor", src: "/static/assistant/engine/command-executor.js?v=action-state-1", layer: "execution", dependsOn: ["intent-dispatcher"] },
    { id: "google-tts", src: "/static/assistant/engine/google-tts.js?v=local-baya-tts-2", layer: "speech", dependsOn: [] },
    { id: "assistant-action-bindings", src: "/static/assistant/assistant-action-bindings.js?v=action-bindings-1", layer: "integration", dependsOn: ["command-executor", "intent-dispatcher"] },
    { id: "assistant-knowledge-response-handler", src: "/static/assistant/assistant-knowledge-response-handler.js?v=knowledge-response-3", layer: "integration", dependsOn: ["knowledge-service", "response-planner", "conversation-memory"] },
    { id: "assistant-discourse-handler", src: "/static/assistant/assistant-discourse-handler.js?v=discourse-handler-3", layer: "integration", dependsOn: ["assistant-knowledge-response-handler"] },
    { id: "assistant-conversation-turn-runtime", src: "/static/assistant/assistant-conversation-turn-runtime.js?v=conversation-turn-runtime-4", layer: "runtime", dependsOn: ["typo-correction", "semantic-core", "intent-dispatcher", "assistant-knowledge-response-handler", "assistant-discourse-handler", "assistant-action-bindings"] },
    { id: "assistant-session-coordinator", src: "/static/assistant/assistant-session-coordinator.js?v=assistant-session-coordinator-5", layer: "runtime", dependsOn: ["assistant-conversation-turn-runtime", "assistant-knowledge-response-handler", "assistant-discourse-handler", "assistant-action-bindings"] },
    { id: "assistant-bootstrap", src: "/static/assistant/assistant.js?v=assistant-session-coordinator-2", layer: "bootstrap", dependsOn: ["assistant-session-coordinator"] }
  ];

  function validateManifest() {
    const ids = new Set();
    for (const module of modules) {
      if (!module.id || ids.has(module.id)) throw new Error("Duplicate or empty assistant module id: " + module.id);
      ids.add(module.id);
      if (!module.src || !Array.isArray(module.dependsOn)) {
        throw new Error("Invalid assistant module descriptor: " + module.id);
      }
    }
    for (const module of modules) {
      for (const dependency of module.dependsOn) {
        if (!ids.has(dependency)) {
          throw new Error("Unknown dependency " + dependency + " in assistant module " + module.id);
        }
      }
    }
  }

  function getLoadPlan() {
    validateManifest();
    const byId = new Map(modules.map(module => [module.id, module]));
    const state = new Map();
    const ordered = [];

    function visit(id, trail) {
      const status = state.get(id);
      if (status === "done") return;
      if (status === "visiting") {
        throw new Error("Circular assistant module dependency: " + [...trail, id].join(" -> "));
      }
      state.set(id, "visiting");
      const module = byId.get(id);
      for (const dependency of module.dependsOn) visit(dependency, [...trail, id]);
      state.set(id, "done");
      ordered.push(module);
    }

    for (const module of modules) visit(module.id, []);
    return ordered.map(module => module.src);
  }

  window.KnowcraftAssistantModuleRegistry = Object.freeze({
    getLoadPlan,
    getManifest: () => modules.map(module => ({
      id: module.id, layer: module.layer, dependsOn: module.dependsOn.slice(), src: module.src
    }))
  });
})();