/* Declarative social-communication knowledge and conservative rule inference. */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const assetUrl = "/static/assistant/knowledge/social-communication-rules-ru.json";
  const allowedChannels = new Set(["pre-entered-knowledge"]);
  const allowedRecordTypes = new Set(["rule"]);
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
  function conditionMatches(rule, context, dialogueMove) {
    const conditions = rule.when || {};
    if (Array.isArray(conditions.dialogueMoves)
      && !conditions.dialogueMoves.includes(dialogueMove?.move)) return false;
    if (conditions.pendingPrompt === true && !context?.pendingPrompt) return false;
    if (conditions.pendingPrompt === false && context?.pendingPrompt) return false;
    if (conditions.hasDialogueHistory === true
      && !(context?.lastAssistant || context?.recent?.some(turn => turn.role === "assistant"))) return false;
    if (conditions.hasDialogueHistory === false
      && (context?.lastAssistant || context?.recent?.some(turn => turn.role === "assistant"))) return false;
    return true;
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
        pendingPromptId: context?.pendingPrompt?.id || null
      }
    };
  }
  root.socialCommunicationModel = Object.freeze({
    schema: "knowcraft.social-communication-model",
    version: 1,
    ready,
    infer,
    getCatalog: async () => {
      const catalog = await ready;
      return { schema: catalog.schema, version: catalog.version, rules: catalog.rules.map(rule => ({ ...rule })) };
    }
  });
})();