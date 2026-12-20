"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "app", "static", "assistant", "engine", "semantic-message.js");
const window = {};
vm.runInNewContext(fs.readFileSync(sourcePath, "utf8"), { window });
const semanticMessage = window.KnowcraftAssistant.semanticMessage;

test("creates a versioned message without changing the original text", () => {
  const message = semanticMessage.create({
    source: {
      originalText: "Превет!",
      correctedText: "Привет!",
      corrections: [{ from: "Превет", to: "Привет" }]
    },
    interpretation: {
      intent: "small_talk",
      mode: "conversation",
      score: 0.84,
      margin: 0.12,
      confidence: null,
      method: "e5"
    },
    context: {
      topic: "Knowcraft",
      relatedTurns: [{ role: "user", text: "Продолжаем работу", timestamp: 12 }]
    }
  });

  assert.equal(message.schema, "knowcraft.semantic-message");
  assert.equal(message.schemaVersion, 1);
  assert.equal(message.source.originalText, "Превет!");
  assert.equal(message.source.correctedText, "Привет!");
  assert.equal(message.interpretation.score, 0.84);
  assert.equal(message.interpretation.confidence, null);
  assert.equal(message.context.topic, "Knowcraft");
  assert.equal(semanticMessage.validate(message).valid, true);
});

test("does not accept an empty original message", () => {
  assert.throws(
    () => semanticMessage.create({ source: { originalText: "   " } }),
    error => error?.name === "TypeError" && /originalText/.test(error.message)
  );
});

test("rejects confidence values outside the normalized range", () => {
  const message = semanticMessage.normalize({
    source: { originalText: "Проверка" },
    interpretation: { confidence: 1.2 }
  });
  const result = semanticMessage.validate(message);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.includes("interpretation.confidence")));
});

test("initializes missing semantic collections as empty arrays", () => {
  const message = semanticMessage.create({ source: { originalText: "Привет" } });
  for (const key of ["entities", "concepts", "relations", "claims", "unresolved"]) {
    assert.equal(Array.isArray(message.meaning[key]), true);
    assert.equal(message.meaning[key].length, 0);
  }
  assert.equal(message.interpretation.confidence, null);
});
