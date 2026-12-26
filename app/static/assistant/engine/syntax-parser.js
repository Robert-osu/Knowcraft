/*
 * Active Knowcraft sentence parser.
 * Единственный маршрут: corrected text -> morphologyEngine LexicalLattice
 * -> syntaxParser.parse() -> semantic-core -> SemanticMessage.
 * Парсер строит синтаксические структуры и альтернативы; он не определяет
 * намерение, не выбирает игровые объекты и не исполняет команды.
 * Статусы parsed/partial/unparsed и diagnostics должны сохраняться потребителями.
 * Зависимости: syntaxPhraseBuilder, syntaxQuestionParser, syntaxClauseParser, morphologyEngine, russianGrammar; для surface — syntaxGenerator.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const CASES = ["nominative", "genitive", "dative", "accusative", "instrumental", "prepositional"];
  const PRONOUN_FORMS = Object.freeze({
    "я": ["я", ["nominative"]], "меня": ["я", ["genitive", "accusative"]], "мне": ["я", ["dative", "prepositional"]], "мной": ["я", ["instrumental"]],
    "ты": ["ты", ["nominative"]], "тебя": ["ты", ["genitive", "accusative"]], "тебе": ["ты", ["dative", "prepositional"]], "тобой": ["ты", ["instrumental"]],
    "он": ["он", ["nominative"]], "его": ["он", ["genitive", "accusative"]], "ему": ["он", ["dative"]], "им": ["он", ["instrumental"]], "нем": ["он", ["prepositional"]],
    "она": ["она", ["nominative"]], "ее": ["она", ["genitive", "accusative"]], "ей": ["она", ["dative", "instrumental", "prepositional"]],
    "оно": ["оно", ["nominative"]], "мы": ["мы", ["nominative"]], "нас": ["мы", ["genitive", "accusative"]], "нам": ["мы", ["dative"]], "нами": ["мы", ["instrumental"]],
    "вы": ["вы", ["nominative"]], "вас": ["вы", ["genitive", "accusative"]], "вам": ["вы", ["dative"]], "вами": ["вы", ["instrumental"]],
    "они": ["они", ["nominative"]], "их": ["они", ["genitive", "accusative"]], "им": ["они", ["dative"]], "ими": ["они", ["instrumental"]]
  });
  const ADVERBS = new Set(["домой", "сегодня", "вчера", "завтра", "здесь", "там", "туда", "оттуда", "сейчас", "теперь", "потом", "быстро", "медленно", "хорошо", "плохо", "вместе", "дома", "снова", "уже", "еще", "очень", "почти", "часто", "редко", "всегда", "никогда", "тоже", "также"]);
  const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  const WH_PRONOUN_LEMMAS = new Set(["кто", "что"]);
  function getWhPronounReadings(readings = []) {
    const results = [];
    for (const reading of readings) {
      if (reading?.partOfSpeech !== "pronoun" || reading?.category !== "interrogative"
        || !WH_PRONOUN_LEMMAS.has(normalize(reading.lemma))) continue;
      const features = reading.features || {};
      const cases = Array.isArray(features.cases) ? features.cases
        : features.case ? [features.case] : [];
      for (const grammaticalCase of cases) {
        if (!CASES.includes(grammaticalCase)) continue;
        results.push({
          lemma: normalize(reading.lemma),
          grammaticalCase,
          role: grammaticalCase === "nominative" ? "subject" : "object"
        });
      }
    }
    return results.filter((item, index, all) =>
      all.findIndex(candidate => candidate.lemma === item.lemma
        && candidate.grammaticalCase === item.grammaticalCase) === index);
  }

  const syntaxPhraseBuilder = root.SyntaxPhraseBuilder?.create({
    normalize, CASES, PRONOUN_FORMS, ADVERBS
  });
  if (!syntaxPhraseBuilder) throw new Error("Syntax phrase builder module is unavailable.");
  const agreementScore = (subject, features) => root.russianGrammar?.scoreSubjectPredicateAgreement(
    subject?.tree || subject, features
  ) ?? -100;
  const {
    tokenCandidates, possibleCases, possibleNumbers, matchesAgreement,
    nounPhrases, finiteVerbReading, buildVerb, overlaps,
    buildInfinitiveVPs, parseVerbFrames, parseVerbFrame, collectParticipleAdverbials, selectTenseName
  } = syntaxPhraseBuilder;

  const WH_ADVERBS = new Set(["где", "куда", "откуда", "когда", "почему", "зачем", "как"]);
  function getWhPrepositionalReadings(prepositionReadings = [], pronounReadings = []) {
    const results = [];
    const prepositions = prepositionReadings.filter(reading => reading?.partOfSpeech === "preposition");
    const interrogatives = getWhPronounReadings(pronounReadings);
    for (const preposition of prepositions) {
      const features = preposition.features || {};
      const prepCases = Array.isArray(features.cases) ? features.cases : features.case ? [features.case] : [];
      for (const interrogative of interrogatives) {
        if (!prepCases.includes(interrogative.grammaticalCase)) continue;
        results.push({ preposition: normalize(preposition.lemma), pronoun: interrogative.lemma,
          grammaticalCase: interrogative.grammaticalCase });
      }
    }
    return results.filter((item,index,all)=>all.findIndex(candidate=>
      candidate.preposition===item.preposition&&candidate.pronoun===item.pronoun
      &&candidate.grammaticalCase===item.grammaticalCase)===index);
  }
  const isWhPrepositionalPair = (prepositionToken,pronounToken) =>
    getWhPrepositionalReadings(tokenCandidates(prepositionToken),tokenCandidates(pronounToken)).length>0;

  const syntaxQuestionParser = root.SyntaxQuestionParser?.create({
    normalize, WH_ADVERBS, getWhPronounReadings, getWhPrepositionalReadings,
    finiteVerbReading, parseVerbFrames, agreementScore, buildVerb,
    selectTenseName, overlaps, readingHasCase: syntaxPhraseBuilder.readingHasCase,
    projectAdverbialRoles: syntaxPhraseBuilder.projectAdverbialRoles,
    projectInterrogativeAdverbRole: syntaxPhraseBuilder.projectInterrogativeAdverbRole,
    realizeStructure: tree => root.syntaxGenerator?.realizeStructure?.(tree)
  });
  if (!syntaxQuestionParser) throw new Error("Syntax question parser module is unavailable.");
  const { parseWhQuestion } = syntaxQuestionParser;

  const syntaxSentenceParser = root.SyntaxSentenceParser?.create({
    tokenCandidates,nounPhrases,finiteVerbReading,agreementScore,parseVerbFrames,buildVerb,collectParticipleAdverbials,
    selectTenseName,parseWhQuestion,getGrammar:()=>root.russianGrammar,
    getMorphology:()=>root.morphologyEngine,
    realizeStructure:tree=>root.syntaxGenerator?.realizeStructure?.(tree),normalize,
    projectAdverbialRoles:syntaxPhraseBuilder.projectAdverbialRoles
  });
  if (!syntaxSentenceParser) throw new Error("Syntax sentence parser module is unavailable.");
  const { parseSingle } = syntaxSentenceParser;
  const syntaxClauseParser = root.SyntaxClauseParser?.create({
    parseSingle, normalize, isWhPronounToken: token => getWhPronounReadings(tokenCandidates(token)).length > 0, isWhPrepositionalPair, WH_ADVERBS,
    tokenCandidates, finiteVerbReading, nounPhrases,
    getMorphology: () => root.morphologyEngine,
    getGrammar: () => root.russianGrammar,
    realizeStructure: tree => root.syntaxGenerator?.realizeStructure?.(tree)
  });
  if (!syntaxClauseParser) throw new Error("Syntax clause parser module is unavailable.");

  const SYNTAX_DIAGNOSTICS = Object.freeze({
    "invalid-lexical-lattice": {
      summary: "Лексическая последовательность повреждена или имеет неподдерживаемую структуру.",
      instruction: "Проверь входные токены и результат лексического анализатора."
    },
    "grammar-engine-unavailable": {
      summary: "Грамматическое ядро не загружено.",
      instruction: "Проверь загрузку russian-grammar.js и порядок подключения скриптов."
    },
    "empty-token-sequence": {
      summary: "Парсер получил пустую последовательность токенов.",
      instruction: "Проверь, что исходная строка не пуста и токенизатор вернул токены."
    },
    "some-tokens-unattached": {
      summary: "Часть слов не вошла в синтаксическую структуру.",
      instruction: "Смотри unconsumedTokenIndexes: это слова, которые парсер пока не смог связать."
    },
    "no-supported-subject-predicate-frame": {
      summary: "Не найден поддерживаемый каркас подлежащего и сказуемого.",
      instruction: "Проверь распознавание главного глагола, подлежащего и границы предложения."
    },
    "discourse-prefix-partial": {
      summary: "Разобрана только часть дискурсивной последовательности.",
      instruction: "Проверь непоглощённые токены и разделение соседних высказываний."
    },
    "relative-clause-partial": {
      summary: "Относительная конструкция разобрана не полностью.",
      instruction: "Проверь антецедент, союзное слово и границы придаточной части."
    },
    "relative-clause-unresolved": {
      summary: "Не удалось связать относительную часть с главным предложением.",
      instruction: "Проверь поиск антецедента и совместимость грамматических признаков."
    },
    "relative-mixed-chain-partial": {
      summary: "В цепочке относительных конструкций разобрана только часть звеньев.",
      instruction: "Проверь первое непоглощённое звено и тип его относительной связи."
    },
    "relative-pronoun-led-mixed-chain-partial": {
      summary: "Цепочка с местоимением «который» разобрана частично.",
      instruction: "Проверь согласование местоимения с антецедентом и роли внутри придаточных."
    },
    "subordinate-clause-partial": {
      summary: "Придаточная или главная часть предложения разобрана не полностью.",
      instruction: "Проверь границы частей, союз и наличие грамматической основы в каждой части."
    },
    "coordination-partial": {
      summary: "Однородные или сочинённые части разобраны не полностью.",
      instruction: "Проверь части по обе стороны союза и непоглощённые токены."
    },
    "pp-wh-partial": {
      summary: "Предложная вопросительная конструкция разобрана частично.",
      instruction: "Проверь предлог, падеж вопросительного слова и оставшиеся токены."
    },
    "wh-question-partial": {
      summary: "Вопросительная конструкция разобрана частично.",
      instruction: "Проверь вопросительное слово и структуру сказуемого."
    },
    "polar-question-partial": {
      summary: "Общий вопрос разобран частично.",
      instruction: "Проверь наличие грамматической основы и вопросительной частицы."
    },
    "wh-subject-partial": {
      summary: "Вопросительное подлежащее распознано не полностью.",
      instruction: "Проверь согласование вопросительного слова со сказуемым."
    },
    "wh-object-partial": {
      summary: "Вопросительное дополнение распознано не полностью.",
      instruction: "Проверь управление глагола, падеж и границы дополнения."
    }
  });

  function describeDiagnostics(result, tokens = []) {
    const codes = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
    const indexes = [...new Set((result?.parses || []).flatMap(parseResult =>
      parseResult.unconsumedTokenIndexes || []
    ))].sort((left, right) => left - right);
    const tokenValues = Array.isArray(tokens)
      ? indexes.map(index => ({ index, token: tokens[index] ?? null }))
      : [];
    return {
      status: result?.status || "unknown",
      messages: codes.map(code => ({
        code,
        ...(SYNTAX_DIAGNOSTICS[code] || {
          summary: "Для этого диагностического кода пока нет описания.",
          instruction: "Сохрани код и исходное предложение, затем передай их разработчику."
        })
      })),
      unconsumedTokenIndexes: indexes,
      unconsumedTokens: tokenValues
    };
  }

  // Parse a nominal answer using the same GF/RGL-backed NP builder as sentences.
  // Accept only a complete NP, optionally preceded by a licensed preposition.
  async function parseNominalFragment(tokens, options = {}) {
    if (!Array.isArray(tokens) || !tokens.length) return [];
    const grammar = root.russianGrammar, morphology = root.morphologyEngine;
    if (!grammar || !morphology) return [];
    const readings = tokens.map(syntaxPhraseBuilder.tokenCandidates);
    const phrases = await syntaxPhraseBuilder.nounPhrases(tokens, readings, grammar, morphology);
    const results = [];
    for (const np of phrases) {
      if (np.end !== tokens.length - 1 || np.relativePronoun || !np.tree?.cn?.head) continue;
      let prep = options.sharedPreposition || null;
      if (np.start !== 0) {
        const match = grammar.matchPrepositionBefore(tokens, np.start, np.grammaticalCase, null);
        if (!match || match.start !== 0) continue;
        if (prep && normalize(prep) !== normalize(match.text)) continue;
        prep = match.text;
      }
      let ppTree = null;
      if (prep) {
        const preposition = grammar.mkPrep(prep, np.grammaticalCase);
        ppTree = preposition && grammar.mkPP(preposition, np.tree);
        if (!ppTree) continue;
      }
      const head = tokens[np.headIndex];
      const lemma = np.tree.cn.head.lemma;
      const candidate = (head?.candidates || []).find(c => c.partOfSpeech === "noun"
        && normalize(c.lemma) === normalize(lemma));
      if (!candidate) continue;
      results.push({
        token: head, candidate, grammaticalCase: np.grammaticalCase,
        phrase: {
          preposition: prep, tree: np.tree, ppTree,
          sourceSpan: tokens[0].span && tokens[tokens.length - 1].span
            ? { start: tokens[0].span.start, end: tokens[tokens.length - 1].span.end } : null
        }
      });
    }
    return results;
  }

  root.syntaxParser = Object.freeze({ version: 2, interrogativeAdverbs: Object.freeze([...WH_ADVERBS]), parse: syntaxClauseParser.parse, parseNominalFragment, describeDiagnostics });
})();
