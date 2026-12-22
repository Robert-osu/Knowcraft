"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function createMemory() {
  const window = {};
  const localStorage = {
    getItem() { return "test-session"; },
    setItem() {}
  };
  const fetch = async () => ({
    ok: true,
    json: async () => ({ turns: [] })
  });
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "app/static/assistant/engine/conversation-memory.js"), "utf8"),
    { window, localStorage, fetch, console, globalThis: { crypto: null } }
  );
  return window.KnowcraftAssistant.conversationMemory;
}

test("resolves a pronoun from the active knowledge subject and recent assistant turn", async () => {
  const memory = createMemory();
  await memory.ready;
  memory.setKnowledgeContext({ entryId: "skill-mining", subject: "навык добычи", items: [] });
  memory.addTurn("assistant", "Навык добычи позволяет получать ресурсы.");
  memory.addTurn("user", "А он развивается?");
  const result = memory.resolveFollowUp("А он развивается?");
  assert.equal(result.resolvedReference.entity, "навык добычи");
  assert.equal(result.resolvedReference.source, "knowledge-context");
  assert.deepEqual(Array.from(result.unresolvedReferences), []);
});

test("keeps a pronoun unresolved when several knowledge items are possible", async () => {
  const memory = createMemory();
  await memory.ready;
  memory.setKnowledgeContext({
    entryId: "player-skills-overview",
    subject: "навыки робота",
    items: ["добыча", "скорость", "защита"]
  });
  memory.addTurn("assistant", "У робота есть несколько навыков.");
  memory.addTurn("user", "А он развивается?");
  const result = memory.resolveFollowUp("А он развивается?");
  assert.equal(result.resolvedReference, null);
  assert.deepEqual(Array.from(result.unresolvedReferences[0].candidates),
    ["навык добыча", "навык скорость", "навык защита"]);
});

test("resolves an ordinal only to the corresponding item in the active list", async () => {
  const memory = createMemory();
  await memory.ready;
  memory.setKnowledgeContext({
    entryId: "player-skills-overview",
    subject: "навыки робота",
    items: ["добыча", "скорость", "защита"]
  });
  memory.addTurn("assistant", "Навыки: добыча, скорость и защита. Первый навык — добыча.");
  memory.addTurn("user", "А второй?");
  const result = memory.resolveFollowUp("А второй?");
  assert.equal(result.resolvedReference.entity, "навык скорость");
});
