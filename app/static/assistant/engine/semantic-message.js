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
    const resolution = objectOrEmpty(context.resolution);
    const confidence = interpretation.confidence;
    const provenance = {
      origin: nullableText(source.provenance?.origin) || "conversation",
      speaker: nullableText(source.provenance?.speaker) || "unknown",
      turnId: nullableText(source.provenance?.turnId),
      recordedAt: nullableText(source.provenance?.recordedAt)
    };

    return {
      schema: SCHEMA,
      schemaVersion: VERSION,
      id: nullableText(input.id),
      language: nullableText(input.language) || "ru",
      source: {
        // Keep the exact user wording, its whitespace-normalized form, and
        // typo-corrected wording as separate representations.
        originalText: String(source.originalText ?? ""),
        normalizedText: String(source.normalizedText ?? source.originalText ?? ""),
        correctedText: String(source.correctedText ?? source.normalizedText ?? source.originalText ?? ""),
        corrections: clone(arrayOrEmpty(source.corrections)),
        provenance
      },
      interpretation: {
        intent: nullableText(interpretation.intent),
        speechAct: nullableText(interpretation.speechAct),
        mode: MODES.has(interpretation.mode) ? interpretation.mode : "unknown",
        // Similarity scores are not calibrated probabilities; confidence stays
        // null until the classifier exposes a calibrated confidence estimate.
        confidence: Number.isFinite(confidence) ? confidence : null,
        score: Number.isFinite(interpretation.score) ? interpretation.score : null,
        margin: Number.isFinite(interpretation.margin) ? interpretation.margin : null,
        method: nullableText(interpretation.method),
        alternatives: clone(arrayOrEmpty(interpretation.alternatives))
      },
      meaning: {
        entities: clone(arrayOrEmpty(meaning.entities)),
        concepts: clone(arrayOrEmpty(meaning.concepts)),
        relations: clone(arrayOrEmpty(meaning.relations)),
        claims: clone(arrayOrEmpty(meaning.claims)).map(claim => ({
          ...objectOrEmpty(claim),
          provenance: clone(objectOrEmpty(claim).provenance || provenance)
        })),
        unresolved: clone(arrayOrEmpty(meaning.unresolved))
      },
      references: clone(arrayOrEmpty(input.references)),
      context: {
        topic: nullableText(context.topic),
        relatedTurns: clone(arrayOrEmpty(context.relatedTurns)),
        unresolvedReferences: clone(arrayOrEmpty(context.unresolvedReferences)),
        resolution: {
          status: ["none", "contextual", "resolved", "ambiguous"].includes(resolution.status)
            ? resolution.status : "none",
          strategy: nullableText(resolution.strategy),
          references: clone(arrayOrEmpty(resolution.references)),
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
      if (typeof message.source.originalText !== "string" || !message.source.originalText.trim()) {
        errors.push("source.originalText must be a non-empty string");
      }
      if (typeof message.source.normalizedText !== "string") {
        errors.push("source.normalizedText must be a string");
      }
      if (typeof message.source.correctedText !== "string") {
        errors.push("source.correctedText must be a string");
      }
      if (!Array.isArray(message.source.corrections)) errors.push("source.corrections must be an array");
      if (!message.source.provenance || typeof message.source.provenance !== "object"
        || Array.isArray(message.source.provenance)) errors.push("source.provenance must be an object");
      else {
        for (const key of ["origin", "speaker"]) {
          if (typeof message.source.provenance[key] !== "string" || !message.source.provenance[key]) {
            errors.push("source.provenance." + key + " must be a non-empty string");
          }
        }
        for (const key of ["turnId", "recordedAt"]) {
          if (message.source.provenance[key] !== null && typeof message.source.provenance[key] !== "string") {
            errors.push("source.provenance." + key + " must be null or a string");
          }
        }
      }
    }
    if (!message.interpretation || typeof message.interpretation !== "object") {
      errors.push("interpretation must be an object");
    } else {
      if (message.interpretation.mode !== null && !MODES.has(message.interpretation.mode)) {
        errors.push("interpretation.mode is invalid");
      }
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
    if (!message.context || typeof message.context !== "object") {
      errors.push("context must be an object");
    } else {
      if (!Array.isArray(message.context.relatedTurns)) errors.push("context.relatedTurns must be an array");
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
