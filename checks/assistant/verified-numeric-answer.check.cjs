// Run from repository root:
// node checks/assistant/verified-numeric-answer.check.cjs
//
// Exercises the real knowledge schema and fact realizer. The fixture contains
// structured facts only; no answer sentence or expected answer text is stored.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const context = {
  window: {},
  console,
  Intl,
  Date,
  Map,
  Set,
  Promise,
  Number,
  String,
  Array,
  Object,
  RegExp,
  Math,
  JSON
};

function load(relativePath) {
  const filename = path.join("app/static/assistant/engine", relativePath);
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), context, { filename });
}

async function main() {
  const root = context.window.KnowcraftAssistant = {};
  load("knowledge-schema.js");
  load("fact-assertion-planner.js");
  load("fact-knowledge-answer.js");
  load("fact-realizer.js");

  const entry = {
    id: "check-lighthouse-north",
    topic: "test-fixture",
    verification: {
      status: "verified",
      review: "check-reviewed-source",
      reason: "Deterministic integration fixture"
    },
    sources: [{ id: "check-source-lighthouse", type: "test-fixture" }],
    concept_refs: ["lighthouse-north"],
    facts: {
      name: "Север",
      subject: { id: "lighthouse-north", name: "маяк Север" },
      kind: "сооружение",
      grammar: {
        lemma: "маяк",
        gender: "m",
        forms: ["маяк", "маяка", "маяку", "маяком", "маяке"]
      },
      numericProperties: {
        height: {
          key: "height",
          value: 18,
          label: "Высота",
          unit: "метров",
          aliases: ["высота", "высоту", "высоте", "высотой"]
        }
      }
    }
  };

  const knowledge = root.knowledgeSchema.normalize(
    { entries: [entry] },
    { concepts: [{
      id: "lighthouse-north",
      type: "entity",
      name: "маяк Север",
      aliases: ["Север", "маяк «Север»"],
      verification: { status: "verified" }
    }] }
  );

  const normalizedEntry = knowledge.entries.find(item => item.id === entry.id);
  assert.ok(normalizedEntry, "fixture entry must pass through knowledgeSchema.normalize");
  assert.equal(normalizedEntry.verification.status, "verified");

  const registeredFact = knowledge.registry.facts.find(fact =>
    fact.id === "check-lighthouse-north:numeric:height"
  );
  assert.ok(registeredFact, "numeric height must be registered by the real knowledge schema");
  assert.equal(registeredFact.value, 18);
  assert.equal(registeredFact.unit, "метров");
  assert.equal(registeredFact.verification.status, "verified");
  assert.equal(registeredFact.source.entryId, entry.id);
  assert.ok(
    registeredFact.source.references.some(source => source.id === "check-source-lighthouse"),
    "registered fact must retain source provenance"
  );

  const question = "Какова высота маяка Север?";
  const assertionPlanner = root.FactAssertionPlanner.create();
  const entityResolution = await assertionPlanner.resolveEntity(question, normalizedEntry.facts);
  const numericCandidate = assertionPlanner.findNumericFact(question, normalizedEntry.facts);
  const numericValidation = numericCandidate
    ? assertionPlanner.validateNumericFact(numericCandidate, normalizedEntry.facts, normalizedEntry)
    : null;
  console.log("[fact realizer diagnostics]", {
    question,
    facts: normalizedEntry.facts,
    entityResolution,
    numericCandidate,
    numericValidation
  });
  // FactKnowledgeAnswer captures planner methods during create(), so
  // instrument through a Proxy before constructing the answer generator.
  const tracedPlanner = new Proxy(assertionPlanner, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function" || ![
        "resolveEntity",
        "findNumericFact",
        "validateNumericFact",
        "isCountQuestion"
      ].includes(property)) return value;
      return (...args) => {
        const result = value(...args);
        const report = resolved => {
          console.log("[answer trace] " + String(property), {
            args,
            result: resolved
          });
          return resolved;
        };
        return result && typeof result.then === "function"
          ? result.then(report)
          : report(result);
      };
    }
  });

  console.log("[answer trace] entry guards", {
    verification: normalizedEntry.verification?.status,
    hasFacts: Boolean(normalizedEntry.facts),
    hasSubject: Boolean(normalizedEntry.facts?.subject),
    name: normalizedEntry.facts?.name,
    isCountQuestion: tracedPlanner.isCountQuestion(question)
  });

  const directKnowledgeAnswer = root.FactKnowledgeAnswer.create({
    assertionPlanner: tracedPlanner,
    morphologyEngine: root.morphologyEngine,
    utterancePlanner: root.utterancePlanner
  });
  const directAnswer = await directKnowledgeAnswer.buildFactAnswer(question, normalizedEntry, knowledge);
  const answer = await root.factRealizer.buildFactAnswer(question, normalizedEntry, knowledge);
  console.log("[realizer comparison]", {
    directAnswer,
    factRealizerAnswer: answer
  });

  assert.ok(answer, "real fact realizer must produce an answer from the structured fixture");
  assert.equal(answer.generated, true);
  assert.equal(answer.sourceEntryId, entry.id);
  assert.match(answer.text, /18/u);
  assert.match(answer.text, /метров/u);
  assert.equal(answer.validation.status, "verified");
  assert.equal(answer.questionType, "numeric-property");
  assert.ok(
    answer.factProvenance.includes("height"),
    "answer must cite the numeric property used for realization"
  );
  assert.ok(
    !Object.prototype.hasOwnProperty.call(entry, "answer")
      && !Object.prototype.hasOwnProperty.call(entry, "knowledgeParts"),
    "fixture must not contain a prewritten answer"
  );

  const pendingEntry = {
    ...entry,
    id: "check-lighthouse-pending",
    verification: { status: "pending" }
  };
  const pendingAnswer = await root.factRealizer.buildFactAnswer(
    question, pendingEntry, { entries: [pendingEntry] }
  );
  assert.equal(pendingAnswer, null, "unverified source must not produce a factual answer");

  console.log("[knowledge schema] registered verified numeric fact:", {
    factId: registeredFact.id,
    value: registeredFact.value,
    unit: registeredFact.unit,
    source: registeredFact.source
  });
  console.log("[fact realizer] generated answer:", {
    text: answer.text,
    generationMethod: answer.generationMethod,
    questionType: answer.questionType,
    sourceEntryId: answer.sourceEntryId,
    factProvenance: answer.factProvenance,
    validation: answer.validation
  });
  console.log("[epistemic guard] pending source rejected");
  console.log("VERIFIED NUMERIC ANSWER CHECK PASSED");
}

main().catch(error => {
  console.error("VERIFIED NUMERIC ANSWER CHECK FAILED");
  console.error(error);
  process.exitCode = 1;
});
