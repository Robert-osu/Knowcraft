/* Declarative social-communication knowledge and conservative rule inference.
 * Curated JSON rules and verified SQLite graph rules share one evaluator.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const assetUrl = "/static/assistant/knowledge/social-communication-rules-ru.json";
  const allowedChannels = new Set(["pre-entered-knowledge", "dialogue", "game-observation"]);
  const allowedRecordTypes = new Set(["rule"]);
  const contextOperators = new Set(["equals", "oneOf", "exists", "includes"]);
  let catalogPromise = null;
  const responseActAvailability = new Map();

  async function supportsResponseAct(responseAct) {
    if (!responseAct) return false;
    if (responseActAvailability.has(responseAct)) return responseActAvailability.get(responseAct);
    const morphology = root.morphologyEngine;
    if (typeof morphology?.getLexicalEntries !== "function") return false;
    let entries;
    try {
      entries = await morphology.getLexicalEntries({
        partOfSpeech: "interjection", responseAct
      });
    } catch (error) {
      console.warn("[Knowcraft social communication] Response act lookup failed:", error);
      return false;
    }
    const supported = Array.isArray(entries) && entries.length > 0;
    responseActAvailability.set(responseAct, supported);
    return supported;
  }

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
      if (!isValidContextPath(path)) throw new Error("Invalid social context path in rule: " + ruleId);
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

  function validateStep(step, ruleId, index) {
    const stepId = String(step?.id || "");
    if (!stepId || !step?.when?.speechActs?.length || !step.goal || !step.action || !step.responseAct) {
      throw new Error("Invalid social interaction sequence step " + index + " in rule: " + ruleId);
    }
    if (index > 0 && !step.when.afterAssistantStep) {
      throw new Error("Follow-up social steps must identify the preceding assistant step: " + ruleId);
    }
    validateContextConditions(step.when.context, ruleId);
    validateContextConditions(step.unless?.context, ruleId);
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
      if (rule.steps !== undefined) {
        if (!Array.isArray(rule.steps) || rule.steps.length < 2 || rule.steps.length > 12) {
          throw new Error("Social interaction sequences must contain 2–12 steps: " + rule.id);
        }
        const stepIds = new Set();
        rule.steps.forEach((step, index) => {
          validateStep(step, rule.id, index);
          if (stepIds.has(step.id)) throw new Error("Duplicate social sequence step: " + rule.id + "/" + step.id);
          stepIds.add(step.id);
        });
        for (let index = 1; index < rule.steps.length; index += 1) {
          const step = rule.steps[index];
          if (step.when.afterAssistantStep !== rule.steps[index - 1].id) {
            throw new Error("Social sequence steps must form a linear chain: " + rule.id + "/" + step.id);
          }
        }
      }
      ids.add(rule.id);
    }
    return catalog;
  }

  function mapStoredChannel(source) {
    const raw = source?.submitted_source?.channel || source?.channel || source?.origin;
    if (raw === "conversation" || raw === "dialogue") return "dialogue";
    if (raw === "game_observation" || raw === "game-observation") return "game-observation";
    if (raw === "preloaded_knowledge" || raw === "pre-entered-knowledge") return "pre-entered-knowledge";
    return null;
  }

  function normalizeStoredRule(record) {
    const rule = record?.rule;
    if (record?.status !== "verified"
      || rule?.schema !== "knowcraft.social-interaction-rule" || rule.version !== 1) return null;
    const channel = mapStoredChannel(record.source);
    if (!allowedChannels.has(channel)) return null;
    const submittedSource = record.source?.submitted_source || {};
    return {
      ...rule,
      id: String(rule.id || record.id),
      provenance: {
        channel,
        sourceId: String(record.id),
        recordType: "rule",
        author: submittedSource.author || "user",
        factId: String(record.id),
        verificationStatus: record.status || "verified"
      }
    };
  }

  async function loadCatalog() {
    if (!catalogPromise) {
      catalogPromise = (async () => {
        const staticResponse = await fetch(assetUrl, { credentials: "same-origin" });
        if (!staticResponse.ok) throw new Error("Social communication knowledge unavailable: " + staticResponse.status);
        const base = await staticResponse.json();
        let storedRules = [];
        try {
          if (typeof root.knowledgeService?.loadVerifiedLogicalRules !== "function") {
            throw new Error("Knowledge Service is not available.");
          }
          const records = await root.knowledgeService.loadVerifiedLogicalRules();
          storedRules = (Array.isArray(records) ? records : [])
            .map(normalizeStoredRule).filter(Boolean);
        } catch (error) {
          console.warn("[Knowcraft social communication] Persistent rules unavailable; using curated baseline only.", error);
        }
        const baseline = validateCatalog({
          ...base, rules: Array.isArray(base.rules) ? base.rules : []
        });
        const seen = new Set(baseline.rules.map(rule => rule.id));
        const acceptedStoredRules = [];
        for (const rule of storedRules) {
          if (!rule?.id || seen.has(rule.id)) continue;
          try {
            validateCatalog({ ...base, rules: [rule] });
            acceptedStoredRules.push(rule);
            seen.add(rule.id);
          } catch (error) {
            console.warn("[Knowcraft social communication] Invalid verified social rule ignored:", rule.id, error);
          }
        }
        return validateCatalog({
          ...base, rules: [...baseline.rules, ...acceptedStoredRules]
        });
      })().catch(error => {
        catalogPromise = null;
        throw error;
      });
    }
    return catalogPromise;
  }

  window.addEventListener("knowcraft:assistant-knowledge-updated", () => {
    catalogPromise = null;
    responseActAvailability.clear();
  });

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

  function conditionMatches(rule, context, dialogueMove, speechAct) {
    const conditions = rule.when || {};
    const exclusions = rule.unless || {};
    if (!Array.isArray(conditions.speechActs) || !conditions.speechActs.includes(speechAct)) return false;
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

  function selectSequenceStep(rule, speechAct, context, dialogueMove) {
    if (!Array.isArray(rule.steps) || !rule.steps.length) {
      return conditionMatches(rule, context, dialogueMove, speechAct)
        ? { step: rule, index: null } : null;
    }
    const previous = context?.lastAssistant;
    let index = 0;
    if (previous?.socialRuleId === rule.id && previous?.socialStepId) {
      const previousIndex = rule.steps.findIndex(step => step.id === previous.socialStepId);
      if (previousIndex < 0 || previousIndex >= rule.steps.length - 1) return null;
      index = previousIndex + 1;
      const step = rule.steps[index];
      if (step.when.afterAssistantStep !== previous.socialStepId) return null;
    }
    const step = rule.steps[index];
    if (!conditionMatches({ when: step.when, unless: step.unless }, context, dialogueMove, speechAct)) return null;
    return { step, index };
  }

  async function infer({ speechAct, context = {}, dialogueMove = null } = {}) {
    const catalog = await loadCatalog();
    if (!speechAct) return { status: "not-applicable", reason: "missing-speech-act" };
    const matches = [];
    for (const rule of catalog.rules) {
      const selected = selectSequenceStep(rule, speechAct, context, dialogueMove);
      if (!selected || !await supportsResponseAct(selected.step.responseAct)) continue;
      matches.push({ rule, ...selected });
    }
    matches.sort((left, right) => (right.rule.priority || 0) - (left.rule.priority || 0));
    if (!matches.length) return { status: "no-rule", speechAct };
    const highest = matches.filter(item => (item.rule.priority || 0) === (matches[0].rule.priority || 0));
    const outcomes = new Set(highest.map(item =>
      [item.step.goal, item.step.action, item.step.responseAct].join("|")));
    if (outcomes.size > 1) {
      return {
        status: "ambiguous", speechAct,
        candidateRuleIds: highest.map(item => item.rule.id),
        reason: "equally-ranked-rules-have-different-consequences"
      };
    }
    const { rule, step, index } = highest[0];
    return {
      status: "matched",
      speechAct,
      ruleId: rule.id,
      stepId: step.id || null,
      stepIndex: index,
      sequenceLength: Array.isArray(rule.steps) ? rule.steps.length : 1,
      sequence: Array.isArray(rule.steps) ? rule.steps.map(item => ({
        id: item.id, action: item.action, responseAct: item.responseAct
      })) : null,
      goal: step.goal,
      action: step.action,
      responseAct: step.responseAct,
      rationale: step.rationale || rule.rationale,
      priority: rule.priority || 0,
      provenance: {
        channel: rule.provenance.channel,
        sourceId: rule.provenance.sourceId,
        recordType: rule.provenance.recordType,
        author: rule.provenance.author || null,
        factId: rule.provenance.factId || null,
        verificationStatus: rule.provenance.verificationStatus || "verified"
      },
      context: {
        dialogueMove: dialogueMove?.move || null,
        topic: context?.topic || null,
        pendingPromptId: context?.pendingPrompt?.id || null,
        pendingTaskId: context?.pendingTask?.id || null,
        previousAssistantAct: context?.lastAssistant?.act || null,
        previousSocialRuleId: context?.lastAssistant?.socialRuleId || null,
        previousSocialStepId: context?.lastAssistant?.socialStepId || null
      },
      competingRuleIds: matches.filter(candidate =>
        candidate.rule.id !== rule.id && (candidate.rule.priority || 0) < (rule.priority || 0)
      ).map(candidate => candidate.rule.id)
    };
  }

  root.socialCommunicationModel = Object.freeze({
    schema: "knowcraft.social-communication-model",
    version: 3,
    get ready() { return loadCatalog(); },
    refresh: () => { catalogPromise = null; return loadCatalog(); },
    infer,
    getCatalog: async () => {
      const catalog = await loadCatalog();
      return JSON.parse(JSON.stringify({
        schema: catalog.schema, version: catalog.version, rules: catalog.rules
      }));
    }
  });
})();
