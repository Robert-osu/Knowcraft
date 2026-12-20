(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  // These are examples, not a second language model. E5 turns them into vectors
  // once per page session; the small prototype set stays in memory only.
  const examples = {
    gameplay: [
      "Как добывать ресурсы?",
      "Как копать камни и руду?",
      "Где найти кристаллы?",
      "Как работает сканирование?",
      "Как улучшить своего робота?",
      "Как строить сооружения?",
      "Как получить опыт за действия?",
      "Что делать с найденной рудой?"
    ],
    small_talk: [
      "Чё делаешь?",
      "Что ты делаешь сейчас?",
      "Чем занимаешься?",
      "Как дела?",
      "Как ты поживаешь?",
      "Ты тут? Просто хотел поговорить.",
      "Ты работаешь?",
      "Расскажи что-нибудь интересное."
    ],
    identity: [
      "Кто ты?",
      "Как тебя зовут?",
      "Что ты умеешь?",
      "Расскажи о себе.",
      "Для чего ты нужна?",
      "Как ты можешь мне помочь?"
    ],
    thanks: [
      "Спасибо!",
      "Большое спасибо.",
      "Благодарю тебя.",
      "Спасибо за помощь.",
      "Спасибки!",
      "Очень помогла, спасибо."
    ],
    greeting: [
      "Привет!",
      "Здравствуй!",
      "Доброе утро!",
      "Добрый вечер!",
      "Хай!",
      "Рад тебя видеть."
    ],
    continuation: [
      "Давай дальше.",
      "Продолжай, пожалуйста.",
      "Что дальше?",
      "Повтори предыдущий ответ.",
      "Покажи другой вариант.",
      "Расскажи подробнее."
    ],
    feedback: [
      "Это не то, что я спрашивал.",
      "Ты неправильно меня поняла.",
      "Я имел в виду другое.",
      "Ответ не подходит.",
      "Нет, не это.",
      "Ты меня не так поняла."
    ],
    command: [
      "Открой карту.",
      "Покажи мой инвентарь.",
      "Перейди к настройкам.",
      "Запусти игру.",
      "Открой меню.",
      "Поставь игру на паузу."
    ]
  };

  let prototypesPromise = null;

  function normalize(vector) {
    let squaredNorm = 0;
    for (const value of vector) squaredNorm += value * value;
    const norm = Math.sqrt(squaredNorm) || 1;
    return vector.map(value => value / norm);
  }

  function dot(a, b) {
    let score = 0;
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
      score += a[index] * b[index];
    }
    return score;
  }

  async function buildPrototypes() {
    if (prototypesPromise) return prototypesPromise;
    prototypesPromise = (async () => {
      if (typeof root.embedAssistantTexts !== "function") {
        throw new Error("Локальный модуль эмбеддингов ещё не загружен.");
      }

      const categories = Object.keys(examples);
      const phrases = categories.flatMap(category => examples[category]);
      const vectors = await root.embedAssistantTexts(phrases, "passage: ");
      let offset = 0;

      return categories.flatMap(category => {
        const categoryVectors = vectors.slice(offset, offset + examples[category].length);
        offset += examples[category].length;
        return categoryVectors.map((vector, index) => ({
          intent: category,
          example: examples[category][index],
          vector
        }));
      });
    })().catch(error => {
      prototypesPromise = null;
      throw error;
    });
    return prototypesPromise;
  }

  function normalizeText(value) {
    const source = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
    // Keep a leading minus on numeric coordinates; treat other hyphens as separators.
    const signed = source.replace(/-/g, (match, index, text) =>
      /\d/.test(text[index + 1] || "") ? "-" : " "
    );
    return signed
      .replace(/[^a-zа-я0-9-]+/gi, " ")
      .trim()
      .replace(/\s+/g, " ");
  }

  // Short, unambiguous conversational phrases are handled deterministically.
  // This prevents the embedding model from confusing "кто ты" with a game question.
  const directPhrases = [
    { intent: "identity", phrases: ["кто ты", "кто ты такой", "кто ты такая", "как тебя зовут", "что ты умеешь", "расскажи о себе"] },
    { intent: "project_about", phrases: ["что за проект", "что за проект такой", "что это за проект", "что такое knowcraft", "что за knowcraft", "что за ноукрафт", "что такое ноукрафт", "расскажи о ноукрафт", "расскажи про ноукрафт", "расскажи о knowcraft", "расскажи про knowcraft", "для чего этот проект", "в чем идея проекта", "в чем смысл проекта"] },
    { intent: "player_identity", phrases: ["кто я", "кто я такой", "кто я такая", "что я такое", "что я за", "кем я являюсь"] },
    { intent: "thanks", phrases: ["спасибо", "спс", "благодарю", "спасибо большое"] },
    { intent: "greeting", phrases: ["привет", "здравствуй", "здравствуйте", "хай", "доброе утро", "добрый день", "добрый вечер"] },
    { intent: "assistant_role", phrases: ["для чего ты здесь", "какая у тебя задача", "в чем твоя задача", "чем ты можешь помочь новым игрокам", "ты помогаешь новым игрокам", "как ты помогаешь освоиться в knowcraft", "зачем нужен комплекс"] },
    { intent: "small_talk", phrases: ["что делаешь", "что ты делаешь", "что делаешь сейчас", "что ты делаешь сейчас", "чем занимаешься", "чем ты занимаешься", "че как дела", "чо как дела", "что как дела", "как делишки", "как жизнь", "как поживаешь", "как у тебя дела", "как дела у тебя", "че дела", "чо дела", "че как", "чё как", "как дела", "как ты", "ты тут", "ты здесь", "ты работаешь"] },
    { intent: "continuation", phrases: ["дальше", "продолжай", "повтори", "давай дальше", "что дальше", "покажи другое"] },
    { intent: "topic_suggestions", phrases: ["о чем поболтать", "о чем можем поболтать", "о чем поговорить", "о чем можем поговорить", "предложи тему", "предложи темы", "какие темы обсудим", "какие темы ты знаешь", "давай поболтаем", "давай поговорим"] },
    { intent: "feedback", phrases: ["не то", "неправильно", "я имел в виду другое", "ты не поняла"] }
  ];

  function isGameplayQuestion(text) {
    if (/^(?:в чем смысл игры|какая цель игры|для чего я играю|что нужно делать в этой игре|какова основная задача игрока|есть ли в игре конечная цель|зачем исследовать мир)$/.test(text)) return true;
    if (/^(?:что делать|что мне делать|что делать дальше|чем заняться|куда двигаться|с чего начать)$/.test(text)) return true;
    return /^(?:как (?:добыва|копа|разруш|лома|майн)|что нужно чтобы (?:добыва|копа)|как начать (?:добыва|копа)|как работает добыч|что (?:я|мы) (?:умею|умеем|могу|можем)\b|какие (?:у меня |у нас )?(?:возможности|способности|действия)\b|что (?:мне|нам) (?:сейчас )?доступно\b|что умеет (?:мой )?робот\b|на что способен (?:мой )?робот\b)/.test(text);
  }

  function findDirectIntent(text) {
    for (const group of directPhrases) {
      if (group.phrases.some(phrase => text === phrase)) {
        return group.intent;
      }
    }
    return null;
  }

  // Preserve the intended activity question when a common typo is corrected
  // into a different valid Russian word (e.g. "что далешь" -> "что даешь").
  function isAssistantPresenceQuestion(value) {
    const text = normalizeText(value);
    return /^(?:ты|вы) (?:на связи|здесь|тут|работаешь|доступен|доступна|слышишь меня|меня слышишь)$/.test(text);
  }

  function isAssistantActivityQuestion(text) {
    return /^(?:что|че|чо) (?:ты )?(?:делаешь|делаеш|делешь|далешь)(?: сейчас)?$/.test(text)
      || /^чем (?:ты )?занимаешься$/.test(text);
  }


  const commandRouter = root.commandRouter;



  // Explicit recall is a conversational speech act, never an executable game command.
  function isMemoryRecallRequest(text) {
    const value = normalizeText(text);
    return /^(?:помнишь|вспомни) (?:ли )?(?:о чем|про что) (?:мы )?(?:говорили|общались|беседовали|обсуждали)$/.test(value)
      || /^(?:о чем|про что) (?:мы )?(?:говорили|общались|беседовали|обсуждали|договорились)$/.test(value)
      || /^что (?:мы )?(?:обсуждали|решили|договорились)$/.test(value)
      || /^что я (?:тебе )?(?:говорил|рассказывал)(?: про .+| о .+)?$/.test(value)
      || /^что ты помнишь (?:обо мне|из наших разговоров)$/.test(value);
  }

  root.classifyIntent = async function classifyIntent(value, options = {}) {
    const text = normalizeText(value);
    if (isMemoryRecallRequest(value)) {
      return { intent: "memory_recall", mode: "conversation", score: 1, margin: 1, method: "explicit-memory-recall" };
    }
    // Resolve speech act and game concepts before legacy phrase rules.
    // A modal ability question is never treated as permission to execute.
    const ontologyRequest = await commandRouter.resolveOntologyMiningRequest(value);
    if (ontologyRequest) return ontologyRequest;
    // A modal question about an action is not consent to execute it.
    const ambiguousAction = commandRouter.parseAmbiguousActionRequest(value);
    if (ambiguousAction) {
      return {
        intent: "ambiguous_action",
        suggestedCommand: ambiguousAction,
        score: 1,
        margin: 1,
        method: "modal-action-request"
      };
    }
    // Classify information-seeking language before attempting command parsing.
    const informationRequest = /^(?:как|где|когда|почему|зачем|сколько|что|какой|какая|какие|какими|какое|кто|чем|кем|куда|откуда|можно ли|можешь ли|можешь|сможешь ли|сможешь|нужно ли|есть ли|умеешь ли|ты умеешь|ты можешь|расскажи|объясни|подскажи|хочу узнать|мне интересно)(?=$|\s)/u.test(text);
    // Recognize exact commands before correction so coordinates, saved names,
    // and resource terms are never rewritten unnecessarily.
    const rawMovement = commandRouter.parseMovementCommand(value);
    if (rawMovement) return { intent: "command", mode: "action", command: rawMovement, score: 1, margin: 1, method: "command" };

    const rawSaveLocation = commandRouter.parseSaveLocationCommand(value);
    if (rawSaveLocation) return { intent: "command", mode: "action", command: rawSaveLocation, score: 1, margin: 1, method: "command" };

    const professionCommand = informationRequest ? null : await commandRouter.resolveProfessionAction(value);
    if (professionCommand) {
      return {
        intent: "command",
        mode: "action",
        command: professionCommand,
        score: professionCommand.score,
        margin: 1,
        method: professionCommand.method
      };
    }

    const rawGameCommand = informationRequest ? null : commandRouter.parseGameCommand(value);
    if (rawGameCommand) {
      return {
        intent: "command",
        mode: "action",
        command: rawGameCommand,
        score: 1,
        margin: 1,
        method: "command"
      };
    }

    // Correct likely misspellings locally before semantic intent classification.
    // The original user message remains untouched in the conversation UI.
    const correction = options.correction || (typeof root.correctAssistantText === "function"
      ? await root.correctAssistantText(value)
      : { text: value, corrections: [] });
    const classificationText = options.contextText || correction.text || value;
    const classifiedText = normalizeText(classificationText);
    const morphology = typeof root.analyzeRussianText === "function"
      ? await root.analyzeRussianText(classificationText).catch(error => {
        console.warn("[Knowcraft assistant] Morphology normalization unavailable:", error);
        return { normalizedText: classificationText, tokens: [] };
      })
      : { normalizedText: classificationText, tokens: [] };
    const morphologyText = normalizeText(morphology.normalizedText || classificationText);

    if (classifiedText.replace(/[^a-zа-я0-9]/gi, "").length < 3) {
      return {
        intent: "unknown", score: 0, margin: 0,
        method: "too-short",
        morphologyText,
        rejectionReason: "Текст слишком короткий для классификации.",
        corrections: correction.corrections || []
      };
    }

    // Questions about the assistant's immediate presence describe the current
    // conversational state; they are not requests about the game domain.
    if (isAssistantPresenceQuestion(value) || isAssistantPresenceQuestion(correction.text)) {
      return { intent: "current_activity", mode: "conversation", score: 1, margin: 1, method: "assistant-presence-question", morphologyText, corrections: correction.corrections || [] };
    }

    // Corrected text is now the common input for question routing and intent
    // matching; the original text was already checked for exact game commands.
    if (isGameplayQuestion(classifiedText) || isGameplayQuestion(morphologyText)) {
      return {
        intent: "gameplay", mode: "information", score: 1, margin: 1,
        method: correction.corrections?.length ? "symspell+gameplay-question" : "gameplay-question",
        morphologyText,
        correctedText: options.contextText || (correction.corrections?.length ? correction.text : undefined),
        corrections: correction.corrections || []
      };
    }

    const directIntent = findDirectIntent(text) || findDirectIntent(classifiedText) || findDirectIntent(morphologyText)
       || (isAssistantActivityQuestion(text) ? "small_talk" : null);
    if (directIntent) {
      return {
        intent: directIntent,
        mode: ["identity", "player_identity", "project_about", "assistant_role"].includes(directIntent) ? "information" : "conversation",
        score: 1, margin: 1,
        method: correction.corrections?.length ? "symspell+phrase" : "phrase",
        morphologyText,
        correctedText: directIntent === "project_about"
          ? "что такое Knowcraft"
          : options.contextText || (correction.corrections?.length ? correction.text : undefined),
        corrections: correction.corrections || []
      };
    }

    // Corrected wording is for understanding, not authorization. Movement and
    // saved-location commands must match the untouched original message above.

    // Never execute a command inferred only from typo-corrected text. The
    // original message has already had all exact command forms checked above.
    const correctedInformationRequest = /^(?:как|где|когда|почему|зачем|сколько|что|какой|какая|какие|можно ли|нужно ли|есть ли|умеешь ли|умеешь|ты умеешь|ты можешь|расскажи|объясни|подскажи|хочу узнать|мне интересно)(?=$|\s)/u.test(classifiedText);
    let queryVector;
    let prototypes;
    try {
      const semanticQueries = [...new Set([classifiedText, morphologyText].filter(Boolean))];
      const [queryVectors, prototypesResult] = await Promise.all([
        root.embedAssistantTexts(semanticQueries, "query: "),
        buildPrototypes()
      ]);
      queryVector = queryVectors[0];
      prototypes = prototypesResult;
      var morphologyQueryVector = queryVectors[1] || queryVectors[0];
    } catch (error) {
      console.warn("[Knowcraft assistant] Semantic intent classification unavailable:", error);
      // Preserve useful question answering when the local model/worker cannot
      // start. The downstream knowledge search has its own keyword fallback.
      if (informationRequest || correctedInformationRequest) {
        return {
          intent: "gameplay",
          mode: "information",
          score: 0.4,
          margin: 1,
          method: "keyword-fallback",
          correctedText: options.contextText || (correction.corrections?.length ? correction.text : undefined),
          corrections: correction.corrections || []
        };
      }
      return {
        intent: "unknown",
        score: 0,
        margin: 0,
        method: "semantic-unavailable",
        corrections: correction.corrections || []
      };
    }

    const exampleScores = prototypes.map(item => ({
      intent: item.intent,
      example: item.example,
      // Raw wording remains the primary signal; morphology can strengthen a match.
      score: Math.max(dot(queryVector, item.vector), dot(morphologyQueryVector, item.vector))
    }));
    const ranked = [...new Set(exampleScores.map(item => item.intent))].map(intent => {
      const matches = exampleScores.filter(item => item.intent === intent)
        .sort((a, b) => b.score - a.score);
      // Keep the strongest example, with a small contribution from the second
      // match when two distinct examples support the same intent.
      const score = matches[0].score * 0.8 + (matches[1]?.score || 0) * 0.2;
      return { intent, score, examples: matches.slice(0, 2) };
    }).sort((a, b) => b.score - a.score);

    const best = ranked[0];
    const second = ranked[1];
    const margin = second ? best.score - second.score : 1;

    // Conservative routing: uncertain messages never enter gameplay retrieval.
    const threshold = best.intent === "gameplay" ? 0.60 : 0.58;
    if (!best || best.score < threshold || margin < 0.025) {
      return {
        intent: "unknown",
        score: best?.score || 0,
        margin,
        method: "e5-threshold-rejected",
        morphologyText,
        rejectionReason: !best ? "Нет доступных категорий."
          : best.score < threshold ? "Оценка лучшей категории ниже порога."
          : "Разница между двумя лучшими категориями меньше минимального порога.",
        threshold,
        bestIntent: best?.intent || null,
        bestExamples: best?.examples || [],
        secondIntent: second?.intent || null,
        secondScore: second?.score ?? null,
        correctedText: options.contextText || (correction.corrections?.length ? correction.text : undefined),
        corrections: correction.corrections || []
      };
    }

    return {
      intent: best.intent,
      mode: best.intent === "gameplay" || best.intent === "identity" || best.intent === "player_identity"
        ? "information" : "conversation",
      score: best.score,
      margin,
      method: correction.corrections?.length ? "symspell+e5" : "e5",
      morphologyText,
      bestIntent: best.intent,
      bestExamples: best.examples,
      secondIntent: second?.intent || null,
      secondScore: second?.score ?? null,
      threshold,
      correctedText: options.contextText || (correction.corrections?.length ? correction.text : undefined),
      corrections: correction.corrections || []
    };
  };
})();
