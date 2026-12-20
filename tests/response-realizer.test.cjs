"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const window = {};
vm.runInNewContext(
  fs.readFileSync("app/static/assistant/engine/response-realizer.js", "utf8"),
  { window }
);
const realize = window.KnowcraftAssistant.responseRealizer.realizeLogicalProof;

async function run() {
  const answer = await realize({
    type: "and",
    truth: "true",
    children: [
      { type: "atom", truth: "true", fact_id: "fact-a" },
      { type: "atom", truth: "true", fact_id: "fact-b" }
    ]
  }, async node => ({
    text: node.fact_id === "fact-a" ? "Робот движется" : "Робот добывает ресурсы",
    reliability: {
      score: node.fact_id === "fact-a" ? 0.9 : 0.7,
      truth_state: "supported"
    },
    factProvenance: [node.fact_id]
  }));

  assert.equal(answer.text, "Логический вывод подтверждается: Робот движется и Робот добывает ресурсы.");
  assert.equal(answer.reliability.score, 0.7);
  assert.equal(answer.reliability.combination, "and_minimum");
  assert.deepEqual(Array.from(answer.factProvenance), ["fact-a", "fact-b"]);
  assert.equal(answer.generationMethod, "response-realizer-logical-proof");

  const missing = await realize({ type: "atom" }, async () => null);
  assert.equal(missing, null);
  assert.equal(await realize(null, async () => null), null);
}

run().then(() => console.log("response-realizer tests passed"));
