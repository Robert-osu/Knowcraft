const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(
  "app/static/assistant/engine/intent-classifier.js",
  "utf8"
);

function createClassifier() {
  const root = {
    commandRouter: {
      resolveOntologyMiningRequest: async () => null,
      parseAmbiguousActionRequest: () => null,
      parseMovementCommand: () => null,
      parseSaveLocationCommand: () => null,
      resolveProfessionAction: async () => null,
      parseGameCommand: () => null
    }
  };
  const context = {
    window: { KnowcraftAssistant: root },
    console,
    Math,
    Set,
    String,
    RegExp
  };
  vm.runInNewContext(source, context, { filename: "intent-classifier.js" });
  return root.classifyIntent;
}

test("assistant presence questions stay in conversation routing", async () => {
  const classifyIntent = createClassifier();

  for (const phrase of ["ты на связи?", "ты здесь?", "ты работаешь?"]) {
    const result = await classifyIntent(phrase);
    assert.equal(result.intent, "current_activity", phrase);
    assert.equal(result.mode, "conversation", phrase);
    assert.equal(result.method, "assistant-presence-question", phrase);
  }
});
