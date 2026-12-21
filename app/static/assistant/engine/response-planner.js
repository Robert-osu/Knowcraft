(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function attachContentPlan(value, options) {
    if (!value) return value;
    return options.communicativePlan
      ? { ...value, communicativePlan: options.communicativePlan }
      : value;
  }

  function uniqueIds(values) {
    return [...new Set((Array.isArray(values) ? values : [])
      .filter(value => typeof value === "string" && value.trim()))];
  }

  function assessEpistemicContent(answer, communicativePlan) {
    const plan = answer.answerPlan || {};
    const provenance = uniqueIds(answer.factProvenance);
    const assertions = Array.isArray(plan.assertions) ? plan.assertions : [];
    const hypotheses = Array.isArray(plan.hypotheses) ? plan.hypotheses : [];
    const conflicts = Array.isArray(plan.conflicts) ? plan.conflicts : [];
    const knownParts = Number.isFinite(answer.knownParts) ? answer.knownParts : 0;
    const unknownParts = Number.isFinite(answer.unknownParts) ? answer.unknownParts : 0;
    const statuses = assertions.map(item => item.epistemicStatus || item.status || "unknown");
    const supported = statuses.some(status => status === "supported");
    const attributed = statuses.some(status => status === "attributed");
    const conflicting = statuses.some(status => status === "conflicting") || conflicts.length > 0;
    const verified = statuses.some(status => status === "verified");
    const validHypotheses = hypotheses.filter(item => {
      const basis = uniqueIds(item.basisFactIds);
      return typeof item.text === "string" && item.text.trim()
        && typeof item.inferenceType === "string" && item.inferenceType.trim()
        && basis.length > 0 && basis.every(id => provenance.includes(id));
    });
    const hasPartialGrounding = Boolean(answer.partial === true && knownParts > 0
      && provenance.length > 0 && answer.text);
    const hasAttributedGrounding = Boolean(attributed && provenance.length > 0 && answer.text);
    const hasConflictGrounding = Boolean(conflicting && provenance.length > 0
      && conflicts.length > 0 && answer.text);
    const hasHypothesisGrounding = Boolean(validHypotheses.length && answer.text
      && validHypotheses.every(item => item.basisFactIds.every(id => provenance.includes(id))));
    const status = answer.epistemicStatus
      || (conflicting ? "conflicting" : attributed ? "attributed" : supported ? "supported"
        : hasHypothesisGrounding ? "hypothesis" : verified ? "verified" : "unknown");
    return {
      status,
      provenance,
      knownParts,
      unknownParts,
      hasPartialGrounding,
      hasAttributedGrounding,
      hasConflictGrounding,
      validHypothesisCount: validHypotheses.length,
      mayAnswerWithUncertainty: hasPartialGrounding || hasAttributedGrounding
        || hasConflictGrounding || hasHypothesisGrounding
        || (supported && provenance.length > 0 && Boolean(answer.text)),
      requiresUncertaintyFraming: status !== "verified" || unknownParts > 0
        || hasPartialGrounding || hasAttributedGrounding || hasConflictGrounding
        || hasHypothesisGrounding
    };
  }

  function plan(result, options = {}) {
    const evidence = result?.knowledgeEvidence || {};
    const answer = result?.knowledgeAnswer || {};
    const answerText = String(answer.text || "").trim();
    const epistemic = assessEpistemicContent(answer, options.communicativePlan);
    const unverifiedEntry = result?.entry?.verification?.status !== "verified" && Boolean(result?.entry);
    const contentPlanRequiresUncertainty = options.communicativePlan?.contextPolicy?.requiresUncertaintyFraming === true
      && options.communicativePlan?.content?.epistemicStatus === "unverified";
    const unverifiedAnswer = answer.unverified === true
      || answer.epistemicStatus === "unverified-dialogue-claim"
      || contentPlanRequiresUncertainty;
    const candidateText = unverifiedAnswer
      ? answerText
      : String(options.unverifiedCandidate || "").trim();

    const deferredDialogueClaim = answer.answerPlan?.type === "dialogue-claim"
      && answer.answerPlan?.deferredRealization === true
      && Boolean(result?.dialogueClaim?.id);
    if ((unverifiedEntry || unverifiedAnswer) && (candidateText || deferredDialogueClaim)) {
      return attachContentPlan({
        decision: "request_unverified_consent",
        answerText: candidateText,
        topic: result?.entry?.topic || "Knowcraft",
        deferredRealization: deferredDialogueClaim,
        reason: deferredDialogueClaim ? "unverified-dialogue-claim-needs-user-consent"
          : unverifiedAnswer ? "unverified-knowledge-needs-user-consent" : "unverified-entry-needs-user-consent",
        epistemicStatus: "unverified"
      }, options);
    }

    const comparisonPlanValid = answer.answerPlan?.type !== "concept-comparison"
      || (Array.isArray(answer.factProvenance) && answer.factProvenance.length > 0
        && options.communicativePlan?.content?.kind === "verified-concept-comparison");
    const deferredVerifiedContent = answer.answerPlan?.deferredRealization === true
      && comparisonPlanValid
      && options.communicativePlan?.grounding?.status === "verified"
      && options.communicativePlan?.contextPolicy?.mayPresentAsFact === true;

    if (evidence.decision === "answer" && deferredVerifiedContent && !answerText) {
      return attachContentPlan({
        decision: "realize",
        answerText: "",
        reason: "verified-content-plan-ready-for-surface-realization",
        epistemicStatus: "verified",
        provenance: options.communicativePlan.grounding.factIds || [],
        epistemicAssessment: epistemic
      }, options);
    }

    if (answerText && (evidence.decision === "answer" || epistemic.mayAnswerWithUncertainty)) {
      return attachContentPlan({
        decision: "answer",
        answerText,
        reason: evidence.reason || (epistemic.hasPartialGrounding ? "grounded-partial-answer"
          : epistemic.hasHypothesisGrounding ? "grounded-hypothesis-answer"
            : "knowledge-evidence-accepted-with-uncertainty"),
        epistemicStatus: evidence.decision === "answer" && epistemic.status === "unknown"
          ? (answer.epistemicStatus || "verified") : epistemic.status,
        confidence: Number.isFinite(evidence.confidence) ? evidence.confidence : null,
        provenance: epistemic.provenance,
        requiresUncertaintyFraming: epistemic.requiresUncertaintyFraming,
        epistemicAssessment: epistemic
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
        text: ""
      };
    }
    if (intent?.action === "mine") {
      const communicativePlan = root.communicativeContentPlanner?.planActionOutcome?.(intent, execution, context) || null;
      const types = execution.command?.args?.types || intent.execution?.args?.types || [];
      const target = types.length === 1
        ? (types[0] === "crystal" ? "кристалл" : "скалу")
        : "ближайший подходящий ресурс";
      if (execution.alreadyActive === true) {
        return {
          decision: "report_existing_action",
          act: "report-action-status",
          action: "mine",
          taskId: execution.task?.taskId ?? null,
          text: "Я уже добываю " + target + ". Продолжаю выполнение задачи.",
          communicativePlan
        };
      }
      return {
        decision: "acknowledge_action",
        act: "acknowledge-command",
        action: "mine",
        taskId: execution.task?.taskId ?? null,
        text: "Команда принята. Ищу " + target + " для добычи.",
        communicativePlan
      };
    }
    return {
      decision: "acknowledge_action",
      act: "acknowledge-command",
      action: intent?.action || null,
      taskId: execution.task?.taskId ?? null,
      text: "Приняла команду и передала её игровому исполнителю."
    };
  }

  root.responsePlanner = Object.freeze({ plan, planActionOutcome });
})();
