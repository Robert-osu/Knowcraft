/* Structured social situation composition for dialogue-aware response planning. */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const allowedChannels = new Set(["pre-entered-knowledge", "dialogue", "game-observation"]);

  function compactHistory(recent, topic) {
    return (Array.isArray(recent) ? recent.slice(-8) : []).map((turn, index) => {
      const timestamp = Number.isFinite(turn?.timestamp) ? turn.timestamp : null;
      const sourceId = turn?.id || (timestamp == null ? "recent-turn-" + index : "turn-" + timestamp);
      return {
        id: String(sourceId),
        role: turn?.role === "assistant" ? "assistant" : turn?.role === "user" ? "user" : "unknown",
        timestamp,
        topic: turn?.topic || null,
        speechAct: turn?.speechAct || turn?.act || null,
        provenance: { channel: "dialogue", sourceId: String(sourceId), recordType: "observation" }
      };
    });
  }

  function buildUserContribution(analysis, speechAct, currentEventId) {
    const message = analysis?.message || null;
    const meaning = message?.meaning || {};
    const sourceText = message?.source?.text || analysis?.source?.text || null;
    const claims = Array.isArray(meaning.claims) ? meaning.claims : [];
    const relations = Array.isArray(meaning.relations) ? meaning.relations : [];
    const entities = Array.isArray(meaning.entities) ? meaning.entities : [];
    const unresolved = Array.isArray(meaning.unresolved) ? meaning.unresolved : [];
    const hasMeaning = claims.length > 0 || relations.length > 0 || entities.length > 0;
    const stance = speechAct === "Agreement" ? "agreement"
      : speechAct === "Objection" ? "challenge"
        : speechAct === "Correction" ? "correction"
          : speechAct === "Clarification" ? "clarification"
            : speechAct === "Continuation" ? "continuation"
              : speechAct === "Statement" ? "assertion" : "contribution";
    return {
      kind: "attributed-dialogue-contribution",
      id: String(currentEventId),
      stance,
      sourceText,
      semanticStatus: hasMeaning ? "parsed-candidate" : "text-only",
      claims: claims.map((claim, index) => ({
        id: claim.id || String(currentEventId) + ":claim:" + index,
        content: claim,
        epistemicStatus: "user-asserted",
        provenance: claim.provenance || {
          channel: "dialogue", sourceId: String(currentEventId), recordType: "observation"
        }
      })),
      relations: relations.map(relation => ({ ...relation, epistemicStatus: "user-asserted" })),
      entities: entities.map(entity => ({ ...entity })),
      unresolved: unresolved.map(item => ({ ...item })),
      constraints: [
        "attribute-content-to-user",
        "do-not-promote-user-claims-to-verified-facts",
        "preserve-unresolved-meaning",
        "do-not-infer-unspoken-premises"
      ],
      provenance: {
        channel: "dialogue", sourceId: String(currentEventId), recordType: "observation"
      }
    };
  }

  function buildReasoningSequence(speechAct, contribution, dialogueMove, pendingPrompt, pendingTask) {
    const steps = [];
    if (contribution) steps.push({
      step: steps.length + 1, kind: "interpret-user-contribution",
      action: "preserve-attributed-semantic-content",
      stance: contribution.stance, sourceId: contribution.id,
      status: contribution.semanticStatus,
      provenance: contribution.provenance
    });
    if (pendingPrompt && dialogueMove?.move === "answer-to-prompt") steps.push({
      step: steps.length + 1, kind: "resolve-dialogue-obligation",
      action: "recognize-prompt-response",
      targetId: pendingPrompt.id || dialogueMove.promptId || null,
      status: "context-linked",
      provenance: { channel: "dialogue", sourceId: String(pendingPrompt.id || "pending-prompt"), recordType: "inference" }
    });
    if (pendingTask) steps.push({
      step: steps.length + 1, kind: "maintain-task-continuity",
      action: "check-task-state-and-arguments",
      targetId: pendingTask.id || null,
      status: pendingTask.status || "active",
      provenance: { channel: "dialogue", sourceId: String(pendingTask.id || "pending-task"), recordType: "observation" }
    });
    const responseAction = ({
      Agreement: "record-agreement-without-treating-it-as-proof",
      Objection: "reassess-challenged-claim-against-evidence",
      Correction: "reconcile-corrected-content-with-prior-turn",
      Clarification: "integrate-only-explicitly-added-detail",
      Continuation: "extend-recorded-topic-with-current-content",
      Statement: "acknowledge-and-ground-current-contribution"
    })[speechAct];
    if (responseAction) steps.push({
      step: steps.length + 1, kind: "dialogue-reasoning",
      action: responseAction,
      sourceId: contribution?.id || null,
      status: "planned",
      provenance: { channel: "dialogue", sourceId: contribution?.id || "current-dialogue-turn", recordType: "inference" }
    });
    return steps;
  }

  function build({ analysis, context = {}, dialogueMove = null, socialInference = null } = {}) {
    const speechAct = analysis?.discourse?.speechAct || null;
    const move = dialogueMove?.move || "unresolved";
    const pendingPrompt = context?.pendingPrompt || null;
    const pendingTask = context?.pendingTask || null;
    const topic = dialogueMove?.topic || context?.topic || null;
    const conflicts = [];
    const currentEventId = context?.turnId || context?.currentTurnId
      || analysis?.message?.id
      || (Number.isFinite(context?.currentTurnTimestamp) ? "turn-" + context.currentTurnTimestamp : "unassigned-current-turn");
    const contribution = buildUserContribution(analysis, speechAct, currentEventId);

    if (socialInference?.status === "ambiguous") {
      conflicts.push({
        type: "equally-ranked-social-rules",
        ruleIds: Array.isArray(socialInference.candidateRuleIds) ? socialInference.candidateRuleIds.slice() : []
      });
    }
    if (socialInference?.status === "matched"
      && (!socialInference.ruleId || !socialInference.action || !socialInference.responseAct)) {
      conflicts.push({ type: "incomplete-rule-consequence" });
    }
    if (move === "answer-to-prompt") {
      if (!pendingPrompt) conflicts.push({ type: "answer-without-pending-prompt" });
      else if (dialogueMove?.promptId && pendingPrompt.id
        && dialogueMove.promptId !== pendingPrompt.id) {
        conflicts.push({ type: "pending-prompt-reference-mismatch" });
      }
    }
    if (move === "resume-prior-topic" && !topic) {
      conflicts.push({ type: "topic-resumption-without-grounded-topic" });
    }
    if (pendingTask?.status === "awaiting-argument" && move === "answer-to-prompt"
      && pendingPrompt?.taskId && pendingTask.id && pendingPrompt.taskId !== pendingTask.id) {
      conflicts.push({ type: "pending-task-reference-mismatch" });
    }

    const history = compactHistory(context?.recent, topic);
    const currentEvent = {
      id: String(currentEventId),
      type: "utterance",
      actor: "user",
      speechAct,
      dialogueMove: move,
      topic,
      linkedPromptId: move === "answer-to-prompt" ? pendingPrompt?.id || dialogueMove?.promptId || null : null,
      linkedTaskId: pendingTask?.id || null,
      provenance: { channel: "dialogue", sourceId: String(currentEventId), recordType: "observation" }
    };

    const relations = [];
    const previousAssistantTurn = [...history].reverse().find(turn => turn.role === "assistant");
    if (previousAssistantTurn) relations.push({
      type: "responds-to",
      from: currentEvent.id,
      to: previousAssistantTurn.id,
      provenance: { channel: "dialogue", sourceId: previousAssistantTurn.id, recordType: "observation" }
    });
    if (currentEvent.linkedPromptId) relations.push({
      type: "answers", from: currentEvent.id, to: String(currentEvent.linkedPromptId),
      provenance: { channel: "dialogue", sourceId: String(currentEvent.linkedPromptId), recordType: "observation" }
    });
    if (move === "resume-prior-topic" && dialogueMove?.sourceTurn) relations.push({
      type: "resumes-topic-from", from: currentEvent.id, to: String(dialogueMove.sourceTurn),
      provenance: { channel: "dialogue", sourceId: String(dialogueMove.sourceTurn), recordType: "observation" }
    });
    if (pendingTask?.id) relations.push({
      type: "continues-task", from: currentEvent.id, to: String(pendingTask.id),
      provenance: { channel: "dialogue", sourceId: String(pendingTask.id), recordType: "observation" }
    });

    const actionSequence = buildReasoningSequence(
      speechAct, contribution, dialogueMove, pendingPrompt, pendingTask
    );
    if (socialInference?.status === "matched") actionSequence.push({
      step: actionSequence.length + 1, kind: "communicative-response",
      action: socialInference.action, goal: socialInference.goal, responseAct: socialInference.responseAct,
      ruleIds: [socialInference.ruleId], sequenceStepId: socialInference.stepId || null,
      sequenceStepIndex: Number.isInteger(socialInference.stepIndex) ? socialInference.stepIndex : null,
      sequenceLength: socialInference.sequenceLength || 1, status: "selected",
      provenance: {
        channel: socialInference.provenance?.channel || "pre-entered-knowledge",
        sourceId: socialInference.provenance?.sourceId || socialInference.ruleId,
        recordType: "inference"
      }
    });

    const expectations = [];
    if (pendingPrompt) expectations.push({
      type: "pending-response",
      targetId: pendingPrompt.id || null,
      expectedResponse: pendingPrompt.expectedResponse || "free-form",
      status: move === "answer-to-prompt" ? "addressed-by-current-turn" : "still-open",
      provenance: { channel: "dialogue", sourceId: String(pendingPrompt.id || "pending-prompt"), recordType: "observation" }
    });
    if (pendingTask) expectations.push({
      type: "task-continuity",
      targetId: pendingTask.id || null,
      status: pendingTask.status || "active",
      provenance: { channel: "dialogue", sourceId: String(pendingTask.id || "pending-task"), recordType: "observation" }
    });

    const constraints = [];
    if (pendingPrompt && move !== "answer-to-prompt") constraints.push({
      type: "preserve-pending-prompt", targetId: pendingPrompt.id || null
    });
    if (move === "answer-to-prompt") constraints.push({ type: "do-not-infer-unprovided-answer-content" });
    if (move === "repair-prior-content") constraints.push({ type: "re-evaluate-corrected-content" });
    if (move === "process-clarification") constraints.push({ type: "integrate-only-supported-detail" });
    if (move === "resume-prior-topic") constraints.push({ type: "use-recorded-topic-reference" });
    constraints.push({ type: "do-not-infer-unobserved-motives" });

    const provenance = [
      { channel: "dialogue", sourceId: String(currentEventId), recordType: "observation" },
      ...(socialInference?.status === "matched" ? [{
        channel: socialInference.provenance?.channel || "pre-entered-knowledge",
        sourceId: socialInference.provenance?.sourceId || socialInference.ruleId, recordType: "rule"
      }] : [])
    ].filter(item => allowedChannels.has(item.channel));

    return {
      schema: "knowcraft.social-situation", version: 1,
      status: conflicts.length ? "conflicted" : socialInference?.status === "matched" ? "resolved" : "underspecified",
      participants: [{ id: "user", role: "interlocutor" }, { id: "assistant", role: "respondent" }],
      currentEvent, history, relations,
      state: {
        topic,
        pendingPrompt: pendingPrompt ? {
          id: pendingPrompt.id || null, type: pendingPrompt.type || "question",
          expectedResponse: pendingPrompt.expectedResponse || "free-form",
          status: move === "answer-to-prompt" ? "response-received" : "awaiting-response"
        } : null,
        pendingTask: pendingTask ? {
          id: pendingTask.id || null, status: pendingTask.status || "active",
          action: pendingTask.action || pendingTask.intent?.action || null
        } : null,
        previousAssistantAct: context?.lastAssistant?.act || null
      },
      contribution, actionSequence, expectations, constraints, conflicts, provenance
    };
  }

  root.socialSituationModel = Object.freeze({ schema: "knowcraft.social-situation-model", version: 1, build });
})();
