"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const context = { window: {} };
vm.runInNewContext(
  fs.readFileSync("app/static/assistant/engine/conversational-response-generator.js", "utf8"),
  context
);
const generate = context.window.KnowcraftAssistant.conversationalResponseGenerator.generate;

// Canned conversational generation is intentionally disabled. Replies must
// flow through semantic-core and the response-planning/realization pipeline.
assert.equal(generate("Привет!", { entries: [] }, "small_talk"), null);
assert.equal(generate("О чём поговорить?", { entries: [] }, "small_talk"), null);
assert.equal(generate("Расскажи неизвестное", { entries: [] }, "question"), null);
console.log("conversational-response-generator compatibility test passed");
