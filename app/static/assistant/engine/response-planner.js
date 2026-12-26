// TODO(audit 2026-12-21): Ветка cross-entry-verified-fact-chain может перегружать
// ответ внутренним анализом. Выбирать краткое релевантное содержание. verified —
// статус проверки в модели, а не абсолютная истина; сохранять происхождение и ограничения.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  // Capture the verifier from the already-initialized knowledge service. It is
  // not caller-supplied, so a caller cannot authorize arbitrary answer objects.
  const isAuthorizedRealizedUtterance = root.knowledgeService?.isAuthorizedRealizedUtterance;
  if (typeof isAuthorizedRealizedUtterance !== "function") {
    throw new Error("Private knowledge realization verifier is unavailable.");
  }

  function attachContentPlan(value, options) {
    if (!value) return value;
    const result = options.communicativePlan
      ? { ...value, communicativePlan: options.communicativePlan }
      : { ...value };
    if (options.responseContract) result.communicativeResponseContract = options.responseContract;
    return result;
  }

  function uniqueIds(values) {
    return [...new Set((Array.isArray(values) ? values : [])
      .filter(value => typeof value === "string" && value.trim()))];
  }

  const responseEpistemic=root.ResponseEpistemicAnalysis?.create({uniqueIds}); if(!responseEpistemic)throw new Error("Response epistemic analysis module is unavailable."); const {assessEpistemicContent,describeEvidenceQuality,buildEvidenceFollowUp}=responseEpistemic;
  const responseArgumentation=root.ResponseArgumentationAnalysis?.create({uniqueIds}); if(!responseArgumentation)throw new Error("Response argumentation analysis module is unavailable."); const {analyzeArgumentationMap,describeArgumentation}=responseArgumentation;
  function frameAnswerText(text, epistemic, evidenceQuality) {
    const value = String(text || "").trim();
    if (!value) return "";
    const status = epistemic.status;
    let framed = value;
    if ((status === "hypothesis" || epistemic.validHypothesisCount > 0)
      && !/^(?:возможно|вероятно|предположительно|одна из версий|возможное объяснение|есть несколько альтернативных гипотез|есть несколько гипотез)(?:[\s,:;.!?]|$)/iu.test(value)) {
      framed = "Возможно, " + value[0].toLocaleLowerCase("ru") + value.slice(1);
    } else if ((status === "conflicting" || epistemic.hasConflictGrounding)
      && !/^(?:есть противоречивые сведения|свидетельства расходятся)(?:[\s,:;.!?]|$)/iu.test(value)) {
      framed = "Есть противоречивые сведения: " + value;
    } else if ((epistemic.hasPartialGrounding || epistemic.unknownParts > 0)
      && !/^(?:известна часть|при этом известно|точно известно)(?:[\s,:;.!?]|$)/iu.test(value)) {
      framed = "Известна часть сведений: " + value;
    } else if (status === "supported"
      && !/^(?:судя по|имеющиеся сведения|несколько свидетельств)(?:[\s,:;.!?]|$)/iu.test(value)) {
      framed = "Судя по имеющимся сведениям, " + value[0].toLocaleLowerCase("ru") + value.slice(1);
    }
    // Evidence diagnostics belong to the plan, not automatically to every
    // spoken answer. Detailed provenance can be requested separately.
    return framed;
  }

  function plan(result, options = {}) {
    const evidence = result?.knowledgeEvidence || {};
    const answer = result?.knowledgeAnswer || {};
    const answerText = String(answer.text || "").trim();
    const epistemic = assessEpistemicContent(answer, options.communicativePlan);
    const dialogueClaim = result?.dialogueClaim || null;
    const attributedDialogueRecall = answer.answerPlan?.type === "dialogue-claim"
      && Boolean(dialogueClaim?.id)
      && (answer.answerPlan.sourceType || dialogueClaim.source?.type) === "dialogue-user-claim";
    if (attributedDialogueRecall) {
      // A user's earlier utterance is dialogue context, not an external fact
      // requiring permission to mention. Preserve attribution in realization;
      // epistemic status must not block recall or conversational continuity.
      if (answer.answerPlan?.deferredRealization === true && !answerText) {
        return attachContentPlan({
          decision: "realize",
          answerText: "",
          reason: "attributed-dialogue-recall-ready-for-realization",
          epistemicStatus: "attributed",
          provenance: answer.factProvenance || [dialogueClaim.id]
        }, options);
      }
      if (answerText) {
        return attachContentPlan({
          decision: "answer",
          answerText,
          reason: "attributed-dialogue-recall",
          epistemicStatus: "attributed",
          provenance: answer.factProvenance || [dialogueClaim.id],
          requiresUncertaintyFraming: true
        }, options);
      }
    }

    const comparisonPlanValid = answer.answerPlan?.type !== "concept-comparison"
      || (Array.isArray(answer.factProvenance) && answer.factProvenance.length > 0
        && options.communicativePlan?.content?.kind === "verified-concept-comparison");
    // A verified knowledge entry is itself the bounded source contract for
    // factRealizer. Do not make its realization depend on the graph-proposition
    // planner being able to express the entry as a relation tree: knowledgeParts
    // and other entry facts are validated against that exact verified entry
    // after realization.
    const deferredConflicts = answer.answerPlan?.type === "conflicting-evidence"
      && answer.answerPlan?.deferredRealization === true
      && epistemic.validConflictCount > 0
      && epistemic.mayAnswerWithUncertainty
      && options.communicativePlan?.grounding?.status === "conflicted"
      && options.communicativePlan?.contextPolicy?.requiresUncertaintyFraming === true
      && options.communicativePlan?.contextPolicy?.mayPresentAsFact === false;
    if (evidence.decision !== "answer" && deferredConflicts) {
      return attachContentPlan({
        decision: "realize",
        answerText: "",
        reason: "grounded-conflicts-ready-for-gf-rgl-realization",
        epistemicStatus: "conflicting",
        provenance: epistemic.provenance,
        epistemicAssessment: epistemic
      }, options);
    }

    const deferredHypotheses = answer.answerPlan?.type === "grounded-hypotheses"
      && answer.answerPlan?.deferredRealization === true
      && epistemic.validHypothesisCount > 0
      && epistemic.mayAnswerWithUncertainty
      && options.communicativePlan?.grounding?.status === "hypothesis-grounded"
      && options.communicativePlan?.contextPolicy?.requiresUncertaintyFraming === true
      && options.communicativePlan?.contextPolicy?.mayPresentAsFact === false;
    if (evidence.decision !== "answer" && deferredHypotheses) {
      return attachContentPlan({
        decision: "realize",
        answerText: "",
        reason: "grounded-hypotheses-ready-for-gf-rgl-realization",
        epistemicStatus: "hypothesis",
        provenance: epistemic.provenance,
        epistemicAssessment: epistemic
      }, options);
    }

    const graphAssertionIds = uniqueIds((answer.answerPlan?.assertions || [])
      .map(assertion => assertion?.factId));
    const deferredGraphComposition = answer.answerPlan?.type === "logical-proof"
      && answer.answerPlan?.deferredRealization === true
      && answer.answerPlan?.realizationMode === "fact-composition"
      && Boolean(answer.answerPlan?.proofTree)
      && graphAssertionIds.length > 0
      && graphAssertionIds.every(id => uniqueIds(answer.factProvenance).includes(id));
    if (evidence.decision === "answer" && deferredGraphComposition && !answerText) {
      return attachContentPlan({
        decision: "realize",
        answerText: "",
        reason: "source-attributed-graph-composition-ready-for-realization",
        epistemicStatus: "source-attributed",
        provenance: graphAssertionIds,
        epistemicAssessment: epistemic
      }, options);
    }

    const deferredVerifiedEntry = answer.answerPlan?.type === "verified-entry"
      && answer.answerPlan?.deferredRealization === true
      && result?.entry?.verification?.status === "verified"
      && answer.answerPlan?.sourceEntryId === result.entry.id;
    const deferredUnverifiedEntry = answer.answerPlan?.type === "unverified-entry"
      && answer.answerPlan?.deferredRealization === true
      && result?.entry?.verification?.status !== "verified"
      && answer.answerPlan?.sourceEntryId === result.entry.id
      && options.communicativePlan?.grounding?.status === "unverified"
      && options.communicativePlan?.contextPolicy?.mayPresentAsFact === false;
    const deferredVerifiedContent = answer.answerPlan?.deferredRealization === true
      && (deferredVerifiedEntry || deferredUnverifiedEntry || (
        comparisonPlanValid
        && options.communicativePlan?.grounding?.status === "verified"
        && options.communicativePlan?.contextPolicy?.mayPresentAsFact === true
      ));

    if ((evidence.decision === "answer" || deferredUnverifiedEntry)
      && deferredVerifiedContent && !answerText) {
      return attachContentPlan({
        decision: "realize",
        answerText: "",
        reason: deferredVerifiedEntry ? "verified-entry-ready-for-fact-realization"
          : deferredUnverifiedEntry ? "unverified-entry-ready-for-typed-realization"
            : "verified-content-plan-ready-for-surface-realization",
        epistemicStatus: deferredUnverifiedEntry ? "unverified" : "verified",
        provenance: deferredVerifiedEntry || deferredUnverifiedEntry
          ? (answer.factProvenance || [answer.answerPlan.sourceEntryId])
          : (options.communicativePlan?.grounding?.factIds || []),
        epistemicAssessment: epistemic,
        evidenceQuality: answer.evidenceQuality || null
      }, options);
    }

    // Ordinary knowledge text is deliverable only after a typed realization.
    // A source entry's answer/text/provenance alone is never a realization receipt.
    // Verification remains epistemic metadata, not a permission gate.
    const typedRealization = isAuthorizedRealizedUtterance(answer) === true
      && answer.generated === true
      && answer.answerPlan?.deferredRealization === false
      && Boolean(answer.validation?.status)
      && answer.validation.status !== "source-text-preserved"
      && Array.isArray(answer.factProvenance)
      && answer.factProvenance.length > 0;
    if (answerText && typedRealization
      && (evidence.decision === "answer" || epistemic.mayAnswerWithUncertainty
        || answer.epistemicStatus === "unverified")) {
      return attachContentPlan({
        decision: "answer",
        answerText: frameAnswerText(answerText, epistemic, answer.evidenceQuality),
        reason: evidence.reason || (epistemic.hasPartialGrounding ? "grounded-partial-answer"
          : epistemic.hasHypothesisGrounding ? "grounded-hypothesis-answer"
            : "knowledge-evidence-accepted-with-uncertainty"),
        // Retrieval acceptance does not establish truth or verification.
        epistemicStatus: answer.epistemicStatus || epistemic.status,
        confidence: Number.isFinite(evidence.confidence) ? evidence.confidence : null,
        provenance: epistemic.provenance,
        requiresUncertaintyFraming: epistemic.requiresUncertaintyFraming,
        epistemicAssessment: epistemic,
        evidenceQuality: answer.evidenceQuality || null
      }, options);
    }

    return attachContentPlan({
      decision: "knowledge_gap",
      answerText: "",
      reason: evidence.reason || (result ? "insufficient-knowledge-evidence" : "no-knowledge-result"),
      epistemicStatus: "unknown",
      epistemicAssessment: epistemic
    }, options);
  }

  function planActionOutcome(intent, execution = {}, context = {}) {
    if (execution.accepted !== true) {
      return {
        decision: "action_not_accepted",
        act: "report-action-failure",
        action: intent?.action || null,
        communicativePlan: null
      };
    }
    const communicativePlan = root.communicativeContentPlanner?.planActionOutcome?.(
      intent, execution, context
    ) || null;
    const semanticMessage = context.semanticMessage || null;
    const responseContract = root.communicativeResponsePlan?.createV2?.({
      plan: communicativePlan,
      analysis: {
        message: semanticMessage,
        source: semanticMessage?.source,
        intent,
        turnId: semanticMessage?.source?.provenance?.turnId || null
      },
      context,
      route: "action"
    }) || null;
    const decidedContract = responseContract
      ? root.communicativeResponsePlan.recordDecision(responseContract, {
        status: "allow", reason: "runtime-action-accepted"
      }) : null;
    return {
      decision: execution.alreadyActive === true ? "report_existing_action" : "acknowledge_action",
      act: execution.alreadyActive === true ? "report-action-status" : "acknowledge-command",
      action: intent?.action || null,
      taskId: execution.task?.taskId ?? null,
      communicativePlan,
      communicativeResponseContract: decidedContract
    };
  }

  root.responsePlanner = Object.freeze({ plan, planActionOutcome, analyzeArgumentationMap });
})();
