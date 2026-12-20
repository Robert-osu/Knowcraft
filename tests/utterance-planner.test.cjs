"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const relationSemantics = {
  relations: {
    is_a: { syntax: { kind: "copula" } },
    helps: { syntax: { kind: "verb", verbLemma: "помогать", objectCase: "dative" } },
    belongs_to: { syntax: { kind: "verb", verbLemma: "относиться", objectCase: "dative", objectPreposition: "к" } }
  }
};
const ontology = {
  concepts: [
    { id: "complex", name: "Комплекс", type: "entity" },
    { id: "assistant", name: "Виртуальный помощник", type: "concept" },
    { id: "robot", name: "Робот", type: "entity" },
    { id: "project", name: "Проект", type: "concept" }
  ]
};

const lexicon = {
  робот: { lemma: "робот", partOfSpeech: "noun", gender: "masculine", nounClass: "masculine-hard" },
  помощник: { lemma: "помощник", partOfSpeech: "noun", gender: "masculine", nounClass: "masculine-hard", animate: true },
  виртуальный: { lemma: "виртуальный", partOfSpeech: "adjective" },
  помогать: { lemma: "помогать", partOfSpeech: "verb" },
  проект: { lemma: "проект", partOfSpeech: "noun", gender: "masculine", nounClass: "masculine-hard" },
  относиться: { lemma: "относиться", partOfSpeech: "verb" }
};

const window = {
  KnowcraftAssistant: {
    morphologyEngine: {
      async getLexicalEntry(lemma) { return lexicon[String(lemma).toLocaleLowerCase("ru")] || null; },
      async analyzeWord(word) {
        const entry = lexicon[String(word).toLocaleLowerCase("ru")];
        return entry ? [{ ...entry, features: {} }] : [];
      },
      async realizePhrase(parts) {
        return parts.map(part => {
          if (part.lemma === "робот" && part.features?.case === "dative") return "роботу";
          if (part.lemma === "проект" && part.features?.case === "dative") return "проекту";
          return part.lemma;
        }).join(" ");
      },
      async inflect(lemma, features) {
        if (lemma === "помогать") return features.person === 1 ? "помогаю" : "помогает";
        if (lemma === "относиться") return "относится";
        return null;
      }
    },
    loadRelationSemantics: async () => relationSemantics,
    loadGameOntology: async () => ontology
  }
};

const context = { window };
for (const file of [
  "app/static/assistant/engine/syntax-generator.js",
  "app/static/assistant/engine/utterance-planner.js"
]) {
  vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
}

async function run() {
  const planner = window.KnowcraftAssistant.utterancePlanner;
  const result = await planner.realizeMeaning({
    entities: [
      { conceptId: "complex", status: "resolved" },
      { conceptId: "robot", status: "resolved" }
    ],
    concepts: [{ conceptId: "assistant", status: "resolved" }],
    relations: [
      { relationType: "is_a", subjectConceptId: "complex", objectConceptId: "assistant", polarity: "positive" },
      { relationType: "helps", subjectConceptId: "complex", objectConceptId: "robot", polarity: "positive" },
      { relationType: "belongs_to", subjectConceptId: "complex", objectConceptId: "project", polarity: "positive" }
    ]
  });

  assert.equal(result.text, "Комплекс — Виртуальный помощник. Комплекс помогает роботу. Комплекс относится к проекту.");
  assert.equal(result.validation.realizedRelations, 3);

  const unknown = await planner.realizeMeaning({
    entities: [{ conceptId: "complex" }],
    concepts: [],
    relations: [{ relationType: "unknown_relation", subjectConceptId: "complex", objectConceptId: "robot" }]
  });
  assert.equal(unknown, null);
}

run().then(() => console.log("utterance-planner tests passed"));
