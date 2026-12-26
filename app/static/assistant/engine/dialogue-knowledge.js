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

    // A semantic relation is not evidence by itself. Only explicit evidential
    // wording opens the evidence path; ordinary assertions stay claims.
    const sourceText = String(message.source.text || "");
    const supportCue = /(?:я\s+(?:лично\s+)?(?:проверил|проверила|наблюдал|наблюдала|видел|видела|измерил|измерила)|могу подтвердить|подтверждается|по документации|в документации указано|в исходном коде видно|в логах видно|на практике проверено|вот (?:ссылка|лог|результат|доказательство))/iu;
    const refuteCue = /(?:я\s+(?:лично\s+)?(?:проверил|проверила|обнаружил|обнаружила)\s+.{0,80}(?:ошибк|неверн|опроверг)|(?:это|утверждение|факт)\s+(?:неверно|ошибочно|не подтверждается|опровергнуто)|не соответствует действительности|проверка показала обратное)/iu;
    function clauseForClaim(claim) {
      const start = Number(claim?.evidence?.start), end = Number(claim?.evidence?.end);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return "";
      const left = Math.max(sourceText.lastIndexOf(".", start - 1), sourceText.lastIndexOf("!", start - 1),
        sourceText.lastIndexOf("?", start - 1), sourceText.lastIndexOf(";", start - 1),
        sourceText.lastIndexOf("\n", start - 1)) + 1;
      const stops = [".", "!", "?", ";", "\n"].map(mark => sourceText.indexOf(mark, end)).filter(pos => pos >= 0);
      const right = stops.length ? Math.min(...stops) : sourceText.length;
      return sourceText.slice(left, right).trim();
    }
    let evidenceResult = { submitted: 0, reason: "no_claim_scoped_evidence" };
    const evidenceClaims = eligibleClaims.slice(0, 8);
    const evidenceResponses = await Promise.all(evidenceClaims.map(async claim => {
      const evidenceText = clauseForClaim(claim);
      // Evidence cues outside the clause containing this exact semantic
      // relation must never affect its stance.
      if (!evidenceText || (!supportCue.test(evidenceText) && !refuteCue.test(evidenceText))) {
        return { stored: false, reason: "no_evidence_cue_in_claim_clause" };
      }
      // Negation belongs to the extracted proposition. A refutation phrase
      // whose scope cannot be resolved by the relation parser remains unclear.
      const stance = claim.polarity === "negative" ? "refutes"
        : refuteCue.test(evidenceText) ? "unclear" : "supports";
      const evidenceResponse = await fetch("/api/assistant/dialogue-evidence/match", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject_concept_id: String(claim.subjectConceptId),
          object_concept_id: String(claim.objectConceptId),
          predicate: String(claim.predicate || ""),
          stance,
          evidence_text: evidenceText.slice(0, 3000),
          source_key: sessionId,
          source_message_id: String(provenance.turnId || message.id || ""),
          source_speaker: String(provenance.speaker || "user"),
          source_origin: String(provenance.origin || "conversation")
        })
      });
      if (!evidenceResponse.ok) throw new Error("Dialogue evidence match failed: " + evidenceResponse.status);
      return evidenceResponse.json();
    }));
    evidenceResult = {
      submitted: evidenceResponses.filter(item => item.stored).length,
      matches: evidenceResponses
    };
    return {
      submitted: submissions.length, submissionId, queue: queueResult,
      evidence: evidenceResult, extracted: claims.length, eligible: eligibleClaims.length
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
    recallClaims, submitDialogueClaims, submitSemanticRecord, submitSemanticClaims,
    submitBehaviorRule, loadBehaviorRules, submitLogicalProposition, queryLogicalProposition
  });
})();
