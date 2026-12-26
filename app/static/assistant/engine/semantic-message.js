(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const SCHEMA = "knowcraft.semantic-message";
  const VERSION = 4;
  const MODES = new Set(["information", "conversation", "action", "unknown"]);

  function clone(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
  }

  function objectOrEmpty(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  function arrayOrEmpty(value) {
    return Array.isArray(value) ? value : [];
  }

  function nullableText(value) {
    if (value === null || value === undefined || value === "") return null;
    return String(value);
  }

  function normalize(input = {}) {
    const source = objectOrEmpty(input.source);
    const interpretation = objectOrEmpty(input.interpretation);
    const meaning = objectOrEmpty(input.meaning);
    const context = objectOrEmpty(input.context);
    const resolution = objectOrEmpty(context.resolution);
    const grammar = objectOrEmpty(input.grammar);
    const syntax = objectOrEmpty(input.syntax);
    const outcomes = objectOrEmpty(input.outcomes);
    const communication = objectOrEmpty(outcomes.communication);
    const confidence = interpretation.confidence;
    const origin = nullableText(source.provenance?.origin) || "conversation";
    const speaker = nullableText(source.provenance?.speaker) || "unknown";
    const turnId = nullableText(source.provenance?.turnId);
    // Normalize legacy provenance labels at the schema boundary. The stored
    // graph uses exactly three canonical channels; book imports are preloaded
    // knowledge, not a fourth channel.
    const channelAliases = new Map([
      ["game", "game_observation"],
      ["game-observation", "game_observation"],
      ["game_observation", "game_observation"],
      ["knowledge-base", "preloaded_knowledge"],
      ["preloaded-knowledge", "preloaded_knowledge"],
      ["preloaded_knowledge", "preloaded_knowledge"],
      ["pre-entered-knowledge", "preloaded_knowledge"],
      ["pre_entered_knowledge", "preloaded_knowledge"],
      ["conversation", "dialogue"],
      ["dialogue", "dialogue"]
    ]);
    const explicitChannel = nullableText(source.provenance?.channel);
    const channel = explicitChannel
      ? (channelAliases.get(explicitChannel) || explicitChannel)
      : (channelAliases.get(origin) || null);
    const provenance = {
      channel,
      sourceId: nullableText(source.provenance?.sourceId) || turnId || nullableText(input.id),
      author: nullableText(source.provenance?.author) || speaker,
      recordType: nullableText(source.provenance?.recordType) || "dialogue-act",
      origin,
      speaker,
      turnId,
      recordedAt: nullableText(source.provenance?.recordedAt)
    };

    return {
      schema: SCHEMA,
      schemaVersion: VERSION,
      id: nullableText(input.id),
      language: nullableText(input.language) || "ru",
      source: {
        // The canonical message text is the corrected user utterance.
        text: String(source.text ?? ""),
        corrections: clone(arrayOrEmpty(source.corrections)),
        provenance
      },
      grammar: {
        source: nullableText(grammar.source),
        runtime: nullableText(grammar.runtime),
        adapterVersion: Number.isFinite(grammar.adapterVersion) ? grammar.adapterVersion : null,
        coverageLoaded: Boolean(grammar.coverageLoaded)
      },
      syntax: {
        status: ["not-run", "unparsed", "partial", "parsed", "built", "unsupported"].includes(syntax.status)
          ? syntax.status : "not-run",
        parser: clone(objectOrEmpty(syntax.parser)),
        scope: nullableText(syntax.scope),
        category: nullableText(syntax.category),
        construction: nullableText(syntax.construction),
        tree: clone(syntax.tree ?? null),
        parses: clone(arrayOrEmpty(syntax.parses)),
        roles: clone(arrayOrEmpty(syntax.roles)),
        semanticRoles: clone(arrayOrEmpty(syntax.semanticRoles)),
        unconsumedTokenIndexes: clone(arrayOrEmpty(syntax.unconsumedTokenIndexes)),
        diagnostics: clone(arrayOrEmpty(syntax.diagnostics)),
        resolution: clone(syntax.resolution ?? null),
        details: clone(syntax.details ?? null)
      },
      interpretation: {
        intent: nullableText(interpretation.intent),
        speechAct: nullableText(interpretation.speechAct),
        function: nullableText(interpretation.function) || "undetermined",
        directness: ["direct", "indirect", "unspecified"].includes(interpretation.directness)
          ? interpretation.directness : "unspecified",
        polarity: ["positive", "negative", "neutral", "unknown"].includes(interpretation.polarity)
          ? interpretation.polarity : "unknown",
        responseExpected: typeof interpretation.responseExpected === "boolean"
          ? interpretation.responseExpected : null,
        evidence: clone(arrayOrEmpty(interpretation.evidence)),
        mode: MODES.has(interpretation.mode) ? interpretation.mode : "unknown",
        // Similarity scores are not calibrated probabilities; confidence stays
        // null until the classifier exposes a calibrated confidence estimate.
        confidence: Number.isFinite(confidence) ? confidence : null,
        score: Number.isFinite(interpretation.score) ? interpretation.score : null,
        margin: Number.isFinite(interpretation.margin) ? interpretation.margin : null,
        method: nullableText(interpretation.method),
        alternatives: clone(arrayOrEmpty(interpretation.alternatives))
      },
      dialogue: {
        acts: clone(arrayOrEmpty(input.dialogue?.acts)).map(act => {
          const value = objectOrEmpty(act);
          const actProvenance = objectOrEmpty(value.provenance);
          return {
            ...value,
            provenance: {
              ...provenance,
              ...clone(actProvenance),
              recordType: ["assertion", "assumption"].includes(value.type) ? "assertion" : "dialogue-act"
            }
          };
        })
      },
      meaning: {
        entities: clone(arrayOrEmpty(meaning.entities)),
        concepts: clone(arrayOrEmpty(meaning.concepts)),
        relations: clone(arrayOrEmpty(meaning.relations)),
        claims: clone(arrayOrEmpty(meaning.claims)).map(claim => ({
          ...objectOrEmpty(claim),
          provenance: {
            ...provenance,
            ...clone(objectOrEmpty(claim).provenance),
            recordType: "assertion"
          }
        })),
        unresolved: clone(arrayOrEmpty(meaning.unresolved))
      },
      references: clone(arrayOrEmpty(input.references)),
      outcomes: {
        actions: clone(arrayOrEmpty(outcomes.actions)),
        communication: {
          act: nullableText(communication.act),
          function: nullableText(communication.function) || "undetermined",
          target: nullableText(communication.target) || "dialogue",
          responseExpected: typeof communication.responseExpected === "boolean"
            ? communication.responseExpected : null,
          contextRelation: nullableText(communication.contextRelation) || "none",
          status: ["none", "planned", "completed", "rejected"].includes(communication.status)
            ? communication.status : "none"
        }
      },
      context: {
        topic: nullableText(context.topic),
        relatedTurns: clone(arrayOrEmpty(context.relatedTurns)),
        discourse: {
          relation: nullableText(context.discourse?.relation) || "none",
          linkedTurn: context.discourse?.linkedTurn ?? null,
          previousAssistantAct: nullableText(context.discourse?.previousAssistantAct),
          dialogueState: {
            pendingPrompt: context.discourse?.dialogueState?.pendingPrompt
              ? clone(context.discourse.dialogueState.pendingPrompt) : null,
            pendingTask: context.discourse?.dialogueState?.pendingTask
              ? clone(context.discourse.dialogueState.pendingTask) : null,
            topicReturn: context.discourse?.dialogueState?.topicReturn
              ? clone(context.discourse.dialogueState.topicReturn) : null
          }
        },
        unresolvedReferences: clone(arrayOrEmpty(context.unresolvedReferences)),
        resolution: {
          status: ["none", "contextual", "resolved", "ambiguous"].includes(resolution.status)
            ? resolution.status : "none",
          strategy: nullableText(resolution.strategy),
          references: clone(arrayOrEmpty(resolution.references)),
          parse: clone(resolution.parse ?? null),
          unresolved: clone(arrayOrEmpty(resolution.unresolved))
        }
      }
    };
  }

  function validate(message) {
    const errors = [];
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      return { valid: false, errors: ["message must be an object"] };
    }
    if (message.schema !== SCHEMA) errors.push("schema must be " + SCHEMA);
    if (message.schemaVersion !== VERSION) errors.push("unsupported schemaVersion");
    if (!message.source || typeof message.source !== "object") {
      errors.push("source must be an object");
    } else {
      if (typeof message.source.text !== "string" || !message.source.text.trim()) {
        errors.push("source.text must be a non-empty corrected string");
      }
      if (!Array.isArray(message.source.corrections)) errors.push("source.corrections must be an array");
      if (!message.source.provenance || typeof message.source.provenance !== "object"
        || Array.isArray(message.source.provenance)) errors.push("source.provenance must be an object");
      else {
        for (const key of ["origin", "speaker", "author", "channel", "recordType"]) {
          if (typeof message.source.provenance[key] !== "string" || !message.source.provenance[key]) {
            errors.push("source.provenance." + key + " must be a non-empty string");
          }
        }
        const allowedChannels = root.knowledgeSchema?.provenanceChannels
          || ["game_observation", "dialogue", "preloaded_knowledge"];
        const allowedRecordTypes = root.knowledgeSchema?.provenanceRecordTypes
          || ["observation", "assertion", "rule", "inference", "dialogue-act"];
        if (!allowedChannels.includes(message.source.provenance.channel)) {
          errors.push("source.provenance.channel is invalid");
        }
        if (!allowedRecordTypes.includes(message.source.provenance.recordType)) {
          errors.push("source.provenance.recordType is invalid");
        }
        for (const key of ["sourceId", "author", "turnId", "recordedAt"]) {
          if (message.source.provenance[key] !== null && typeof message.source.provenance[key] !== "string") {
            errors.push("source.provenance." + key + " must be null or a string");
          }
        }
      }
    }
    if (!message.grammar || typeof message.grammar !== "object" || Array.isArray(message.grammar)) {
      errors.push("grammar must be an object");
    } else if (message.grammar.adapterVersion !== null && !Number.isFinite(message.grammar.adapterVersion)) {
      errors.push("grammar.adapterVersion must be null or a finite number");
    }
    if (!message.syntax || typeof message.syntax !== "object" || Array.isArray(message.syntax)) {
      errors.push("syntax must be an object");
    } else {
      if (!["not-run", "unparsed", "partial", "parsed", "built", "unsupported"].includes(message.syntax.status)) {
        errors.push("syntax.status is invalid");
      }
      for (const key of ["parses", "roles", "semanticRoles", "unconsumedTokenIndexes", "diagnostics"]) {
        if (!Array.isArray(message.syntax[key])) errors.push("syntax." + key + " must be an array");
      }
      if (!message.syntax.parser || typeof message.syntax.parser !== "object" || Array.isArray(message.syntax.parser)) {
        errors.push("syntax.parser must be an object");
      }
      if (message.syntax.unconsumedTokenIndexes.some(index => !Number.isInteger(index) || index < 0)) {
        errors.push("syntax.unconsumedTokenIndexes must contain non-negative integers");
      }
    }
    if (!message.interpretation || typeof message.interpretation !== "object") {
      errors.push("interpretation must be an object");
    } else {
      if (message.interpretation.mode !== null && !MODES.has(message.interpretation.mode)) {
        errors.push("interpretation.mode is invalid");
      }
      if (typeof message.interpretation.function !== "string") errors.push("interpretation.function must be a string");
      if (!["direct", "indirect", "unspecified"].includes(message.interpretation.directness)) {
        errors.push("interpretation.directness is invalid");
      }
      if (!["positive", "negative", "neutral", "unknown"].includes(message.interpretation.polarity)) {
        errors.push("interpretation.polarity is invalid");
      }
      if (message.interpretation.responseExpected !== null
        && typeof message.interpretation.responseExpected !== "boolean") {
        errors.push("interpretation.responseExpected must be boolean or null");
      }
      if (!Array.isArray(message.interpretation.evidence)) errors.push("interpretation.evidence must be an array");
      for (const key of ["confidence", "score", "margin"]) {
        const value = message.interpretation[key];
        if (value !== null && (!Number.isFinite(value) || value < 0 || value > 1)) {
          errors.push("interpretation." + key + " must be null or between 0 and 1");
        }
      }
      if (!Array.isArray(message.interpretation.alternatives)) {
        errors.push("interpretation.alternatives must be an array");
      }
    }
    if (!message.dialogue || typeof message.dialogue !== "object" || Array.isArray(message.dialogue)) {
      errors.push("dialogue must be an object");
    } else {
      if (!Array.isArray(message.dialogue.acts)) errors.push("dialogue.acts must be an array");
      for (const [index, act] of (Array.isArray(message.dialogue.acts) ? message.dialogue.acts : []).entries()) {
        if (!act || typeof act !== "object" || Array.isArray(act)) {
          errors.push("dialogue.acts[" + index + "] must be an object");
          continue;
        }
        if (typeof act.type !== "string" || !act.type) errors.push("dialogue.acts[" + index + "].type must be a non-empty string");
        if (typeof act.text !== "string" || !act.text.trim()) errors.push("dialogue.acts[" + index + "].text must be a non-empty corrected string");
        if (!act.provenance || typeof act.provenance !== "object" || Array.isArray(act.provenance)) {
          errors.push("dialogue.acts[" + index + "].provenance must be an object");
        }
      }
    }
    if (!message.meaning || typeof message.meaning !== "object") {
      errors.push("meaning must be an object");
    } else {
      for (const key of ["entities", "concepts", "relations", "claims", "unresolved"]) {
        if (!Array.isArray(message.meaning[key])) errors.push("meaning." + key + " must be an array");
      }
      for (const [index, claim] of (Array.isArray(message.meaning.claims) ? message.meaning.claims : []).entries()) {
        if (!claim || typeof claim !== "object" || Array.isArray(claim)
          || !claim.provenance || typeof claim.provenance !== "object" || Array.isArray(claim.provenance)) {
          errors.push("meaning.claims[" + index + "].provenance must be an object");
        }
      }
    }
    if (!Array.isArray(message.references)) errors.push("references must be an array");
    if (!message.outcomes || typeof message.outcomes !== "object" || Array.isArray(message.outcomes)) {
      errors.push("outcomes must be an object");
    } else {
      if (!Array.isArray(message.outcomes.actions)) errors.push("outcomes.actions must be an array");
      if (!message.outcomes.communication || typeof message.outcomes.communication !== "object"
        || Array.isArray(message.outcomes.communication)) {
        errors.push("outcomes.communication must be an object");
      } else {
        if (!["none", "planned", "completed", "rejected"].includes(message.outcomes.communication.status)) {
          errors.push("outcomes.communication.status is invalid");
        }
        if (typeof message.outcomes.communication.function !== "string") {
          errors.push("outcomes.communication.function must be a string");
        }
        if (typeof message.outcomes.communication.responseExpected !== "boolean"
          && message.outcomes.communication.responseExpected !== null) {
          errors.push("outcomes.communication.responseExpected must be boolean or null");
        }
      }
    }
    if (!message.context || typeof message.context !== "object") {
      errors.push("context must be an object");
    } else {
      if (!Array.isArray(message.context.relatedTurns)) errors.push("context.relatedTurns must be an array");
      if (!message.context.discourse.dialogueState
        || typeof message.context.discourse.dialogueState !== "object"
        || Array.isArray(message.context.discourse.dialogueState)) {
        errors.push("context.discourse.dialogueState must be an object");
      }
      if (!message.context.discourse || typeof message.context.discourse !== "object"
        || Array.isArray(message.context.discourse)) errors.push("context.discourse must be an object");
      if (!Array.isArray(message.context.unresolvedReferences)) {
        errors.push("context.unresolvedReferences must be an array");
      }
      if (!message.context.resolution || typeof message.context.resolution !== "object"
        || Array.isArray(message.context.resolution)) {
        errors.push("context.resolution must be an object");
      } else if (!["none", "contextual", "resolved", "ambiguous"].includes(message.context.resolution.status)) {
        errors.push("context.resolution.status is invalid");
      }
    }
    return { valid: errors.length === 0, errors };
  }

  function create(input = {}) {
    const message = normalize(input);
    const result = validate(message);
    if (!result.valid) {
      const error = new TypeError("Invalid SemanticMessage: " + result.errors.join("; "));
      error.validation = result;
      throw error;
    }
    return message;
  }

  root.semanticMessage = Object.freeze({
    schema: SCHEMA,
    version: VERSION,
    create,
    normalize,
    validate,
    isValid(message) { return validate(message).valid; }
  });
})();
