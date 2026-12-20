"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function createMemory(restoredTurns = []) {
  const window = {};
  const localStorage = { getItem() { return "test-session"; }, setItem() {} };
  const fetch = async () => ({ ok: true, json: async () => ({ turns: restoredTurns }) });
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

test("returns a concise gist instead of a message transcript", async () => {
  const memory = createMemory();
  await memory.ready;
  memory.addTurn("user", "Привет!");
  memory.addTurn("user", "Я хочу научиться программированию на Python.");
  memory.addTurn("assistant", "Хорошо, можем разобрать основы.");
  memory.addTurn("user", "Мне нравится практический подход с небольшими проектами.");
  const summary = memory.getSummary();
  assert.equal(typeof summary.essence, "string");
  assert.match(summary.essence, /научиться программированию на Python/u);
  assert.match(summary.essence, /практический подход/u);
  assert.equal(Object.hasOwn(summary, "recentDialogue"), false);
  assert.equal(Object.hasOwn(summary, "userMessages"), false);
});

test("rebuilds personal events from persisted user dialogue on session restore", async () => {
  const memory = createMemory([{
    role: "user",
    text: "Я вчера обедал супом",
    created_at: "2026-12-19T12:00:00+03:00"
  }]);
  await memory.ready;
  const result = memory.recallPersonalEvent("Питался ли я вчера супом?");
  assert.ok(result);
  assert.equal(result.event.occurredOn, "2026-12-18");
});
