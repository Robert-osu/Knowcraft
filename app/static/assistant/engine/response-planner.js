(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function attachContentPlan(value, options) {
    if (!value) return value;
    return options.communicativePlan
      ? { ...value, communicativePlan: options.communicativePlan }
      : value;
  }

  function plan(result, options = {}) {
    const evidence = result?.knowledgeEvidence || {};
    const answer = result?.knowledgeAnswer || {};
    const answerText = String(answer.text || "").trim();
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
        provenance: options.communicativePlan.grounding.factIds || []
      }, options);
    }

    if (evidence.decision === "answer" && answerText) {
      return attachContentPlan({
        decision: "answer",
        answerText,
        reason: evidence.reason || "knowledge-evidence-accepted",
        epistemicStatus: answer.epistemicStatus || "supported",
        confidence: Number.isFinite(evidence.confidence) ? evidence.confidence : null,
        provenance: Array.isArray(answer.factProvenance) ? answer.factProvenance : []
      }, options);
    }

    return attachContentPlan({
      decision: "knowledge_gap",
      answerText: "",
      reason: evidence.reason || (result ? "insufficient-knowledge-evidence" : "no-knowledge-result"),
      epistemicStatus: "unknown"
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
