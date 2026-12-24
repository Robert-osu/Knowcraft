(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const METHODS = ["interpretation", "decomposition", "association", "critical-thinking",
    "counterfactual-thinking", "imagination", "synthesis", "reflection",
    "causal-chain-analysis", "analogy-search", "knowledge-gap-analysis", "relation-scope-review",
    "cross-source-comparison", "cross-source-association", "source-convergence-analysis",
    "explanatory-model-building", "counterexample-search", "alternative-explanation-generation",
    "explanatory-model-revision", "research-question-generation", "inquiry-prioritization",
    "hypothesis-test-design", "observation-planning", "prediction-outcome-comparison", "hypothesis-revision-planning"];
  function process(input = {}) {
    const claims = Array.isArray(input.claims) ? input.claims.slice(0, 64) : [];
    if (!root.ThoughtMethodRegistry || !root.ThoughtEvaluation || !root.KnowledgeConsolidation) {
      throw new Error("Thought Process dependencies are incomplete.");
    }
    const methods = root.ThoughtMethodRegistry.createMethods();
    const context = { claims, provenance: input.provenance || {}, previousThoughts: Array.isArray(input.previousThoughts) ? input.previousThoughts : [] };
    const candidates = [];
    for (const name of METHODS.filter(item => item !== "inquiry-prioritization")) {
      const method = methods[name];
      if (typeof method !== "function") continue;
      const result = method(context);
      if (Array.isArray(result)) candidates.push(...result.filter(Boolean));
    }
    const prioritized = methods["inquiry-prioritization"]?.({ ...context, candidates }) || [];
    const inquiryIds = new Set(prioritized.map(item => item.id));
    const prepared = candidates.filter(item => item.kind !== "inquiry-question" || !inquiryIds.has(item.id));
    prepared.push(...prioritized);
    const evaluated = prepared.map(record => root.ThoughtEvaluation.evaluate(record, claims));
    evaluated.sort((a, b) => (b.inquiry_priority ?? -1) - (a.inquiry_priority ?? -1)
      || b.quality_score - a.quality_score);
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

  async function processAsync(input = {}) {
    const claims = Array.isArray(input.claims) ? input.claims.slice(0, 24) : [];
    const previousThoughts = Array.isArray(input.previousThoughts) ? input.previousThoughts.slice(-40) : [];
    if (!root.ThoughtMethodRegistry || !root.ThoughtEvaluation || !root.KnowledgeConsolidation) {
      throw new Error("Thought Process dependencies are incomplete.");
    }
    const methods = root.ThoughtMethodRegistry.createMethods();
    const context = { claims, provenance: input.provenance || {}, previousThoughts };
    const candidates = [];
    const activeMethods = METHODS.filter(item => item !== "inquiry-prioritization");
    for (const name of activeMethods) {
      await root.workScheduler?.yield?.();
      const method = methods[name];
      if (typeof method !== "function") continue;
      const result = method(context);
      if (Array.isArray(result)) candidates.push(...result.filter(Boolean).slice(0, 12));
    }
    const prioritized = methods["inquiry-prioritization"]?.({ ...context, candidates }) || [];
    const inquiryIds = new Set(prioritized.map(item => item.id));
    const prepared = candidates.filter(item => item.kind !== "inquiry-question" || !inquiryIds.has(item.id));
    prepared.push(...prioritized.slice(0, 24));
    const evaluated = [];
    const bounded = prepared.slice(0, 160);
    for (let offset = 0; offset < bounded.length; offset += 8) {
      await root.workScheduler?.yield?.();
      for (const record of bounded.slice(offset, offset + 8)) {
        const value = root.ThoughtEvaluation.evaluate(record, claims);
        if (value) evaluated.push(value);
      }
    }
    evaluated.sort((a, b) => (b.inquiry_priority ?? -1) - (a.inquiry_priority ?? -1)
      || b.quality_score - a.quality_score);
    const records = root.KnowledgeConsolidation.consolidate(evaluated, 20);
    return {
      schema: "knowcraft.thought-process.v1",
      provenance: { ...context.provenance },
      methods_applied: activeMethods,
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
    processAsync,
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
    async reviewAcrossSources(limit = 64) {
      const boundedLimit = Math.min(64, Math.max(1, Math.floor(Number(limit) || 64)));
      const response = await fetch("/api/assistant/thought-process/cross-source-context?limit=" + encodeURIComponent(boundedLimit), { credentials: "same-origin" });
      if (!response.ok) throw new Error("Не удалось загрузить сведения для межисточникового осмысления.");
      const context = await response.json();
      const claims = Array.isArray(context.claims) ? context.claims : [];
      const channels = Array.isArray(context.source_channels) ? context.source_channels : [];
      if (channels.length < 2 || claims.length < 2) return { skipped: true, reason: "insufficient-source-diversity",
        source_channels: channels, source_counts: context.source_counts || {}, claims_count: claims.length };
      const activity = await root.agentAwareness?.startActivity?.({
        action_type: "cross-source-review", initiator: "assistant",
        goal: "Сопоставить сведения из разных каналов, выявить согласия, противоречия и пробелы.",
        context: { source_channels: channels, source_counts: context.source_counts || {}, source_fact_count: (context.source_fact_ids || []).length },
        provenance: { source_type: "cross-source-review", source_channels: channels }
      }).catch(error => { console.warn("[Knowcraft thought process] Activity start failed:", error); return null; });
      try {
        const result = await processAsync({ claims: claims.slice(0, 24), previousThoughts: Array.isArray(context.previous_thoughts) ? context.previous_thoughts : [],
          provenance: { kind: "cross-source-review", channels, source_counts: context.source_counts || {},
            source_fact_ids: context.source_fact_ids || [], activity_id: activity?.id || null } });
        const savedResponse = await fetch("/api/assistant/thought-process/cross-source-reviews", {
          method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ records: result.records, source_fact_ids: context.source_fact_ids || [],
            source_channels: channels, source_counts: context.source_counts || {} })
        });
        if (!savedResponse.ok) throw new Error("Не удалось сохранить межисточниковые размышления Комплекса.");
        const saved = await savedResponse.json();
        if (activity?.id) await root.agentAwareness.recordActivityEvent(activity.id, "completed", {
          status: "completed", result: { records_saved: result.records.length, candidates_count: result.candidates_count,
            methods_applied: result.methods_applied, source_fact_count: (context.source_fact_ids || []).length }
        }).catch(error => console.warn("[Knowcraft thought process] Activity completion was not saved:", error));
        return { ...saved, skipped: false, candidates_count: result.candidates_count,
          methods_applied: result.methods_applied, source_counts: context.source_counts || {}, activity_id: activity?.id || null };
      } catch (error) {
        if (activity?.id) await root.agentAwareness.recordActivityEvent(activity.id, "failed", {
          status: "failed", error: String(error?.message || error)
        }).catch(() => {});
        throw error;
      }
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

  // Cross-source review is deliberately on-demand. Its reasoning methods are
  // synchronous and CPU-intensive; automatic timers must not compete with the game.

})();