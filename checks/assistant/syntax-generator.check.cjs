"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const calls = [];
const window = {
  KnowcraftAssistant: {
    morphologyEngine: {
      async inflect(lemma, features) {
        calls.push({ lemma, features });
        if (lemma !== "занимать") return null;
        if (features.tense === "past") return features.gender === "feminine" ? "занимала" : "занимал";
        return features.number === "plural" ? "занимают" : "занимает";
      },
      async realizePhrase(parts) {
        return parts.map(part => {
          if (part.lemma !== "клетка") return part.lemma;
          return part.features.number === "plural" ? "клетки" : "клетку";
        }).join(" ");
      }
    }
  }
};

vm.runInNewContext(
  fs.readFileSync("app/static/assistant/engine/syntax-generator.js", "utf8"),
  { window }
);

const realize = window.KnowcraftAssistant.syntaxGenerator.realizeSentence;

async function run() {
  const singular = await realize({
    subject: { text: "она", agreement: { person: 3, number: "singular", gender: "feminine" } },
    verb: { lemma: "занимать", tense: "present" },
    object: { parts: [{ lemma: "клетка", partOfSpeech: "noun", features: { case: "accusative", number: "singular" } }] }
  });
  assert.equal(singular, "Она занимает клетку.");

  const plural = await realize({
    subject: { text: "они", agreement: { person: 3, number: "plural" } },
    verb: { lemma: "занимать", tense: "present" },
    object: { parts: [{ lemma: "клетка", partOfSpeech: "noun", features: { case: "accusative", number: "plural" } }] }
  });
  assert.equal(plural, "Они занимают клетки.");

  const past = await realize({
    subject: { text: "она", agreement: { person: 3, number: "singular", gender: "feminine" } },
    verb: { lemma: "занимать", tense: "past" },
    object: { text: "клетку" },
    negation: true,
    punctuation: "!"
  });
  assert.equal(past, "Она не занимала клетку!");

  const copular = await realize({
    subject: { text: "Комплекс" },
    predicate: { text: "виртуальный помощник" },
    copula: "dash"
  });
  assert.equal(copular, "Комплекс — виртуальный помощник.");

  assert.equal(await realize({ subject: { text: "Он" } }), null);
  assert.equal(calls.length, 3);
}

run().then(() => console.log("syntax-generator tests passed"));
