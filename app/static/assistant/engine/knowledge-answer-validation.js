/*
 * Проверка provenance и verification generated answers.
 * Проверяет exact source IDs, values, entry status и paired facts.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createKnowledgeAnswerValidation({knowledgeSchema=null}={}) {
          function validateGeneratedAnswer(answer, knowledge, entry = null) {
            if (!answer?.generated) return { valid: true, reason: "not-generated" };
            const validation = answer.validation;
            if (validation?.status !== "verified" || !(validation.checkedAssertions > 0)) {
              return { valid: false, reason: "missing-validation-evidence" };
            }
            if (answer.questionType === "knowledge-parts") {
              if (answer.sourceEntryId !== entry?.id) {
                return { valid: false, reason: "knowledge-parts-source-entry-mismatch" };
              }
              if (answer.generationMethod === "verified-source-knowledge-parts") {
                const sourceParts = answer.answerPlan?.sourceParts || [];
                const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
                const sourceEntries = new Map((knowledge?.entries || []).map(item => [item.id, item]));
                const expected = sourceParts.map(part => {
                  const source = sourceEntries.get(part.sourceEntryId);
                  const item = source?.knowledgeParts?.[part.partIndex];
                  return source?.verification?.status === "verified" && item?.status === "known"
                    && String(item.text || "").trim() === part.text
                    ? part.sourceEntryId + ":knowledgeParts:" + part.partIndex : null;
                });
                if (!expected.length || expected.some(id => !id)
                  || provenance.length !== expected.length
                  || expected.some((id, index) => provenance[index] !== id)
                  || validation.checkedAssertions !== expected.length) {
                  return { valid: false, reason: "verified-source-knowledge-parts-provenance-invalid" };
                }
                return { valid: true, reason: "verified-source-knowledge-parts" };
              }
              if (entry?.verification?.status !== "verified") {
                return { valid: false, reason: "knowledge-parts-source-not-verified" };
              }
              const expected = (entry.knowledgeParts || [])
                .map((part, index) => ({ part, index }))
                .filter(item => item.part?.status === "known" && String(item.part.text || "").trim())
                .map(item => entry.id + ":knowledgeParts:" + item.index);
              const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
              if (!expected.length || provenance.length !== expected.length ||
                  expected.some((id, index) => provenance[index] !== id) ||
                  validation.checkedAssertions !== expected.length) {
                return { valid: false, reason: "knowledge-parts-provenance-invalid" };
              }
              return { valid: true, reason: "knowledge-parts-verified" };
            }
            if (answer.questionType === "concept-comparison") {
              const registry = knowledge?.registry || knowledgeSchema?.buildRegistry(knowledge, knowledge?.ontology);
              const plan = answer.answerPlan || {}, entities = plan.entities || {};
              if (plan.type !== "concept-comparison" || !entities.left?.id || !entities.right?.id || entities.left.id === entities.right.id)
                return { valid: false, reason: "comparison-entity-plan-invalid" };
              const facts = new Map((registry?.facts || []).filter(fact => fact.verification?.status === "verified").map(fact => [fact.id, fact]));
              const assertions = [...(plan.shared || []).map(item => ({ ...item, leftValue: item.value, rightValue: item.value })), ...(plan.different || [])];
              const expected = [];
              for (const item of assertions) {
                if (!item.key || !Array.isArray(item.factIds) || item.factIds.length !== 2)
                  return { valid: false, reason: "comparison-assertion-shape-invalid" };
                const left = facts.get(item.factIds[0]), right = facts.get(item.factIds[1]);
                if (!left || !right || left.entityId !== entities.left.id || right.entityId !== entities.right.id
                  || left.key !== item.key || right.key !== item.key
                  || JSON.stringify(left.value) !== JSON.stringify(item.leftValue)
                  || JSON.stringify(right.value) !== JSON.stringify(item.rightValue))
                  return { valid: false, reason: "comparison-fact-pair-mismatch" };
                expected.push(left.id, right.id);
              }
              const unique = [...new Set(expected)], provenance = answer.factProvenance || [], planIds = plan.factProvenance || [];
              if (!unique.length || provenance.length !== unique.length || planIds.length !== unique.length
                || unique.some(id => !provenance.includes(id) || !planIds.includes(id))
                || validation.checkedAssertions !== unique.length)
                return { valid: false, reason: "comparison-provenance-invalid" };
              return { valid: true, reason: "comparison-paired-facts-verified", checkedAssertions: unique.length };
            }
            if (!entry || answer.sourceEntryId !== entry.id) {
              return { valid: false, reason: "source-entry-mismatch" };
            }
            if (answer.generationMethod === "verified-entry-name-realization") {
              const assertion = answer.answerPlan?.assertions?.[0];
              const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
              if (entry.verification?.status !== "verified"
                || !entry.facts?.name
                || assertion?.factKey !== "facts.name"
                || assertion?.value !== entry.facts.name
                || provenance.length !== 1
                || provenance[0] !== entry.id + ":facts:name"
                || validation.checkedAssertions !== 1) {
                return { valid: false, reason: "verified-entry-name-provenance-invalid" };
              }
              return { valid: true, reason: "verified-entry-name" };
            }
            if (answer.generationMethod === "atomic-fact-realization") {
              const sourceFacts = new Map((entry.atomicFacts || []).map(fact => [entry.id + ":atomicFacts:" + fact.id, fact]));
              const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
              const assertions = answer.answerPlan?.assertions || [];
              if (!provenance.length || provenance.length !== assertions.length ||
                  provenance.length !== validation.checkedAssertions ||
                  provenance.some((id, index) => {
                    const fact = sourceFacts.get(id);
                    return !fact || fact.object !== assertions[index]?.value ||
                      fact.predicate !== assertions[index]?.predicate;
                  })) {
                return { valid: false, reason: "atomic-fact-provenance-invalid" };
              }
              return { valid: true, reason: "atomic-facts-verified" };
            }
            const assertionCount = answer.answerPlan?.assertions?.length || 0;
            const provenanceCount = Array.isArray(answer.factProvenance) ? answer.factProvenance.length : 0;
            if (assertionCount && assertionCount !== validation.checkedAssertions) {
              return { valid: false, reason: "assertion-count-mismatch" };
            }
            if (!assertionCount && !provenanceCount) {
              return { valid: false, reason: "empty-provenance" };
            }
            return { valid: true, reason: "generated-answer-verified" };
          }
    return Object.freeze({validateGeneratedAnswer});
  }
  root.KnowledgeAnswerValidation=Object.freeze({create:createKnowledgeAnswerValidation});
})();
