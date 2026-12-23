/* Declarative social-communication knowledge and conservative rule inference. */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const assetUrl = "/static/assistant/knowledge/social-communication-rules-ru.json";
  const allowedChannels = new Set(["pre-entered-knowledge", "dialogue", "game-observation"]);
  const allowedRecordTypes = new Set(["rule"]);
  const contextOperators = new Set(["equals", "oneOf", "exists", "includes"]);

  function isValidContextPath(path) {
    return typeof path === "string" && path.length > 0
      && path.split(".").every(part => /^[A-Za-z][A-Za-z0-9_-]*$/.test(part)
        && part !== "__proto__" && part !== "prototype" && part !== "constructor");
  }

  function readContextPath(context, path) {
    if (!isValidContextPath(path)) return undefined;
    return path.split(".").reduce((value, key) =>
      value && Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined, context);
  }

  function validateContextConditions(conditions, ruleId) {
    if (conditions == null) return;
    if (typeof conditions !== "object" || Array.isArray(conditions)) {
      throw new Error("Invalid social context conditions in rule: " + ruleId);
    }
    for (const [path, expected] of Object.entries(conditions)) {
      if (!isValidContextPath(path)) {
        throw new Error("Invalid social context path in rule: " + ruleId);
      }
      if (expected && typeof expected === "object" && !Array.isArray(expected)) {
        const keys = Object.keys(expected);
        if (keys.length !== 1 || !contextOperators.has(keys[0])) {
          throw new Error("Invalid social context operator in rule: " + ruleId);
        }
        const operator = keys[0], value = expected[operator];
        if (operator === "oneOf" && (!Array.isArray(value) || !value.length)) {
          throw new Error("Invalid oneOf condition in rule: " + ruleId);
        }
        if (operator === "exists" && typeof value !== "boolean") {
          throw new Error("Invalid exists condition in rule: " + ruleId);
        }
        if (operator !== "oneOf" && operator !== "exists" && value === undefined) {
          throw new Error("Missing social context condition value in rule: " + ruleId);
        }
      } else if (expected === undefined) {
        throw new Error("Undefined social context condition in rule: " + ruleId);
      }
    }
  }

  function validateCatalog(catalog) {
    if (catalog?.schema !== "knowcraft.social-communication-rules"
      || catalog.version !== 1 || !Array.isArray(catalog.rules)) {
      throw new Error("Social communication rule catalog has an unsupported schema.");
    }
    const ids = new Set();
    for (const rule of catalog.rules) {
      if (!rule?.id || ids.has(rule.id) || !rule.when?.speechActs?.length
        || !rule.goal || !rule.action || !rule.responseAct
        || !allowedChannels.has(rule.provenance?.channel)
        || !allowedRecordTypes.has(rule.provenance?.recordType)
        || !rule.provenance?.sourceId) {
        throw new Error("Invalid or duplicate social communication rule: " + (rule?.id || "unknown"));
      }
      validateContextConditions(rule.when.context, rule.id);
      validateContextConditions(rule.unless?.context, rule.id);
      ids.add(rule.id);
    }
    return catalog;
  }

  const ready = fetch(assetUrl, { credentials: "same-origin" })
    .then(response => {
      if (!response.ok) throw new Error("Social communication knowledge unavailable: " + response.status);
      return response.json();
    })
    .then(validateCatalog);

  function matchesContextConditions(conditions, context) {
    if (!conditions) return true;
    return Object.entries(conditions).every(([path, expected]) => {
      const actual = readContextPath(context, path);
      if (expected && typeof expected === "object" && !Array.isArray(expected)) {
        const [operator] = Object.keys(expected);
        const value = expected[operator];
        if (operator === "exists") return (actual !== undefined && actual !== null) === value;
        if (operator === "oneOf") return value.some(candidate => candidate === actual);
        if (operator === "includes") return Array.isArray(actual) && actual.includes(value);
        return actual === value;
      }
      if (Array.isArray(expected)) return expected.includes(actual);
      return actual === expected;
    });
  }

  function conditionMatches(rule, context, dialogueMove) {
    const conditions = rule.when || {};
    const exclusions = rule.unless || {};
    if (Array.isArray(conditions.dialogueMoves)
      && !conditions.dialogueMoves.includes(dialogueMove?.move)) return false;
    if (Array.isArray(exclusions.dialogueMoves)
      && exclusions.dialogueMoves.includes(dialogueMove?.move)) return false;
    if (conditions.pendingPrompt === true && !context?.pendingPrompt) return false;
    if (conditions.pendingPrompt === false && context?.pendingPrompt) return false;
    if (conditions.hasDialogueHistory === true
      && !(context?.lastAssistant || context?.recent?.some(turn => turn.role === "assistant"))) return false;
    if (conditions.hasDialogueHistory === false
      && (context?.lastAssistant || context?.recent?.some(turn => turn.role === "assistant"))) return false;
    return matchesContextConditions(conditions.context, context)
      && !(exclusions.context && matchesContextConditions(exclusions.context, context));
  }

  async function infer({ speechAct, context = {}, dialogueMove = null } = {}) {
    const catalog = await ready;
    if (!speechAct) return { status: "not-applicable", reason: "missing-speech-act" };
    const matches = catalog.rules.filter(rule =>
      rule.when.speechActs.includes(speechAct) && conditionMatches(rule, context, dialogueMove)
    ).sort((left, right) => (right.priority || 0) - (left.priority || 0));
    if (!matches.length) return { status: "no-rule", speechAct };
    const highest = matches.filter(rule => (rule.priority || 0) === (matches[0].priority || 0));
    const outcomes = new Set(highest.map(rule => [rule.goal, rule.action, rule.responseAct].join("|")));
    if (outcomes.size > 1) {
      return {
        status: "ambiguous",
        speechAct,
        candidateRuleIds: highest.map(rule => rule.id),
        reason: "equally-ranked-rules-have-different-consequences"
      };
    }
    const rule = highest[0];
    return {
      status: "matched",
      speechAct,
      ruleId: rule.id,
      goal: rule.goal,
      action: rule.action,
      responseAct: rule.responseAct,
      rationale: rule.rationale,
      priority: rule.priority || 0,
      provenance: {
        channel: rule.provenance.channel,
        sourceId: rule.provenance.sourceId,
        recordType: rule.provenance.recordType,
        author: rule.provenance.author || null
      },
      context: {
        dialogueMove: dialogueMove?.move || null,
        topic: context?.topic || null,
        pendingPromptId: context?.pendingPrompt?.id || null,
        pendingTaskId: context?.pendingTask?.id || null,
        previousAssistantAct: context?.lastAssistant?.act || null
      },
      competingRuleIds: matches.filter(candidate =>
        candidate.id !== rule.id && (candidate.priority || 0) < (rule.priority || 0)
      ).map(candidate => candidate.id)
    };
  }

  root.socialCommunicationModel = Object.freeze({
    schema: "knowcraft.social-communication-model",
    version: 1,
    ready,
    infer,
    getCatalog: async () => {
      const catalog = await ready;
      return JSON.parse(JSON.stringify({
        schema: catalog.schema, version: catalog.version, rules: catalog.rules
      }));
    }
  });
})();
