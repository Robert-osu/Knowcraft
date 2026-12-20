"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function createMemory() {
  const window = {};
  const localStorage = { getItem() { return "test-session"; }, setItem() {} };
  const fetch = async () => ({ ok: true, json: async () => ({ turns: [] }) });
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "app/static/assistant/engine/conversation-memory.js"), "utf8"),
    { window, localStorage, fetch, console, globalThis: { crypto: null } }
  );
  return window.KnowcraftAssistant.conversationMemory;
}

test("remembers a user-reported meal and answers a matching follow-up", async () => {
  const memory = createMemory();
  await memory.ready;
  memory.addTurn("user", "Я вчера обедал супом");
  const result = memory.recallPersonalEvent("Питался ли я вчера супом?");
  assert.ok(result);
  assert.match(result.text, /Ты сообщал, что вчера обедал супом/u);
  assert.equal(result.event.kind, "personal_event");
  assert.equal(result.event.verification, "not_independently_verified");
});

test("does not answer a personal-event question from an unrelated remembered event", async () => {
  const memory = createMemory();
  await memory.ready;
  memory.addTurn("user", "Я вчера обедал супом");
  assert.equal(memory.recallPersonalEvent("Питался ли я вчера пиццей?"), null);
});

test("does not turn a question into a remembered personal event", async () => {
  const memory = createMemory();
  await memory.ready;
  memory.addTurn("user", "Питался ли я вчера супом?");
  assert.equal(memory.recallPersonalEvent("Питался ли я вчера супом?"), null);
});

test("excludes technical knowledge-gap responses from conversational recall", async () => {
  const memory = createMemory();
  await memory.ready;
  memory.addTurn("user", "Я вчера обедал супом");
  memory.addTurn("assistant", "По запросу «привет» генератор не нашёл достаточных подтверждённых фактов, чтобы составить ответ.");
  const summary = memory.getSummary();
  assert.equal(summary.recentDialogue.some(turn => turn.role === "assistant"), false);
});
