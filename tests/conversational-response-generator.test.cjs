const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const context = { window: {} };
vm.runInNewContext(
  fs.readFileSync("app/static/assistant/engine/conversational-response-generator.js", "utf8"),
  context
);
const generate = context.window.KnowcraftAssistant.conversationalResponseGenerator.generate;

const greeting = generate("Привет!", { entries: [] }, "small_talk");
assert.equal(greeting.questionType, "greeting");
assert.match(greeting.text, /Привет/u);
assert.equal(greeting.validation.status, "conversational");

const topics = generate("О чём поговорить?", {
  entries: [
    { id: "verified-project", topic: "project", verification: { status: "verified" }, questions: ["Что такое Knowcraft?"] },
    { id: "unverified-game", topic: "gameplay", verification: { status: "unverified" }, questions: ["Что в игре?"] }
  ]
}, "small_talk");
assert.match(topics.text, /идее и назначении Knowcraft/u);
assert.doesNotMatch(topics.text, /игровом мире/u);
assert.deepEqual(Array.from(topics.factProvenance), ["verified-project"]);

assert.equal(generate("Расскажи неизвестное", { entries: [] }, "question"), null);

const contextual = generate("подробнее", { entries: [] }, "continuation", {
  topic: "логике Комплекса",
  recent: [
    { role: "user", text: "Как Комплекс проверяет выводы?" },
    { role: "assistant", text: "Комплекс сопоставляет факты и свидетельства." }
  ]
});
assert.equal(contextual.questionType, "contextual-follow-up");
assert.match(contextual.text, /логике Комплекса/u);
assert.equal(contextual.validation.status, "conversational");
assert.equal(generate("подробнее", { entries: [] }, "continuation", null), null);
console.log("conversational-response-generator tests passed");
