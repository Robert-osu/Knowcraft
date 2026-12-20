const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const context = { window: {} };
vm.runInNewContext(
  fs.readFileSync("app/static/assistant/engine/response-planner.js", "utf8"),
  context
);
const plan = context.window.KnowcraftAssistant.responsePlanner.plan;

assert.equal(plan({
  knowledgeEvidence: { decision: "answer", confidence: 0.8, reason: "verified" },
  knowledgeAnswer: { text: "Подтверждённый ответ", factProvenance: ["fact-1"] }
}).decision, "answer");

const unverifiedDialogue = plan({
  knowledgeEvidence: { decision: "answer", confidence: 0, reason: "recalled-unverified-dialogue-claim" },
  knowledgeAnswer: {
    text: "Непроверенное утверждение",
    unverified: true,
    epistemicStatus: "unverified-dialogue-claim"
  }
});
assert.equal(unverifiedDialogue.decision, "request_unverified_consent");
assert.equal(unverifiedDialogue.answerText, "Непроверенное утверждение");

assert.equal(plan({
  entry: { verification: { status: "pending" } },
  knowledgeEvidence: { decision: "unknown" }
}, { unverifiedCandidate: "Запись ожидает проверки" }).decision, "request_unverified_consent");

assert.equal(plan({
  knowledgeEvidence: { decision: "answer", confidence: 1 },
  knowledgeAnswer: { text: "   " }
}).decision, "knowledge_gap");

assert.equal(plan(null).decision, "knowledge_gap");
console.log("response-planner tests passed");
