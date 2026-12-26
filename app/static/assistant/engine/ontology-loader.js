(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const ONTOLOGY_URL = "/static/assistant/knowledge/game-concepts.json?v=3-ontology-v1";
  let ontologyPromise = null;

  const RELATION_SEMANTICS_URL = "/static/assistant/knowledge/relation-semantics.json?v=5";
  let relationSemanticsPromise = null;

  root.loadRelationSemantics = function loadRelationSemantics() {
    if (!relationSemanticsPromise) {
      relationSemanticsPromise = fetch(RELATION_SEMANTICS_URL, { credentials: "same-origin" })
        .then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить семантику отношений.");
          return response.json();
        })
        .then(data => {
          if (!data || typeof data.relationPatterns !== "object") {
            throw new Error("Семантика отношений не содержит relationPatterns.");
          }
          return data;
        })
        .catch(error => {
          relationSemanticsPromise = null;
          console.warn("[Knowcraft assistant] Relation semantics unavailable:", error);
          root.reportDiagnosticWarning?.(error, { stage: "relation-semantics-load" });
          return null;
        });
    }
    return relationSemanticsPromise;
  };

  root.loadGameOntology = function loadGameOntology() {
    if (!ontologyPromise) {
      ontologyPromise = fetch(ONTOLOGY_URL, { credentials: "same-origin" })
        .then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить словарь игровых понятий.");
          return response.json();
        })
        .then(data => {
          if (!data || !Array.isArray(data.concepts)) {
            throw new Error("Словарь игровых понятий имеет неверную структуру.");
          }
          const schema = root.knowledgeSchema;
          if (!schema || typeof schema.adaptLegacyOntology !== "function") {
            throw new Error("Адаптер онтологии v1 не загружен.");
          }
          const canonicalOntology = schema.adaptLegacyOntology(data);
          const validation = schema.validateOntology(canonicalOntology);
          if (!validation.valid) {
            throw new Error("Онтология v1 не прошла проверку: " + validation.errors.join("; "));
          }
          return { ...data, canonicalOntology };
        })
        .catch(error => {
          ontologyPromise = null;
          console.warn("[Knowcraft assistant] Game ontology unavailable:", error);
          root.reportDiagnosticWarning?.(error, { stage: "game-ontology-load" });
          return null;
        });
    }
    return ontologyPromise;
  };
})();
