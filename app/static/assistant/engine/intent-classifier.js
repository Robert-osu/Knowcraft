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
    { intent: "player_identity", phrases: ["кто я", "кто я такой", "кто я такая", "что я такое", "что я за", "кем я являюсь"] },
    { intent: "thanks", phrases: ["спасибо", "спс", "благодарю", "спасибо большое"] },
    { intent: "greeting", phrases: ["привет", "здравствуй", "здравствуйте", "хай", "доброе утро", "добрый день", "добрый вечер"] },
    { intent: "small_talk", phrases: ["че как дела", "чо как дела", "что как дела", "как делишки", "как жизнь", "как поживаешь", "как у тебя дела", "как дела у тебя", "че дела", "чо дела", "че как", "чё как", "че делаешь", "что делаешь", "чем занимаешься", "как дела", "как ты", "ты тут", "ты здесь", "ты работаешь"] },
    { intent: "continuation", phrases: ["дальше", "продолжай", "повтори", "давай дальше", "что дальше", "покажи другое"] },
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


  function parseSaveLocationCommand(value) {
    const text = normalizeText(value);
    const patterns = [
      /^(?:запомни|сохрани|отметь) (?:текущие? )?(?:координаты|место|позицию) (?:и )?(?:назови|обозначь|подпиши) (?:его )?(?:как )?(.+)$/,
      /^(?:запомни|сохрани|отметь) (?:это )?(?:место|здесь|тут) (?:как|под именем) (.+)$/,
      /^(?:запомни|сохрани|отметь) как (.+)$/
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (!match) continue;
      const name = String(match[1] || "").trim().replace(/^(?:как|под именем) /, "").trim();
      if (!name || name.length > 40) return null;
      return { action: "save_location", args: { name } };
    }
    return null;
  }


  function parseMovementCommand(value) {
    const text = normalizeText(value);
    const coordinateMatch = text.match(/^(?:приди|приходи|иди|подойди|перейди|доберись)(?: (?:к|в|на))? (-?\d+) (-?\d+)$/);
    if (coordinateMatch) {
      return {
        action: "move_to",
        args: { x: Number(coordinateMatch[1]), y: Number(coordinateMatch[2]) }
      };
    }
    const homeMatch = text.match(/^(?:иди|приди|вернись|возвращайся)(?: к)? (?:домой|дому|базе)$/);
    if (homeMatch) return { action: "go_to_location", args: { name: "дом" } };

    const namedMatch = text.match(/^(?:иди|приди|подойди|перейди|доберись)(?: (?:к|в|на)) (.+)$/);
    if (namedMatch) {
      const name = namedMatch[1].trim().replace(/^(?:точке|месту) /, "").trim();
      if (name && name.length <= 40) return { action: "go_to_location", args: { name } };
    }
    return null;
  }

  function parseAmbiguousActionRequest(value) {
    const text = normalizeText(value);
    const modal = text.match(/^(?:(?:а )?(?:можешь ли ты|можешь|сможешь ли ты|сможешь|могла бы ты|не могла бы ты|мог бы ты|не мог бы ты|не мог бы|можно тебя попросить) )(.+)$/);
    if (!modal) return null;
    const requestText = modal[1].replace(/^(?:пожалуйста )/, "");
    return parseMovementCommand(requestText)
      || parseSaveLocationCommand(requestText)
      || parseGameCommand(requestText);
  }

  let gameOntologyPromise = null;

  function loadGameOntology() {
    if (!gameOntologyPromise) {
      gameOntologyPromise = fetch("/static/assistant/knowledge/game-concepts.json", {
        credentials: "same-origin"
      }).then(response => {
        if (!response.ok) throw new Error("Не удалось загрузить словарь игровых понятий.");
        return response.json();
      }).then(data => data && Array.isArray(data.concepts) ? data : null)
        .catch(error => {
          gameOntologyPromise = null;
          console.warn("[Knowcraft assistant] Game ontology unavailable:", error);
          return null;
        });
    }
    return gameOntologyPromise;
  }

  function conceptMatches(text, concept) {
    const aliases = Array.isArray(concept.aliases) ? concept.aliases : [];
    return aliases.some(alias => {
      const normalized = normalizeText(alias);
      return normalized && (" " + text + " ").includes(" " + normalized + " ");
    });
  }

  async function resolveOntologyMiningRequest(value) {
    const originalText = normalizeText(value);
    if (!originalText) return null;

    const modalMatch = originalText.match(/^(?:(?:а )?(?:можешь ли ты|можешь|сможешь ли ты|сможешь|могла бы ты|не могла бы ты|мог бы ты|не мог бы ты|не мог бы|можно тебя попросить) )(.+)$/);
    const explicitRequestMatch = originalText.match(/^(?:я прошу тебя|прошу тебя|мне нужно чтобы ты|хочу чтобы ты) (.+)$/);
    const isModal = Boolean(modalMatch);
    const commandText = normalizeText(modalMatch?.[1] || explicitRequestMatch?.[1] || originalText);
    if (isModal && !commandText) return null;

    const ontology = await loadGameOntology();
    if (!ontology) return null;
    const mining = ontology.concepts.find(concept => concept.id === "mining");
    if (!mining?.command_action || !Array.isArray(mining.command_forms)) return null;

    const words = commandText.split(" ").filter(Boolean);
    const verbIndex = words.findIndex(word => mining.command_forms.includes(word));
    const hasExplicitRequest = Boolean(explicitRequestMatch);
    const hasImperative = verbIndex === 0 || (verbIndex === 1 && words[0] === "пожалуйста");
    if (isModal && verbIndex < 0) return null;
    if (!isModal && !hasExplicitRequest && !hasImperative) return null;
    if (words.includes("не")) return null;

    const targetConcepts = ontology.concepts.filter(concept =>
      (mining.target_concepts || []).includes(concept.id)
    );
    const matchedTargets = targetConcepts.filter(concept => conceptMatches(commandText, concept));
    const targets = matchedTargets.length ? matchedTargets : (mining.default_targets || []);
    const types = targets.map(id => {
      const concept = ontology.concepts.find(item => item.id === id);
      return concept?.id === "crystal-cluster" ? "crystal"
        : concept?.id === "stone-cliff" ? "rock" : null;
    }).filter(Boolean);
    if (!types.length) return null;

    const command = { action: mining.command_action, args: { types }, conceptId: mining.id, capabilityId: mining.capability };
    if (isModal) {
      return { intent: "ambiguous_action", suggestedCommand: command, score: 1, margin: 1, method: "ontology-modal-action" };
    }
    return { intent: "command", mode: "action", command, score: 1, margin: 1, method: "ontology-concept" };
  }

  let professionProfilePromise = null;
  let professionVectorPromise = null;

  async function loadActiveProfession() {
    if (!professionProfilePromise) {
      professionProfilePromise = fetch("/static/worlds/2d/evolution/shared/skills.json", {
        credentials: "same-origin"
      }).then(response => {
        if (!response.ok) throw new Error("Не удалось загрузить профессию робота.");
        return response.json();
      }).then(data => data.active_profession || null).catch(error => {
        professionProfilePromise = null;
        throw error;
      });
    }
    return professionProfilePromise;
  }

  function isImperativeRequest(value) {
    const text = normalizeText(value).replace(/^(?:пожалуйста )/, "");
    const first = text.split(" ")[0] || "";
    // Detect grammatical instruction forms instead of maintaining verb synonyms.
    return /(?:й|и|ай|яй|уй|ь)$/.test(first)
      || /^(?:добыть|разрушить|сломать|копать)$/.test(first)
      || /^(?:надо|нужно|пора) (?:тебе )?/.test(text)
      || /^(?:хочу чтобы ты|прошу тебя|я прошу тебя) /.test(text);
  }

  async function resolveProfessionAction(value) {
    const text = normalizeText(value);
    if (!text) return null;
    const ontology = await loadGameOntology();
    const workPhrases = ontology?.professions?.generic_work_phrases || ["работай"];
    const genericWorkRequest = workPhrases.some(phrase => normalizeText(phrase) === text);
    if (!genericWorkRequest && !isImperativeRequest(text)) return null;
    try {
      const profile = await loadActiveProfession();
      if (!profile?.action || !profile?.description) return null;

      // A generic work request delegates to the robot's active profession.
      if (genericWorkRequest) {
        return {
          action: profile.action,
          args: profile.args || {},
          profession: profile.name,
          score: 1,
          method: "active-profession"
        };
      }

      if (typeof root.embedAssistantTexts !== "function") return null;
      if (!professionVectorPromise) {
        professionVectorPromise = root.embedAssistantTexts([profile.description], "passage: ")
          .then(vectors => vectors[0])
          .catch(error => {
            professionVectorPromise = null;
            throw error;
          });
      }
      const [queryVector, professionVector] = await Promise.all([
        root.embedAssistantTexts([text], "query: ").then(vectors => vectors[0]),
        professionVectorPromise
      ]);
      const score = dot(queryVector, professionVector);
      if (score < 0.48) return null;
      return {
        action: profile.action,
        args: profile.args || {},
        profession: profile.name,
        score,
        method: "profession-semantic"
      };
    } catch (error) {
      console.warn("[Knowcraft assistant] Profession intent resolution unavailable:", error);
      return null;
    }
  }

  function parseGameCommand(value) {
    const text = normalizeText(value);
    const tokens = text.split(" ").filter(Boolean);
    if (!tokens.length) return null;

    // A resource verb anywhere in a sentence is not enough to start an action.
    // Accept only clear imperatives or explicit requests addressed to the assistant.
    const imperativeVerbs = new Set([
      "добудь", "добуди", "добывай", "добыть", "добывать",
      "копай", "копать", "выкопай", "выкопать",
      "разрушь", "разрушить", "сломай", "сломать"
    ]);
    const imperativeIndex = tokens.findIndex(token => imperativeVerbs.has(token));
    const explicitRequest = /^(?:(?:ты )?(?:сможешь|можешь)|пожалуйста (?:сможешь|можешь)) (?:мне )?(?:пожалуйста )?(?:добыть|найти и добыть|добудь|добуди|добывай|копать|копай|выкопать|выкопай|разрушить|разрушь|сломать|сломай)\b/.test(text)
      || /^(?:я прошу тебя|прошу тебя|мне нужно чтобы ты|хочу чтобы ты) (?:пожалуйста )?(?:добыл[аи]?|добыть|добудь|добуди|добывал[аи]?|копал[аи]?|копать|выкопал[аи]?|выкопать|разрушил[аи]?|разрушить|сломал[аи]?|сломать)\b/.test(text);
    const startsWithImperative = imperativeIndex === 0
      || (imperativeIndex === 1 && tokens[0] === "пожалуйста");
    if (!startsWithImperative && !explicitRequest) return null;
    if (tokens.includes("не")) return null;

    const mentionsCrystal = tokens.some(token => token.startsWith("кристалл"));
    const mentionsRock = tokens.some(token =>
      ["скал", "камн", "горн", "руд"].some(prefix => token.startsWith(prefix))
    );
    const mentionsAnyResource = tokens.some(token =>
      ["ресурс", "все", "всё", "что-нибудь", "нибудь"].some(prefix => token.startsWith(prefix))
    );

    const types = mentionsAnyResource || (!mentionsCrystal && !mentionsRock)
      ? ["crystal", "rock"]
      : [
          ...(mentionsCrystal ? ["crystal"] : []),
          ...(mentionsRock ? ["rock"] : [])
        ];

    return { action: "mine", args: { types } };
  }

  root.parseGameCommand = parseGameCommand;

  root.classifyIntent = async function classifyIntent(value) {
    const text = normalizeText(value);
    // Resolve speech act and game concepts before legacy phrase rules.
    // A modal ability question is never treated as permission to execute.
    const ontologyRequest = await resolveOntologyMiningRequest(value);
    if (ontologyRequest) return ontologyRequest;
    // A modal question about an action is not consent to execute it.
    const ambiguousAction = parseAmbiguousActionRequest(value);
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
    const informationRequest = /^(?:как|где|когда|почему|зачем|сколько|что|какой|какая|какие|можно ли|можешь ли|можешь|сможешь ли|сможешь|нужно ли|есть ли|умеешь ли|ты умеешь|ты можешь|расскажи|объясни|подскажи|хочу узнать|мне интересно)\b/.test(text);
    // Recognize exact commands before correction so coordinates, saved names,
    // and resource terms are never rewritten unnecessarily.
    const rawMovement = parseMovementCommand(value);
    if (rawMovement) return { intent: "command", mode: "action", command: rawMovement, score: 1, margin: 1, method: "command" };

    const rawSaveLocation = parseSaveLocationCommand(value);
    if (rawSaveLocation) return { intent: "command", mode: "action", command: rawSaveLocation, score: 1, margin: 1, method: "command" };

    const professionCommand = informationRequest ? null : await resolveProfessionAction(value);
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

    const rawGameCommand = informationRequest ? null : parseGameCommand(value);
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
    const correction = typeof root.correctAssistantText === "function"
      ? await root.correctAssistantText(value)
      : { text: value, corrections: [] };
    const classifiedText = normalizeText(correction.text || value);

    if (classifiedText.replace(/[^a-zа-я0-9]/gi, "").length < 3) {
      return { intent: "unknown", score: 0, margin: 0, corrections: correction.corrections || [] };
    }

    // Corrected text is now the common input for question routing and intent
    // matching; the original text was already checked for exact game commands.
    if (isGameplayQuestion(classifiedText)) {
      return {
        intent: "gameplay", mode: "information", score: 1, margin: 1,
        method: correction.corrections?.length ? "symspell+gameplay-question" : "gameplay-question",
        correctedText: correction.corrections?.length ? correction.text : undefined,
        corrections: correction.corrections || []
      };
    }

    const directIntent = findDirectIntent(text) || findDirectIntent(classifiedText);
    if (directIntent) {
      return {
        intent: directIntent,
        mode: directIntent === "identity" || directIntent === "player_identity" ? "information" : "conversation",
        score: 1, margin: 1,
        method: correction.corrections?.length ? "symspell+phrase" : "phrase",
        correctedText: correction.corrections?.length ? correction.text : undefined,
        corrections: correction.corrections || []
      };
    }

    const movement = parseMovementCommand(classifiedText);
    if (movement) {
      return {
        intent: "command", mode: "action", command: movement, score: 1, margin: 1,
        method: correction.corrections?.length ? "symspell+command" : "command",
        correctedText: correction.corrections?.length ? correction.text : undefined,
        corrections: correction.corrections || []
      };
    }

    const saveLocation = parseSaveLocationCommand(classifiedText);
    if (saveLocation) {
      return {
        intent: "command", mode: "action", command: saveLocation, score: 1, margin: 1,
        method: correction.corrections?.length ? "symspell+command" : "command",
        correctedText: correction.corrections?.length ? correction.text : undefined,
        corrections: correction.corrections || []
      };
    }

    const correctedExplicitActionRequest = /^(?:(?:ты )?(?:сможешь|можешь)|пожалуйста (?:сможешь|можешь)) (?:мне )?(?:пожалуйста )?(?:добыть|найти и добыть|добудь|добуди|добывай|копать|копай|выкопать|выкопай|разрушить|разрушь|сломать|сломай)\b/.test(classifiedText);
    const correctedInformationRequest = !correctedExplicitActionRequest
      && /^(?:как|где|когда|почему|зачем|сколько|что|какой|какая|какие|можно ли|нужно ли|есть ли|умеешь ли|умеешь|ты умеешь|ты можешь|расскажи|объясни|подскажи|хочу узнать|мне интересно)\b/.test(classifiedText);
    const correctedProfessionCommand = correctedInformationRequest
      ? null
      : await resolveProfessionAction(classifiedText);
    if (correctedProfessionCommand) {
      return {
        intent: "command",
        mode: "action",
        command: correctedProfessionCommand,
        score: correctedProfessionCommand.score,
        margin: 1,
        method: correctedProfessionCommand.method,
        correctedText: correction.corrections?.length ? correction.text : undefined,
        corrections: correction.corrections || []
      };
    }
    const gameCommand = correctedInformationRequest ? null : parseGameCommand(classifiedText);
    if (gameCommand) {
      return {
        intent: "command",
        mode: "action",
        command: gameCommand,
        score: 1,
        margin: 1,
        method: correction.corrections?.length ? "symspell+command" : "command",
        correctedText: correction.corrections?.length ? correction.text : undefined,
        corrections: correction.corrections || []
      };
    }
    let queryVector;
    let prototypes;
    try {
      [queryVector, prototypes] = await Promise.all([
        root.embedAssistantTexts([classifiedText], "query: ").then(vectors => vectors[0]),
        buildPrototypes()
      ]);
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
          correctedText: correction.corrections?.length ? correction.text : undefined,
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
      score: dot(queryVector, item.vector)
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
        correctedText: correction.corrections?.length ? correction.text : undefined,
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
      correctedText: correction.corrections?.length ? correction.text : undefined,
      corrections: correction.corrections || []
    };
  };
})();
