(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const METHODS = ["interpretation", "decomposition", "association", "critical-thinking",
    "counterfactual-thinking", "imagination", "synthesis", "reflection",
    "causal-chain-analysis", "analogy-search", "knowledge-gap-analysis", "relation-scope-review"];
  function process(input = {}) {
    const claims = Array.isArray(input.claims) ? input.claims.slice(0, 64) : [];
    if (!root.ThoughtMethodRegistry || !root.ThoughtEvaluation || !root.KnowledgeConsolidation) {
      throw new Error("Thought Process dependencies are incomplete.");
    }
    const methods = root.ThoughtMethodRegistry.createMethods();
    const context = { claims, provenance: input.provenance || {}, previousThoughts: Array.isArray(input.previousThoughts) ? input.previousThoughts : [] };
    const candidates = [];
    for (const name of METHODS) {
      const method = methods[name];
      if (typeof method !== "function") continue;
      const result = method(context);
      if (Array.isArray(result)) candidates.push(...result.filter(Boolean));
    }
    const evaluated = candidates.map(record => root.ThoughtEvaluation.evaluate(record, claims));
    const records = root.KnowledgeConsolidation.consolidate(evaluated, 40);
    return {
      schema: "knowcraft.thought-process.v1",
      provenance: { ...context.provenance },
      methods_applied: METHODS.slice(),
      candidates_count: candidates.length,
      retained_count: records.length,
      records
    };
  }
  root.thoughtProcess = Object.freeze({
    schema: "knowcraft.thought-process",
    version: 1,
    methods: METHODS.slice(),
    process,
    async reviewKnowledgeGraph(limit = 1000) {
      if (typeof root.knowledgeService?.previewGraphCuration !== "function") {
        throw new Error("Knowledge Graph Curation is not available.");
      }
      return root.knowledgeService.previewGraphCuration(limit);
    },
    async applySafeGraphCleanup(maxNodes = 500) {
      if (typeof root.knowledgeService?.applySafeGraphCuration !== "function") {
        throw new Error("Knowledge Graph Curation is not available.");
      }
      return root.knowledgeService.applySafeGraphCuration(maxNodes);
    },
    async loadBookMemory(bookId, limit = 200) {
      if (!/^[a-f0-9]{32}$/.test(String(bookId || ""))) return [];
      const response = await fetch("/api/assistant/library/books/" + encodeURIComponent(bookId)
        + "/thoughts?limit=" + encodeURIComponent(limit), { credentials: "same-origin" });
      if (!response.ok) throw new Error("Не удалось загрузить прежние мысли Комплекса.");
      const payload = await response.json();
      return Array.isArray(payload.records) ? payload.records : [];
    },
    evaluate: (record, claims) => root.ThoughtEvaluation?.evaluate(record, claims) || null,
    consolidate: records => root.KnowledgeConsolidation?.consolidate(records) || []
  });
})();