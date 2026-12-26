"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "app", "static", "assistant", "engine", "semantic-message.js");
const schemaPath = path.join(__dirname, "..", "app", "static", "assistant", "engine", "knowledge-schema.js");
const window = {};
vm.runInNewContext(fs.readFileSync(schemaPath, "utf8"), { window });
vm.runInNewContext(fs.readFileSync(sourcePath, "utf8"), { window });
const semanticMessage = window.KnowcraftAssistant.semanticMessage;
const knowledgeSchema = window.KnowcraftAssistant.knowledgeSchema;

test("creates a versioned message with corrected source text", () => {
  const message = semanticMessage.create({
    source: {
      text: "Привет!",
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
  assert.equal(message.schemaVersion, 3);
  assert.equal(message.source.text, "Привет!");
  assert.equal(message.interpretation.score, 0.84);
  assert.equal(message.interpretation.confidence, null);
  assert.equal(message.context.topic, "Knowcraft");
  assert.equal(message.context.resolution.status, "none");
  assert.equal(semanticMessage.validate(message).valid, true);
});

test("does not accept an empty original message", () => {
  assert.throws(
    () => semanticMessage.create({ source: { text: "   " } }),
    error => error?.name === "TypeError" && /source.text/.test(error.message)
  );
});

test("rejects confidence values outside the normalized range", () => {
  const message = semanticMessage.normalize({
    source: { text: "Проверка" },
    interpretation: { confidence: 1.2 }
  });
  const result = semanticMessage.validate(message);
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(error => error.includes("interpretation.confidence")));
});

test("initializes missing semantic collections as empty arrays", () => {
  const message = semanticMessage.create({ source: { text: "Привет" } });
  for (const key of ["entities", "concepts", "relations", "claims", "unresolved"]) {
    assert.equal(Array.isArray(message.meaning[key]), true);
    assert.equal(message.meaning[key].length, 0);
  }
  assert.equal(message.interpretation.confidence, null);
});


test("extracts canonical ontology mentions and preserves ambiguity", () => {
  const registry = knowledgeSchema.buildRegistry({ entries: [] }, {
    concepts: [
      { id: "crystal", name: "Кристалл", type: "entity", aliases: ["кристалл", "кристаллы"] },
      { id: "rock", name: "Скала", type: "entity", aliases: ["камень"] },
      { id: "stone", name: "Камень", type: "concept", aliases: ["камень"] }
    ]
  });
  const meaning = knowledgeSchema.extractMeaning(registry, "Кристалл и кристалл, камень и кристаллический объект.");

  assert.equal(meaning.entities.length, 2);
  assert.equal(Array.from(meaning.entities, item => item.conceptId).join(","), "crystal,crystal");
  assert.equal(meaning.unresolved.length, 1);
  assert.equal(Array.from(meaning.unresolved[0].conceptIds).join(","), "rock,stone");
  assert.equal(meaning.concepts.length, 0);
});

test("extracts relation candidates with explicit direction and keeps negation non-assertive", () => {
  const registry = knowledgeSchema.buildRegistry({ entries: [] }, {
    concepts: [
      { id: "knowcraft", name: "Knowcraft", type: "entity", aliases: [] },
      { id: "project", name: "проект", type: "concept", aliases: [] },
      { id: "assistant", name: "Комплекс", type: "entity", aliases: [] },
      { id: "system", name: "система", type: "concept", aliases: [] }
    ]
  });
  const semantics = {
    relationPatterns: {
      is_a: [
        { pattern: "является", subject: "left", object: "right" },
        { pattern: "не является", subject: "left", object: "right", polarity: "negative" }
      ]
    }
  };
  const positiveText = "Knowcraft является проект";
  const positiveMeaning = knowledgeSchema.extractMeaning(registry, positiveText);
  const positive = knowledgeSchema.extractRelationCandidates(positiveMeaning, positiveText, semantics);
  assert.equal(positive.length, 1);
  assert.equal(positive[0].relationType, "is_a");
  assert.equal(positive[0].subjectConceptId, "knowcraft");
  assert.equal(positive[0].objectConceptId, "project");
  assert.equal(positive[0].status, "candidate");
  assert.equal(positive[0].assertion, false);

  const negativeText = "Комплекс не является система";
  const negativeMeaning = knowledgeSchema.extractMeaning(registry, negativeText);
  const negative = knowledgeSchema.extractRelationCandidates(negativeMeaning, negativeText, semantics);
  assert.equal(negative.length, 1);
  assert.equal(negative[0].polarity, "negative");
  assert.equal(negative[0].assertion, false);
});

test("does not invent a relation when the connector is not modeled", () => {
  const registry = knowledgeSchema.buildRegistry({ entries: [] }, {
    concepts: [
      { id: "a", name: "Робот", type: "entity" },
      { id: "b", name: "кристалл", type: "entity" }
    ]
  });
  const text = "Робот рядом кристалл";
  const meaning = knowledgeSchema.extractMeaning(registry, text);
  assert.deepEqual(Array.from(knowledgeSchema.extractRelationCandidates(meaning, text, {
    relationPatterns: { is_a: [{ pattern: "является", subject: "left", object: "right" }] }
  })), []);
});

test("classifies speech acts without promoting linguistic claims to facts", () => {
  const assertion = "Knowcraft является проект.";
  const question = "Knowcraft является проект?";
  const conditional = "Если Knowcraft является проект, это важно.";
  assert.equal(knowledgeSchema.classifySpeechAct(assertion), "assertion");
  assert.equal(knowledgeSchema.classifySpeechAct(question), "question");
  assert.equal(knowledgeSchema.classifySpeechAct("Что такое Knowcraft"), "question");
  assert.equal(knowledgeSchema.classifySpeechAct(conditional), "conditional");
  assert.equal(knowledgeSchema.classifySpeechAct("Возможно, Knowcraft является проект."), "hypothesis");
  assert.equal(knowledgeSchema.classifySpeechAct("Покажи проект"), "directive");
  assert.equal(knowledgeSchema.classifySpeechAct("Еслика — неизвестное слово"), "assertion");

  const registry = knowledgeSchema.buildRegistry({ entries: [] }, {
    concepts: [
      { id: "knowcraft", name: "Knowcraft", type: "entity" },
      { id: "project", name: "проект", type: "concept" }
    ]
  });
  const semantics = {
    relationPatterns: {
      is_a: [{ pattern: "является", subject: "left", object: "right" }]
    }
  };
  const meaning = knowledgeSchema.extractMeaning(registry, assertion);
  const relations = knowledgeSchema.extractRelationCandidates(meaning, assertion, semantics);
  const claims = knowledgeSchema.extractClaimCandidates(relations, assertion);
  assert.equal(claims.length, 1);
  assert.equal(claims[0].kind, "claim");
  assert.equal(claims[0].declarativeForm, true);
  assert.equal(claims[0].assertion, false);
  assert.equal(claims[0].status, "candidate");
});

test("marks interrogative relation candidates as queries, not assertions", () => {
  const registry = knowledgeSchema.buildRegistry({ entries: [] }, {
    concepts: [
      { id: "knowcraft", name: "Knowcraft", type: "entity" },
      { id: "project", name: "проект", type: "concept" }
    ]
  });
  const text = "Knowcraft является проект?";
  const meaning = knowledgeSchema.extractMeaning(registry, text);
  const relations = knowledgeSchema.extractRelationCandidates(meaning, text, {
    relationPatterns: { is_a: [{ pattern: "является", subject: "left", object: "right" }] }
  });
  const claims = knowledgeSchema.extractClaimCandidates(relations, text);
  assert.equal(claims[0].kind, "query");
  assert.equal(claims[0].speechAct, "question");
  assert.equal(claims[0].assertion, false);
});


test("preserves every dialogue act without promoting it to a knowledge assertion", () => {
  const acts = [
    { type: "question", speechAct: "Question", text: "Что это?", epistemicStatus: "not-applicable" },
    { type: "command", speechAct: "Directive", text: "Покажи это.", epistemicStatus: "not-applicable" },
    { type: "assumption", speechAct: "Hypothesis", text: "Возможно, это работает.", epistemicStatus: "unverified" },
    { type: "assertion", speechAct: "Statement", text: "Это работает.", epistemicStatus: "unverified" }
  ];
  const message = semanticMessage.create({
    source: { text: "Это работает." },
    dialogue: { acts }
  });
  assert.deepEqual(Array.from(message.dialogue.acts, act => act.type),
    ["question", "command", "assumption", "assertion"]);
  assert.equal(message.meaning.claims.length, 0);
  assert.equal(message.dialogue.acts[3].epistemicStatus, "unverified");
  assert.equal(semanticMessage.validate(message).valid, true);
});

test("builder emits a dialogue act for questions without creating a claim", () => {
  const builderPath = path.join(__dirname, "..", "app", "static", "assistant", "engine", "semantic-message-builder.js");
  vm.runInNewContext(fs.readFileSync(builderPath, "utf8"), { window });
  const builder = window.KnowcraftAssistant.SemanticMessageBuilder.create({
    semanticMessageFactory: semanticMessage,
    grammarMetadata: { source: "test", adapterVersion: "1", coverageLoaded: true }
  });
  const result = builder.build({
    parsedStructure: { status: "parsed" },
    bestParses: [], syntaxRoles: [], normalizedSemanticRoles: [], parses: [],
    contextualParseResolution: { status: "none" },
    discourse: { speechAct: "Question", function: "request-information", requiresResponse: true },
    contextualIntent: { action: null, execution: null },
    semanticAmbiguities: [], unresolvedReferences: [], context: {},
    options: { turnId: "question-1" }, text: "Что это?"
  });
  assert.equal(result.semanticMessage.dialogue.acts[0].type, "question");
  assert.equal(result.semanticMessage.dialogue.acts[0].text, "Что это?");
  assert.equal(result.semanticMessage.meaning.claims.length, 0);
  assert.equal(semanticMessage.validate(result.semanticMessage).valid, true);
});

test("builder keeps an unverified statement as an attributed dialogue act", () => {
  const builder = window.KnowcraftAssistant.SemanticMessageBuilder.create({
    semanticMessageFactory: semanticMessage,
    grammarMetadata: { source: "test", adapterVersion: "1", coverageLoaded: true }
  });
  const roles = [
    { role: "subject", lemma: "Knowcraft", conceptId: "knowcraft" },
    { role: "predicate", lemma: "является" },
    { role: "object", lemma: "проект", conceptId: "project" }
  ];
  const result = builder.build({
    parsedStructure: { status: "parsed" },
    bestParses: [], syntaxRoles: [], normalizedSemanticRoles: roles, parses: [],
    contextualParseResolution: { status: "none" },
    discourse: { speechAct: "Statement", function: "inform", polarity: "positive", requiresResponse: false },
    contextualIntent: { action: null, execution: null },
    semanticAmbiguities: [], unresolvedReferences: [], context: {},
    options: { turnId: "statement-1" }, text: "Knowcraft является проект."
  });
  const act = result.semanticMessage.dialogue.acts[0];
  assert.equal(act.type, "assertion");
  assert.equal(act.epistemicStatus, "unverified");
  assert.equal(act.proposition.status, "candidate");
  assert.equal(result.semanticMessage.meaning.claims.length, 0);
});

test("attaches source provenance to every extracted claim", () => {
  const message = semanticMessage.create({
    source: {
      text: "Knowcraft является проект.",
      provenance: {
        origin: "conversation", speaker: "user",
        turnId: "request-17", recordedAt: "2026-12-20T10:00:00.000Z"
      }
    },
    meaning: { claims: [{ id: "claim-1", status: "candidate", assertion: false }] }
  });

  assert.deepEqual(JSON.parse(JSON.stringify(message.source.provenance)), {
    origin: "conversation", speaker: "user",
    turnId: "request-17", recordedAt: "2026-12-20T10:00:00.000Z"
  });
  assert.deepEqual(JSON.parse(JSON.stringify(message.meaning.claims[0].provenance)),
    JSON.parse(JSON.stringify(message.source.provenance)));
  assert.equal(semanticMessage.validate(message).valid, true);
});


test("keeps dialogue resolution separate from the original user message", () => {
  const message = semanticMessage.create({
    source: { text: "А почему?" },
    context: {
      resolution: {
        status: "resolved",
        strategy: "knowledge-context",
        references: [{ entity: "добыча", source: "knowledge-context" }],
        unresolved: []
      }
    }
  });

  assert.equal(message.source.text, "А почему?");
  assert.equal(message.context.resolution.status, "resolved");
  assert.equal(message.context.resolution.references[0].entity, "добыча");
  assert.equal(semanticMessage.validate(message).valid, true);
});
