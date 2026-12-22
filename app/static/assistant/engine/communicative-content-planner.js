// TODO(audit 2026-12-21): Расширять прагматическую модель за пределы лексических
// маркеров; verified/mayPresentAsFact не означают абсолютную истинность.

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

  async function plan(analysis, context = {}, knowledge = null) {
    const speechAct = analysis?.discourse?.speechAct;
    const dialogueMove = resolveDialogueMove(analysis, context);
    const responseActs = {
      Gratitude: "gratitude-response",
      Farewell: "reciprocal-farewell",
      Statement: "acknowledgement-response",
      Agreement: "agreement-response",
      Acknowledgement: "acknowledgement-response",
      Objection: "objection-response",
      Correction: "correction-response",
      Clarification: "clarification-response",
      TopicChange: "topic-change-response",
      Continuation: "continuation-response"
    };
    if (speechAct !== "Greeting") {
      const responseAct = dialogueMove.move === "answer-to-prompt"
        ? (speechAct === "Agreement" ? "agreement-response" : "acknowledgement-response")
        : dialogueMove.move === "resume-prior-topic" ? "topic-change-response"
          : responseActs[speechAct];
      if (!responseAct) return null;
      const tokens = analysis?.lexical?.tokens || [];
      const incoming = tokens.flatMap(token => token.candidates || [])
        .find(candidate => candidate.partOfSpeech === "interjection") || null;
      const morphology = root.morphologyEngine;
      if (typeof morphology?.getLexicalEntries !== "function") return null;
      const incomingLexical = incoming
        ? await morphology.getLexicalEntry(incoming.lemma, "interjection") : null;
      const register = incomingLexical?.communicative?.register || "neutral";
      let candidates = await morphology.getLexicalEntries({
        partOfSpeech: "interjection", responseAct, register
      });
      if (!candidates.length) {
        candidates = await morphology.getLexicalEntries({
          partOfSpeech: "interjection", responseAct
        });
      }
      if (!candidates.length) return null;
      const selected = candidates.slice().sort((left, right) =>
        left.lemma.localeCompare(right.lemma, "ru"))[0];
      const surface = selected.paradigm?.interjection?.forms?.[0] || selected.lemma;
      return {
        schema: "knowcraft.communicative-content-plan",
        version: 1,
        communicativeGoal: "maintain-dialogue-coherence",
        responseAct,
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
      };
    }
    const tokens = analysis?.lexical?.tokens || [];
    if (tokens.length !== 1) return null;
    const incoming = tokens[0].candidates?.find(candidate =>
      candidate.partOfSpeech === "interjection");
    if (!incoming) return null;

    const morphology = root.morphologyEngine;
    if (typeof morphology?.getLexicalEntries !== "function"
      || typeof morphology?.getLexicalEntry !== "function") return null;

    const incomingLexical = await morphology.getLexicalEntry(incoming.lemma, "interjection");
    const register = incomingLexical?.communicative?.register || "informal";
    const candidates = await morphology.getLexicalEntries({
      partOfSpeech: "interjection",
      responseAct: "reciprocal-greeting",
      register
    });
    if (!candidates.length) return null;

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

    return {
      schema: "knowcraft.communicative-content-plan",
      version: 1,
      communicativeGoal: "maintain-social-contact",
      responseAct: "reciprocal-greeting",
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
    };
  }



  function planActionOutcome(intent, execution = {}, context = {}) {
    if (execution.accepted !== true) {
      return {
        schema: "knowcraft.communicative-content-plan", version: 1,
        communicativeGoal: "report-action-failure", responseAct: "report-action-failure",
        sourceSpeechAct: "Directive",
        intent: { id: intent?.id || null, action: intent?.action || null },
        content: { kind: "action-state", action: intent?.action || null, state: "rejected" },
        grounding: { status: "live-runtime", source: "agent-runtime" },
        contextPolicy: { mayPresentAsFact: true, requiresUncertaintyFraming: false }
      };
    }
    const action = intent?.action || null;
    const taskId = execution.task?.taskId ?? null;
    if (action === "mine") {
      const types = [...new Set(execution.command?.args?.types || intent.execution?.args?.types || [])]
        .filter(type => type === "crystal" || type === "rock");
      const alreadyActive = execution.alreadyActive === true;
      const target = types.length === 1 ? types[0] : "nearest-compatible-resource";
      return {
        schema: "knowcraft.communicative-content-plan", version: 1,
        communicativeGoal: alreadyActive ? "report-current-action" : "acknowledge-action-request",
        responseAct: alreadyActive ? "report-action-status" : "acknowledge-command",
        sourceSpeechAct: "Directive",
        intent: { id: intent.id || null, action, taskId },
        context: {
          topic: context.topic || "game-action:mining",
          hasDialogueHistory: Boolean(context.recent?.length),
          previousAssistantAct: context.lastAssistant?.act || null
        },
        content: {
          kind: "action-state", action,
          state: alreadyActive ? "already-active" : "accepted",
          target, resourceTypes: types, taskId,
          proposition: {
            kind: "verbal-proposition",
            predicate: alreadyActive ? "currently-performing" : "accepted-for-execution",
            subject: { name: "я", agreement: { person: 1, number: "singular", gender: "feminine" } },
            verb: { lemma: "добывать", aspect: "imperfective" },
            object: { name: target === "crystal" ? "кристалл" : target === "rock" ? "скала" : "ресурс" },
            features: { tense: alreadyActive ? "present" : "future", mood: "indicative", polarity: "positive" },
            semanticRoles: { agent: "assistant", action, patient: target }
          }
        },
        grounding: { status: "live-runtime", source: "agent-runtime", taskId },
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

  function selectedProofChildren(node) {
    const children = Array.isArray(node?.children) ? node.children : [];
    const indexes = Array.isArray(node?.relevant_children)
      ? node.relevant_children : children.map((_, index) => index);
    return indexes.filter(index => Number.isInteger(index) && index >= 0 && index < children.length)
      .map(index => children[index]);
  }

  function collectProofClaims(node, output = []) {
    if (!node || typeof node !== "object") return output;
    if (node.type === "atom") {
      const evidence = node.evidence || {};
      const factId = node.fact_id || evidence.fact_id || null;
      if (factId) output.push({
        factId,
        predicate: evidence.predicate || null,
        subject: evidence.subject || null,
        object: evidence.object || null,
        value: evidence.value ?? null,
        epistemicStatus: evidence.status || (node.truth === "true" ? "verified" : "unknown"),
        source: evidence.source || null
      });
      return output;
    }
    if (node.type === "not") return collectProofClaims(node.child, output);
    if (node.type === "causal") {
      const evidence = node.fact_evidence || {};
      if (node.fact_id) output.push({
        factId: node.fact_id,
        predicate: evidence.predicate || "causes",
        subject: evidence.subject || null,
        object: evidence.object || null,
        epistemicStatus: evidence.status || (node.truth === "true" ? "verified" : "unknown"),
        source: evidence.source || null,
        causalLink: true
      });
      collectProofClaims(node.cause, output);
      collectProofClaims(node.effect, output);
      return output;
    }
    for (const child of selectedProofChildren(node)) collectProofClaims(child, output);
    return output;
  }

  function buildTypedProofTree(node, claimsById) {
    if (!node || typeof node !== "object") return null;
    if (node.type === "atom") {
      const factId = node.fact_id || node.evidence?.fact_id || null;
      const claim = factId ? claimsById.get(factId) : null;
      if (!claim || claim.epistemicStatus !== "verified"
        || !claim.subject?.id || !claim.subject?.name
        || !claim.object?.id || !claim.object?.name
        || typeof claim.predicate !== "string" || !claim.predicate) return null;
      return {
        kind: "relation-proposition",
        predicate: claim.predicate,
        subject: { id: claim.subject.id, name: claim.subject.name },
        object: { id: claim.object.id, name: claim.object.name },
        polarity: "positive",
        factId
      };
    }
    if (node.type === "not") {
      const child = buildTypedProofTree(node.child, claimsById);
      return child ? { kind: "negation-proposition", child } : null;
    }
    if (node.type === "causal") {
      const relationFactId = node.fact_id || null;
      const relationClaim = relationFactId ? claimsById.get(relationFactId) : null;
      const cause = buildTypedProofTree(node.cause, claimsById);
      const effect = buildTypedProofTree(node.effect, claimsById);
      return cause && effect && relationClaim?.causalLink === true
        && relationClaim.epistemicStatus === "verified"
        ? { kind: "causal-proposition", cause, effect, marker: "потому что", relationFactId }
        : null;
    }
    if (node.type !== "and" && node.type !== "or") return null;
    const children = selectedProofChildren(node);
    if (!children.length) return null;
    const realizedChildren = children.map(child => buildTypedProofTree(child, claimsById));
    if (realizedChildren.some(child => !child)) return null;
    if (realizedChildren.length === 1) return realizedChildren[0];
    return {
      kind: "coordination-proposition",
      operator: node.type,
      children: realizedChildren
    };
  }

  function planKnowledgeResponse(analysis, context = {}, result = null) {
    if (analysis?.discourse?.speechAct !== "Question"
      || analysis?.intent?.action !== "retrieve_knowledge") return null;
    const answer = result?.knowledgeAnswer || {};
    const dialogueMove = resolveDialogueMove(analysis, context);
    const answerPlan = answer.answerPlan || {};
    const verifiedEntrySelection = result?.entry?.verification?.status === "verified"
      ? root.factRealizer?.selectVerifiedEntryPropositions?.(
        analysis.source?.text || "", result.entry
      ) : null;
    const runtimeSelection = answerPlan.type === "live-world-snapshot"
      ? root.factRealizer?.selectLiveWorldQuantityPropositions?.(
        analysis.source?.text || "", answerPlan.snapshot
      ) : null;
    const hasDerivedMeasurement = verifiedEntrySelection?.kind
      === "verified-entry-derived-measurement";
    const sourceParts = Array.isArray(answerPlan.sourceParts) ? answerPlan.sourceParts : [];
    const sourcePartFactIds = sourceParts.map(part =>
      part.sourceEntryId + ":knowledgeParts:" + part.partIndex
    );
    const sourceTextSelection = answerPlan.type === "verified-source-knowledge-parts"
      && answer.questionType === "knowledge-parts"
      && answer.validation?.status === "verified"
      && answer.validation?.valid === true
      && sourceParts.length > 0
      && sourceParts.every(part => typeof part.text === "string" && part.text.trim()
        && part.sourceEntryId && Number.isInteger(part.partIndex) && part.partIndex >= 0)
      && Array.isArray(answer.factProvenance)
      && answer.factProvenance.length === sourcePartFactIds.length
      && sourcePartFactIds.every((id, index) => answer.factProvenance[index] === id)
      ? {
        kind: "verified-source-knowledge-parts",
        factIds: sourcePartFactIds,
        sourceParts
      } : null;
    const assertions = Array.isArray(answerPlan.assertions) ? answerPlan.assertions : [];
    const proofClaims = collectProofClaims(answerPlan.proofTree);
    const comparisonPlan = answerPlan.type === "concept-comparison" ? answerPlan : null;
    const byFact = new Map();
    for (const claim of [...proofClaims, ...assertions.map(item => ({
      factId: item.factId || null,
      predicate: item.predicate || null,
      subjectNodeId: item.subjectNodeId || null,
      objectNodeId: item.objectNodeId || null,
      role: item.role || "primary",
      // Missing assertion status is unknown, never implicitly verified.
      epistemicStatus: item.epistemicStatus || item.status || "unknown",
      source: item.source || null
    }))]) {
      if (!claim.factId) continue;
      byFact.set(claim.factId, { ...(byFact.get(claim.factId) || {}), ...claim });
    }
    const provenance = [...new Set([
      ...(Array.isArray(answer.factProvenance)
        ? answer.factProvenance.filter(id => !(runtimeSelection
          && id === "KnowcraftGameAgent.getVisibleResources")
          && !(verifiedEntrySelection && id === result.entry?.id)) : []),
      ...(verifiedEntrySelection?.factIds || []),
      ...(runtimeSelection?.factIds || []),
      ...(sourceTextSelection?.factIds || [])
    ])];
    const validHypotheses = (Array.isArray(answerPlan.hypotheses) ? answerPlan.hypotheses : [])
      .filter(item => typeof item.inferenceType === "string" && item.inferenceType.trim()
        && item.proposition?.kind === "relation-proposition"
        && item.proposition.factId === item.derivedFactId
        && item.proposition.predicate === item.predicate
        && item.proposition.subject?.id === item.subjectNodeId
        && item.proposition.object?.id === item.objectNodeId
        && typeof item.proposition.subject?.name === "string" && item.proposition.subject.name.trim()
        && typeof item.proposition.object?.name === "string" && item.proposition.object.name.trim()
        && Array.isArray(item.basisFactIds) && item.basisFactIds.length > 0
        && item.basisFactIds.every(id => provenance.includes(id))
        && (!item.ruleFactId || (item.ruleFactVerified === true
          && item.ruleFactSource?.channel === "preloaded-knowledge"
          && item.ruleFactSource?.id === item.ruleFactId
          && provenance.includes(item.ruleFactId)
          && item.basisFactIds.includes(item.ruleFactId)))
        && (!item.derivedFactId || !provenance.includes(item.derivedFactId)));
    const hasHypotheses = validHypotheses.length > 0;
    const validConflicts = (Array.isArray(answerPlan.conflicts) ? answerPlan.conflicts : [])
      .filter(item => {
        const factIds = Array.isArray(item.factIds) ? item.factIds
          : [item.leftFactId, item.rightFactId].filter(Boolean);
        return factIds.length > 0 && factIds.every(id => provenance.includes(id));
      });
    const hasConflicts = validConflicts.length > 0;
    const provenanceStatus = answer.validation?.status === "verified"
      || answer.validation?.status === "conflicted" ? "verified"
        : answer.epistemicStatus || "supported";
    for (const factId of provenance) {
      if (!byFact.has(factId)) byFact.set(factId, {
        factId, structure: "source-fact-reference", epistemicStatus: provenanceStatus
      });
    }
    for (const conflict of validConflicts) {
      for (const claim of Array.isArray(conflict.claims) ? conflict.claims : []) {
        if (!claim.factId) continue;
        const existing = byFact.get(claim.factId) || {
          factId: claim.factId,
          structure: "source-fact-reference",
          epistemicStatus: "verified"
        };
        byFact.set(claim.factId, {
          ...existing,
          source: claim.source || existing.source || null,
          sourceEntryId: claim.sourceEntryId || existing.sourceEntryId || null
        });
      }
    }
    if (answerPlan.type === "verified-entry" && result?.entry?.verification?.status === "verified") {
      const sourceId = answerPlan.sourceEntryId || result.entry.id;
      if (sourceId === result.entry.id) {
        byFact.set(sourceId, {
          factId: sourceId,
          structure: "verified-knowledge-entry",
          epistemicStatus: "verified",
          sourceEntryId: sourceId,
          source: {
            channel: "preloaded-knowledge",
            kind: "verified-entry",
            id: sourceId
          },
          sourceChannel: "preloaded-knowledge",
          sourceType: "verified-entry",
          sourceId
        });
      }
    }
    for (const proposition of verifiedEntrySelection?.propositions || []) {
      const lineageIds = [...new Set([
        proposition.factId,
        ...(proposition.supportFactIds || []),
        proposition.ruleFactId
      ].filter(Boolean))];
      for (const factId of lineageIds) {
        const isConclusion = factId === proposition.factId;
        const isRule = factId === proposition.ruleFactId;
        byFact.set(factId, {
          factId,
          predicate: isConclusion ? (proposition.predicate || proposition.label || null) : null,
          subject: isConclusion ? proposition.subject || null : null,
          object: isConclusion ? (proposition.object || (proposition.value ?? null)) : null,
          structure: isConclusion && proposition.epistemicStatus === "inferred"
            ? "derived-measurement-conclusion" : isRule ? "verified-rule" : "verified-entry-proposition",
          epistemicStatus: isConclusion
            ? (proposition.epistemicStatus || "verified") : "verified",
          sourceEntryId: verifiedEntrySelection.sourceEntryId,
          source: {
            channel: "preloaded-knowledge",
            kind: isConclusion && proposition.epistemicStatus === "inferred"
              ? "derived-conclusion" : isRule ? "verified-rule" : "verified-fact",
            id: verifiedEntrySelection.sourceEntryId
          },
          sourceChannel: "preloaded-knowledge",
          sourceType: isConclusion && proposition.epistemicStatus === "inferred"
            ? "derived-conclusion" : isRule ? "verified-rule" : "verified-fact",
          sourceId: verifiedEntrySelection.sourceEntryId
        });
      }
    }
    for (const proposition of runtimeSelection?.propositions || []) {
      byFact.set(proposition.factId, {
        factId: proposition.factId,
        predicate: "quantity",
        value: proposition.value,
        epistemicStatus: "observed",
        source: runtimeSelection.source,
        sourceChannel: runtimeSelection.source.channel,
        sourceType: runtimeSelection.source.kind,
        sourceId: runtimeSelection.source.id
      });
    }
    for (const part of sourceTextSelection?.sourceParts || []) {
      const factId = part.sourceEntryId + ":knowledgeParts:" + part.partIndex;
      byFact.set(factId, {
        factId,
        structure: "verified-source-text",
        epistemicStatus: "verified",
        sourceEntryId: part.sourceEntryId,
        source: {
          channel: "preloaded-knowledge",
          kind: "knowledge-part",
          id: part.sourceEntryId
        },
        sourceChannel: "preloaded-knowledge",
        sourceType: "knowledge-part",
        sourceId: part.sourceEntryId
      });
    }
    const claims = [...byFact.values()];
    const verifiedProofFactIds = [...new Set(proofClaims
      .filter(claim => claim.epistemicStatus === "verified" && claim.factId)
      .map(claim => claim.factId))];
    const claimsById = new Map(proofClaims.map(claim => [claim.factId, claim]));
    const propositionTree = buildTypedProofTree(answerPlan.proofTree, claimsById);
    const propositions = [
      ...proofClaims
      .filter(claim => claim.epistemicStatus === "verified"
        && claim.factId
        && !claim.causalLink
        && claim.subject && typeof claim.subject === "object"
        && claim.object && typeof claim.object === "object"
        && claim.subject.id && claim.subject.name
        && claim.object.id && claim.object.name
        && typeof claim.predicate === "string" && claim.predicate)
      .map(claim => ({
        kind: "relation-proposition",
        predicate: claim.predicate,
        subject: { id: claim.subject.id, name: claim.subject.name },
        object: { id: claim.object.id, name: claim.object.name },
        polarity: "positive",
        factId: claim.factId
      })),
      ...(verifiedEntrySelection?.propositions || []),
      ...(runtimeSelection?.propositions || []),
      ...(sourceTextSelection?.sourceParts || []).map(part => ({
        kind: "source-text-proposition",
        text: part.text,
        factId: part.sourceEntryId + ":knowledgeParts:" + part.partIndex
      }))
    ];
    function collectTypedTreeFactIds(node, output = []) {
      if (!node || typeof node !== "object") return [...new Set(output)];
      if (node.kind === "relation-proposition" && node.factId) output.push(node.factId);
      if (node.kind === "causal-proposition" && node.relationFactId) output.push(node.relationFactId);
      if (node.kind === "negation-proposition") collectTypedTreeFactIds(node.child, output);
      if (Array.isArray(node.children)) node.children.forEach(child => collectTypedTreeFactIds(child, output));
      if (node.kind === "causal-proposition") {
        collectTypedTreeFactIds(node.cause, output);
        collectTypedTreeFactIds(node.effect, output);
      }
      return [...new Set(output)];
    }
    function collectTypedRelations(node, output = []) {
      if (!node || typeof node !== "object") return output;
      if (node.kind === "causal-proposition") {
        output.push({
          kind: "cause-effect",
          factIds: collectTypedTreeFactIds(node)
        });
        collectTypedRelations(node.cause, output);
        collectTypedRelations(node.effect, output);
      } else if (node.kind === "coordination-proposition") {
        output.push({
          kind: node.operator === "or" ? "alternative" : "conjunction",
          factIds: collectTypedTreeFactIds(node)
        });
        (node.children || []).forEach(child => collectTypedRelations(child, output));
      } else if (node.kind === "negation-proposition") {
        output.push({
          kind: "negation",
          factIds: collectTypedTreeFactIds(node)
        });
        collectTypedRelations(node.child, output);
      }
      return output;
    }
    // Construct an explicit, evidence-bound thought before producing language.
    // Facts remain independent unless the proof tree supplies a logical relation.
    const thoughtParts = propositions.map((proposition, index) => ({
      id: "part-" + index,
      kind: "grounded-proposition",
      role: index === 0 ? "primary" : "supporting",
      proposition,
      factIds: [...new Set([
        proposition.factId,
        ...(Array.isArray(proposition.supportFactIds) ? proposition.supportFactIds : []),
        proposition.ruleFactId
      ].filter(Boolean))],
      epistemicStatus: proposition.epistemicStatus || "verified"
    }));
    const proofFactIds = collectTypedTreeFactIds(propositionTree);
    const ruleSourceByFact = new Map(validHypotheses
      .filter(item => item.ruleFactId && item.ruleFactSource)
      .map(item => [item.ruleFactId, item.ruleFactSource]));
    const thought = {
      schema: "knowcraft.thought",
      version: 1,
      goal: "answer-information-request",
      status: propositionTree ? "proof-grounded" : thoughtParts.length ? "fact-grounded"
        : (hasHypotheses || hasConflicts) ? "epistemic-grounded" : "insufficient-grounding",
      question: {
        speechAct: analysis.discourse.speechAct,
        predicate: analysis.intent.predicate || null,
        correctedText: analysis.source?.text || null
      },
      premises: claims.map(claim => {
        const ruleSource = ruleSourceByFact.get(claim.factId);
        const sourceChannel = ruleSource?.channel || claim.source?.channel
          || claim.source?.sourceChannel || null;
        const sourceType = ruleSource?.kind || claim.source?.kind || claim.source?.type || null;
        const sourceId = ruleSource?.id || claim.source?.id || claim.source?.sourceId || null;
        return {
          factId: claim.factId || null,
          epistemicStatus: claim.epistemicStatus || "unknown",
          sourceEntryId: claim.sourceEntryId || claim.source?.entryId || null,
          source: claim.source || null,
          ...(sourceChannel ? { sourceChannel } : {}),
          ...(sourceType ? { sourceType } : {}),
          ...(sourceId ? { sourceId } : {})
        };
      }).filter(item => item.factId),
      parts: thoughtParts,
      logicalStructure: propositionTree ? {
        kind: propositionTree.kind,
        tree: propositionTree,
        factIds: proofFactIds
      } : null,
      relations: collectTypedRelations(propositionTree),
      inferences: [
        ...validHypotheses
          .map((item, index) => ({
          id: "inference-" + index,
          statement: typeof item.text === "string" ? item.text : null,
          type: item.inferenceType || "unspecified",
          subjectNodeId: item.subjectNodeId || null,
          predicate: item.predicate || null,
          objectNodeId: item.objectNodeId || null,
          proposition: item.proposition || null,
          status: "hypothesis",
          basisFactIds: [...new Set(item.basisFactIds)],
          ruleFactId: item.ruleFactId || null,
          ruleFactVerified: item.ruleFactVerified === true,
          ruleFactSource: item.ruleFactSource || null,
          derivedFactId: item.derivedFactId || null,
          derivationId: item.derivationId || null,
          verificationPromptId: item.verificationPromptId || null,
          mechanism: item.mechanism || null,
          scope: item.scope || null,
          conditions: Array.isArray(item.conditions) ? item.conditions : [],
          exceptions: Array.isArray(item.exceptions) ? item.exceptions : [],
          limitations: Array.isArray(item.limitations) ? item.limitations : [],
          verificationQuestion: item.verificationQuestion || null,
          verificationRequirements: Array.isArray(item.verificationRequirements)
            ? item.verificationRequirements : [],
          alternativeGroup: item.alternativeGroup || null
        })),
        ...(verifiedEntrySelection?.propositions || [])
          .filter(item => item.epistemicStatus === "inferred")
          .map(item => ({
            id: "derived-" + item.factId,
            statement: null,
            type: item.inferenceType || "verified-numeric-rule",
            proposition: item,
            status: "derived",
            basisFactIds: item.supportFactIds || [],
            ruleFactId: item.ruleFactId || null,
            ruleFactVerified: true,
            ruleFactSource: "preloaded-knowledge",
            derivedFactId: item.factId,
            formula: item.formula || null
          }))
      ],
      conflicts: validConflicts
        .map((item, index) => ({
          ...item,
          id: "conflict-" + index,
          factIds: Array.isArray(item.factIds) ? item.factIds : [],
          values: Array.isArray(item.values) ? item.values : [],
          reason: item.reason || "incompatible-claims"
        })),
      conclusion: propositionTree || (thoughtParts.length === 1 ? thoughtParts[0].proposition : null),
      limitations: [
        ...(answer.unknownParts > 0 ? ["incomplete-evidence"] : []),
        ...(hasConflicts ? ["conflicting-evidence"] : []),
        ...(hasHypotheses
          ? ["inferences-are-hypotheses-until-conclusion-is-verified"] : []),
        ...(hasDerivedMeasurement ? ["derived-measurement-is-calculated-from-verified-inputs-and-rule"] : []),
        ...(runtimeSelection ? ["live-runtime-observation"] : []),
        ...(!propositionTree && thoughtParts.length > 1
          ? ["no-proven-logical-relation-between-facts"] : [])
      ]
    };
    const discoursePlan = {
      schema: "knowcraft.discourse-plan",
      version: 1,
      move: dialogueMove.move,
      purpose: dialogueMove.responsePurpose,
      segments: thought.parts.map((part, index) => ({
        partId: part.id,
        role: part.role,
        order: index,
        function: index === 0 ? "answer-core" : "supporting-evidence",
        factIds: part.factIds
      })),
      epistemicSegments: [
        ...thought.inferences
          .filter(inference => inference.status === "hypothesis")
          .map((inference, index) => ({
            id: "inference-" + index,
            inferenceId: "inference-" + index,
            kind: "hypothesis",
            order: thought.parts.length + index,
            function: "qualified-inference",
            status: inference.status,
            factIds: inference.basisFactIds
          })),
        ...thought.conflicts
          .filter(conflict => conflict.factIds.length > 0
            && conflict.factIds.every(id => provenance.includes(id)))
          .map((conflict, index) => ({
            id: "conflict-" + index,
            conflictId: conflict.id,
            kind: "conflicting-evidence",
            order: thought.parts.length + thought.inferences.length + index,
            function: "present-evidence-conflict",
            status: "conflicting",
            factIds: conflict.factIds
          }))
      ],
      derivedSegments: thought.inferences
        .filter(inference => inference.status === "derived")
        .map((inference, index) => ({
          id: "derived-" + index,
          inferenceId: inference.id,
          kind: "derived-measurement",
          order: thought.parts.length + index,
          function: "state-calculated-value",
          factIds: [inference.derivedFactId, inference.ruleFactId, ...inference.basisFactIds]
        })),
      relation: thought.relations[0]?.kind || "independent-facts",
      conclusionFactIds: thought.conclusion?.factId ? [thought.conclusion.factId] : proofFactIds,
      followUpSegments: (Array.isArray(answerPlan.verification?.followUpQuestions)
        ? answerPlan.verification.followUpQuestions : [])
        .filter(item => typeof item === "string" && item.trim())
        .slice(0, 1)
        .map((question, index) => ({
          id: "verification-" + index,
          kind: "verification-question",
          order: thought.parts.length + thought.inferences.length
            + thought.conflicts.length + index,
          function: "request-verification",
          text: question,
          source: "preloaded-knowledge"
        }))
    };
    const representedFactIds = collectTypedTreeFactIds(propositionTree);
    const propositionCoverage = {
      expectedFactIds: verifiedProofFactIds,
      representedFactIds,
      complete: Boolean(propositionTree)
        && verifiedProofFactIds.length > 0
        && verifiedProofFactIds.length === representedFactIds.length
        && verifiedProofFactIds.every(id => representedFactIds.includes(id))
    };
    if (comparisonPlan) {
      for (const item of [...(comparisonPlan.shared || []), ...(comparisonPlan.different || [])]) {
        for (const factId of item.factIds || []) byFact.set(factId, {
          ...(byFact.get(factId) || {}),
          factId, structure: "paired-comparison-assertion", propertyKey: item.key, epistemicStatus: "verified"
        });
      }
      claims.splice(0, claims.length, ...byFact.values());
    }
    const dialogueClaim = result?.dialogueClaim || null;
    const unverified = answer.unverified === true
      || answer.epistemicStatus === "unverified-dialogue-claim";
    const epistemicCounts = claims.reduce((counts, claim) => {
      const status = claim.epistemicStatus || "unknown";
      counts[status] = (counts[status] || 0) + 1;
      return counts;
    }, {});
    if (!claims.length && !dialogueClaim && !answerPlan.proofTree) return null;
    if (dialogueClaim && answerPlan.type === "dialogue-claim") {
      claims.push({
        kind: "attributed-source-statement",
        text: answerPlan.sourceText || null,
        sourceRecordId: answerPlan.sourceRecordId || dialogueClaim.id,
        sourceType: answerPlan.sourceType || dialogueClaim.source?.type || "dialogue-user-claim",
        epistemicStatus: "unverified"
      });
    }

    const verifiedClaimCount = claims.filter(claim =>
      claim.epistemicStatus === "verified" || claim.epistemicStatus === "true"
    ).length;
    const verifiedEntrySource = answerPlan.type === "verified-entry"
      && result?.entry?.verification?.status === "verified"
      && answerPlan.sourceEntryId === result.entry.id;
    const verifiedRuntimeSource = answerPlan.type === "live-world-snapshot"
      && result?.knowledgeEvidence?.decision === "answer"
      && answerPlan.snapshot?.ready === true;
    const contentKind = dialogueClaim ? "attributed-dialogue-claim"
      : comparisonPlan ? "verified-concept-comparison"
        : verifiedRuntimeSource ? "verified-runtime-snapshot"
          : verifiedEntrySelection ? "verified-entry-typed-facts"
            : sourceTextSelection ? "verified-source-text-composition"
              : answerPlan.type === "verified-entry" ? "verified-knowledge-entry"
          : claims.some(claim => claim.predicate || claim.subject || claim.subjectNodeId)
            ? "grounded-proposition-set" : "source-fact-reference-set";
    const factIds = [...new Set([
      ...claims.map(claim => claim.factId).filter(Boolean),
      ...provenance
    ])];
    return {
      schema: "knowcraft.communicative-content-plan",
      version: 1,
      communicativeGoal: "answer-information-request",
      responseAct: "answer",
      sourceSpeechAct: analysis.discourse.speechAct,
      intent: {
        id: analysis.intent.id || "knowledge-query",
        action: analysis.intent.action,
        predicate: analysis.intent.predicate || null
      },
      context: {
        topic: context?.topic || null,
        hasDialogueHistory: Boolean(context?.recent?.length),
        previousAssistantAct: context?.lastAssistant?.act || null,
        dialogue: dialogueMove
      },
      content: {
        kind: contentKind,
        dialogueMove: dialogueMove.move,
        claims,
        propositions,
        propositionTree,
        propositionCoverage,
        thought,
        discoursePlan,
        sourceType: dialogueClaim ? (dialogueClaim.source?.type || "dialogue-user-claim")
          : verifiedEntrySource ? "verified-knowledge-entry"
            : verifiedRuntimeSource ? "live-runtime-snapshot" : "knowledge-graph-or-registry",
        selectedFactIds: [
          ...(verifiedEntrySelection?.factIds || []),
          ...(runtimeSelection?.factIds || []),
          ...(sourceTextSelection?.factIds || [])
        ],
        answerPlanType: sourceTextSelection?.kind || runtimeSelection?.kind || verifiedEntrySelection?.kind || answerPlan.type || (answerPlan.proofTree ? "logical-proof"
          : assertions.length ? "graph-assertions"
            : answerPlan.epistemicStatus ? "epistemic-claim" : "fact-references"),
        comparison: comparisonPlan ? {
          entities: comparisonPlan.entities, shared: comparisonPlan.shared || [],
          different: comparisonPlan.different || [], unknown: comparisonPlan.unknown || []
        } : null,
        epistemicStatus: unverified ? "unverified"
          : hasConflicts || epistemicCounts.conflicting ? "conflicting"
            : hasHypotheses ? "hypothesis"
              : epistemicCounts.attributed ? "attributed"
                : epistemicCounts.supported ? "supported"
                  : hasDerivedMeasurement ? "derived"
                    : verifiedClaimCount ? "verified"
                      : runtimeSelection ? "observed" : (answer.epistemicStatus || "unknown"),
        epistemicCounts,
        hypotheses: hasHypotheses ? validHypotheses.map(item => ({
          inferenceType: item.inferenceType || null,
          ruleFactId: item.ruleFactId || null,
          ruleFactVerified: item.ruleFactVerified === true,
          ruleFactSource: item.ruleFactSource || null,
          basisFactIds: Array.isArray(item.basisFactIds) ? item.basisFactIds : [],
          limitations: Array.isArray(item.limitations) ? item.limitations : [],
          verificationQuestion: item.verificationQuestion || null,
          verificationRequirements: Array.isArray(item.verificationRequirements)
            ? item.verificationRequirements : [],
          alternativeGroup: item.alternativeGroup || null
        })) : [],
        verification: answerPlan.verification || null,
        conflicts: validConflicts,
        sourceRecordId: dialogueClaim?.id || null,
        recordedAt: dialogueClaim?.recorded_at || answerPlan.recordedAt || null
      },
      grounding: {
        status: unverified ? "unverified"
          : hasConflicts ? "conflicted"
            : hasHypotheses ? "hypothesis-grounded"
              : hasDerivedMeasurement ? "derived"
                : runtimeSelection ? "runtime-observed"
                  : (verifiedClaimCount || verifiedEntrySource || verifiedRuntimeSource) ? "verified"
                  : factIds.length ? "referenced-only" : "not-available",
        factIds,
        provenance: provenance.slice(),
        validation: answer.validation || null
      },
      contextPolicy: {
        mayPresentAsFact: !unverified && !hasHypotheses && !hasConflicts
          && !hasDerivedMeasurement
          && (verifiedClaimCount > 0 || verifiedEntrySource || verifiedRuntimeSource),
        requiresUncertaintyFraming: unverified || hasHypotheses || hasConflicts || hasDerivedMeasurement
          || epistemicCounts.supported > 0 || epistemicCounts.attributed > 0
          || epistemicCounts.unknown > 0
          || (verifiedClaimCount === 0 && !verifiedEntrySource && !verifiedRuntimeSource)
      }
    };
  }

  root.communicativeContentPlanner = Object.freeze({ plan, planKnowledgeResponse, planActionOutcome });
})();
