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
    text: "В одном из прошлых разговоров прозвучало: «Непроверенное утверждение».",
    unverified: true,
    epistemicStatus: "unverified-dialogue-claim",
    answerPlan: {
      type: "dialogue-claim",
      deferredRealization: false,
      sourceType: "dialogue-user-claim"
    }
  },
  dialogueClaim: { id: "claim-1", source: { type: "dialogue-user-claim" } }
});
assert.equal(unverifiedDialogue.decision, "answer");
assert.equal(unverifiedDialogue.answerText, "В одном из прошлых разговоров прозвучало: «Непроверенное утверждение».");
assert.equal(unverifiedDialogue.epistemicStatus, "attributed");

const deferredDialogue = plan({
  knowledgeEvidence: { decision: "answer", confidence: 0, reason: "recalled-unverified-dialogue-claim" },
  knowledgeAnswer: {
    text: "",
    unverified: true,
    epistemicStatus: "unverified-dialogue-claim",
    factProvenance: ["claim-2"],
    answerPlan: {
      type: "dialogue-claim",
      deferredRealization: true,
      sourceType: "dialogue-user-claim"
    }
  },
  dialogueClaim: { id: "claim-2", source: { type: "dialogue-user-claim" } }
});
assert.equal(deferredDialogue.decision, "realize");
assert.equal(deferredDialogue.epistemicStatus, "attributed");

// Unverified external knowledge entries still require explicit consent.
const unverifiedEntry = plan({
  entry: { verification: { status: "pending" } },
  knowledgeEvidence: { decision: "unknown" }
}, { unverifiedCandidate: "Запись ожидает проверки" });
assert.equal(unverifiedEntry.decision, "request_unverified_consent");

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
