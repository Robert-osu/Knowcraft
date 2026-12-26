"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const projectRoot = path.resolve(__dirname, "..");
const assistantRoot = path.join(projectRoot, "app", "static", "assistant");
const readJson = relativePath => JSON.parse(fs.readFileSync(
  path.join(assistantRoot, relativePath), "utf8"
));
const readSource = relativePath => fs.readFileSync(
  path.join(assistantRoot, relativePath), "utf8"
);

const valency = readJson("knowledge/russian-verb-valency.json");
const morphology = readJson("knowledge/typo-dictionary-ru.json");
const morphologyVerbs = morphology.entries.filter(entry => entry.partOfSpeech === "verb");
const valencyByLemma = new Map(valency.verbs.map(entry => [entry.lemma, entry]));

test("валентность имеет один канонический источник, а морфологический словарь не дублирует frames", () => {
  const duplicated = morphologyVerbs
    .filter(entry => Object.prototype.hasOwnProperty.call(entry, "valency"))
    .map(entry => entry.lemma);

  assert.deepEqual(
    duplicated,
    [],
    "typo-dictionary-ru.json должен хранить морфологию, а не дублировать valency из russian-verb-valency.json"
  );
});

test("каждая глагольная лексема имеет явный статус валентности в каноническом лексиконе", () => {
  const unresolved = morphologyVerbs
    .filter(entry => {
      const record = valencyByLemma.get(entry.lemma);
      return !record || !(record.status === "unknown"
        || (record.category && Array.isArray(record.complements)));
    })
    .map(entry => entry.lemma);

  assert.deepEqual(
    unresolved,
    [],
    "Для каждой глагольной лексемы нужна каноническая запись: известный frame (включая V) либо явный status=unknown"
  );
});

test("канонический лексикон не содержит повторных лемм и не теряет альтернативные frames", () => {
  const lemmas = valency.verbs.map(entry => entry.lemma);
  const duplicates = lemmas.filter((lemma, index) => lemmas.indexOf(lemma) !== index);

  assert.deepEqual(duplicates, [], "Повторные леммы должны диагностироваться, а не молча отбрасываться загрузчиком");

  for (const entry of valency.verbs) {
    assert.ok(Array.isArray(entry.complements), `У ${entry.lemma} отсутствует массив complements`);
    if (entry.alternatives !== undefined) {
      assert.ok(Array.isArray(entry.alternatives), `alternatives у ${entry.lemma} должен быть массивом`);
      for (const alternative of entry.alternatives) {
        assert.ok(alternative.category, `У альтернативного frame ${entry.lemma} отсутствует category`);
        assert.ok(Array.isArray(alternative.complements),
          `У альтернативного frame ${entry.lemma} отсутствует complements`);
      }
    }
  }
});

test("семантические потребители получают valency через единый grammar API, а не из morphology", () => {
  const consumers = [
    ["engine/semantic-syntax-integration.js", /(?:predicateLexical|lexicalEntry|lexicalVerb)\s*\??\.\s*valency/],
    ["engine/semantic-lexical-construction.js", /(?:predicateLexical|lexicalEntry|lexicalVerb)\s*\??\.\s*valency/]
  ];

  for (const [relativePath, duplicatedValencyAccess] of consumers) {
    const source = readSource(relativePath);
    assert.doesNotMatch(
      source,
      duplicatedValencyAccess,
      `${relativePath} не должен читать valency из morphology; используйте единый API russianGrammar`
    );
  }
});

test("отсутствующая valency не превращается в неявный V при построении VP", () => {
  const source = readSource("engine/syntax-phrase-builder.js");

  assert.doesNotMatch(
    source,
    /if\s*\(\s*!verb\s*\)\s*return\s+grammar\.mkV\s*\(/,
    "Fallback к mkV маскирует неизвестную валентность под заведомо непереходный глагол"
  );
});

test("вопросительный парсер перебирает альтернативные frames глагола", () => {
  const source = readSource("engine/syntax-question-parser.js");

  assert.match(
    source,
    /verb\.alternatives|resolveVerbFrames|getVerbFrames/,
    "Wh-разбор должен использовать общий список primary + alternative frames, а не только основной category/complements"
  );
});

test("wh-комплемент V2 определяется падежом frame, а не только винительным падежом", () => {
  const source = readSource("engine/syntax-question-parser.js");

  assert.doesNotMatch(
    source,
    /wh\.grammaticalCase\s*!==\s*["']accusative["']\s*\|\|\s*verb\?\.category\s*!==\s*["']V2["']/,
    "V2 wh-вопросы должны учитывать падеж и предлог конкретного frame, включая дательный и творительный"
  );
});

test("заниматься имеет собственную морфологическую лексему и творительный frame", () => {
  const morphologyEntry = morphologyVerbs.find(entry => entry.lemma === "заниматься");
  const grammarEntry = valencyByLemma.get("заниматься");

  assert.ok(morphologyEntry, "заниматься нельзя подменять лексемой занимать: нужна собственная возвратная парадигма");
  assert.ok(grammarEntry, "Для заниматься отсутствует отдельная каноническая валентность");

  const instrumentalFrame = [
    { category: grammarEntry.category, complements: grammarEntry.complements },
    ...(grammarEntry.alternatives || [])
  ].some(frame => frame.category === "V2"
    && frame.complements?.some(complement => complement.case === "instrumental"));

  assert.ok(instrumentalFrame, "заниматься должно лицензировать творительный комплемент: «заниматься проектом»");
  assert.equal(morphologyEntry.reflexive, true, "заниматься должно быть отмечено как возвратный глагол");
});

test("передать не имеет конфликтующей второй записи валентности в morphology", () => {
  const grammarEntry = valencyByLemma.get("передать");
  assert.ok(grammarEntry, "В каноническом лексиконе отсутствует передать");

  const frames = [
    { category: grammarEntry.category, complements: grammarEntry.complements },
    ...(grammarEntry.alternatives || [])
  ];
  const hasRecipientAndTheme = frames.some(frame => frame.category === "V3"
    && frame.complements?.some(item => item.case === "dative" && item.role === "recipient")
    && frame.complements?.some(item => item.case === "accusative"
      && ["theme", "object"].includes(item.role)));

  assert.ok(hasRecipientAndTheme,
    "Канонический V3 frame передать должен различать получателя (дательный) и тему/объект (винительный)");
  assert.equal(
    morphologyVerbs.find(entry => entry.lemma === "передать")?.valency,
    undefined,
    "Морфологический словарь не должен содержать конфликтующий V2 frame для передать"
  );
});

test("семантическая нормализация не отбрасывает роли, объявленные в канонических frames", () => {
  const resolver = readSource("engine/semantic-parse-resolution.js");
  const canonicalRoles = new Set(
    valency.verbs.flatMap(entry => [
      ...(entry.complements || []),
      ...(entry.alternatives || []).flatMap(frame => frame.complements || [])
    ].map(complement => complement.role).filter(Boolean))
  );
  const roleFilterMatch = resolver.match(/if\s*\(!\[([^\]]+)\]\.includes\(role\)\)\s*continue/);
  const acceptedRoles = new Set(
    (roleFilterMatch?.[1] || "").match(/["']([^"']+)["']/g)?.map(value => value.slice(1, -1)) || []
  );
  const roleMapMatch = resolver.match(/const\s+canonicalRole\s*=\s*role\s*=>\s*\(\{([\s\S]*?)\}\[role\]\s*\|\|\s*role\)/);
  const mappedRoles = new Set(
    [...(roleMapMatch?.[1] || "").matchAll(/["']([^"']+)["']\s*:/g)].map(([, role]) => role)
  );
  const dropped = [...canonicalRoles].filter(role => !acceptedRoles.has(role) && !mappedRoles.has(role));

  assert.deepEqual(
    dropped,
    [],
    "Все роли из valency frames должны сохраняться или явно отображаться в общую онтологию, а не молча отбрасываться"
  );
});
