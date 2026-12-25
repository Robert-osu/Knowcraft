/*
 * Финальная реализация deferred knowledge answers.
 * Проверяет content plan, provenance, discourse grounding и epistemic limits
 * перед вызовом proposition/communicative realizers.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createKnowledgeAnswerRealization({services,getUtterancePlanner,getResponseRealizer,getFactRealizer}={}) {
    if(!services||typeof services.validateGeneratedAnswer!=="function"
      ||typeof services.findAnswer!=="function"||typeof services.assessKnowledgeEvidence!=="function"
      ||typeof services.loadRelationSemantics!=="function"
      ||typeof getUtterancePlanner!=="function"||typeof getResponseRealizer!=="function"
      ||typeof getFactRealizer!=="function") throw new Error("Knowledge answer realization dependencies are incomplete.");
    const {validateGeneratedAnswer,buildFactAnswer,buildTopicSuggestions,buildConceptComparison,findAnswer,assessKnowledgeEvidence,loadRelationSemantics,reportDegraded}=services;

          async function realizePlannedAnswer(result, question, knowledge, communicativePlan = null) {
            const utterancePlanner = getUtterancePlanner() || {};
            const responseRealizer = getResponseRealizer() || {};
            const factRealizer = getFactRealizer() || {};
            const answer = result?.knowledgeAnswer || {};
            const plan = answer.answerPlan || {};
            if (plan.deferredRealization !== true) return null;
        
            if (plan.type === "conflicting-evidence") {
              const conflicts = Array.isArray(plan.conflicts) ? plan.conflicts : [];
              const thoughtConflicts = Array.isArray(communicativePlan?.content?.thought?.conflicts)
                ? communicativePlan.content.thought.conflicts : [];
              const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
              if (!conflicts.length || conflicts.length !== thoughtConflicts.length
                || communicativePlan?.grounding?.status !== "conflicted"
                || communicativePlan?.contextPolicy?.mayPresentAsFact !== false
                || communicativePlan?.contextPolicy?.requiresUncertaintyFraming !== true) return null;
              const expectedFactIds = [...new Set(conflicts.flatMap(item =>
                Array.isArray(item.factIds) ? item.factIds : []
              ))];
              const expectedConflictIds = [];
              for (const conflict of conflicts) {
                const claims = Array.isArray(conflict.claims) ? conflict.claims : [];
                const factIds = Array.isArray(conflict.factIds) ? conflict.factIds : [];
                const claimFactIds = claims.map(item => item.factId);
                const objectIds = new Set(claims.map(item => item.proposition?.object?.id));
                if (!conflict.id || !conflict.subjectNodeId || !conflict.predicate
                  || claims.length < 2 || factIds.length !== claims.length
                  || factIds.some(id => !provenance.includes(id))
                  || factIds.some(id => !claimFactIds.includes(id))
                  || claimFactIds.some(id => !factIds.includes(id))
                  || objectIds.size < 2
                  || claims.some(item => item.proposition?.factId !== item.factId
                    || item.proposition?.subject?.id !== conflict.subjectNodeId
                    || item.proposition?.predicate !== conflict.predicate)) return null;
                const thoughtConflict = thoughtConflicts.find(item => item.id === conflict.id);
                if (!thoughtConflict
                  || JSON.stringify(thoughtConflict.factIds) !== JSON.stringify(conflict.factIds)
                  || JSON.stringify(thoughtConflict.claims) !== JSON.stringify(conflict.claims)) return null;
                expectedConflictIds.push(conflict.id);
              }
              const realized = await utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
              const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
              const realizedConflictIds = realized?.validation?.conflictIds || [];
              if (!realized?.text || realized.validation?.status !== "conflicting"
                || realizedFactIds.length !== expectedFactIds.length
                || expectedFactIds.some(id => !realizedFactIds.includes(id))
                || realizedConflictIds.length !== expectedConflictIds.length
                || expectedConflictIds.some(id => !realizedConflictIds.includes(id))) return null;
              return {
                ...realized,
                generated: true,
                generationMethod: "post-plan-gf-rgl-grounded-conflict-realization",
                questionType: answer.questionType || "conflicting-evidence",
                epistemicStatus: "conflicting",
                factProvenance: expectedFactIds,
                answerPlan: { ...plan, deferredRealization: false },
                validation: {
                  status: "conflicted",
                  reason: "conflicting-verified-claims-realized-without-selecting-a-winner",
                  checkedAssertions: expectedFactIds.length
                }
              };
            }
        
            if (plan.type === "grounded-hypotheses") {
              const hypotheses = Array.isArray(plan.hypotheses) ? plan.hypotheses : [];
              const inferences = Array.isArray(communicativePlan?.content?.thought?.inferences)
                ? communicativePlan.content.thought.inferences : [];
              const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
              if (!hypotheses.length || hypotheses.length !== inferences.length
                || communicativePlan?.grounding?.status !== "hypothesis-grounded"
                || communicativePlan?.contextPolicy?.mayPresentAsFact !== false
                || communicativePlan?.contextPolicy?.requiresUncertaintyFraming !== true) return null;
              const expectedFactIds = [...new Set(hypotheses.flatMap(item =>
                Array.isArray(item.basisFactIds) ? item.basisFactIds : []
              ))];
              const expectedInferenceIds = [];
              for (const hypothesis of hypotheses) {
                if (!Array.isArray(hypothesis.basisFactIds) || !hypothesis.basisFactIds.length
                  || !hypothesis.basisFactIds.every(id => provenance.includes(id))
                  || (hypothesis.ruleFactId && (
                    !hypothesis.ruleFactVerified
                    || hypothesis.ruleFactSource?.channel !== "preloaded-knowledge"
                    || hypothesis.ruleFactSource?.id !== hypothesis.ruleFactId
                    || !provenance.includes(hypothesis.ruleFactId)
                    || !hypothesis.basisFactIds.includes(hypothesis.ruleFactId)))
                  || !hypothesis.derivedFactId
                  || provenance.includes(hypothesis.derivedFactId)
                  || hypothesis.proposition?.factId !== hypothesis.derivedFactId) return null;
                const inference = inferences.find(item =>
                  item.derivedFactId === hypothesis.derivedFactId
                  && item.status === "hypothesis"
                  && item.proposition?.factId === hypothesis.derivedFactId);
                const hypothesisBasis = [...new Set(hypothesis.basisFactIds)];
                const inferenceBasis = [...new Set(inference?.basisFactIds || [])];
                if (!inference
                  || inference.ruleFactId !== (hypothesis.ruleFactId || null)
                  || inference.ruleFactVerified !== (hypothesis.ruleFactVerified === true)
                  || JSON.stringify(inference.ruleFactSource) !== JSON.stringify(hypothesis.ruleFactSource || null)
                  || inferenceBasis.length !== hypothesisBasis.length
                  || hypothesisBasis.some(id => !inferenceBasis.includes(id))
                  || inference.proposition?.predicate !== hypothesis.proposition.predicate
                  || inference.proposition?.subject?.id !== hypothesis.proposition.subject?.id
                  || inference.proposition?.object?.id !== hypothesis.proposition.object?.id
                  || inference.proposition?.polarity !== hypothesis.proposition.polarity
                  || JSON.stringify(inference.proposition) !== JSON.stringify(hypothesis.proposition)) return null;
                expectedInferenceIds.push(inference.id);
              }
              const realized = await utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
              const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
              const realizedInferenceIds = realized?.validation?.inferenceIds || [];
              const expectedVerificationQuestion = (plan.verification?.followUpQuestions || [])
                .find(item => typeof item === "string" && item.trim()) || null;
              if (!realized?.text || realized.validation?.status !== "hypothesis"
                || realized.validation.verificationQuestion !== expectedVerificationQuestion
                || (expectedVerificationQuestion && !realized.text.includes(expectedVerificationQuestion))
                || realizedFactIds.length !== expectedFactIds.length
                || expectedFactIds.some(id => !realizedFactIds.includes(id))
                || realizedInferenceIds.length !== expectedInferenceIds.length
                || expectedInferenceIds.some(id => !realizedInferenceIds.includes(id))) return null;
              return {
                ...realized,
                generated: true,
                generationMethod: "post-plan-gf-rgl-grounded-hypothesis-realization",
                questionType: answer.questionType || "grounded-hypotheses",
                epistemicStatus: "hypothesis",
                factProvenance: expectedFactIds,
                answerPlan: { ...plan, deferredRealization: false },
                validation: {
                  status: "hypothesis",
                  reason: "typed-rule-conclusions-realized-with-verified-premises-and-explicit-uncertainty",
                  checkedAssertions: expectedFactIds.length,
                  verificationQuestion: expectedVerificationQuestion
                }
              };
            }
        
            if (plan.type === "logical-proof") {
              if (communicativePlan?.content?.propositionTree?.kind
                && communicativePlan.content.propositionCoverage?.complete === true
                && communicativePlan.grounding?.status === "verified"
                && communicativePlan.contextPolicy?.mayPresentAsFact === true) {
                const realized = await utterancePlanner?.realizePropositionTree?.(
                  communicativePlan.content.propositionTree, communicativePlan
                );
                const expectedFactIds = new Set(
                  communicativePlan.content.propositionCoverage.expectedFactIds || []
                );
                const realizedFactIds = Array.isArray(realized?.validation?.factIds)
                  ? realized.validation.factIds : [];
                if (realized?.text && realizedFactIds.length
                  && realizedFactIds.length === expectedFactIds.size
                  && realizedFactIds.every(id => expectedFactIds.has(id))) {
                  return {
                    ...realized,
                    generationMethod: "post-plan-gf-rgl-verified-proposition-realization",
                    questionType: answer.questionType || "logical-proof",
                    factProvenance: [...new Set(realizedFactIds)],
                    answerPlan: { ...plan, deferredRealization: false },
                    validation: {
                      status: "verified",
                      reason: "typed-propositions-realized-from-verified-proof-facts",
                      checkedAssertions: realizedFactIds.length
                    }
                  };
                }
              }
              const thought = communicativePlan?.content?.thought;
              const discourse = communicativePlan?.content?.discoursePlan;
              const thoughtParts = Array.isArray(thought?.parts) ? thought.parts : [];
              const discourseSegments = Array.isArray(discourse?.segments) ? discourse.segments : [];
              const expectedThoughtFactIds = [...new Set(thoughtParts.flatMap(part =>
                Array.isArray(part.factIds) ? part.factIds : []
              ))];
              if (thought?.status === "fact-grounded"
                && thoughtParts.length > 0
                && discourseSegments.length === thoughtParts.length
                && expectedThoughtFactIds.length > 0
                && expectedThoughtFactIds.every(id =>
                  communicativePlan.grounding?.factIds?.includes(id))
                && communicativePlan.grounding?.status === "verified"
                && communicativePlan.contextPolicy?.mayPresentAsFact === true
                && thoughtParts.every(part => part.epistemicStatus === "verified")) {
                const independentFactPlan = {
                  ...communicativePlan,
                  content: {
                    ...communicativePlan.content,
                    propositionTree: null
                  }
                };
                const independentRealization = await utterancePlanner?.realizeCommunicativePlan?.(
                  independentFactPlan
                );
                const realizedFactIds = Array.isArray(independentRealization?.validation?.factIds)
                  ? [...new Set(independentRealization.validation.factIds)] : [];
                if (independentRealization?.text
                  && realizedFactIds.length === expectedThoughtFactIds.length
                  && expectedThoughtFactIds.every(id => realizedFactIds.includes(id))) {
                  return {
                    ...independentRealization,
                    generationMethod: "post-plan-gf-rgl-independent-thought-realization",
                    questionType: answer.questionType || "logical-proof",
                    factProvenance: expectedThoughtFactIds,
                    answerPlan: { ...plan, deferredRealization: false },
                    validation: {
                      status: "verified",
                      reason: "independent-verified-facts-realized-without-asserting-unproven-logical-relations",
                      checkedAssertions: expectedThoughtFactIds.length
                    }
                  };
                }
              }
              const realized = await responseRealizer?.realizeLogicalProof(
                plan.proofTree,
                realizeLogicAtom,
                { mode: plan.realizationMode || "logical-explanation" }
              );
              if (!realized?.text) return null;
              const expectedFactIds = new Set(Array.isArray(answer.factProvenance) ? answer.factProvenance : []);
              const realizedFactIds = Array.isArray(realized.factProvenance) ? realized.factProvenance : [];
              if (!realizedFactIds.length || realizedFactIds.some(id => !expectedFactIds.has(id))) return null;
              return {
                ...realized,
                generationMethod: "post-plan-logical-proof-realization",
                answerPlan: { ...realized.answerPlan, ...plan, deferredRealization: false },
                factProvenance: realizedFactIds
              };
            }
        
            if (plan.type === "verified-source-knowledge-parts") {
              const sourceParts = Array.isArray(plan.sourceParts) ? plan.sourceParts : [];
              const expectedFactIds = sourceParts.map(part =>
                part.sourceEntryId + ":knowledgeParts:" + part.partIndex
              );
              const selectedFactIds = [...new Set(communicativePlan?.content?.selectedFactIds || [])];
              const thought = communicativePlan?.content?.thought;
              const parts = Array.isArray(thought?.parts) ? thought.parts : [];
              const partFactIds = [...new Set(parts.flatMap(part =>
                Array.isArray(part.factIds) ? part.factIds : []
              ))];
              if (!sourceParts.length
                || sourceParts.some(part => typeof part.text !== "string" || !part.text.trim())
                || selectedFactIds.length !== expectedFactIds.length
                || expectedFactIds.some(id => !selectedFactIds.includes(id))
                || partFactIds.length !== expectedFactIds.length
                || expectedFactIds.some(id => !partFactIds.includes(id))
                || parts.length !== sourceParts.length
                || parts.some(part => part.epistemicStatus !== "verified"
                  || part.proposition?.kind !== "source-text-proposition"
                  || !part.proposition.factId
                  || !part.factIds?.includes(part.proposition.factId))
                || communicativePlan?.grounding?.status !== "verified"
                || expectedFactIds.some(id => !communicativePlan.grounding?.factIds?.includes(id))
                || communicativePlan?.contextPolicy?.mayPresentAsFact !== true) return null;
              const realized = await utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
              const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
              const expectedText = sourceParts.map(part => part.text.trim()).join(" ");
              if (!realized?.text
                || realized.validation?.status !== "source-text-preserved"
                || realized.text !== expectedText
                || realizedFactIds.length !== expectedFactIds.length
                || expectedFactIds.some(id => !realizedFactIds.includes(id))) return null;
              const candidateAnswer = {
                ...answer,
                ...realized,
                text: realized.text,
                generated: true,
                generationMethod: answer.generationMethod,
                questionType: "knowledge-parts",
                sourceEntryId: answer.sourceEntryId || result.entry?.id,
                knownParts: sourceParts.length,
                answerPlan: { ...plan, deferredRealization: false },
                factProvenance: expectedFactIds,
                validation: {
                  ...(answer.validation || {}),
                  status: "verified",
                  checkedAssertions: expectedFactIds.length
                }
              };
              const validation = validateGeneratedAnswer(candidateAnswer, knowledge, result.entry);
              if (!validation.valid) return null;
              return {
                ...candidateAnswer,
                generationMethod: "post-plan-source-text-preservation",
                validation: { ...candidateAnswer.validation, ...validation, status: "verified" }
              };
            }
            if (plan.type === "verified-entry") {
              if (result.entry?.verification?.status !== "verified"
                || result.entry.id !== plan.sourceEntryId) return null;
              const selectedFactIds = [...new Set(
                communicativePlan?.content?.selectedFactIds || []
              )];
              if (selectedFactIds.length) {
                const allowedFactIds = new Set([
                  ...(result.entry.atomicFacts || []).map(fact =>
                    result.entry.id + ":atomicFacts:" + fact.id
                  ),
                  ...(Object.entries(result.entry.facts?.numericProperties || {}).flatMap(([key, fact]) => [
                    result.entry.id + ":numericProperties:" + key,
                    result.entry.id + ":numericProperties:" + (fact?.key || key)
                  ])),
                  ...(Object.keys(result.entry.facts?.derivedProperties || {}).map(key =>
                    result.entry.id + ":derivedProperties:" + key
                  )),
                  ...(Object.keys(result.entry.facts?.derivedProperties || {}).map(key =>
                    result.entry.id + ":derived:" + key
                  )),
                  ...(result.entry.facts?.name ? [result.entry.id + ":facts:name"] : [])
                ]);
                const thought = communicativePlan.content?.thought;
                const parts = Array.isArray(thought?.parts) ? thought.parts : [];
                const expectedPartFactIds = [...new Set(parts.flatMap(part =>
                  Array.isArray(part.factIds) ? part.factIds : []
                ))];
                const selection = factRealizer?.selectVerifiedEntryPropositions?.(
                  question, result.entry
                );
                const expectedPropositions = Array.isArray(selection?.propositions)
                  ? selection.propositions : [];
                const actualPropositions = parts.map(part => part.proposition);
                const propositionsMatch = expectedPropositions.length === actualPropositions.length
                  && expectedPropositions.every(expected => {
                    const actual = actualPropositions.find(item => item?.factId === expected.factId);
                    return Boolean(actual) && JSON.stringify(actual) === JSON.stringify(expected);
                  });
                const isDerivedMeasurement = selection?.kind === "verified-entry-derived-measurement";
                const expectedGroundingStatus = isDerivedMeasurement ? "derived" : "verified";
                const expectedMayPresentAsFact = !isDerivedMeasurement;
                if (thought?.status !== "fact-grounded"
                  || !selection
                  || !propositionsMatch
                  || selection.factIds.length !== selectedFactIds.length
                  || selection.factIds.some(id => !selectedFactIds.includes(id))
                  || !parts.length
                  || parts.some(part => part.epistemicStatus
                    !== (part.proposition?.epistemicStatus || "verified")
                    || !part.proposition?.factId
                    || !part.factIds?.includes(part.proposition.factId)
                    || (part.proposition.epistemicStatus === "inferred"
                      && (!part.proposition.ruleFactId
                        || !Array.isArray(part.proposition.supportFactIds)
                        || !part.proposition.supportFactIds.length
                        || !part.proposition.supportFactIds.every(id => part.factIds.includes(id)))))
                  || selectedFactIds.some(id => !allowedFactIds.has(id))
                  || expectedPartFactIds.length !== selectedFactIds.length
                  || selectedFactIds.some(id => !expectedPartFactIds.includes(id))
                  || selectedFactIds.some(id => !communicativePlan.grounding?.factIds?.includes(id))
                  || communicativePlan.grounding?.status !== expectedGroundingStatus
                  || communicativePlan.contextPolicy?.mayPresentAsFact !== expectedMayPresentAsFact) return null;
                const realized = await utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
                const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
                if (!realized?.text
                  || realized.validation?.status !== "typed-syntax-realized"
                  || realizedFactIds.length !== selectedFactIds.length
                  || selectedFactIds.some(id => !realizedFactIds.includes(id))) return null;
                return {
                  ...realized,
                  generated: true,
                  generationMethod: "post-plan-gf-rgl-verified-entry-fact-realization",
                  questionType: answer.questionType || selection.kind,
                  epistemicStatus: isDerivedMeasurement ? "derived" : "verified",
                  factProvenance: selectedFactIds,
                  answerPlan: { ...plan, deferredRealization: false },
                  validation: {
                    status: isDerivedMeasurement ? "derived" : "verified",
                    reason: isDerivedMeasurement
                      ? "numeric-measurement-derived-from-verified-premises-and-preloaded-rule"
                      : "typed-propositions-realized-from-verified-entry",
                    checkedAssertions: selectedFactIds.length
                  }
                };
              }
              const realized = await buildFactAnswer(question, result.entry, knowledge);
              if (!realized?.text) return null;
              const validation = validateGeneratedAnswer(realized, knowledge, result.entry);
              if (!validation.valid) return null;
              return {
                ...realized,
                generationMethod: "post-plan-verified-entry-realization",
                validation: { ...realized.validation, ...validation },
                answerPlan: { ...realized.answerPlan, deferredRealization: false }
              };
            }
        
            if (plan.type === "live-world-snapshot") {
              const selection = factRealizer?.selectLiveWorldQuantityPropositions?.(
                question, plan.snapshot
              );
              const selectedFactIds = [...new Set(communicativePlan?.content?.selectedFactIds || [])];
              const expectedFactIds = [...new Set(selection?.factIds || [])];
              const thought = communicativePlan?.content?.thought;
              const parts = Array.isArray(thought?.parts) ? thought.parts : [];
              const partFactIds = [...new Set(parts.flatMap(part =>
                Array.isArray(part.factIds) ? part.factIds : []
              ))];
              if (!plan.snapshot?.ready || !selection || !expectedFactIds.length
                || selectedFactIds.length !== expectedFactIds.length
                || expectedFactIds.some(id => !selectedFactIds.includes(id))
                || partFactIds.length !== expectedFactIds.length
                || expectedFactIds.some(id => !partFactIds.includes(id))
                || parts.some(part => part.epistemicStatus !== "observed"
                  || part.proposition?.kind !== "quantity-proposition"
                  || !part.proposition.factId
                  || !part.factIds?.includes(part.proposition.factId))
                || communicativePlan?.grounding?.status !== "runtime-observed"
                || expectedFactIds.some(id => !communicativePlan.grounding?.factIds?.includes(id))
                || communicativePlan?.contextPolicy?.mayPresentAsFact !== true) return null;
              const realized = await utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
              const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
              if (!realized?.text || realized.validation?.status !== "typed-syntax-realized"
                || realizedFactIds.length !== expectedFactIds.length
                || expectedFactIds.some(id => !realizedFactIds.includes(id))) return null;
              return {
                ...realized,
                generated: true,
                generationMethod: "post-plan-gf-rgl-live-world-quantity-realization",
                questionType: answer.questionType || "live-world-count",
                epistemicStatus: "observed",
                factProvenance: expectedFactIds,
                answerPlan: { ...plan, deferredRealization: false },
                validation: {
                  status: "runtime-grounded",
                  reason: "live-world-quantities-realized-from-current-game-observation",
                  checkedAssertions: expectedFactIds.length,
                  snapshotRevision: plan.snapshot.mapRevision ?? null
                }
              };
            }
        
            if (plan.type === "concept-comparison") {
              const validation = validateGeneratedAnswer(answer, knowledge);
              if (!validation.valid) return null;
              const realized = await utterancePlanner?.realizeConceptComparison?.(plan);
              if (!realized?.text) return null;
              return { ...realized, generated: true,
                generationMethod: "post-plan-gf-rgl-concept-comparison-realization",
                questionType: "concept-comparison", factProvenance: answer.factProvenance,
                answerPlan: { ...plan, deferredRealization: false },
                validation: { status: "verified", reason: validation.reason, checkedAssertions: validation.checkedAssertions } };
            }
        
            if (plan.type === "dialogue-claim") {
              const claim = result.dialogueClaim;
              const sourceText = String(claim?.source?.text || "").trim();
              if (!claim?.id || claim.id !== plan.sourceRecordId
                || claim.id !== answer.factProvenance?.[0]
                || !sourceText || sourceText !== plan.sourceText
                || (claim.source?.type || "dialogue-user-claim") !== plan.sourceType) return null;
              const text = factRealizer?.frameEpistemicClaim?.(
                sourceText,
                { reliability_label: "unknown" },
                claim.source
              );
              if (!text) return null;
              return {
                text,
                generated: true,
                generationMethod: "post-plan-attributed-dialogue-recall-realization",
                questionType: "recalled-dialogue-claim",
                unverified: true,
                epistemicStatus: "unverified-dialogue-claim",
                factProvenance: [claim.id],
                answerPlan: { ...plan, deferredRealization: false },
                validation: {
                  status: "unverified",
                  reason: "dialogue-source-attributed-without-asserting-independent-verification"
                }
              };
            }
            return null;
          }

    return Object.freeze({realizePlannedAnswer});
  }
  root.KnowledgeAnswerRealization=Object.freeze({create:createKnowledgeAnswerRealization});
})();
