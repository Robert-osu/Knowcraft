// Run from repository root:
// node checks/assistant/social-interaction-sequence.check.cjs
//
// Exercises persistent social-rule loading, verification filtering and
// multi-turn sequence advancement using the real social communication model.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const staticCatalog = JSON.parse(fs.readFileSync(
  path.join("app/static/assistant/knowledge/social-communication-rules-ru.json"), "utf8"
));
const persistentRule = {
  schema: "knowcraft.social-interaction-rule",
  version: 1,
  id: "check-meeting-sequence",
  priority: 50,
  when: { speechActs: ["Greeting"], context: { pendingPrompt: { exists: false } } },
  goal: "establish-social-contact",
  action: "return-greeting",
  responseAct: "reciprocal-greeting",
  rationale: "A greeting usually receives a greeting.",
  steps: [
    {
      id: "greet",
      when: { speechActs: ["Greeting"], context: { pendingPrompt: { exists: false } } },
      goal: "establish-social-contact",
      action: "return-greeting",
      responseAct: "reciprocal-greeting"
    },
    {
      id: "continue",
      when: { speechActs: ["Statement"], afterAssistantStep: "greet", context: { pendingPrompt: { exists: false } } },
      unless: { context: { pendingTask: { exists: true } } },
      goal: "continue-social-contact",
      action: "acknowledge-and-continue",
      responseAct: "acknowledgement-response"
    },
    {
      id: "ask",
      when: { speechActs: ["Statement"], afterAssistantStep: "continue" },
      goal: "learn-about-interlocutor",
      action: "ask-open-question",
      responseAct: "continuation-response"
    }
  ]
};

const storedRules = [
  {
    id: "verified-social-fact",
    status: "verified",
    rule: persistentRule,
    source: { channel: "pre-entered-knowledge", author: "check" }
  },
  {
    id: "unsupported-social-fact",
    status: "verified",
    rule: {
      ...persistentRule, id: "unsupported-social-rule", priority: 100,
      responseAct: "not-in-lexicon",
      steps: undefined
    },
    source: { channel: "dialogue", author: "check" }
  },
  {
    id: "malformed-social-fact",
    status: "verified",
    rule: {
      ...persistentRule,
      id: "malformed-social-rule",
      steps: persistentRule.steps.map((step, index) => index === 1
        ? { ...step, when: { ...step.when, afterAssistantStep: "missing-step" } }
        : step)
    },
    source: { channel: "game-observation", author: "check" }
  },
  {
    id: "unverified-social-fact",
    status: "unverified",
    rule: { ...persistentRule, id: "must-not-load" },
    source: { channel: "dialogue", author: "check" }
  }
];

const html = fs.readFileSync("app/static/knowledge-memory.html", "utf8");
const inlineScript = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(inlineScript, "knowledge memory page must contain its interaction script");
new vm.Script(inlineScript, { filename: "knowledge-memory.html" });
for (const relative of [
  "app/static/assistant/engine/social-communication-model.js",
  "app/static/assistant/engine/social-situation-model.js",
  "app/static/assistant/engine/communicative-content-planner.js",
  "app/static/assistant/engine/conversation-memory.js",
  "app/static/assistant/assistant-discourse-handler.js",
  "app/static/assistant/assistant-session-coordinator.js",
  "app/static/assistant/assistant-module-registry.js"
]) {
  new vm.Script(fs.readFileSync(relative, "utf8"), { filename: relative });
}

const context = {
  window: {
    KnowcraftAssistant: {
      knowledgeService: { loadVerifiedLogicalRules: async () => storedRules },
      morphologyEngine: {
        getLexicalEntries: async ({ responseAct }) =>
          responseAct === "not-in-lexicon" ? [] : [{ lemma: "test", responseAct }]
      }
    },
    addEventListener() {}
  },
  console,
  Promise, Set, Map, Object, Array, String, Number, RegExp, JSON,
  fetch: async () => ({ ok: true, json: async () => staticCatalog })
};
const filename = path.join("app/static/assistant/engine/social-communication-model.js");
vm.runInNewContext(fs.readFileSync(filename, "utf8"), context, { filename });

async function main() {
  const model = context.window.KnowcraftAssistant.socialCommunicationModel;
  const catalog = await model.getCatalog();
  assert.ok(catalog.rules.some(rule => rule.id === "check-meeting-sequence"));
  assert.ok(!catalog.rules.some(rule => rule.id === "must-not-load"),
    "unverified social rules must never enter the active catalog");
  assert.ok(!catalog.rules.some(rule => rule.id === "malformed-social-rule"),
    "one malformed verified rule must be isolated rather than disabling the catalog");
  assert.ok(catalog.rules.some(rule => rule.id === "greeting-reciprocity"),
    "the curated baseline must remain available when a stored rule is malformed");

  const first = await model.infer({ speechAct: "Greeting", context: {} });
  const blockedByContext = await model.infer({
    speechAct: "Greeting", context: { pendingPrompt: { id: "active-prompt" } }
  });
  assert.notEqual(blockedByContext.ruleId, "check-meeting-sequence",
    "context conditions must block the sequence when they are not satisfied");
  assert.equal(first.status, "matched");
  assert.equal(first.ruleId, "check-meeting-sequence");
  assert.equal(first.stepId, "greet");
  assert.equal(first.responseAct, "reciprocal-greeting");
  assert.equal(first.provenance.factId, "verified-social-fact");

  const blockedByException = await model.infer({
    speechAct: "Statement",
    context: {
      pendingTask: { id: "active-task" },
      lastAssistant: { act: "reciprocal-greeting", socialRuleId: first.ruleId, socialStepId: first.stepId }
    }
  });
  assert.notEqual(blockedByException.ruleId, "check-meeting-sequence",
    "explicit exception conditions must stop sequence advancement");

  const second = await model.infer({
    speechAct: "Statement",
    context: { lastAssistant: {
      act: "reciprocal-greeting",
      socialRuleId: first.ruleId,
      socialStepId: first.stepId
    } }
  });
  assert.equal(second.status, "matched");
  assert.equal(second.stepId, "continue");
  assert.equal(second.responseAct, "acknowledgement-response");

  const third = await model.infer({
    speechAct: "Statement",
    context: { lastAssistant: {
      act: "acknowledgement-response",
      socialRuleId: second.ruleId,
      socialStepId: second.stepId
    } }
  });
  assert.equal(third.status, "matched");
  assert.equal(third.stepId, "ask");
  assert.equal(third.responseAct, "continuation-response");

  const finished = await model.infer({
    speechAct: "Statement",
    context: { lastAssistant: {
      act: "continuation-response",
      socialRuleId: third.ruleId,
      socialStepId: third.stepId
    } }
  });
  assert.notEqual(finished.ruleId, "check-meeting-sequence",
    "a completed sequence must not restart automatically");

  console.log("SOCIAL INTERACTION SEQUENCE CHECK PASSED");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
