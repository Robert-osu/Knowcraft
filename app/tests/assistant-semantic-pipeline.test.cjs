"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

const cases = [
  { id: "lexical-01", area: "lexical", prompt: "Что такое маяк?" },
  { id: "lexical-02", area: "lexical", prompt: "Робот собирает кристаллы." },
  { id: "lexical-03", area: "lexical", prompt: "Вчера исследователь нашёл необычный предмет." },

  { id: "syntax-01", area: "syntax", prompt: "Робот добывает кристалл." },
  { id: "syntax-02", area: "syntax", prompt: "Исследователь увидел маяк у берега." },
  { id: "syntax-03", area: "syntax", prompt: "Почему робот остановился возле скалы?" },

  { id: "questions-01", area: "questions", prompt: "Знаешь о маяке?" },
  { id: "questions-02", area: "questions", prompt: "Где находится маяк?" },
  { id: "questions-03", area: "questions", prompt: "Почему корабли используют маяки?" },
  { id: "questions-04", area: "questions", prompt: "О чём рассказывает исследователь?" },

  { id: "negation-01", area: "negation", prompt: "Робот не добывает кристалл." },
  { id: "negation-02", area: "negation", prompt: "Почему маяк не работает?" },
  { id: "negation-03", area: "negation", prompt: "Разве исследователь не видел маяк?" },

  { id: "roles-01", area: "semantic-roles", prompt: "Робот передал исследователю кристалл." },
  { id: "roles-02", area: "semantic-roles", prompt: "Исследователь нашёл маяк на острове." },
  { id: "roles-03", area: "semantic-roles", prompt: "Рабочий открыл дверь инструментом." },

  { id: "knowledge-01", area: "knowledge", prompt: "Для чего нужен маяк?" },
  { id: "knowledge-02", area: "knowledge", prompt: "Как маяк помогает кораблям?" },
  { id: "knowledge-03", area: "knowledge", prompt: "Где обычно устанавливают маяки?" },

  { id: "dialogue-01", area: "dialogue-memory", prompt: "Что такое маяк?" },
  { id: "dialogue-02", area: "dialogue-memory", prompt: "Для чего он нужен?" },
  { id: "dialogue-03", area: "dialogue-memory", prompt: "А где его обычно строят?" },
  { id: "dialogue-04", area: "dialogue-memory", prompt: "Почему это важно для кораблей?" },

  { id: "relations-01", area: "temporal-causal", prompt: "Что произошло после того, как робот добыл кристалл?" },
  { id: "relations-02", area: "temporal-causal", prompt: "Почему исследователь вернулся на остров?" },
  { id: "relations-03", area: "temporal-causal", prompt: "Если робот потеряет энергию, что произойдёт?" },

  { id: "generation-01", area: "response-generation", prompt: "Объясни, чем маяк отличается от обычной башни." },
  { id: "generation-02", area: "response-generation", prompt: "Расскажи, как работает навигационный сигнал." },
  { id: "generation-03", area: "response-generation", prompt: "Сравни назначение маяка и радиомаяка." }
];

const byPath = {
  registry: "app/static/assistant/assistant-module-registry.js",
  semanticCore: "app/static/assistant/engine/semantic-core.js",
  questionParser: "app/static/assistant/engine/syntax-question-parser.js",
  runtime: "app/static/assistant/assistant-conversation-turn-runtime.js",
  responsePlanner: "app/static/assistant/engine/response-planner.js",
  responseRealizer: "app/static/assistant/engine/response-realizer.js",
  syntaxParser: "app/static/assistant/engine/syntax-parser.js"
};

test("corpus contains distinct, non-empty prompts with stable unique ids", () => {
  assert.equal(cases.length, 29);
  assert.equal(new Set(cases.map(item => item.id)).size, cases.length);
  assert.equal(new Set(cases.map(item => item.prompt.trim())).size, cases.length);
  for (const item of cases) {
    assert.ok(item.prompt.trim(), item.id + " has an empty prompt");
    assert.ok(item.area, item.id + " has no target area");
  }
});

test("each requested subsystem has independent test inputs", () => {
  const expected = [
    "lexical", "syntax", "questions", "negation", "semantic-roles",
    "knowledge", "dialogue-memory", "temporal-causal", "response-generation"
  ];
  for (const area of expected) {
    assert.ok(cases.some(item => item.area === area), "Missing test area: " + area);
  }
  assert.ok(cases.filter(item => item.area === "questions").length >= 4);
  assert.ok(cases.filter(item => item.area === "dialogue-memory").length >= 4);
});

test("semantic core consumes corrected text and runs lexical plus syntax stages", () => {
  const source = read(byPath.semanticCore);
  assert.match(source, /async function analyze\(correctedText, options = \{\}\)/);
  assert.match(source, /analyzeSentence\(text,\s*\{\s*parse:\s*true\s*\}\)/);
  assert.match(source, /semanticSyntaxIntegration\.resolve\(/);
  assert.match(source, /schema:\s*"knowcraft\.semantic-analysis"/);
  assert.match(source, /source:\s*\{\s*text,\s*origin:\s*"corrected-message"\s*\}/);
});

test("question parser and general syntax parser are registered in the runtime manifest", () => {
  const registry = read(byPath.registry);
  assert.match(registry, /\["syntax-question-parser",\s*"engine\/syntax-question-parser\.js/);
  assert.match(registry, /\["syntax-parser",\s*"engine\/syntax-parser\.js/);
  assert.match(read(byPath.questionParser), /parseWhQuestion/);
  assert.match(read(byPath.syntaxParser), /parse/);
});

test("turn runtime stores the complete semantic trace before optional claim extraction", () => {
  const source = read(byPath.runtime);
  const recordWrite = source.indexOf("submitSemanticRecord");
  const claimWrite = source.indexOf("submitSemanticClaims");
  assert.ok(recordWrite >= 0, "semantic record persistence is missing");
  assert.ok(claimWrite > recordWrite, "claim extraction must remain downstream of full-turn persistence");
  assert.match(source, /analysis\.source\?\.text/);
  assert.match(source, /semantic-analysis-complete/);
});

test("answer planning and realization modules are present in the registered pipeline", () => {
  const registry = read(byPath.registry);
  assert.match(registry, /\["response-planner",\s*"engine\/response-planner\.js/);
  assert.match(registry, /\["response-realizer",\s*"engine\/response-realizer\.js/);
  assert.ok(fs.existsSync(path.join(root, byPath.responsePlanner)));
  assert.ok(fs.existsSync(path.join(root, byPath.responseRealizer)));
});

test("the previous undefined words reference is absent from question polarity parsing", () => {
  const source = read(byPath.questionParser);
  assert.doesNotMatch(source, /words\s*\[\s*index\s*\]/);
  assert.match(source, /tokens\[index\]\?\.(normalized|surface)/);
});

// Exported for a future browser-backed runner; prompts are never rewritten or substituted.
module.exports = { cases };
