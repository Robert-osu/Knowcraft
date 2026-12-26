/*
 * Единый контракт ответа Комплекса.
 * Оборачивает существующие планы, не подменяя их содержимое и не создавая
 * отдельный источник семантики. Контракт связывает цель, содержание,
 * происхождение, эпистемические ограничения, реализацию и доставку.
 */
(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const SCHEMA = "knowcraft.communicative-response-plan";
  const VERSION = 1;
  const REALIZATION_STATES = new Set([
    "not-started", "pending", "realized", "unsupported", "failed", "clarification-required"
  ]);
  const DELIVERY_STATES = new Set(["not-required", "pending", "delivered", "suppressed", "failed"]);

  function object(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function array(value) {
    return Array.isArray(value) ? value : [];
  }

  function clone(value) {
    if (value === undefined) return null;
    return JSON.parse(JSON.stringify(value));
  }

  function unique(values) {
    return [...new Set(array(values).filter(value =>
      typeof value === "string" && value.trim()
    ))];
  }

  function inferSourceChannels(plan) {
    const allowed = new Set(root.knowledgeSchema?.provenanceChannels || [
      "game_observation", "dialogue", "preloaded_knowledge"
    ]);
    const channels = [];
    for (const item of array(plan?.grounding?.provenance)) {
      const candidates = [
        item?.channel, ...(Array.isArray(item?.channels) ? item.channels : []),
        item?.source?.channel, ...(Array.isArray(item?.source?.channels) ? item.source.channels : [])
      ];
      for (const channel of candidates) if (allowed.has(channel)) channels.push(channel);
    }
    for (const claim of array(plan?.content?.claims)) {
      const provenance = claim?.provenance || claim?.source;
      const candidates = [
        claim?.source?.channel, claim?.sourceChannel, claim?.provenance?.channel,
        ...(Array.isArray(provenance?.channels) ? provenance.channels : [])
      ];
      for (const channel of candidates) if (allowed.has(channel)) channels.push(channel);
    }
    return unique(channels);
  }

  function create({ plan = null, analysis = null, context = {}, route = "dialogue" } = {}) {
    const sourcePlan = object(plan);
    const semanticMessage = object(analysis?.message);
    const source = object(semanticMessage.source || analysis?.source);
    const interpretation = object(semanticMessage.interpretation);
    const semanticContext = object(semanticMessage.context);
    const syntax = object(analysis?.message?.syntax);
    const grammar = object(analysis?.message?.grammar);
    const dialogue = object(sourcePlan.context?.dialogue || semanticContext.discourse);
    const content = object(sourcePlan.content);
    const grounding = object(sourcePlan.grounding);
    const contextPolicy = object(sourcePlan.contextPolicy);
    const factIds = unique([
      ...array(grounding.factIds),
      ...array(grounding.provenance).filter(value => typeof value === "string"),
      ...array(content.claims).map(claim => claim?.factId)
    ]);
    const epistemicStatus = content.epistemicStatus || grounding.status || "unknown";
    const hasContent = Boolean(plan && Object.keys(content).length);
    const unresolved = [
      ...array(content.unresolved),
      ...array(analysis?.meaning?.unresolved),
      ...array(analysis?.message?.meaning?.unresolved),
      ...array(context?.unresolvedReferences)
    ];
    const sourceText = String(source.text || analysis?.source?.text || "").trim();
    const sourceProvenance = [
      ...array(grounding.provenance),
      ...array(content.claims).map(claim => claim?.provenance || claim?.source).filter(Boolean)
    ];
    const epistemicRules = root.knowledgeSchema?.epistemicPolicy?.(epistemicStatus, sourceProvenance)
      || {
        status: epistemicStatus,
        mayAssertAsFact: epistemicStatus === "verified",
        requiresAttribution: false,
        requiresUncertaintyFraming: epistemicStatus !== "verified"
      };

    return {
      schema: SCHEMA,
      version: VERSION,
      id: String(analysis?.message?.id || analysis?.turnId || sourcePlan.intent?.id || ""),
      route: String(route || "dialogue"),
      status: hasContent ? "planned" : "blocked",
      semanticMessage: {
        schema: semanticMessage.schema || null,
        schemaVersion: semanticMessage.schemaVersion || null,
        id: semanticMessage.id || analysis?.message?.id || null
      },
      source: {
        correctedText: sourceText,
        turnId: source.provenance?.turnId || analysis?.turnId || null,
        speechAct: interpretation.speechAct || analysis?.discourse?.speechAct || sourcePlan.sourceSpeechAct || null,
        intent: clone(analysis?.intent || null)
      },
      goal: {
        id: sourcePlan.communicativeGoal || sourcePlan.intent?.action || null,
        speechAct: sourcePlan.responseAct || sourcePlan.act || null,
        dialogueMove: dialogue.move || sourcePlan.content?.dialogueMove || null,
        target: sourcePlan.content?.target || null
      },
      content: {
        kind: content.kind || null,
        semantic: clone(sourcePlan),
        sourcePlanSchema: sourcePlan.schema || null
      },
      context: {
        topic: sourcePlan.context?.topic || context.topic || null,
        relation: dialogue.move || dialogue.relation || null,
        linkedTurnId: dialogue.sourceTurn || dialogue.promptTurn || null,
        pendingPrompt: clone(context.pendingPrompt || semanticContext.discourse?.dialogueState?.pendingPrompt || null),
        semanticMessageId: semanticMessage.id || null,
        unresolvedReferences: clone(semanticContext.unresolvedReferences || unresolved)
      },
      grounding: {
        status: grounding.status || "not-available",
        factIds,
        provenance: clone(array(grounding.provenance)),
        sourceChannels: inferSourceChannels(sourcePlan)
      },
      epistemic: {
        ...epistemicRules,
        status: epistemicRules.status || "unknown",
        mayAssertAsFact: epistemicRules.mayAssertAsFact === true
          && contextPolicy.mayPresentAsFact !== false,
        requiresAttribution: epistemicRules.requiresAttribution === true
          || contextPolicy.requiresUserAttribution === true,
        requiresUncertaintyFraming: epistemicRules.requiresUncertaintyFraming === true
          || contextPolicy.requiresUncertaintyFraming === true
      },
      realization: {
        language: "ru",
        engine: "gf-rgl",
        status: hasContent ? "pending" : "unsupported",
        requirements: {
          syntaxStatus: syntax.status || null,
          syntaxCategory: syntax.category || null,
          construction: syntax.construction || null,
          grammarSource: analysis?.grammar?.source || grammar.source || null,
          grammarRuntime: analysis?.grammar?.runtime || grammar.runtime || null,
          grammarVersion: analysis?.grammar?.adapterVersion || null,
          coverageLoaded: (analysis?.grammar?.coverageLoaded ?? grammar.coverageLoaded) === true
        },
        utterance: null,
        diagnostics: clone(syntax.diagnostics || [])
      },
      delivery: {
        required: true,
        channel: "assistant-dialogue",
        status: "pending"
      },
      diagnostics: []
    };
  }

  function validate(value) {
    const errors = [];
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { valid: false, errors: ["plan must be an object"] };
    }
    if (value.schema !== SCHEMA) errors.push("schema mismatch");
    if (value.version !== VERSION) errors.push("unsupported version");
    if (!value.source || typeof value.source.correctedText !== "string") errors.push("source.correctedText must be a string");
    if (!value.goal || typeof value.goal !== "object") errors.push("goal must be an object");
    if (!value.content || typeof value.content !== "object") errors.push("content must be an object");
    if (!value.grounding || !Array.isArray(value.grounding.factIds)
      || !Array.isArray(value.grounding.provenance)) errors.push("grounding collections are invalid");
    if (!value.epistemic || typeof value.epistemic.mayAssertAsFact !== "boolean"
      || typeof value.epistemic.requiresAttribution !== "boolean"
      || typeof value.epistemic.requiresUncertaintyFraming !== "boolean") {
      errors.push("epistemic policy is invalid");
    }
    if (!value.realization || !REALIZATION_STATES.has(value.realization.status)) {
      errors.push("realization status is invalid");
    }
    if (!value.delivery || !DELIVERY_STATES.has(value.delivery.status)) errors.push("delivery status is invalid");
    return { valid: errors.length === 0, errors };
  }

  function recordRealization(plan, result) {
    const next = clone(plan);
    if (!next || next.schema !== SCHEMA) throw new TypeError("A CommunicativeResponsePlan is required.");
    const text = String(result?.text || "").trim();
    next.realization.status = text ? "realized"
      : result?.unsupported === true ? "unsupported" : "failed";
    next.realization.utterance = text || null;
    next.realization.diagnostics = clone(array(result?.diagnostics));
    next.status = text ? "realized" : next.realization.status;
    return next;
  }

  function recordOutcome(plan, outcome = {}) {
    const next = clone(plan);
    if (!next || next.schema !== SCHEMA) throw new TypeError("A CommunicativeResponsePlan is required.");
    const decision = String(outcome.decision || "");
    if (decision === "answer" || decision === "generated") {
      const text = String(outcome.text || "").trim();
      next.realization.status = text ? "realized" : "failed";
      next.realization.utterance = text || null;
      next.status = text ? "realized" : "failed";
    } else if (decision === "request_unverified_consent" || decision === "clarification_required") {
      next.realization.status = "clarification-required";
      next.status = "clarification-required";
    } else {
      next.realization.status = "unsupported";
      next.status = "blocked";
    }
    if (outcome.reason) next.diagnostics.push({
      stage: "response-decision", code: String(outcome.reason)
    });
    return next;
  }

  function recordDelivery(plan, status = "delivered") {
    const next = clone(plan);
    if (!next || next.schema !== SCHEMA) throw new TypeError("A CommunicativeResponsePlan is required.");
    if (!DELIVERY_STATES.has(status)) throw new TypeError("Invalid response delivery status: " + status);
    next.delivery.status = status;
    next.status = status === "delivered" ? "delivered"
      : status === "failed" ? "delivery-failed" : next.status;
    return next;
  }

  root.communicativeResponsePlan = Object.freeze({
    schema: SCHEMA,
    version: VERSION,
    create,
    validate,
    recordRealization,
    recordOutcome,
    recordDelivery
  });
})();
