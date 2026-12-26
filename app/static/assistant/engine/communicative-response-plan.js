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
  const VERSION_2 = 2;
  const DECISION_STATES = new Set(["pending", "allow", "clarification-required", "reject", "not-applicable"]);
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
        mayPresentUserClaimsAsFact: contextPolicy.mayPresentUserClaimsAsFact !== false,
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

  function toV2(value, metadata = {}) {
    if (!value || value.schema !== SCHEMA || value.version !== VERSION) {
      throw new TypeError("A version 1 CommunicativeResponsePlan is required for migration.");
    }
    const source = object(value.source);
    const goal = object(value.goal);
    const content = object(value.content);
    const context = object(value.context);
    const realization = object(value.realization);
    const delivery = object(value.delivery);
    const message = object(metadata.analysis?.message);
    const semanticContext = object(message.context);
    const semanticSource = object(message.source);
    const hasSemanticContent = Boolean(content.semantic && typeof content.semantic === "object");
    const next = {
      schema: SCHEMA,
      version: VERSION_2,
      id: value.id || metadata.id || message.id || source.turnId || "",
      route: value.route || "dialogue",
      source: {
        semanticMessageId: value.semanticMessage?.id || message.id || context.semanticMessageId || null,
        correctedText: String(source.correctedText || ""),
        turnId: source.turnId || semanticSource.provenance?.turnId || null,
        speechAct: source.speechAct || null,
        intent: clone(source.intent),
        provenance: clone(source.provenance || semanticSource.provenance || {})
      },
      goal: {
        id: goal.id || null,
        responseAct: goal.responseAct || goal.speechAct || null,
        dialogueMove: goal.dialogueMove || null,
        target: clone(goal.target)
      },
      content: {
        kind: content.kind || null,
        semantic: hasSemanticContent ? clone(content.semantic) : null,
        sourcePlanSchema: content.sourcePlanSchema || null
      },
      context: {
        topic: context.topic || null,
        relation: context.relation || null,
        linkedTurnId: context.linkedTurnId || null,
        pendingPrompt: clone(context.pendingPrompt),
        references: clone(message.references || []),
        unresolvedReferences: clone(context.unresolvedReferences || []),
        dialogueState: clone(semanticContext.discourse?.dialogueState || {})
      },
      grounding: clone(value.grounding),
      epistemic: {
        ...clone(value.epistemic),
        mayPresentUserClaimsAsFact: value.epistemic?.mayPresentUserClaimsAsFact !== false,
        constraints: unique([
          ...(value.epistemic?.requiresAttribution ? ["requires-attribution"] : []),
          ...(value.epistemic?.requiresUncertaintyFraming ? ["requires-uncertainty-framing"] : []),
          ...(value.epistemic?.mayAssertAsFact === false ? ["must-not-assert-as-fact"] : []),
          ...(value.epistemic?.mayPresentUserClaimsAsFact === false ? ["must-not-present-user-claims-as-fact"] : [])
        ])
      },
      decision: {
        status: value.status === "blocked" ? "reject"
          : realization.status === "clarification-required" ? "clarification-required"
            : ["realized", "failed", "unsupported"].includes(realization.status) ? "allow" : "pending",
        reason: value.status === "blocked" ? "legacy-plan-blocked" : null,
        assessment: null
      },
      realization: {
        ...clone(realization),
        structure: null
      },
      delivery: {
        ...clone(delivery),
        receipt: null
      },
      diagnostics: clone(value.diagnostics || [])
    };
    if (value.delivery?.status === "delivered"
      && (next.realization.status !== "realized" || !String(next.realization.utterance || "").trim())) {
      next.delivery.status = "suppressed";
      next.diagnostics.push({
        stage: "v1-migration",
        code: "legacy-delivery-had-no-realized-utterance"
      });
    }
    return next;
  }

  function createV2(input = {}) {
    return toV2(create(input), input);
  }

  function validateV2(value) {
    const errors = [];
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { valid: false, errors: ["plan must be an object"] };
    }
    if (value.schema !== SCHEMA) errors.push("schema mismatch");
    if (value.version !== VERSION_2) errors.push("unsupported version");
    if (typeof value.id !== "string" || !value.id.trim()) errors.push("id must be a non-empty string");
    if (typeof value.route !== "string" || !value.route.trim()) errors.push("route must be a non-empty string");
    if (!value.source || typeof value.source.correctedText !== "string") errors.push("source.correctedText must be a string");
    if (!value.source || !Object.prototype.hasOwnProperty.call(value.source, "semanticMessageId")) errors.push("source.semanticMessageId is required");
    if (value.source?.provenance === null || typeof value.source?.provenance !== "object" || Array.isArray(value.source.provenance)) errors.push("source.provenance must be an object");
    if (value.source?.intent !== null && value.source?.intent !== undefined && (typeof value.source.intent !== "object" || Array.isArray(value.source.intent))) errors.push("source.intent must be an object or null");
    if (!value.goal || typeof value.goal !== "object" || Array.isArray(value.goal)) errors.push("goal must be an object");
    if (!value.content || typeof value.content !== "object" || Array.isArray(value.content)) errors.push("content must be an object");
    if (!value.context || typeof value.context !== "object" || Array.isArray(value.context)) errors.push("context must be an object");
    if (!Array.isArray(value.context?.references) || !Array.isArray(value.context?.unresolvedReferences)) errors.push("context reference collections are invalid");
    if (value.content?.kind !== null && typeof value.content?.kind !== "string") errors.push("content.kind must be a string or null");
    if (value.content?.semantic !== null && (typeof value.content?.semantic !== "object" || Array.isArray(value.content.semantic))) errors.push("content.semantic must be a typed plan or null");
    if (value.content?.semantic && Object.keys(value.content.semantic).length === 0) errors.push("content.semantic must not be an empty object");
    if (!value.grounding || !Array.isArray(value.grounding.factIds) || !Array.isArray(value.grounding.provenance) || !Array.isArray(value.grounding.sourceChannels)) errors.push("grounding collections are invalid");
    if (!value.epistemic || typeof value.epistemic.mayAssertAsFact !== "boolean"
      || typeof value.epistemic.mayPresentUserClaimsAsFact !== "boolean"
      || typeof value.epistemic.requiresAttribution !== "boolean"
      || typeof value.epistemic.requiresUncertaintyFraming !== "boolean"
      || !Array.isArray(value.epistemic.constraints)) errors.push("epistemic policy is invalid");
    if (!value.decision || !DECISION_STATES.has(value.decision.status)) errors.push("decision status is invalid");
    if (!value.realization || !REALIZATION_STATES.has(value.realization.status)) errors.push("realization status is invalid");
    if (value.realization?.engine !== "gf-rgl") errors.push("realization engine must be gf-rgl");
    if (value.realization?.utterance !== null && typeof value.realization?.utterance !== "string") errors.push("realization utterance must be a string or null");
    if (!Array.isArray(value.realization?.diagnostics)) errors.push("realization diagnostics must be an array");
    if (value.realization?.status === "realized" && !String(value.realization?.utterance || "").trim()) errors.push("realized response requires a non-empty utterance");
    if (!value.delivery || !DELIVERY_STATES.has(value.delivery.status)) errors.push("delivery status is invalid");
    if (typeof value.delivery?.required !== "boolean" || typeof value.delivery?.channel !== "string") errors.push("delivery contract is invalid");
    if (value.delivery?.status === "not-required" && value.delivery?.required !== false) errors.push("not-required delivery must set required=false");
    if (value.delivery?.required === false && value.delivery?.status === "pending") errors.push("optional delivery cannot remain pending");
    if (value.delivery?.status === "delivered" && (value.realization?.status !== "realized" || !String(value.realization?.utterance || "").trim())) errors.push("delivered response requires a realized non-empty utterance");
    if (value.delivery?.status === "delivered" && !["allow", "clarification-required", "not-applicable"].includes(value.decision?.status)) errors.push("delivered response requires an allowed or clarification decision");
    if (value.decision?.status === "allow" && !value.content?.semantic) errors.push("allowed response requires semantic content");
    return { valid: errors.length === 0, errors };
  }

  function validate(value) {
    if (value?.version === VERSION_2) return validateV2(value);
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
    if (next.version === VERSION_2) {
      if (!["allow", "clarification-required", "not-applicable"].includes(next.decision?.status)) {
        throw new Error("Response decision must allow realization before recording it.");
      }
      if (!["pending", "not-started"].includes(next.realization?.status)) {
        const sameResult = (next.realization?.utterance || null) === (text || null)
          && next.realization?.status === (text ? "realized" : result?.unsupported === true ? "unsupported" : "failed");
        if (sameResult) return next;
        throw new Error("Response realization is already terminal and cannot be replaced.");
      }
      next.realization.status = text ? "realized" : result?.unsupported === true ? "unsupported" : "failed";
      next.realization.utterance = text || null;
      next.realization.diagnostics = clone(array(result?.diagnostics));
      if (result?.structure !== undefined) next.realization.structure = clone(result.structure);
      if (result?.diagnostics?.length) next.diagnostics.push(...clone(result.diagnostics));
      return next;
    }
    next.realization.status = text ? "realized"
      : result?.unsupported === true ? "unsupported" : "failed";
    next.realization.utterance = text || null;
    next.realization.diagnostics = clone(array(result?.diagnostics));
    next.status = text ? "realized" : next.realization.status;
    return next;
  }

  function recordDecision(plan, decision = {}) {
    const next = clone(plan);
    if (!next || next.schema !== SCHEMA || next.version !== VERSION_2) {
      throw new TypeError("A version 2 CommunicativeResponsePlan is required.");
    }
    const value = String(decision.status || "");
    if (!DECISION_STATES.has(value)) throw new TypeError("Invalid response decision status: " + value);
    if (next.decision?.status !== "pending" && next.decision?.status !== value) {
      throw new Error("Response decision is already terminal and cannot be changed.");
    }
    if (value === "allow" && (!next.content?.semantic || !Object.keys(next.content.semantic).length)) {
      throw new Error("Cannot allow a response without semantic content.");
    }
    next.decision = {
      status: value,
      reason: decision.reason ? String(decision.reason) : null,
      assessment: clone(decision.assessment)
    };
    return next;
  }

  function recordOutcome(plan, outcome = {}) {
    if (plan?.version === VERSION_2) {
      const decision = String(outcome.decision || "");
      const status = ["answer", "generated", "realize"].includes(decision) ? "allow"
        : ["request_unverified_consent", "clarification_required"].includes(decision) ? "clarification-required"
          : ["not-applicable"].includes(decision) ? "not-applicable" : "reject";
      return recordDecision(plan, { status, reason: outcome.reason, assessment: outcome.epistemicAssessment || null });
    }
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

  function recordDelivery(plan, status = "delivered", receipt = null) {
    const next = clone(plan);
    if (!next || next.schema !== SCHEMA) throw new TypeError("A CommunicativeResponsePlan is required.");
    if (!DELIVERY_STATES.has(status)) throw new TypeError("Invalid response delivery status: " + status);
    if (next.version === VERSION_2) {
      if (status === "delivered" && (next.realization?.status !== "realized" || !String(next.realization?.utterance || "").trim())) {
        throw new Error("Cannot mark a response delivered before successful non-empty realization.");
      }
      if (status === "delivered" && !["allow", "clarification-required", "not-applicable"].includes(next.decision?.status)) {
        throw new Error("Cannot deliver a response before an allowing decision.");
      }
      if (next.delivery?.status !== "pending" && next.delivery?.status !== status) {
        throw new Error("Response delivery is already terminal and cannot be changed.");
      }
      next.delivery.status = status;
      next.delivery.receipt = clone(receipt);
      return next;
    }
    next.delivery.status = status;
    next.status = status === "delivered" ? "delivered"
      : status === "failed" ? "delivery-failed" : next.status;
    return next;
  }

  root.communicativeResponsePlan = Object.freeze({
    schema: SCHEMA,
    version: VERSION_2,
    legacyVersion: VERSION,
    create,
    createV2,
    toV2,
    validate,
    validateV2,
    recordDecision,
    recordRealization,
    recordOutcome,
    recordDelivery
  });
})();
