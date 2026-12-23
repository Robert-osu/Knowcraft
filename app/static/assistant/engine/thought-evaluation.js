(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function evaluate(record, claims) {
    const indexes = Array.isArray(record.source_indexes) ? record.source_indexes : [];
    const validIndexes = indexes.filter(index => Number.isInteger(index)
      && claims.some(claim => claim.sentence_index === index));
    const contentLength = String(record.content || "").trim().length;
    const sourceScore = validIndexes.length ? 0.45 : 0;
    const structureScore = contentLength >= 60 ? 0.25 : contentLength >= 30 ? 0.16 : 0.05;
    const methodScore = record.method && record.rationale ? 0.15 : 0.05;
    const dependencyScore = record.dependency_ids?.length ? 0.10 : 0;
    const score = Math.min(1, sourceScore + structureScore + methodScore + dependencyScore);
    return {
      ...record, source_indexes: validIndexes, quality_score: Number(score.toFixed(3)),
      quality_score_meaning: "traceability_and_structure_not_truth",
      quality_band: score >= 0.65 ? "strongly-structured" : score >= 0.45 ? "structured" : "weak",
      retained: score >= 0.45 && validIndexes.length > 0
    };
  }
  root.ThoughtEvaluation = Object.freeze({ evaluate });
})();