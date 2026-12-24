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
  when: { speechActs: ["Greeting"] },
  goal: "establish-social-contact",
  action: "return-greeting",
  responseAct: "reciprocal-greeting",
  rationale: "A greeting usually receives a greeting.",
  steps: [
    {
      id: "greet",
      when: { speechActs: ["Greeting"] },
      goal: "establish-social-contact",
      action: "return-greeting",
      responseAct: "reciprocal-greeting"
    },
    {
      id: "continue",
      when: { speechActs: ["Statement"], afterAssistantStep: "greet" },
      goal: "continue-social-contact",
      action: "acknowledge-and-continue",
      responseAct: "acknowledgement-response"
    },
    {
      id: "ask",
      when: { speechActs: ["Statement"], afterAssistantStep: "continue" },
      goal: "learn-about-interlocutor",
      action: "ask-open-question",
      responseAct: "open-question"
    }
  ]
};

const storedRules = [
  {
    id: "verified-social-fact",
    status: "verified",
    rule: persistentRule,
    source: { submitted_source: { channel: "pre-entered-knowledge", author: "check" } }
  },
  {
    id: "unverified-social-fact",
    status: "unverified",
    rule: { ...persistentRule, id: "must-not-load" },
    source: { submitted_source: { channel: "dialogue", author: "check" } }
  }
];

const html = fs.readFileSync("app/static/knowledge-memory.html", "utf8");
const inlineScript = html.match(/<script>([\\s\\S]*?)<\\/script>/)?.[1];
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
  window: { KnowcraftAssistant: {}, addEventListener() {} },
  console,
  Promise, Set, Map, Object, Array, String, Number, RegExp, JSON,
  fetch: async url => ({
    ok: true,
    json: async () => String(url).includes("/api/knowledge-graph/rules")
      ? { rules: storedRules }
      : staticCatalog
  })
};
const filename = path.join("app/static/assistant/engine/social-communication-model.js");
vm.runInNewContext(fs.readFileSync(filename, "utf8"), context, { filename });

async function main() {
  const model = context.window.KnowcraftAssistant.socialCommunicationModel;
  const catalog = await model.getCatalog();
  assert.ok(catalog.rules.some(rule => rule.id === "check-meeting-sequence"));
  assert.ok(!catalog.rules.some(rule => rule.id === "must-not-load"),
    "unverified social rules must never enter the active catalog");

  const first = await model.infer({ speechAct: "Greeting", context: {} });
  assert.equal(first.status, "matched");
  assert.equal(first.ruleId, "check-meeting-sequence");
  assert.equal(first.stepId, "greet");
  assert.equal(first.responseAct, "reciprocal-greeting");
  assert.equal(first.provenance.factId, "verified-social-fact");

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
  assert.equal(third.responseAct, "open-question");

  const finished = await model.infer({
    speechAct: "Statement",
    context: { lastAssistant: {
      act: "open-question",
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
