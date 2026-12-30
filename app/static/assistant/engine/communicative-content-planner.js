// TODO: Extend pragmatic interpretation beyond lexical cues by using the structured
// discourse, dialogue-act, and social-context signals. Verification status and
// mayPresentAsFact are bounded model permissions, not claims of absolute truth.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function verifiedProperty(knowledge, key) {
    const facts = knowledge?.registry?.facts || [];
    return facts.find(fact =>
      fact.key === "properties." + key
      && fact.verification?.status === "verified"
    ) || null;
  }

  function resolveDialogueMove(analysis, context = {}) {
    const relation = analysis?.discourse?.contextRelation
      || analysis?.message?.context?.discourse?.relation || "none";
    const pendingPrompt = context?.pendingPrompt
      || analysis?.message?.context?.discourse?.dialogueState?.pendingPrompt || null;
    const topicReturn = analysis?.message?.context?.discourse?.dialogueState?.topicReturn || null;
    if (relation === "answer-to-pending-question" && pendingPrompt) {
      return {
        move: "answer-to-prompt",
        promptId: pendingPrompt.id || null,
        promptType: pendingPrompt.type || "question",
        expectedResponse: pendingPrompt.expectedResponse || "free-form",
        promptTurn: pendingPrompt.turnTimestamp || null,
        topic: pendingPrompt.topic || context.topic || null,
        responsePurpose: "acknowledge-user-answer",
        answerStatus: "received"
      };
    }
    if (relation === "return-to-prior-topic" && topicReturn) {
      return {
        move: "resume-prior-topic",
        topic: topicReturn.topic || context.topic || null,
        sourceTurn: topicReturn.sourceTurn || null,
        responsePurpose: "continue-recorded-topic"
      };
    }
    if (analysis?.discourse?.function === "correct-prior-content"
      || analysis?.discourse?.speechAct === "Correction") {
      return { move: "repair-prior-content", topic: context.topic || null, responsePurpose: "acknowledge-correction" };
    }
    if (analysis?.discourse?.speechAct === "Clarification") {
      return { move: "process-clarification", topic: context.topic || null, responsePurpose: "integrate-clarification" };
    }
    if (pendingPrompt) {
      return {
        move: "preserve-unanswered-prompt",
        promptId: pendingPrompt.id || null,
        promptType: pendingPrompt.type || "question",
        expectedResponse: pendingPrompt.expectedResponse || "free-form",
        promptTurn: pendingPrompt.turnTimestamp || null,
        topic: context.topic || null,
        responsePurpose: "do-not-assume-answer"
      };
    }
    return {
      move: "continue-current-topic",
      topic: context.topic || null,
      responsePurpose: "maintain-topic-continuity"
    };
  }

  const socialSituationModel = root.socialSituationModel;
  if (!socialSituationModel || typeof socialSituationModel.build !== "function") {
    throw new Error("Social situation model is unavailable.");
  }

  const knowledgeResponse = root.CommunicativeKnowledgeResponse?.create({
    resolveDialogueMove,
    proofTree: root.CommunicativeProofTree,
    getFactRealizer: () => root.factRealizer
  });
  if (!knowledgeResponse) throw new Error("Communicative knowledge response module is unavailable.");
  const { planKnowledgeResponse } = knowledgeResponse;
  function buildResponseComposition(socialSituation, socialInference, speechAct) {
    const contribution = socialSituation?.contribution || null;
    const actionSequence = Array.isArray(socialSituation?.actionSequence)
      ? socialSituation.actionSequence : [];
    if (!contribution && !actionSequence.length) return null;
    return {
      schema: "knowcraft.dialogue-response-composition",
      version: 1,
      status: socialSituation?.status || "underspecified",
      communicativeGoal: socialInference?.goal || null,
      responseAct: socialInference?.responseAct || null,
      sourceSpeechAct: speechAct || null,
      contribution,
      reasoningSteps: actionSequence.filter(step => step.kind !== "communicative-response"),
      selectedSocialRule: socialInference?.status === "matched" ? {
        id: socialInference.ruleId,
        stepId: socialInference.stepId || null,
        stepIndex: Number.isInteger(socialInference.stepIndex) ? socialInference.stepIndex : null,
        sequenceLength: socialInference.sequenceLength || 1,
        action: socialInference.action,
        responseAct: socialInference.responseAct,
        rationale: socialInference.rationale,
        provenance: socialInference.provenance
      } : null,
      surfaceRealization: {
        policy: "realize-only-grounded-content",
        requiresSemanticEvidence: true,
        preserveUserAttribution: true,
        unresolvedMeaning: "request-clarification-or-preserve-ambiguity",
        doNotInventFacts: true,
        doNotInferMotives: true
      },
      provenance: [
        ...(contribution?.provenance ? [contribution.provenance] : []),
        ...(socialInference?.status === "matched" && socialInference.provenance
          ? [{ ...socialInference.provenance, recordType: "rule" }] : [])
      ]
    };
  }

  function buildGroundedSocialProposition(socialSituation) {
    const contribution = socialSituation?.contribution;
    if (socialSituation?.status !== "resolved"
      || !contribution || contribution.semanticStatus !== "parsed-candidate"
      || contribution.unresolved?.length) return null;
    const concepts = {
      assertion: { verb: "рассматривать", object: "утверждение", gender: "neuter", semanticRole: "assertion" },
      agreement: { verb: "принимать", object: "согласие", gender: "neuter", semanticRole: "agreement" },
      challenge: { verb: "рассматривать", object: "возражение", gender: "neuter", semanticRole: "objection" },
      correction: { verb: "учитывать", object: "исправление", gender: "neuter", semanticRole: "correction" },
      clarification: { verb: "учитывать", object: "уточнение", gender: "neuter", semanticRole: "clarification" },
      continuation: { verb: "продолжать", object: "тема", gender: "feminine", semanticRole: "topic" }
    };
    const selected = concepts[contribution.stance];
    if (!selected) return null;
    return {
      kind: "verbal-proposition",
      subject: {
        name: "я",
        grammaticalCase: "nominative",
        agreement: { person: 1, number: "singular" }
      },
      verb: { lemma: selected.verb, aspect: "imperfective" },
      complements: [{
        role: "object",
        value: {
          name: selected.object,
          grammar: { lemma: selected.object },
          agreement: { person: 3, number: "singular", gender: selected.gender }
        }
      }],
      features: { tense: "present", mood: "indicative", polarity: "positive" },
      semanticRoles: {
        agent: "assistant",
        action: selected.verb,
        patient: selected.semanticRole,
        relationToDialogue: "grounded-in-current-user-contribution"
      },
      dialogueSource: {
        turnId: contribution.id,
        stance: contribution.stance,
        sourceText: contribution.sourceText,
        provenance: contribution.provenance
      }
    };
  }

  function buildDialogueAcknowledgementProposition(analysis, dialogueMove) {
    const message = analysis?.message || {};
    const act = message.dialogue?.acts?.[0] || {};
    const type = String(act.type || "").toLocaleLowerCase("en");
    const speechAct = String(act.speechAct || analysis?.discourse?.speechAct || "").toLocaleLowerCase("en");
    const concepts = {
      assertion: { verb: "рассматривать", object: "утверждение", gender: "neuter", role: "assertion" },
      statement: { verb: "рассматривать", object: "утверждение", gender: "neuter", role: "assertion" },
      assumption: { verb: "учитывать", object: "предположение", gender: "neuter", role: "assumption" },
      hypothesis: { verb: "учитывать", object: "гипотеза", gender: "feminine", role: "hypothesis" },
      conditional: { verb: "рассматривать", object: "условие", gender: "neuter", role: "conditional" },
      correction: { verb: "учитывать", object: "исправление", gender: "neuter", role: "correction" },
      clarification: { verb: "учитывать", object: "уточнение", gender: "neuter", role: "clarification" },
      agreement: { verb: "принимать", object: "согласие", gender: "neuter", role: "agreement" },
      objection: { verb: "рассматривать", object: "возражение", gender: "neuter", role: "objection" },
      exclamation: { verb: "рассматривать", object: "высказывание", gender: "neuter", role: "exclamation" },
      continuation: { verb: "продолжать", object: "тема", gender: "feminine", role: "continuation" }
    };
    const selected = concepts[type] || concepts[speechAct];
    if (!selected || !message.id || !message.source?.text) return null;
    return {
      kind: "verbal-proposition",
      subject: {
        name: "я",
        grammaticalCase: "nominative",
        agreement: { person: 1, number: "singular" }
      },
      verb: { lemma: selected.verb, aspect: "imperfective" },
      complements: [{
        role: "object",
        value: {
          name: selected.object,
          grammar: { lemma: selected.object },
          agreement: { person: 3, number: "singular", gender: selected.gender }
        }
      }],
      features: { tense: "present", mood: "indicative", polarity: "positive" },
      semanticRoles: {
        agent: "assistant",
        action: selected.verb,
        patient: selected.role,
        relationToDialogue: "acknowledges-current-dialogue-act"
      },
      dialogueSource: {
        messageId: message.id,
        turnId: message.source.provenance?.turnId || null,
        actId: act.id || null,
        actType: type || speechAct,
        provenance: act.provenance || message.source.provenance || null,
        dialogueMove: dialogueMove?.move || null
      }
    };
  }

  async function plan(analysis, context = {}, knowledge = null) {
    const speechAct = analysis?.discourse?.speechAct;
    const dialogueMove = resolveDialogueMove(analysis, context);
    const plannerTrace = { speechAct: speechAct || null, dialogueMove: dialogueMove?.move || null, steps: [], result: null, reason: null };
    root.__lastCommunicativePlannerTrace = plannerTrace;
    function markPlannerStep(stage, details = {}) {
      const entry = { stage, ...details };
      plannerTrace.steps.push(entry);
      root.__lastCommunicativePlannerTrace = plannerTrace;
      console.info("[Knowcraft communicative-trace] planner-" + stage, entry);
    }
    function finishPlan(value, reason) {
      plannerTrace.result = value ? "planned" : "unsupported";
      plannerTrace.reason = reason;
      root.__lastCommunicativePlannerTrace = plannerTrace;
      console.info("[Knowcraft communicative-trace] planner-result", {
        speechAct: plannerTrace.speechAct, result: plannerTrace.result, reason, stepCount: plannerTrace.steps.length
      });
      return value;
    }
    markPlannerStep("start", {
      intentAction: analysis?.intent?.action || null,
      predicate: analysis?.intent?.predicate || null,
      syntaxStatus: analysis?.syntax?.status || null,
      syntaxReason: analysis?.syntax?.reason || null,
      syntaxCategory: analysis?.syntax?.category || null,
      construction: analysis?.syntax?.construction || null,
      parseCount: analysis?.message?.syntax?.parses?.length || 0,
      semanticRoleCount: analysis?.message?.syntax?.semanticRoles?.length || 0
    });
    const socialInference = await root.socialCommunicationModel?.infer?.({ speechAct, context, dialogueMove });
    markPlannerStep("social-inference", {
      status: socialInference?.status || "unavailable",
      responseAct: socialInference?.responseAct || null,
      goal: socialInference?.goal || null,
      ruleId: socialInference?.ruleId || null,
      rationale: socialInference?.rationale || null
    });
    const socialSituation = socialSituationModel.build({ analysis, context, dialogueMove, socialInference });
    markPlannerStep("social-situation", {
      status: socialSituation?.status || "unavailable",
      contributionStatus: socialSituation?.contribution?.semanticStatus || null,
      contributionStance: socialSituation?.contribution?.stance || null,
      actionSequenceLength: socialSituation?.actionSequence?.length || 0
    });
    if (socialSituation.status === "conflicted") return finishPlan(null, "social-situation-conflicted");
    if (speechAct !== "Greeting") {
      const inferredResponseAct = socialInference?.status === "matched"
        ? socialInference.responseAct : null;
      const socialProposition = buildGroundedSocialProposition(socialSituation);
      const dialogueAcknowledgement = !socialProposition
        ? buildDialogueAcknowledgementProposition(analysis, dialogueMove) : null;
      const responseAct = inferredResponseAct || (dialogueAcknowledgement
        ? "acknowledge-dialogue-contribution" : null);
      markPlannerStep("content-candidates", {
        inferredResponseAct, socialPropositionAvailable: Boolean(socialProposition),
        dialogueAcknowledgementAvailable: Boolean(dialogueAcknowledgement),
        dialogueActType: analysis?.message?.dialogue?.acts?.[0]?.type || null,
        dialogueActSpeechAct: analysis?.message?.dialogue?.acts?.[0]?.speechAct || null,
        selectedResponseAct: responseAct
      });
      if (!responseAct) return finishPlan(null, "no-supported-response-act");
      const selectedProposition = socialProposition || dialogueAcknowledgement;
      if (selectedProposition && (!Number.isInteger(socialInference?.stepIndex)
        || dialogueAcknowledgement)) {
        const attributedContribution = socialSituation.contribution || null;
        const sourceProvenance = dialogueAcknowledgement?.dialogueSource?.provenance
          || attributedContribution?.provenance || null;
        return finishPlan({
          schema: "knowcraft.communicative-content-plan",
          version: 1,
          communicativeGoal: socialInference?.goal || "acknowledge-and-integrate-dialogue",
          responseAct,
          socialInference,
          socialSituation,
          actionSequence: socialSituation.actionSequence,
          responseComposition: buildResponseComposition(socialSituation, socialInference, speechAct),
          sourceSpeechAct: speechAct,
          context: {
            hasDialogueHistory: Boolean(context?.lastAssistant || context?.recent?.some(turn => turn.role === "assistant")),
            topic: context?.topic || null,
            previousAssistantAct: context?.lastAssistant?.act || null,
            dialogue: dialogueMove
          },
          content: {
            kind: "typed-social-response",
            dialogueMove: dialogueMove.move,
            proposition: selectedProposition,
            source: dialogueAcknowledgement
              ? "canonical-semantic-message-dialogue-act"
              : "social-situation-and-corrected-semantic-message"
          },
          grounding: {
            status: "dialogue-attributed",
            sourceTurnId: dialogueAcknowledgement?.dialogueSource?.turnId
              || attributedContribution?.id || null,
            provenance: sourceProvenance ? [sourceProvenance] : [],
            userClaimsAreVerified: false
          },
          contextPolicy: {
            mayPresentUserClaimsAsFact: false,
            requiresUserAttribution: true,
            requiresUncertaintyFraming: false,
            doNotInferMotives: true
          }
        }, dialogueAcknowledgement ? "dialogue-acknowledgement" : "grounded-social-proposition");
      }
      const tokens = analysis?.lexical?.tokens || [];
      const incoming = tokens.flatMap(token => token.candidates || [])
        .find(candidate => candidate.partOfSpeech === "interjection") || null;
      const morphology = root.morphologyEngine;
      if (typeof morphology?.getLexicalEntries !== "function") return finishPlan(null, "morphology-lexical-entry-api-unavailable");
      const incomingLexical = incoming
        ? await morphology.getLexicalEntry(incoming.lemma, "interjection") : null;
      const register = root.speechStyleLearning?.getPreferredRegister?.()
        || incomingLexical?.communicative?.register || "neutral";
      let candidates = await morphology.getLexicalEntries({
        partOfSpeech: "interjection", responseAct, register
      });
      if (!candidates.length) {
        candidates = await morphology.getLexicalEntries({
          partOfSpeech: "interjection", responseAct
        });
      }
      if (!candidates.length) return finishPlan(null, "no-interjection-response-lexeme");
      const selected = candidates.slice().sort((left, right) =>
        left.lemma.localeCompare(right.lemma, "ru"))[0];
      const surface = selected.paradigm?.interjection?.forms?.[0] || selected.lemma;
      return finishPlan({
        schema: "knowcraft.communicative-content-plan",
        version: 1,
        communicativeGoal: socialInference.goal,
        responseAct,
        socialInference,
        socialSituation,
        actionSequence: socialSituation.actionSequence,
        responseComposition: buildResponseComposition(socialSituation, socialInference, speechAct),
        sourceSpeechAct: speechAct,
        context: {
          hasDialogueHistory: Boolean(context?.lastAssistant
            || context?.recent?.some(turn => turn.role === "assistant")),
          topic: context?.topic || null,
          previousAssistantAct: context?.lastAssistant?.act || null,
          dialogue: dialogueMove
        },
        content: {
          kind: "lexical-discourse-act",
          dialogueMove: dialogueMove.move,
          category: "interjection",
          lemma: selected.lemma,
          surface,
          register: selected.communicative?.register || register,
          source: "communicative-lexicon",
          independentOfInput: !incoming || selected.lemma !== incoming.lemma
        },
        grounding: { status: "not-required", evidence: [] }
      }, "interjection-response");
    }
    const tokens = analysis?.lexical?.tokens || [];
    // A greeting may include punctuation and a vocative ("Привет, Комплекс!").
    // The discourse analyzer already establishes the greeting act; locate its
    // lexical interjection anywhere in the token sequence instead of requiring
    // a one-token utterance.
    const incoming = tokens.flatMap(token => token.candidates || [])
      .find(candidate => candidate.partOfSpeech === "interjection");
    if (!incoming || socialInference?.status !== "matched") {
      return finishPlan(null, !incoming ? "greeting-interjection-not-found" : "greeting-social-inference-unmatched");
    }

    const morphology = root.morphologyEngine;
    if (typeof morphology?.getLexicalEntries !== "function"
      || typeof morphology?.getLexicalEntry !== "function") {
      return finishPlan(null, "greeting-morphology-api-unavailable");
    }

    const incomingLexical = await morphology.getLexicalEntry(incoming.lemma, "interjection");
    const register = incomingLexical?.communicative?.register || "informal";
    const greetingResponseAct = socialInference.responseAct || "reciprocal-greeting";
    const candidates = await morphology.getLexicalEntries({
      partOfSpeech: "interjection",
      responseAct: greetingResponseAct,
      register
    });
    if (!candidates.length) {
      const neutralCandidates = await morphology.getLexicalEntries({
        partOfSpeech: "interjection",
        responseAct: greetingResponseAct
      });
      candidates.push(...neutralCandidates);
    }
    if (!candidates.length) return finishPlan(null, "greeting-response-lexeme-not-found");

    // Response content is selected independently from the incoming lexical item.
    const alternatives = candidates.filter(candidate => candidate.lemma !== incoming.lemma);
    const selected = (alternatives.length ? alternatives : candidates)
      .slice()
      .sort((left, right) => left.lemma.localeCompare(right.lemma, "ru"))[0];
    const surface = selected.paradigm?.interjection?.forms?.[0] || selected.lemma;

    const greetingCapability = verifiedProperty(knowledge, "responds_to_greetings");
    const conversationCapability = verifiedProperty(knowledge, "supports_general_conversation");
    const greetingTone = verifiedProperty(knowledge, "greeting_tone");
    const evidence = [greetingCapability, conversationCapability, greetingTone]
      .filter(Boolean)
      .map(fact => ({
        factId: fact.id,
        key: fact.key,
        value: fact.value,
        sourceEntryId: fact.source?.entryId || null
      }));

    return finishPlan({
      schema: "knowcraft.communicative-content-plan",
      version: 1,
      communicativeGoal: socialInference.goal,
      responseAct: socialInference.responseAct,
      socialInference,
      socialSituation,
      actionSequence: socialSituation.actionSequence,
      responseComposition: buildResponseComposition(socialSituation, socialInference, analysis.discourse.speechAct),
      sourceSpeechAct: analysis.discourse.speechAct,
      context: {
        hasDialogueHistory: Boolean(context?.lastAssistant
          || context?.recent?.some(turn => turn.role === "assistant")),
        topic: context?.topic || null,
        previousAssistantAct: context?.lastAssistant?.act || null,
        dialogue: dialogueMove
      },
      content: {
        kind: "lexical-discourse-act",
        dialogueMove: dialogueMove.move,
        category: "interjection",
        lemma: selected.lemma,
        surface,
        register,
        source: "communicative-lexicon",
        independentOfInput: selected.lemma !== incoming.lemma
      },
      interactionPolicy: {
        greetingTone: greetingTone?.value || null,
        generalConversationSupported: conversationCapability?.value === true
      },
      grounding: {
        status: greetingCapability?.value === true ? "verified" : "not-available",
        evidence
      }
    }, "greeting-response");
  }



  function runtimeActionProvenance(intent, execution = {}) {
    const sourceId = String(execution.task?.taskId || intent?.id
      || "runtime-action:" + String(intent?.action || "unknown"));
    return [{
      channel: "game_observation",
      sourceId,
      author: "game-runtime",
      recordedAt: new Date().toISOString(),
      method: "agent-runtime-action-result",
      recordType: "observation"
    }];
  }

  function planActionOutcome(intent, execution = {}, context = {}) {
    if (execution.accepted !== true) {
      return {
        schema: "knowcraft.communicative-content-plan", version: 1,
        communicativeGoal: "report-action-failure", responseAct: "report-action-failure",
        sourceSpeechAct: "Directive",
        intent: { id: intent?.id || null, action: intent?.action || null },
        content: { kind: "action-state", action: intent?.action || null, state: "rejected" },
        grounding: { status: "verified", source: "agent-runtime", provenance: runtimeActionProvenance(intent, execution) },
        contextPolicy: { mayPresentAsFact: true, requiresUncertaintyFraming: false }
      };
    }
    const action = intent?.action || null;
    const taskId = execution.task?.taskId ?? null;
    if (action === "mine") {
      const types = [...new Set(execution.command?.args?.types || intent.execution?.args?.types || [])]
        .filter(type => type === "crystal" || type === "rock");
      const alreadyActive = execution.alreadyActive === true;
      const completed = execution.completed === true && execution.result?.mined === true;
      const started = execution.started === true && !alreadyActive && !completed;
      const resultResource = completed && ["crystal", "rock"].includes(execution.result?.resource)
        ? execution.result.resource : null;
      const target = resultResource || (types.length === 1 ? types[0] : "nearest-compatible-resource");
      // The runtime action is shared by mineable resources, but its physical
      // realization depends on the selected target concept. Keep the operation,
      // physical action, object and outcome as separate semantic fields.
      const resourceSemantics = {
        crystal: {
          targetConcept: "crystal-cluster",
          physicalAction: "добывать",
          object: {
            name: "кристалл",
            grammar: { lemma: "кристалл" },
            agreement: { person: 3, number: "singular", gender: "masculine" }
          },
          objectConcept: "mineral",
          resultConcept: "resource-acquired",
          objectCardinality: "single-target-entity"
        },
        rock: {
          targetConcept: "stone-cliff",
          physicalAction: "разрушать",
          object: {
            name: "скала",
            grammar: { lemma: "скала" },
            agreement: { person: 3, number: "singular", gender: "feminine" }
          },
          objectConcept: "rock",
          resultConcept: "resource-acquired",
          objectCardinality: "single-target-entity"
        },
        "nearest-compatible-resource": {
          targetConcept: "mineable_object",
          physicalAction: "добывать",
          object: {
            name: "ресурс",
            grammar: { lemma: "ресурс" },
            agreement: { person: 3, number: "singular", gender: "masculine" }
          },
          objectConcept: "mineable_object",
          resultConcept: "resource-acquired",
          objectCardinality: "single-target-fallback"
        }
      };
      const selectedSemantics = resourceSemantics[target];
      const object = selectedSemantics?.object || null;
      const actionResponseTrace = {
        stage: completed ? "action-completion-content-selection" : "action-acknowledgement-content-selection",
        intentAction: action,
        commandAction: execution.command?.action || null,
        executionTypes: execution.command?.args?.types || [],
        intentTypes: intent.execution?.args?.types || [],
        selectedTarget: target,
        targetSelection: types.length === 1
          ? "single-resource-type"
          : "nearest-compatible-resource-fallback",
        semanticOperation: {
          gameAction: "mine",
          physicalAction: selectedSemantics?.physicalAction || null,
          objectConcept: selectedSemantics?.objectConcept || null,
          targetConcept: selectedSemantics?.targetConcept || null,
          resultConcept: selectedSemantics?.resultConcept || null
        },
        predicate: {
          lemma: selectedSemantics?.physicalAction || null,
          source: "resourceSemantics[target].physicalAction",
          selectionRule: "resource-concept-physical-action",
          semanticAction: action
        },
        object: object ? {
          name: object.name,
          lemma: object.grammar?.lemma || null,
          agreement: object.agreement || null,
          modifiers: object.grammar?.modifiers || [],
          source: "resourceSemantics[target].object"
        } : null,
        numberSelection: {
          selected: object?.agreement?.number || null,
          source: "resourceSemantics[target].objectCardinality",
          policy: "realize-the-selected-world-entity-in-singular; use-plural-only-for-an-explicit-multiple-target"
        },
        alreadyActive,
        started,
        completed,
        result: completed ? {
          mined: true,
          resource: resultResource,
          tile: execution.result?.tile || null
        } : null
      };
      root.__lastActionResponsePlanTrace = actionResponseTrace;
      console.info("[Knowcraft action-response-trace] content-selection", actionResponseTrace);
      return {
        schema: "knowcraft.communicative-content-plan", version: 1,
        communicativeGoal: completed ? "confirm-action-completion"
          : alreadyActive ? "report-current-action" : "acknowledge-action-request",
        responseAct: completed ? "confirm-action-completion"
          : alreadyActive ? "report-action-status" : "acknowledge-command",
        sourceSpeechAct: "Directive",
        intent: { id: intent.id || null, action, taskId },
        context: {
          topic: context.topic || "game-action:mining",
          hasDialogueHistory: Boolean(context.recent?.length),
          previousAssistantAct: context.lastAssistant?.act || null
        },
        content: {
          kind: "action-state", action,
          state: completed ? "completed" : alreadyActive ? "already-active" : started ? "started" : "accepted",
          target, resourceTypes: types, taskId,
          result: completed ? {
            mined: true,
            resource: resultResource,
            tile: execution.result?.tile || null
          } : null,
          proposition: {
            kind: "verbal-proposition",
            predicate: completed ? "action-completed"
              : alreadyActive ? "currently-performing" : started ? "action-started" : "accepted-for-execution",
            subject: { name: "я", agreement: { person: 1, number: "singular", gender: "feminine" } },
            verb: completed
              ? { lemma: target === "rock" ? "разрушить" : "добыть", aspect: "perfective" }
              : { lemma: started ? "начинать" : selectedSemantics.physicalAction, aspect: "imperfective" },
            ...(started ? {
              complements: [{
                role: "verb-complement",
                category: "VP",
                proposition: {
                  verb: { lemma: selectedSemantics.physicalAction, aspect: "imperfective" },
                  object,
                  features: { tense: "present", mood: "infinitive", polarity: "positive" }
                }
              }]
            } : { object }),
            features: {
              tense: completed ? "past" : alreadyActive || started ? "present" : "future",
              mood: "indicative",
              polarity: "positive"
            },
            semanticRoles: {
              agent: "assistant",
              action,
              physicalAction: completed ? (target === "rock" ? "разрушить" : "добыть") : selectedSemantics.physicalAction,
              patient: selectedSemantics.objectConcept,
              outcome: completed ? "resource-acquired" : selectedSemantics.resultConcept,
              completion: completed ? "verified-resource-removal" : null
            }
          }
        },
        grounding: { status: "verified", source: "agent-runtime", taskId, provenance: runtimeActionProvenance(intent, execution) },
        contextPolicy: { mayPresentAsFact: true, requiresUncertaintyFraming: false, requiresLiveStateValidation: true }
      };
    }
    if (!["move_to", "go_to_location", "save_location"].includes(action)) return null;
    const completed = execution.completed === true;
    const args = execution.command?.args || intent.execution?.args || {};
    const saving = action === "save_location";
    const target = saving ? String(args.name || "точку")
      : action === "go_to_location" ? String(args.name || "сохранённую точку") : "указанную точку";
    const proposition = {
      kind: "verbal-proposition",
      subject: { name: "я", agreement: { person: 1, number: "singular", gender: "feminine" } },
      verb: saving ? { lemma: "сохранить", aspect: "perfective" }
        : { lemma: "перемещаться", aspect: "imperfective" },
      features: { tense: saving || completed ? "past" : "future", mood: "indicative", polarity: "positive" }
    };
    if (saving) proposition.object = {
      role: "object", value: { name: target, agreement: { indeclinable: true } }
    };
    return {
      schema: "knowcraft.communicative-content-plan", version: 1,
      communicativeGoal: completed ? "confirm-action-completion" : "acknowledge-action-request",
      responseAct: completed ? "confirm-action-completion" : "acknowledge-command",
      sourceSpeechAct: "Directive",
      intent: { id: intent.id || null, action, taskId },
      context: {
        topic: "game-action:" + action,
        hasDialogueHistory: Boolean(context.recent?.length),
        previousAssistantAct: context.lastAssistant?.act || null
      },
      content: { kind: "action-state", action, state: completed ? "completed" : "accepted", target, taskId, proposition },
      grounding: { status: "live-runtime", source: "agent-runtime", taskId },
      contextPolicy: { mayPresentAsFact: true, requiresUncertaintyFraming: false, requiresLiveStateValidation: true }
    };
  }


  function planKnowledgeGapClarification(analysis, context = {}, gap = null) {
    const requestedStrategy = String(gap?.strategy || "");
    const supported = new Set([
      "unknown-lexical-item",
      "ambiguous-lexical-item",
      "missing-required-semantic-argument",
      "contextual-topic-clarification",
      "cross-entry-verified-fact-chain",
      "adjacent-verified-fact-chain",
      "adjacent-verified-knowledge",
      "causal-scope-clarification",
      "insufficient-grounding-follow-up"
    ]);
    // Unknown or absent gap classifications still receive a neutral,
    // grammar-realized follow-up instead of silently suppressing the turn.
    const strategy = supported.has(requestedStrategy)
      ? requestedStrategy : "insufficient-grounding-follow-up";

    const message = analysis?.message || {};
    const messageId = message.id || analysis?.turnId || message.source?.provenance?.turnId || null;
    const sourceText = String(message.source?.text || analysis?.source?.text || "").trim();
    if (!sourceText) return null;

    const focus = Array.isArray(gap?.focus) ? gap.focus.filter(Boolean).slice(0, 4) : [];
    const missingArgument = strategy === "missing-required-semantic-argument"
      ? (Array.isArray(gap?.missingArguments)
        ? gap.missingArguments.find(item => item && item.required !== false) : null)
      : null;
    const intent = analysis?.intent || {};
    const role = String(missingArgument?.role || "").trim().toLocaleLowerCase("ru");
    const roleToInterrogativeAdverb = {
      destination: "куда", direction: "куда", goal: "куда",
      location: "где", place: "где", source: "откуда", origin: "откуда",
      time: "когда", temporal: "когда",
      reason: "почему", cause: "почему", purpose: "зачем", manner: "как"
    };
    const strategyQuestion = strategy === "causal-scope-clarification" ? "почему" : null;
    const interrogativeAdverb = strategyQuestion || roleToInterrogativeAdverb[role] || null;
    const rawCase = missingArgument?.grammaticalCase || missingArgument?.case || null;
    const grammaticalCase = ["nominative", "genitive", "dative", "accusative", "instrumental", "prepositional"]
      .includes(rawCase) ? rawCase : "nominative";
    const communicativePlan = {
      schema: "knowcraft.communicative-content-plan",
      version: 1,
      communicativeGoal: "resolve-dialogue-meaning-gap",
      responseAct: "request-clarification",
      sourceSpeechAct: analysis?.discourse?.speechAct || null,
      context: {
        topic: context.topic || message.context?.topic || null,
        dialogue: resolveDialogueMove(analysis, context),
        semanticMessageId: messageId
      },
      content: {
        kind: "typed-clarification-question",
        proposition: {
          kind: "interrogative-proposition",
          questionType: interrogativeAdverb ? "interrogative-adverb" : "interrogative-pronoun",
          questionWord: interrogativeAdverb || (missingArgument?.animate ? "кто" : "что"),
          grammaticalCase,
          focusAdverb: "именно",
          focus,
          missingArgument: missingArgument ? {
            role,
            grammaticalCase,
            required: missingArgument.required !== false,
            animate: typeof missingArgument.animate === "boolean" ? missingArgument.animate : null
          } : null,
          predicateLemma: intent.predicate?.lemma || intent.action || null,
          clarificationStrategy: strategy,
          sourceMessageId: messageId,
          sourceTurnId: message.source?.provenance?.turnId || analysis?.turnId || null
        },
        gap: {
          strategy,
          requestedStrategy: requestedStrategy || null,
          focus,
          missingArguments: strategy === "missing-required-semantic-argument"
            ? (Array.isArray(gap?.missingArguments) ? gap.missingArguments.slice(0, 4) : []) : [],
          unresolvedLexicalItems: strategy === "unknown-lexical-item"
            ? (Array.isArray(gap?.unresolvedLexicalItems) ? gap.unresolvedLexicalItems.slice(0, 3) : []) : [],
          unresolvedSemanticAmbiguities: strategy === "ambiguous-lexical-item"
            ? (Array.isArray(gap?.unresolvedSemanticAmbiguities)
              ? gap.unresolvedSemanticAmbiguities.slice(0, 3) : []) : [],
          sourceEntryIds: Array.isArray(gap?.sourceEntryIds) ? gap.sourceEntryIds.slice(0, 8) : [],
          sourceFactIds: Array.isArray(gap?.sourceFactIds) ? gap.sourceFactIds.slice(0, 16) : [],
          epistemicStatus: gap?.epistemicStatus || null,
          researchPlanAvailable: Array.isArray(gap?.researchPlan) && gap.researchPlan.length > 0,
          relationAnalysisAvailable: Boolean(gap?.relationAnalysis),
          argumentationAvailable: Boolean(gap?.argumentation)
        }
      },
      grounding: {
        status: "dialogue-attributed",
        provenance: message.source?.provenance ? [message.source.provenance] : [],
        userClaimsAreVerified: false
      },
      contextPolicy: {
        mayPresentUserClaimsAsFact: false,
        requiresUserAttribution: false,
        requiresUncertaintyFraming: false,
        doNotInferMotives: true,
        doNotPresentAdjacentKnowledgeAsAnAnswer: true
      }
    };
    const api = root.communicativeResponsePlan;
    const draft = api?.createV2?.({
      plan: communicativePlan, analysis, context, route: "knowledge-gap-clarification"
    }) || null;
    const responseContract = draft ? api.recordDecision(draft, {
      status: "clarification-required", reason: "knowledge-gap"
    }) : null;
    return { communicativePlan, responseContract };
  }

  async function planResponse(analysis, context = {}, knowledge = null, route = "discourse") {
    const communicativePlan = await plan(analysis, context, knowledge);
    const api = root.communicativeResponsePlan;
    const draft = api?.createV2?.({
      plan: communicativePlan, analysis, context, route
    }) || null;
    // Social responses acknowledge a dialogue act, not the truth of a user claim.
    const responseContract = draft ? api.recordDecision(draft, {
      status: communicativePlan ? "allow" : "reject",
      reason: communicativePlan ? "dialogue-response-planned" : "no-dialogue-content"
    }) : null;
    return { communicativePlan, responseContract };
  }

  async function planKnowledgeResponseContract(analysis, context = {}, result = null) {
    const communicativePlan = await planKnowledgeResponse(analysis, context, result);
    const responseContract = root.communicativeResponsePlan?.createV2?.({
      plan: communicativePlan, analysis, context, route: "knowledge"
    }) || null;
    return { communicativePlan, responseContract };
  }

  const proofTree = root.CommunicativeProofTree;
  if (!proofTree) throw new Error("Communicative proof tree module is unavailable.");
  const {
    selectedProofChildren,collectProofClaims,buildTypedProofTree,
    collectTypedTreeFactIds,collectTypedRelations
  } = proofTree;
  root.communicativeContentPlanner = Object.freeze({
    plan, planKnowledgeResponse, planResponse, planKnowledgeResponseContract, planKnowledgeGapClarification, planActionOutcome
  });
})();
