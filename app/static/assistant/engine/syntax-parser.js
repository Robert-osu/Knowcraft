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
  const PREPOSITIONS = Object.freeze({
    "в": ["accusative", "prepositional"], "во": ["accusative", "prepositional"],
    "на": ["accusative", "prepositional"], "к": ["dative"], "ко": ["dative"],
    "с": ["genitive", "instrumental"], "со": ["genitive", "instrumental"],
    "из": ["genitive"], "изо": ["genitive"], "от": ["genitive"], "до": ["genitive"],
    "у": ["genitive"], "для": ["genitive"], "без": ["genitive"], "около": ["genitive"],
    "о": ["prepositional"], "об": ["prepositional"], "обо": ["accusative", "prepositional"], "за": ["accusative", "instrumental"],
    "при": ["prepositional"], "по": ["dative", "prepositional"], "над": ["instrumental"],
    "под": ["instrumental", "accusative"], "перед": ["instrumental"], "между": ["instrumental"]
  });
  const ADVERBS = new Set(["сегодня", "вчера", "завтра", "здесь", "там", "туда", "оттуда", "сейчас", "теперь", "потом", "быстро", "медленно", "хорошо", "плохо", "вместе", "дома", "снова", "уже", "еще", "очень", "почти", "часто", "редко", "всегда", "никогда", "тоже", "также"]);
  const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();

  const syntaxPhraseBuilder = root.SyntaxPhraseBuilder?.create({
    normalize, CASES, PRONOUN_FORMS, PREPOSITIONS, ADVERBS
  });
  if (!syntaxPhraseBuilder) throw new Error("Syntax phrase builder module is unavailable.");
  const {
    tokenCandidates, possibleCases, possibleNumbers, matchesAgreement,
    nounPhrases, finiteVerbReading, buildVerb, agreementScore, overlaps,
    buildInfinitiveVPs, parseVerbFrames, parseVerbFrame, selectTenseName
  } = syntaxPhraseBuilder;

  const WH_PRONOUNS = Object.freeze({
    "кто": { lemma: "кто", grammaticalCase: "nominative", role: "subject" },
    "кого": { lemma: "кто", grammaticalCase: "accusative", role: "object" },
    "кому": { lemma: "кто", grammaticalCase: "dative", role: "object" },
    "кем": { lemma: "кто", grammaticalCase: "instrumental", role: "object" },
    "что": { lemma: "что", grammaticalCase: "accusative", role: "object", allowSubject: true },
    "чего": { lemma: "что", grammaticalCase: "genitive", role: "object" },
    "чему": { lemma: "что", grammaticalCase: "dative", role: "object" },
    "чем": { lemma: "что", grammaticalCase: "instrumental", role: "object" }
  });
  const WH_ADVERBS = new Set(["где", "куда", "откуда", "когда", "почему", "зачем", "как", "насколько", "докуда"]);
  const PREPOSITIONAL_WH = Object.freeze({
    "с кем": ["с", "кто", "instrumental"], "с чем": ["с", "что", "instrumental"],
    "с кого": ["с", "кто", "genitive"], "с чего": ["с", "что", "genitive"],
    "о ком": ["о", "кто", "prepositional"], "о чем": ["о", "что", "prepositional"],
    "обо что": ["обо", "что", "accusative"],
    "к кому": ["к", "кто", "dative"], "к чему": ["к", "что", "dative"],
    "для кого": ["для", "кто", "genitive"], "для чего": ["для", "что", "genitive"],
    "в кого": ["в", "кто", "accusative"], "в ком": ["в", "кто", "prepositional"],
    "в чем": ["в", "что", "prepositional"], "во что": ["во", "что", "accusative"],
    "на кого": ["на", "кто", "accusative"], "на ком": ["на", "кто", "prepositional"],
    "на чем": ["на", "что", "prepositional"], "на что": ["на", "что", "accusative"],
    "из кого": ["из", "кто", "genitive"], "из чего": ["из", "что", "genitive"],
    "от кого": ["от", "кто", "genitive"], "от чего": ["от", "что", "genitive"],
    "у кого": ["у", "кто", "genitive"], "у чего": ["у", "что", "genitive"],
    "без кого": ["без", "кто", "genitive"], "без чего": ["без", "что", "genitive"],
    "по кому": ["по", "кто", "dative"], "по чему": ["по", "что", "dative"],
    "за кого": ["за", "кто", "accusative"], "за что": ["за", "что", "accusative"],
    "за кем": ["за", "кто", "instrumental"], "за чем": ["за", "что", "instrumental"],
    "под кого": ["под", "кто", "accusative"], "под что": ["под", "что", "accusative"],
    "под кем": ["под", "кто", "instrumental"], "под чем": ["под", "что", "instrumental"],
    "над кем": ["над", "кто", "instrumental"], "над чем": ["над", "что", "instrumental"],
    "перед кем": ["перед", "кто", "instrumental"], "перед чем": ["перед", "что", "instrumental"],
    "между кем": ["между", "кто", "instrumental"], "между чем": ["между", "что", "instrumental"]
  });
  const syntaxQuestionParser = root.SyntaxQuestionParser?.create({
    normalize, PREPOSITIONAL_WH, WH_ADVERBS, WH_PRONOUNS,
    finiteVerbReading, parseVerbFrames, agreementScore, buildVerb,
    selectTenseName, overlaps,
    realizeStructure: tree => root.syntaxGenerator?.realizeStructure?.(tree)
  });
  if (!syntaxQuestionParser) throw new Error("Syntax question parser module is unavailable.");
  const { parseWhQuestion } = syntaxQuestionParser;

  async function parseSingle(lattice, options = {}) {
    if (lattice?.type !== "LexicalLattice" || !Array.isArray(lattice.tokens)) {
      return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["invalid-lexical-lattice"] };
    }
    const grammar = root.russianGrammar, morphology = root.morphologyEngine;
    if (!grammar || !morphology) {
      return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["grammar-engine-unavailable"] };
    }
    const tokens = lattice.tokens;
    if (!tokens.length) return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["empty-token-sequence"] };
    const candidateSets = tokens.map(tokenCandidates);
    const nps=await nounPhrases(tokens,candidateSets,grammar,morphology,options);
    if(options.syntheticSubject?.tree?.category==="NP")nps.push(options.syntheticSubject);
    const whParse=await parseWhQuestion(lattice,candidateSets,nps,grammar,morphology,options);
    if (whParse) return whParse;
    const parses = [];
    for (let verbIndex = 0; verbIndex < tokens.length; verbIndex++) {
      for (const reading of candidateSets[verbIndex]) {
        if (!finiteVerbReading(reading)) continue;
        const subjects = nps.filter(np => np.grammaticalCase === "nominative"
          && (np.end < verbIndex || np.start > verbIndex))
          .map(np => ({ ...np, agreement: agreementScore(np, reading.features),
            positionScore: np.end < verbIndex ? 0.15 : 0 }))
          .filter(np => np.agreement > -1)
          .sort((left, right) => right.agreement + right.positionScore - left.agreement - left.positionScore
            || Math.abs(left.start - verbIndex) - Math.abs(right.start - verbIndex)
            || right.score - left.score);
        const subjectLimit = Math.max(1, Math.min(24, Number(options.maxSubjectCandidates) || 12));
        for (const subject of subjects.slice(0, subjectLimit)) {
          const vpResults = await parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options);
          for (let complementIndex = 0; complementIndex < vpResults.length; complementIndex++) {
            const vpResult = vpResults[complementIndex];
            const subjectTree = reading.features?.tense !== "past"
              && ["я", "ты"].includes(subject.tree.pronoun?.lemma)
              ? { ...subject.tree, agreement: { ...subject.tree.agreement, gender: null },
                  features: { ...subject.tree.features, gender: null }, animate: true }
              : subject.tree;
            const clause = grammar.mkCl(subjectTree, vpResult.tree, { punctuation: /[?？]\s*$/u.test(lattice.source) ? "?" : "." });
            if (!clause) continue;
            const tense = grammar.mkTense(selectTenseName(reading.features?.tense));
            const anteriority = grammar.mkAnteriority("ASimul");
            const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
            const polarity = grammar.mkPolarity("PPos");
            let tree = temp && polarity ? grammar.mkUseCl(temp, polarity, clause) : null;
            if (!tree) continue;
            if (/[?？]\s*$/u.test(lattice.source)) {
              const question = grammar.mkQuestCl(clause);
              tree = question && temp && polarity ? grammar.mkUseQCl(temp, polarity, question) : null;
              if (!tree) continue;
            }
            const consumed = new Set(vpResult.consumed);
            const surface = await root.syntaxGenerator?.realizeStructure?.(tree);
            const coverage = consumed.size / tokens.length;
            const score = Math.round((coverage * 0.75 + Math.min(1, subject.agreement / 2.3) * 0.25) * 1000) / 1000;
            parses.push({
              id: "parse-" + verbIndex + "-" + reading.lemma + "-" + subject.start + "-" + subject.end + "-c" + complementIndex,
              score, tree, surface: surface || null,
              roles: [
                { role: "subject", tokenStart: subject.start, tokenEnd: subject.end, lemma: subject.tree.cn?.head?.lemma || subject.tree.pronoun?.lemma || null },
                { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex, lemma: reading.lemma },
                ...[...vpResult.consumed].filter(index => index !== verbIndex).map(index => ({ role: "complement-or-adverbial", tokenStart: index, tokenEnd: index }))
              ],
              consumedTokenIndexes: [...consumed].sort((x, y) => x - y),
              unconsumedTokenIndexes: tokens.map((_, index) => index).filter(index => !consumed.has(index))
            });
          }
        }
      }
    }
    parses.sort((left, right) => right.score - left.score);
    const best = parses.slice(0, Math.max(1, Math.min(5, Number(options.maxParses) || 3)));
    const chosen = best[0];
    const status = !chosen ? "unparsed" : chosen.unconsumedTokenIndexes.length ? "partial" : "parsed";
    return {
      type: "SyntaxParse", version: 1, status,
      parses: best,
      diagnostics: chosen ? (status === "parsed" ? [] : ["some-tokens-unattached"]) : ["no-supported-subject-predicate-frame"],
      latticeVersion: lattice.version
    };
  }

  const syntaxClauseParser = root.SyntaxClauseParser?.create({
    parseSingle, normalize, WH_PRONOUNS, WH_ADVERBS, PREPOSITIONAL_WH,
    tokenCandidates, finiteVerbReading,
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

  root.syntaxParser = Object.freeze({ version: 1, parse: syntaxClauseParser.parse, describeDiagnostics });
})();
