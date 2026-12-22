"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const relationSemantics = {
  relations: {
    is_a: { syntax: { kind: "copula" } },
    helps: { syntax: { kind: "verb", verbLemma: "помогать" } },
    created_by: { syntax: { kind: "relational-noun", nounLemma: "создатель", subjectCase: "genitive" } },
    belongs_to: { syntax: { kind: "verb", verbLemma: "относиться" } }
  }
};
const ontology = {
  concepts: [
    { id: "complex", name: "Комплекс", type: "entity" },
    { id: "assistant", name: "Виртуальный помощник", type: "concept" },
    { id: "robot", name: "Робот", type: "entity" },
    { id: "project", name: "Проект", type: "concept" },
    { id: "majin", name: "Majin", type: "entity" },
    { id: "majin", name: "Majin", type: "entity" }
  ]
};
const valency = {
  schema: "knowcraft.russian-verb-valency",
  verbs: [
    { lemma: "помогать", category: "V2", aspect: "imperfective", complements: [{ role: "recipient", case: "dative" }] },
    { lemma: "относиться", category: "V2", aspect: "imperfective", complements: [{ role: "reference", preposition: "к", case: "dative" }] },
    { lemma: "передавать", category: "V3", aspect: "imperfective", complements: [{ role: "theme", case: "accusative" }, { role: "recipient", case: "dative" }] },
    { lemma: "уметь", category: "VV", aspect: "imperfective", complements: [{ category: "VP", role: "action" }] },
    { lemma: "разобраться", category: "V2", aspect: "perfective", complements: [{ role: "topic", preposition: "в", case: "prepositional" }] }
  ]
};
const lexicon = {
  робот: { lemma: "робот", partOfSpeech: "noun", gender: "masculine", nounClass: "masculine-hard", animate: true },
  помощник: { lemma: "помощник", partOfSpeech: "noun", gender: "masculine", nounClass: "masculine-hard", animate: true },
  виртуальный: { lemma: "виртуальный", partOfSpeech: "adjective" },
  проект: { lemma: "проект", partOfSpeech: "noun", gender: "masculine", nounClass: "masculine-hard" },
  письмо: { lemma: "письмо", partOfSpeech: "noun", gender: "neuter", nounClass: "neuter-e" },
  создатель: { lemma: "создатель", partOfSpeech: "noun", gender: "masculine", nounClass: "masculine-hard", animate: true },
  система: { lemma: "система", partOfSpeech: "noun", gender: "feminine", nounClass: "feminine-a" }
};
const window = {
  dispatchEvent() { return true; },
  KnowcraftAssistant: {
    morphologyEngine: {
      async getLexicalEntry(lemma) { return lexicon[String(lemma).toLocaleLowerCase("ru")] || null; },
      async analyzeWord(word) {
        const entry = lexicon[String(word).toLocaleLowerCase("ru")];
        return entry ? [{ ...entry, features: {} }] : [];
      },
      async inflect(lemma, features) {
        const forms = {
          "робот:dative:singular": "роботу",
          "робот:accusative:singular": "робота",
            "робот:genitive:singular": "робота",
            "робот:genitive:plural": "роботов",
          "проект:dative:singular": "проекту",
          "проект:genitive:singular": "проекта",
          "проект:instrumental:singular": "проектом",
          "проект:prepositional:singular": "проекте",
          "робот:instrumental:singular": "роботом",
          "сильный:instrumental:singular": "сильным",
          "который:dative:singular": "которому",
          "письмо:accusative:singular": "письмо",
          "система:dative:singular": "системе",
          "система:genitive:singular": "системы"
        };
        if (features.partOfSpeech === "adjective" || features.partOfSpeech === "noun") {
          return forms[lemma + ":" + (features.case || "nominative") + ":" + (features.number || "singular")] || lemma;
        }
        if (lemma === "работать") {
          if (features.tense === "past") return features.gender === "feminine" ? "работала" : "работал";
          if (features.tense === "present") return "работает";
        }
        if (lemma === "помогать") {
          if (features.form === "infinitive") return "помогать";
          if (features.tense === "past") return "помогал";
          if (features.tense === "present") return features.person === 1 ? "помогаю" : "помогает";
        }
        if (lemma === "относиться") return "относится";
        if (lemma === "разобраться") return features.tense === "past" ? "разобрался" : "разберётся";
        if (lemma === "хотеть") return features.form === "infinitive" ? "хотеть" : "хочу";
        if (lemma === "уметь") return features.form === "infinitive" ? "уметь" : "умею";
        if (lemma === "читать") return features.form === "infinitive" ? "читать" : null;
        if (lemma === "знать") return features.form === "infinitive" ? "знать" : "знаю";
        if (lemma === "становиться") return features.form === "infinitive" ? "становиться" : "становится";
        if (lemma === "передавать") {
          if (features.tense === "past") return "передавал";
          if (features.tense === "present") return features.person === 1 ? "передаю" : "передаёт";
        }
        return null;
      },
      async realizePhrase(parts) {
        return parts.map(part => {
          const key = part.lemma + ":" + (part.features?.case || "nominative") + ":" + (part.features?.number || "singular");
          const forms = {
            "робот:dative:singular": "роботу",
            "робот:accusative:singular": "робота",
            "робот:genitive:singular": "робота",
            "робот:genitive:plural": "роботов",
            "проект:dative:singular": "проекту",
            "проект:genitive:singular": "проекта",
            "проект:instrumental:singular": "проектом",
            "проект:prepositional:singular": "проекте",
            "робот:instrumental:singular": "роботом",
            "письмо:accusative:singular": "письмо",
            "система:dative:singular": "системе",
            "система:genitive:singular": "системы"
          };
          if (forms[key]) return forms[key];
          if (part.lemma === "виртуальный") return "виртуальный";
          return part.lemma;
        }).join(" ");
      }
    },
    loadRelationSemantics: async () => relationSemantics,
    loadGameOntology: async () => ontology
  }
};
class TestEvent { constructor(type) { this.type = type; } }
const context = {
  window,
  Event: TestEvent,
  fetch: async () => ({ ok: true, json: async () => valency })
};
for (const file of [
  "app/static/assistant/engine/russian-grammar.js",
  "app/static/assistant/engine/syntax-generator.js",
  "app/static/assistant/engine/utterance-planner.js"
]) {
  vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
}

async function run() {
  const valencyData = JSON.parse(fs.readFileSync("app/static/assistant/knowledge/russian-verb-valency.json", "utf8"));
  const morphologyData = JSON.parse(fs.readFileSync("app/static/assistant/knowledge/typo-dictionary-ru.json", "utf8"));
  const morphologyLemmas = new Set(morphologyData.entries.map(entry => entry.lemma));
  assert.ok(valencyData.verbs.every(entry => morphologyLemmas.has(entry.lemma)));

  const grammar = window.KnowcraftAssistant.russianGrammar;
  const planner = window.KnowcraftAssistant.utterancePlanner;

  assert.equal(JSON.stringify(grammar.normalizeFeatures({
    person: 2, number: "plural", gender: "feminine", case: "dative",
    tense: "future", aspect: "imperfective", mood: "indicative",
    polarity: "negative", voice: "active", animacy: "animate"
  })), JSON.stringify({
    person: 2, number: "plural", gender: "feminine", case: "dative",
    tense: "future", aspect: "imperfective", mood: "indicative",
    polarity: "negative", voice: "active", animacy: "animate"
  }));
  assert.equal(grammar.normalizeFeatures({ number: "dual" }), null);
  assert.equal(grammar.normalizeFeatures({ person: 4 }), null);
  assert.equal(JSON.stringify(grammar.mergeFeatures(
    { person: 1, number: "singular" },
    { tense: "past", polarity: "negative" }
  )), JSON.stringify({ person: 1, number: "singular", tense: "past", polarity: "negative" }));
  const grammarVerb = await grammar.getVerb("помогать");
  assert.equal(grammarVerb.category, "V2");
  assert.equal(grammarVerb.complements[0].case, "dative");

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
  assert.equal(result.text, "Комплекс — виртуальный помощник, помогает роботу и относится к проекту.");
  assert.equal(result.validation.realizedRelations, 3);

  const creatorAnswer = await planner.realizeMeaning({
    entities: [{ conceptId: "project" }, { conceptId: "majin" }],
    concepts: [],
    relations: [
      { relationType: "created_by", subjectConceptId: "project", objectConceptId: "majin", polarity: "positive" }
    ]
  });
  assert.equal(creatorAnswer.text, "Создатель проекта — Majin.");

  const coordinated = grammar.mkConjNP([
    grammar.mkNP(grammar.mkCN(grammar.mkN("робот", lexicon.робот))),
    grammar.mkNP(grammar.mkCN(grammar.mkN("проект", lexicon.проект)))
  ]);
  assert.equal(coordinated.agreement.number, "plural");
  assert.equal(await grammar.realizeNP(coordinated), "робот и проект");
  assert.equal(await grammar.realizeNP(coordinated, "dative"), "роботу и проекту");
  assert.equal(grammar.mkConjNP([coordinated]), null);
  const feminineNP = grammar.mkNP(grammar.mkCN(grammar.mkN("система", lexicon.система)));
  const declinedFeminineNP = grammar.mkNP(feminineNP, { grammaticalCase: "dative" });
  assert.equal(declinedFeminineNP.agreement.gender, "feminine");
  assert.equal(declinedFeminineNP.agreement.number, "singular");
  assert.equal(declinedFeminineNP.features.case, "dative");
  assert.equal(await grammar.realizeNP(declinedFeminineNP), "системе");
  assert.equal(await grammar.realizeNP(declinedFeminineNP, "genitive"), "системы");

  const syntax = window.KnowcraftAssistant.syntaxGenerator;
  const sender = grammar.mkNP({ text: "Я", grammaticalCase: "nominative", agreement: { person: 1, number: "singular" } });
  const robotNP = grammar.mkNP(grammar.mkCN(grammar.mkN("робот", lexicon.робот)));
  const projectNP = grammar.mkNP(grammar.mkCN(grammar.mkN("проект", lexicon.проект)));
  const helpVP = grammar.mkVP(grammarVerb, [robotNP]);
  const helpProjectVP = grammar.mkVP(grammarVerb, [projectNP]);
  const pastFeatureVP = grammar.mkVP(grammarVerb, [robotNP], {
    features: { tense: "past", polarity: "negative" }
  });
  assert.equal(pastFeatureVP.features.tense, "past");
  assert.equal(pastFeatureVP.features.polarity, "negative");
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(sender, pastFeatureVP))),
    "Я не помогал роботу.");
  const feminineSubject = grammar.mkNP({ text: "Система", agreement: { person: 3, number: "singular", gender: "feminine" } });
  const femininePastVP = grammar.mkVP(grammar.mkV("работать"), [], { tense: "past" });
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(feminineSubject, femininePastVP))),
    "Система работала.");
  assert.equal(grammar.mkVP(grammarVerb, [robotNP], { features: { mood: "unknown" } }), null);
  const coordinatedVP = grammar.mkConjVP([helpVP, helpProjectVP]);
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(sender, coordinatedVP))),
    "Я помогаю роботу и помогаю проекту.");
  assert.equal(grammar.mkConjVP([helpVP]), null);
  const sentence1 = grammar.mkS(grammar.mkCl(sender, helpVP));
  const sentence2 = grammar.mkS(grammar.mkCl(robotNP, helpProjectVP));
  assert.equal(await syntax.realizeStructure(grammar.mkConjS([sentence1, sentence2])),
    "Я помогаю роботу и робот помогает проекту.");
  const ap = grammar.mkAP(grammar.mkA("виртуальный"));
  const coordinatedAP = grammar.mkConjAP([ap, ap]);
  const masculine = grammar.mkNP(grammar.mkCN(grammar.mkN("робот", lexicon.робот)));
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(masculine, grammar.mkComp(coordinatedAP)))),
    "Робот виртуальный и виртуальный.");
  assert.equal(grammar.mkConjAP([ap]), null);

  const toProject = grammar.mkPP(grammar.mkPrep("к", "dative"), projectNP);
  assert.equal(await grammar.realizePP(toProject), "к проекту");
  assert.equal(grammar.mkPP(grammar.mkPrep("к", "dative"), null), null);
  const go = await grammar.getVerb("помогать");
  const withAdjunct = grammar.mkVP(go, [robotNP], { adverbials: [toProject] });
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(sender, withAdjunct))),
    "Я помогаю роботу к проекту.");
  const modified = grammar.mkModCN(grammar.mkCN(grammar.mkN("робот", lexicon.робот)), toProject);
  assert.equal(await grammar.realizeNP(grammar.mkNP(modified)), "робот к проекту");

  const instrumentalProject = grammar.mkNP(
    grammar.mkCN(grammar.mkN("проект", lexicon.проект)),
    { grammaticalCase: "instrumental" }
  );
  const a2 = grammar.mkA2("довольный", { case: "instrumental" });
  const a2Phrase = grammar.mkComplA2(a2, instrumentalProject);
  assert.equal(await syntax.realizeAP(a2Phrase, { number: "singular", gender: "masculine" }),
    "довольный проектом");
  const genitiveProject = grammar.mkNP(
    grammar.mkCN(grammar.mkN("проект", lexicon.проект)),
    { grammaticalCase: "genitive" }
  );
  const instrumentalRobot = grammar.mkNP(
    grammar.mkCN(grammar.mkN("робот", lexicon.робот)),
    { grammaticalCase: "instrumental" }
  );
  const n3 = grammar.mkN3("обмен", { case: "genitive" }, { case: "instrumental" });
  const n3Phrase = grammar.mkNP(grammar.mkComplN3(n3, genitiveProject, instrumentalRobot));
  assert.equal(await grammar.realizeNP(n3Phrase), "обмен проекта роботом");

  const infinitiveVP = grammar.mkVP(grammar.mkV("читать"), [], { mood: "infinitive" });
  const abilityVerb = await grammar.getVerb("уметь");
  assert.equal(abilityVerb.category, "VV");
  const abilityVP = grammar.mkVP(abilityVerb, [infinitiveVP]);
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(sender, abilityVP))),
    "Я умею читать.");
  const wantVP = grammar.mkVP(grammar.mkVV("хотеть"), [infinitiveVP]);
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(sender, wantVP))),
    "Я хочу читать.");
  const subordinate = grammar.mkS(grammar.mkCl(robotNP, helpProjectVP));
  const knowVP = grammar.mkVP(grammar.mkVS("знать"), [subordinate]);
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(sender, knowVP))),
    "Я знаю, что робот помогает проекту.");
  const becomeVP = grammar.mkVP(grammar.mkVA("становиться"), [grammar.mkAP(grammar.mkA("сильный"))]);
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(robotNP, becomeVP))),
    "Робот становится сильным.");
  const whoQuestion = grammar.mkQS(grammar.mkQCl(grammar.mkIP("кто"), null, helpVP));
  assert.equal(await syntax.realizeStructure(whoQuestion), "Кто помогает роботу?");
  const polarQuestion = grammar.mkQS(grammar.mkQCl(null, sender, helpVP));
  assert.equal(await syntax.realizeStructure(polarQuestion), "Я помогаю роботу?");
  assert.equal(await grammar.realizeIP(grammar.mkIP("кто"), "dative"), "кому");
  assert.equal(grammar.mkIP("где"), null);
  const howQuestion = grammar.mkQS(grammar.mkQCl(grammar.mkIAdv("как"), robotNP, helpProjectVP, { kind: "wh-adverb" }));
  assert.equal(await syntax.realizeStructure(howQuestion), "Как робот помогает проекту?");
  assert.equal(grammar.mkIAdv("почему").category, "IAdv");
  assert.equal(grammar.mkIAdv("неизвестно"), null);
  const objectQuestionVP = grammar.mkVP(grammarVerb, [grammar.mkIP("кто")]);
  const objectQuestion = grammar.mkQS(grammar.mkQCl(grammar.mkIP("кто"), robotNP, objectQuestionVP, {
    kind: "wh-object", complementIndex: 0
  }));
  assert.equal(await syntax.realizeStructure(objectQuestion), "Кому робот помогает?");
  const relativeCN = grammar.mkRelCN(grammar.mkCN(grammar.mkN("робот", lexicon.робот)),
    grammar.mkRCl(null, helpProjectVP));
  assert.equal(await grammar.realizeNP(grammar.mkNP(relativeCN)),
    "робот, который помогает проекту");
  const objectRelativeVP = grammar.mkVP(grammarVerb, [grammar.mkRP()]);
  const objectRelative = grammar.mkRCl(sender, objectRelativeVP, {
    kind: "relative-object", complementIndex: 0
  });
  const objectRelativeCN = grammar.mkRelCN(grammar.mkCN(grammar.mkN("робот", lexicon.робот)), objectRelative);
  assert.equal(await grammar.realizeNP(grammar.mkNP(objectRelativeCN)),
    "робот, которому Я помогаю");
  const he = grammar.mkNP(grammar.mkPron("он"));
  assert.equal(await grammar.realizeNP(he, "dative"), "ему");
  const pronounObjectVP = grammar.mkVP(grammarVerb, [he]);
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(sender, pronounObjectVP))),
    "Я помогаю ему.");
  const she = grammar.mkNP(grammar.mkPron("она"));
  assert.equal(she.agreement.person, 3);
  assert.equal(she.agreement.gender, "feminine");
  assert.equal(await grammar.realizeNP(she), "она");
  const demonstrativeRobot = grammar.mkNP(grammar.mkDetCN(grammar.mkDet("этот"),
    grammar.mkCN(grammar.mkN("робот", lexicon.робот))));
  assert.equal(await grammar.realizeNP(demonstrativeRobot), "этот робот");
  assert.equal(await grammar.realizeNP(demonstrativeRobot, "accusative"), "этого робота");
  const possessiveRobot = grammar.mkNP(grammar.mkDetCN(grammar.mkDet("мой"),
    grammar.mkCN(grammar.mkN("робот", lexicon.робот))));
  assert.equal(await grammar.realizeNP(possessiveRobot, "dative"), "моему роботу");
  const разобратьсяVerb = await grammar.getVerb("разобраться");
  assert.equal(разобратьсяVerb.category, "V2");
  const разобратьсяVP = grammar.mkVP(разобратьсяVerb, [projectNP], { tense: "past" });
  assert.equal(await syntax.realizeStructure(grammar.mkS(grammar.mkCl(sender, разобратьсяVP))),
    "Я разобрался в проекте.");
  const robotCN = grammar.mkCN(grammar.mkN("робот", lexicon.робот));
  const oneRobot = grammar.mkNP(grammar.mkNumCN(grammar.mkNum(1), robotCN));
  const twoRobots = grammar.mkNP(grammar.mkNumCN(grammar.mkNum(2), robotCN));
  const fiveRobots = grammar.mkNP(grammar.mkNumCN(grammar.mkNum(5), robotCN));
  assert.equal(await grammar.realizeNP(oneRobot), "один робот");
  assert.equal(await grammar.realizeNP(twoRobots), "два робота");
  assert.equal(await grammar.realizeNP(fiveRobots), "пять роботов");
  assert.equal(twoRobots.agreement.number, "plural");
  const eleven = grammar.mkNum(11);
  assert.equal(eleven.category, "Num");
  assert.equal(eleven.value, 11);
  assert.equal(eleven.number, "plural");
  assert.equal(eleven.surface, "одиннадцать");

  const badArity = grammar.mkVP(grammarVerb, []);
  assert.equal(badArity, null);

  const v3 = await grammar.getVerb("передавать");
  assert.equal(v3.category, "V3");
  assert.equal(v3.complements.length, 2);
  assert.equal(v3.complements[0].case, "accusative");
  assert.equal(v3.complements[1].case, "dative");
  const letter = grammar.mkNP(grammar.mkCN(grammar.mkN("письмо", lexicon.письмо), []), {
    grammaticalCase: "accusative"
  });
  const recipient = grammar.mkNP(grammar.mkCN(grammar.mkN("робот", lexicon.робот), []), {
    grammaticalCase: "dative"
  });
  const transferVP = grammar.mkVP(v3, [letter, recipient]);
  const transferSentence = await window.KnowcraftAssistant.syntaxGenerator.realizeStructure(
    grammar.mkS(grammar.mkCl(sender, transferVP))
  );
  assert.equal(transferSentence, "Я передаю письмо роботу.");

  const unknown = await planner.realizeMeaning({
    entities: [{ conceptId: "complex" }],
    concepts: [],
    relations: [{ relationType: "unknown_relation", subjectConceptId: "complex", objectConceptId: "robot" }]
  });
  assert.equal(unknown, null);
}

run().then(() => console.log("utterance-planner tests passed"));
