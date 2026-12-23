(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const METHODS = ["interpretation", "decomposition", "association", "critical-thinking",
    "counterfactual-thinking", "imagination", "synthesis", "reflection"];
  function process(input = {}) {
    const claims = Array.isArray(input.claims) ? input.claims.slice(0, 64) : [];
    if (!root.ThoughtMethodRegistry || !root.ThoughtEvaluation || !root.KnowledgeConsolidation) {
      throw new Error("Thought Process dependencies are incomplete.");
    }
    const methods = root.ThoughtMethodRegistry.createMethods();
    const context = { claims, provenance: input.provenance || {} };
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
    evaluate: (record, claims) => root.ThoughtEvaluation?.evaluate(record, claims) || null,
    consolidate: records => root.KnowledgeConsolidation?.consolidate(records) || []
  });
})();