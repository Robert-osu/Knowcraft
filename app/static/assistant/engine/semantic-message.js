(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const SCHEMA = "knowcraft.semantic-message";
  const VERSION = 1;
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
    const confidence = interpretation.confidence;

    return {
      schema: SCHEMA,
      schemaVersion: VERSION,
      id: nullableText(input.id),
      language: nullableText(input.language) || "ru",
      source: {
        originalText: String(source.originalText ?? ""),
        correctedText: String(source.correctedText ?? source.originalText ?? ""),
        corrections: clone(arrayOrEmpty(source.corrections))
      },
      interpretation: {
        intent: nullableText(interpretation.intent),
        speechAct: nullableText(interpretation.speechAct),
        mode: MODES.has(interpretation.mode) ? interpretation.mode : "unknown",
        confidence: Number.isFinite(confidence) ? confidence : null,
        method: nullableText(interpretation.method),
        alternatives: clone(arrayOrEmpty(interpretation.alternatives))
      },
      meaning: {
        entities: clone(arrayOrEmpty(meaning.entities)),
        concepts: clone(arrayOrEmpty(meaning.concepts)),
        relations: clone(arrayOrEmpty(meaning.relations)),
        claims: clone(arrayOrEmpty(meaning.claims)),
        unresolved: clone(arrayOrEmpty(meaning.unresolved))
      },
      references: clone(arrayOrEmpty(input.references)),
      context: {
        topic: nullableText(context.topic),
        relatedTurns: clone(arrayOrEmpty(context.relatedTurns)),
        unresolvedReferences: clone(arrayOrEmpty(context.unresolvedReferences))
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
      if (typeof message.source.originalText !== "string" || !message.source.originalText.trim()) {
        errors.push("source.originalText must be a non-empty string");
      }
      if (typeof message.source.correctedText !== "string") {
        errors.push("source.correctedText must be a string");
      }
      if (!Array.isArray(message.source.corrections)) errors.push("source.corrections must be an array");
    }
    if (!message.interpretation || typeof message.interpretation !== "object") {
      errors.push("interpretation must be an object");
    } else {
      if (message.interpretation.mode !== null && !MODES.has(message.interpretation.mode)) {
        errors.push("interpretation.mode is invalid");
      }
      const confidence = message.interpretation.confidence;
      if (confidence !== null && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) {
        errors.push("interpretation.confidence must be null or between 0 and 1");
      }
      if (!Array.isArray(message.interpretation.alternatives)) {
        errors.push("interpretation.alternatives must be an array");
      }
    }
    if (!message.meaning || typeof message.meaning !== "object") {
      errors.push("meaning must be an object");
    } else {
      for (const key of ["entities", "concepts", "relations", "claims", "unresolved"]) {
        if (!Array.isArray(message.meaning[key])) errors.push("meaning." + key + " must be an array");
      }
    }
    if (!Array.isArray(message.references)) errors.push("references must be an array");
    if (!message.context || typeof message.context !== "object") {
      errors.push("context must be an object");
    } else {
      if (!Array.isArray(message.context.relatedTurns)) errors.push("context.relatedTurns must be an array");
      if (!Array.isArray(message.context.unresolvedReferences)) {
        errors.push("context.unresolvedReferences must be an array");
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
