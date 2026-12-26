(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MAX_TEXT = 420;
  const SESSION_STORAGE_KEY = "knowcraft-dialogue-session-v1";
  function getDialogueSession() {
    try {
      let value = localStorage.getItem(SESSION_STORAGE_KEY);
      if (!value) {
        value = globalThis.crypto?.randomUUID?.() || (Date.now() + "-" + Math.random().toString(36).slice(2));
        localStorage.setItem(SESSION_STORAGE_KEY, value);
      }
      return value;
    } catch (_) {
      return globalThis.crypto?.randomUUID?.() || (Date.now() + "-" + Math.random().toString(36).slice(2));
    }
  }
  const sessionId = getDialogueSession();
  function submitDialogueClaims(turn, facts, sessionId) {
    const claims = facts.filter(fact => fact.sourceTurn === turn.timestamp).map(fact => ({
      ...fact,
      sourceMessageId: turn.id,
      sourceSpeaker: "user",
      sourceOrigin: "dialogue",
      sourceRecordedAt: turn.createdAt,
      originalText: turn.text,
      correctedText: turn.text
    }));
    if (!claims.length) return;
    const submission_id = sessionId + ":" + turn.timestamp;
    fetch("/api/assistant/dialogue-claims", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submission_id, claims })
    }).then(response => {
      if (!response.ok) throw new Error("Dialogue claim submission failed: " + response.status);
    }).catch(error => console.error("[Knowcraft assistant]", error));
  }

  function buildLearningItems(message, analysis = {}) {
    const source = message?.source || {};
    const provenance = source.provenance || {};
    const text = String(source.text || analysis?.source?.text || "").trim();
    const meaning = message?.meaning || {};
    const items = [];
    const add = (kind, content, metadata = {}) => {
      if (content === null || content === undefined) return;
      items.push({
        id: String(metadata.id || ("learning-" + items.length)),
        kind,
        content: cloneLearningValue(content),
        source: {
          channel: "dialogue",
          origin: String(provenance.origin || "dialogue"),
          turnId: String(provenance.turnId || message?.id || ""),
          speaker: String(provenance.speaker || "user")
        },
        context: metadata.context || null
      });
    };
    // Keep the complete utterance as the primary learning unit. Typed items
    // supplement it; they never replace or fragment the original episode.
    add("utterance", { text, speechAct: analysis?.discourse?.speechAct
      || message?.interpretation?.speechAct || null });
    const acts = Array.isArray(message?.dialogue?.acts) ? message.dialogue.acts : [];
    acts.forEach((act, index) => add("dialogue-act", act, { id: act?.id || ("act-" + index) }));
    for (const [kind, values] of [
      ["entity-mention", meaning.entities],
      ["concept-mention", meaning.concepts],
      ["semantic-relation", meaning.relations],
      ["unresolved-semantic-fragment", meaning.unresolved],
      ["semantic-role", analysis?.semanticRoles || message?.syntax?.semanticRoles]
    ]) {
      (Array.isArray(values) ? values : []).forEach((value, index) =>
        add(kind, value, { id: value?.id || (kind + "-" + index) }));
    }
    if (message?.syntax || analysis?.syntax) add("syntactic-structure",
      message?.syntax || analysis.syntax);
    if (analysis?.intent) add("intent-interpretation", analysis.intent);
    if (analysis?.dialogueIntent) add("dialogue-intent", analysis.dialogueIntent);
    if (analysis?.taskResolution) add("task-resolution", analysis.taskResolution);
    if (analysis?.contextResolution) add("context-resolution", analysis.contextResolution);
    if (Array.isArray(analysis?.semanticAmbiguities)) {
      analysis.semanticAmbiguities.forEach((item, index) =>
        add("semantic-ambiguity", item, { id: "ambiguity-" + index }));
    }
    const textCorrections = Array.isArray(source.corrections) ? source.corrections : [];
    textCorrections.forEach((correction, index) =>
      add("text-normalization", correction, { id: correction?.id || ("text-normalization-" + index) }));
    const discourse = analysis?.discourse || {};
    const discourseAct = String(discourse.speechAct || message?.interpretation?.speechAct || "");
    const isSemanticRevision = ["Correction", "Clarification"].includes(discourseAct)
      || ["correct-prior-content", "clarify-prior-content"].includes(String(discourse.function || ""));
    if (isSemanticRevision) {
      const targetTurnId = discourse.linkedTurn
        ?? message?.context?.discourse?.linkedTurn ?? null;
      const targetTurn = targetTurnId == null ? null
        : root.conversationMemory?.getTurnByTimestamp?.(targetTurnId) || null;
      const history = targetTurnId == null ? []
        : root.conversationMemory?.getRevisionHistory?.(targetTurnId) || [];
      const revision = {
        id: "revision:" + String(provenance.turnId || message?.id || ""),
        relation: "corrects",
        kind: discourseAct === "Clarification" ? "clarification" : "correction",
        sourceTurnId: String(provenance.turnId || message?.id || ""),
        targetTurnId: targetTurnId == null ? null : String(targetTurnId),
        targetRole: targetTurn?.role || "assistant",
        targetText: targetTurn?.text || null,
        supersedesRevisionId: history.length ? history[history.length - 1].id : null,
        revisionNumber: history.length + 1,
        status: targetTurnId == null ? "unlinked" : "active",
        preservesPrevious: true
      };
      add("semantic-revision", {
        text, targetTurnId: revision.targetTurnId, targetText: revision.targetText,
        relation: revision.relation, kind: revision.kind
      }, { id: revision.id });
    }
    return items;
  }

  async function submitSemanticRecord(message, analysis = {}, requestId = null) {
    const source = message?.source || {};
    const provenance = source.provenance || {};
    const correctedText = String(source.text || analysis?.source?.text || "").trim();
    if (!correctedText) return { stored: false, reason: "missing-corrected-text" };
    const turnId = String(provenance.turnId || message?.id || requestId || analysis?.requestId || "").trim();
    if (!turnId) throw new Error("Semantic dialogue record requires a stable turn id.");
    const cloneSemanticValue = value => {
      if (value === undefined) return null;
      try { return JSON.parse(JSON.stringify(value)); }
      catch (_) { return null; }
    };
    const fullMessage = cloneSemanticValue(message);
    const fullAnalysis = cloneSemanticValue(analysis) || {};
    const dialogueActs = Array.isArray(message?.dialogue?.acts) ? message.dialogue.acts : [];
    const meaning = message?.meaning && typeof message.meaning === "object" ? message.meaning : {};
    const semanticRecord = {
      schema: "knowcraft.dialogue-semantic-record",
      schemaVersion: 2,
      recordType: "learning-episode",
      source: {
        text: correctedText,
        provenance: cloneSemanticValue(provenance) || {},
        corrections: Array.isArray(source.corrections) ? cloneSemanticValue(source.corrections) || [] : []
      },
      // Preserve the complete parser output. A partial or unresolved parse is
      // still a learning episode and must remain available for later context.
      message: fullMessage,
      analysis: fullAnalysis,
      learning: {
        schema: "knowcraft.dialogue-learning-content",
        schemaVersion: 1,
        text: correctedText,
        speaker: String(provenance.speaker || "user"),
        speechAct: analysis?.discourse?.speechAct || message?.interpretation?.speechAct || null,
        dialogueActs: cloneSemanticValue(dialogueActs) || [],
        meaning: cloneSemanticValue(meaning) || {},
        syntax: cloneSemanticValue(message?.syntax || analysis?.syntax) || {},
        semanticRoles: cloneSemanticValue(analysis?.semanticRoles || message?.syntax?.semanticRoles) || [],
        entities: cloneSemanticValue(meaning.entities) || [],
        relations: cloneSemanticValue(meaning.relations) || [],
        unresolved: cloneSemanticValue(meaning.unresolved) || [],
        intent: cloneSemanticValue(analysis?.intent) || null,
        dialogueIntent: cloneSemanticValue(analysis?.dialogueIntent) || null,
        taskResolution: cloneSemanticValue(analysis?.taskResolution) || null,
        contextResolution: cloneSemanticValue(analysis?.contextResolution) || null,
        semanticAmbiguities: cloneSemanticValue(analysis?.semanticAmbiguities) || [],
        // Typed learning items preserve every speech act without promoting it
        // to a verified fact. Semantic corrections form append-only revisions.
        items: buildLearningItems(message, analysis),
        revision: (() => {
          const discourse = analysis?.discourse || {};
          const speechAct = String(discourse.speechAct || message?.interpretation?.speechAct || "");
          if (!["Correction", "Clarification"].includes(speechAct)
            && !["correct-prior-content", "clarify-prior-content"].includes(String(discourse.function || ""))) return null;
          const targetTurnId = discourse.linkedTurn ?? message?.context?.discourse?.linkedTurn ?? null;
          const targetTurn = targetTurnId == null ? null
            : root.conversationMemory?.getTurnByTimestamp?.(targetTurnId) || null;
          const history = targetTurnId == null ? []
            : root.conversationMemory?.getRevisionHistory?.(targetTurnId) || [];
          return {
            id: "revision:" + turnId,
            relation: "corrects",
            kind: speechAct === "Clarification" ? "clarification" : "correction",
            sourceTurnId: turnId,
            targetTurnId: targetTurnId == null ? null : String(targetTurnId),
            targetRole: targetTurn?.role || "assistant",
            targetText: targetTurn?.text || null,
            supersedesRevisionId: history.length ? history[history.length - 1].id : null,
            revisionNumber: history.length + 1,
            status: targetTurnId == null ? "unlinked" : "active",
            preservesPrevious: true
          };
        })(),
        capturedAt: new Date().toISOString()
      }
    };
    const response = await fetch("/api/assistant/dialogue-memory/semantic", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: sessionId,
        turn_id: turnId,
        semantic_record: semanticRecord
      })
    });
    if (!response.ok) throw new Error("Semantic dialogue record persistence failed: " + response.status);
    const stored = await response.json();
    root.conversationMemory?.rememberSemanticRecord?.({
      turnId, semanticRecord, createdAt: stored.created_at || new Date().toISOString()
    });
    return { ...stored, turnId };
  }

  async function submitObservationEpisode(observations, context = {}) {
    const items = (Array.isArray(observations) ? observations : []).map((observation, index) => ({
      id: "game-observation-" + index,
      kind: "game-observation",
      content: cloneLearningValue(observation),
      source: { channel: "game-observation", author: "Комплекс" }
    }));
    if (!items.length) return { stored: false, reason: "empty-observation-batch" };
    const activityId = String(context.activityId || context.eventId || Date.now());
    const turnId = "game-observation:" + activityId;
    const capturedAt = new Date().toISOString();
    const text = "Игровые наблюдения: " + items.map(item => String(item.content?.event || "событие")).join(", ");
    const semanticRecord = {
      schema: "knowcraft.dialogue-semantic-record",
      schemaVersion: 2,
      recordType: "learning-episode",
      source: {
        text,
        provenance: {
          turnId, speaker: "Комплекс", origin: "game-observation",
          sourceType: "aggregated-world-events", recordedAt: capturedAt
        },
        corrections: []
      },
      message: {
        source: { text, provenance: { turnId, speaker: "Комплекс", origin: "game-observation" } },
        dialogue: { acts: [] },
        meaning: { entities: [], concepts: [], relations: [], unresolved: [] },
        observation: cloneLearningValue(observations)
      },
      analysis: { source: { text }, observationContext: cloneLearningValue(context) || {} },
      learning: {
        schema: "knowcraft.dialogue-learning-content",
        schemaVersion: 1,
        text, speaker: "Комплекс", speechAct: "observation",
        dialogueActs: [], meaning: { entities: [], concepts: [], relations: [], unresolved: [] },
        syntax: {}, semanticRoles: [], entities: [], relations: [], unresolved: [],
        intent: null, dialogueIntent: null, taskResolution: null,
        contextResolution: cloneLearningValue(context) || {},
        semanticAmbiguities: [], items, capturedAt
      }
    };
    const response = await fetch("/api/assistant/dialogue-memory/semantic", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, turn_id: turnId, semantic_record: semanticRecord })
    });
    if (!response.ok) throw new Error("Game observation learning episode persistence failed: " + response.status);
    const stored = await response.json();
    root.conversationMemory?.rememberSemanticRecord?.({
      turnId, semanticRecord, createdAt: stored.created_at || capturedAt
    });
    return { ...stored, turnId, itemCount: items.length };
  }

  function cloneLearningValue(value) {
    if (value === undefined) return null;
    try { return JSON.parse(JSON.stringify(value)); }
    catch (_) { return null; }
  }

  async function submitBehaviorRule(analysis, requestId = null) {
    const message = analysis?.message;
    const discourse = analysis?.discourse || {};
    const source = message?.source || {};
    const provenance = source.provenance || {};
    const instruction = String(source.text || analysis?.source?.text || "").trim();
    const actions = Array.isArray(message?.outcomes?.actions) ? message.outcomes.actions : [];
    const unresolved = Array.isArray(message?.meaning?.unresolved) ? message.meaning.unresolved : [];

    if (!instruction) return { stored: false, reason: "missing-corrected-instruction" };
    if (discourse.speechAct !== "Directive" || discourse.target !== "assistant"
      || !["command", "request-action"].includes(discourse.function)) {
      return { stored: false, reason: "not-an-assistant-behavior-directive" };
    }
    if (actions.length || analysis?.intent?.execution === true) {
      return { stored: false, reason: "directive-routed-to-action-execution" };
    }
    if (unresolved.length || discourse.status !== "resolved") {
      return { stored: false, reason: "directive-semantics-unresolved" };
    }

    const turnId = String(provenance.turnId || message?.id || requestId || "").trim();
    if (!turnId) return { stored: false, reason: "missing-source-turn-id" };
    const syntax = message?.syntax || {};
    const rule = {
      schema: "knowcraft.behavior-rule",
      schemaVersion: 1,
      kind: "assistant-behavior-directive",
      instruction: instruction.slice(0, 2000),
      scope: { type: "assistant-behavior", domain: "general" },
      effect: { type: "follow-directive" },
      semantic: {
        speechAct: discourse.speechAct,
        function: discourse.function,
        syntax: {
          status: syntax.status || null,
          construction: syntax.construction || null,
          predicate: syntax.details?.predicate || null,
          arguments: Array.isArray(syntax.details?.arguments) ? syntax.details.arguments : [],
          semanticRoles: Array.isArray(syntax.semanticRoles) ? syntax.semanticRoles : []
        },
        intent: analysis?.intent ? {
          action: analysis.intent.action || null,
          status: analysis.intent.status || null
        } : null
      }
    };
    const response = await fetch("/api/assistant/dialogue-memory/behavior-rules", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: sessionId, turn_id: turnId, rule })
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.detail || "Не удалось сохранить поведенческое правило.");
    }
    return { stored: true, ...(await response.json()) };
  }

  async function loadBehaviorRules() {
    const response = await fetch("/api/assistant/dialogue-memory/behavior-rules?session_id="
      + encodeURIComponent(sessionId), { credentials: "same-origin" });
    if (!response.ok) throw new Error("Не удалось загрузить поведенческие правила.");
    const payload = await response.json();
    return Array.isArray(payload.rules) ? payload.rules : [];
  }

  async function submitSemanticClaims(message) {
    const provenance = message?.source?.provenance || {};
    const meaning = message?.meaning || {};
    // Only explicitly represented assertion acts may enter the separate
    // attributed-dialogue claim queue. Questions, commands, assumptions,
    // conditionals and unresolved acts remain in SemanticMessage.dialogue.acts.
    const acts = Array.isArray(message?.dialogue?.acts) ? message.dialogue.acts : [];
    const claims = acts.filter(act => act?.type === "assertion" && act.proposition?.complete)
      .map(act => ({
        ...act.proposition,
        id: act.id,
        kind: "semantic-relation",
        speechAct: "assertion",
        assertion: true,
        evidence: { text: act.text, start: 0, end: act.text.length },
        provenance: act.provenance
      }));
    const mentionById = new Map();
    for (const mention of [...(meaning.entities || []), ...(meaning.concepts || [])]) {
      if (mention?.conceptId && mention.surface) mentionById.set(mention.conceptId, mention.surface);
    }
    // This is an attributed dialogue-claim queue, not the canonical knowledge
    // store. Only complete assertion acts are submitted; other dialogue acts
    // remain persisted in the SemanticMessage without being promoted.
    const eligibleClaims = claims.map(claim => ({
      ...claim,
      resolvedSubject: String(claim?.subject || mentionById.get(claim?.subjectConceptId) || "").trim(),
      resolvedObject: String(claim?.object || mentionById.get(claim?.objectConceptId) || "").trim()
    })).filter(claim =>
      claim && ["assertion", "hypothesis"].includes(claim.speechAct)
      && claim.assertion !== false
      && claim.resolvedSubject && claim.resolvedObject
      && String(claim.predicate || "").trim()
    );
    const submissions = eligibleClaims.slice(0, 32).map(claim => ({
      text: String(claim.evidence?.text || message.source.text || "").slice(0, MAX_TEXT),
      kind: claim.kind || "claim",
      subject: claim.resolvedSubject.slice(0, 180),
      predicate: String(claim.predicate || "related_to").slice(0, 160),
      value: claim.resolvedObject.slice(0, MAX_TEXT),
      polarity: claim.polarity === "negative" ? "negative" : "positive",
      temporalScope: "unspecified",
      sourceTurn: null,
      references: [],
      semanticClaimId: String(claim.id || "").slice(0, 120) || null,
      speechAct: claim.speechAct,
      subjectConceptId: String(claim.subjectConceptId || "").slice(0, 180) || null,
      objectConceptId: String(claim.objectConceptId || "").slice(0, 180) || null,
      sourceMessageId: String(provenance.turnId || message.id || "").slice(0, 120) || null,
      sourceSpeaker: String(provenance.speaker || "user").slice(0, 40),
      sourceOrigin: String(provenance.origin || "conversation").slice(0, 80),
      sourceRecordedAt: String(provenance.recordedAt || "").slice(0, 40) || null,
      originalText: String(message.source.text || "").slice(0, MAX_TEXT),
      correctedText: String(message.source.text || "").slice(0, MAX_TEXT)
    }));
    if (!submissions.length) return {
      submitted: 0, reason: "no-eligible-semantic-claims",
      extracted: claims.length, eligible: eligibleClaims.length
    };
    const submissionId = sessionId + ":semantic:" + String(provenance.turnId || message.id || Date.now());
    const response = await fetch("/api/assistant/dialogue-claims", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submission_id: submissionId, claims: submissions })
    });
    if (!response.ok) throw new Error("Semantic dialogue claim submission failed: " + response.status);
    const queueResult = await response.json();

    // Evidence matching and proof admission are intentionally deferred.
    // The dialogue episode and its typed learning items are already retained.
    return {
      submitted: submissions.length, submissionId, queue: queueResult,
      evidence: { submitted: 0, reason: "verification-system-deferred" },
      extracted: claims.length, eligible: eligibleClaims.length
    };
  }

  async function recallClaims(subject, predicate = null) {
    const response = await fetch("/api/assistant/dialogue-recall", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, predicate, limit: 20 })
    });
    if (!response.ok) throw new Error("Dialogue recall failed: " + response.status);
    const result = await response.json();
    // Claims remain assertions with provenance; recall does not verify them.
    return { claims: Array.isArray(result.claims) ? result.claims : [], hasMore: !!result.has_more };
  }

  async function submitLogicalProposition(proposition, semanticMessage) {
    if (!proposition || proposition.kind !== "FACT" || !proposition.atom) return { stored: false, reason: "unsupported-proposition" };
    const provenance = semanticMessage?.source?.provenance || {};
    const turnId = String(provenance.turnId || Date.now());
    const submissionId = sessionId + ":logic:" + turnId;
    const response = await fetch("/api/assistant/dialogue-claims", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        submission_id: submissionId,
        claims: [{
          text: String(semanticMessage?.source?.text || proposition.display).slice(0, MAX_TEXT),
          kind: "logical-proposition",
          subject: proposition.atom.subject,
          predicate: proposition.atom.predicate,
          value: proposition.atom.value,
          polarity: proposition.atom.polarity,
          temporalScope: proposition.atom.temporalScope,
          sourceTurn: null,
          references: [],
          semanticClaimId: "logic:" + turnId,
          speechAct: "assertion",
          sourceMessageId: turnId,
          sourceSpeaker: provenance.speaker || "user",
          sourceOrigin: provenance.origin || "conversation",
          sourceRecordedAt: provenance.recordedAt || new Date().toISOString(),
          originalText: String(semanticMessage?.source?.text || proposition.display).slice(0, MAX_TEXT),
          correctedText: String(semanticMessage?.source?.text || proposition.display).slice(0, MAX_TEXT)
        }]
      })
    });
    if (!response.ok) throw new Error("Logical proposition submission failed: " + response.status);
    return { stored: true, submissionId, epistemicStatus: "reported_unverified" };
  }

  async function queryLogicalProposition(proposition) {
    if (!proposition?.atom) return { match: null, reason: "unsupported-query" };
    const result = await recallClaims(proposition.atom.subject, proposition.atom.predicate);
    const match = result.claims.find(claim => {
      const value = claim.value && typeof claim.value === "object" ? claim.value.value : claim.value;
      const polarity = claim.value && typeof claim.value === "object" ? claim.value.polarity : "positive";
      return String(value || "").toLocaleLowerCase("ru") === proposition.atom.value
        && (polarity || "positive") === proposition.atom.polarity;
    }) || null;
    return { match, claims: result.claims.length, hasMore: result.hasMore };
  }

  root.dialogueKnowledge = Object.freeze({
    recallClaims, submitDialogueClaims, submitSemanticRecord, submitSemanticClaims, submitObservationEpisode,
    submitBehaviorRule, loadBehaviorRules, submitLogicalProposition, queryLogicalProposition
  });
})();
