(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const handlerInstanceId = "assistant-" + ((root.__assistantInstanceSequence = (root.__assistantInstanceSequence || 0) + 1));
  let handlerInvocation = 0;
  const knowledgeUrl = "/static/assistant/knowledge/knowledge-base.json?v=ontology-8";
  const identity = Object.freeze({ name: "Комплекс", projectName: "Knowcraft" });
  root.identity = identity;
  function isContextualFollowUp(value) {
    const text = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
    if (!text || text.length > 90) return false;
    return /^(?:а |и )?(?:первый|второй|третий|четвертый|последний|предыдущий)(?:й|ая|ое|ие)?$/.test(text)
      || /^(?:а |и )?(?:он|она|оно|они|его|ее|их|этот|эта|это|эти|там|туда|так)\b/.test(text)
      || /^(?:подробнее|расскажи подробнее|а подробнее|что насчет (?:него|нее|этого|этой|них)|а насчет (?:него|нее|этого|этой|них)|а почему так|почему так|а зачем так|что дальше|а дальше)$/.test(text);
  }


  // Resolve a short elliptical question only against the immediately preceding
  // assistant turn. A second user turn invalidates that antecedent.
  function resolveEllipticalQuestion(value) {
    const normalized = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
    const context = root.conversationMemory?.getContext?.();
    const recent = context?.recent || [];
    if (recent.length < 2 || recent.at(-1)?.role !== "user" || recent.at(-2)?.role !== "assistant") return null;
    const previous = String(recent.at(-2).text || "").replace(/\s+/g, " ").trim();
    if (!previous || previous.length > 420) return null;

    // A one-word "игры?" can clarify a preceding question about mechanics.
    // Resolve it against the earlier user turn instead of echoing the assistant's
    // generic clarification back into a fabricated broad question.
    const priorUser = [...recent.slice(0, -2)].reverse().find(turn => turn.role === "user");
    const priorUserText = String(priorUser?.text || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
    const previousNormalized = previous.toLocaleLowerCase("ru").replace(/ё/g, "е");
    if (/^(?:игра|игры|игре|игру)$/.test(normalized)
      && /механик/.test(priorUserText)
      && /механик.{0,80}игр|игр.{0,80}механик/.test(previousNormalized)) {
      return "Какие игровые механики уже реализованы в Knowcraft?";
    }

    // Resolve questions that challenge or clarify the assistant's immediately
    // preceding claim about observing the player's actions.
    const asksWhatIsObserved = /(?:какими действиями|что ты видишь|что именно ты видишь|что можешь видеть|что именно можешь видеть)/.test(normalized);
    const previousClaimsObservation = /(?:наблюдаю за твоими действиями|вижу твои действия|слежу за твоими действиями)/i.test(previous);
    if (asksWhatIsObserved && previousClaimsObservation) {
      return "Что именно Комплекс может наблюдать в игровом мире Knowcraft?";
    }

    if (/^(?:а )?какая$/.test(normalized) && /помощ[ьи]/i.test(previous)) return "Какая помощь?";
    if (/^(?:а )?какую$/.test(normalized) && /помощ[ьи]/i.test(previous)) return "Какую помощь?";

    const nounForms = {
      кристалл: "кристалл", кристалле: "кристалл",
      ресурс: "ресурс", ресурсе: "ресурс",
      навык: "навык", навыке: "навык",
      робот: "робот", роботе: "робот",
      предмет: "предмет", предмете: "предмет",
      вариант: "вариант", варианте: "вариант",
      способ: "способ", способе: "способ",
      инструмент: "инструмент", инструменте: "инструмент"
    };
    const patterns = [
      { test: /^(?:а )?какая$/, verbs: /(?:предложить|нужна|оказать|подобрать)\s+(?:тебе\s+)?(помощь|поддержку|подсказку|информацию|механику|команду|характеристику)/i },
      { test: /^(?:а )?какой$/, verbs: /(?:рассказать про|рассказать о|объяснить|предложить)\s+(?:тебе\s+)?(кристалл(?:е)?|ресурс(?:е)?|навык(?:е)?|робот(?:е)?|предмет(?:е)?|вариант(?:е)?|способ(?:е)?|инструмент(?:е)?)/i },
      { test: /^(?:а )?какое$/, verbs: /(?:рассказать про|рассказать о|объяснить)\s+(?:тебе\s+)?(действие|улучшение|направление|место)/i },
      { test: /^(?:а )?какие$/, verbs: /(?:рассказать про|рассказать о|перечислить|предложить)\s+(?:тебе\s+)?(навыки|ресурсы|возможности|команды|характеристики)/i }
    ];
    for (const item of patterns) {
      if (!item.test.test(normalized)) continue;
      const match = previous.match(item.verbs);
      if (match) {
        const prefix = value.trim().replace(/[?!.]*$/, "");
        return prefix.charAt(0).toLocaleUpperCase("ru") + prefix.slice(1) + " "
          + (nounForms[match[1].toLocaleLowerCase("ru")] || match[1]) + "?";
      }
    }

    if (/^(?:а )?где$/.test(normalized)) {
      const match = previous.match(/(кристалл|ресурс|робот|игрок|пещера|база|скала|руда)[\s\S]{0,55}(?:находится|расположен|расположена|лежит)/i)
        || previous.match(/(?:находится|расположен|расположена|лежит)[\s\S]{0,35}(кристалл|ресурс|робот|игрок|пещера|база|скала|руда)/i);
      if (match) return "Где находится " + match[1].toLocaleLowerCase("ru") + "?";
    }

    if (/^(?:а )?зачем$/.test(normalized)) {
      const match = previous.match(/(исследовать|добывать|сканировать|улучшать|развивать|строить)\s+([а-яё-]+(?:\s+[а-яё-]+){0,2})/i);
      if (match) return "Зачем " + match[1].toLocaleLowerCase("ru") + " " + match[2].toLocaleLowerCase("ru") + "?";
    }

    if (/^(?:а )?что именно$/.test(normalized)) {
      const topic = context.topic || "";
      if (topic) return "Что именно ты хочешь узнать о теме " + topic + "?";
      const topics = {
        "сканирование": "сканировании", "добыча": "добыче", "эволюция": "эволюции",
        "навык": "навыке", "кристалл": "кристалле", "ресурс": "ресурсе",
        "робот": "роботе", "характеристика": "характеристике"
      };
      const match = previous.match(/(сканирование|добыча|эволюция|навык|кристалл|ресурс|робот|характеристика)/i);
      if (match) return "Что именно ты хочешь узнать о " + topics[match[1].toLocaleLowerCase("ru")] + "?";
    }
    if (/^(?:а )?(?:что это|что значит|что означает|как это|как это работает|почему|зачем|а почему|а зачем|а как|и как|а|подробнее|расскажи подробнее|что дальше|а дальше)$/.test(normalized)) {
      return "Поясни предыдущий ответ: «" + previous + "». Ответь на мой вопрос: " + String(value || "").trim();
    }
    return null;
  }
  root.resolveEllipticalQuestion = resolveEllipticalQuestion;

  // Treat a short phrase repeated from the assistant's latest answer as a
  // conversational topic echo, not as a fresh command or an isolated intent.
  function resolveTopicEcho(value) {
    const normalized = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
    if (!normalized || normalized.length > 90) return null;
    // Topic echo is reserved for elliptical noun fragments (for example, "игры?").
    // A complete utterance with a speaker or question word keeps its own meaning.
    if (/^(?:я|ты|вы|мы|он|она|оно|они|кто|что|как|где|когда|почему|зачем|сколько|есть ли|можно ли|нужно ли)\b/.test(normalized)) return null;
    const context = root.conversationMemory?.getContext?.();
    const recent = context?.recent || [];
    if (recent.length < 2 || recent.at(-1)?.role !== "user" || recent.at(-2)?.role !== "assistant") return null;
    const previous = String(recent.at(-2).text || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
    if (!previous || previous.length > 900) return null;
    // Generic clarification prompts are not a meaningful topic source.
    if (/^(?:не совсем поняла|не совсем понял)/.test(previous)
      || /можешь уточнить вопрос.*связать его с механик.*игр/.test(previous)) return null;
    const words = normalized.split(" ").filter(Boolean);
    const ignored = new Set(["а", "и", "в", "во", "на", "о", "об", "про", "по", "это", "этот", "эта", "эти", "что", "как", "где", "почему", "зачем", "мне", "ты", "вы", "из", "для"]);
    const contentWords = words.filter(word => !ignored.has(word));
    if (!contentWords.length || contentWords.length > 7) return null;
    // Every meaningful word must have appeared in the immediately preceding
    // assistant answer. This deliberately avoids reviving stale topics.
    const stem = word => word.replace(/(иями|ями|ами|ого|его|ому|ему|ыми|ими|иях|ах|ях|ов|ев|ей|ам|ям|ом|ем|ой|ый|ий|ая|ое|ые|ую|юю|ы|и|а|я|е|у|ю)$/u, "");
    const previousWords = new Set(previous.split(" ").map(stem));
    if (!contentWords.every(word => previousWords.has(stem(word)))) return null;
    // Do not reinterpret common conversational acknowledgements as topic echoes.
    if (/^(да|нет|ладно|хорошо|понятно|спасибо|ага|угу)$/.test(normalized)) return null;
    return "Поясни тему «" + normalized + "» в Knowcraft и расскажи, что она означает в игре.";
  }

  function contextualizeQuestion(question, knowledge) {
    const context = root.conversationMemory?.getKnowledgeContext?.();
    if (!context) return question;
    const text = String(question || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
    let subject = context.subject || "";
    const ordinal = text.match(/\b(первый|второй|третий|четвертый|последний)\b/);
    if (ordinal && context.items?.length) {
      const index = ordinal[1] === "первый" ? 0
        : ordinal[1] === "второй" ? 1
        : ordinal[1] === "третий" ? 2
        : ordinal[1] === "четвертый" ? 3
        : context.items.length - 1;
      const selected = context.items[index];
      if (selected) subject = "навык " + selected;
    }
    if (!subject && context.entryId) {
      const previousEntry = knowledge.entries.find(entry => entry.id === context.entryId);
      subject = previousEntry?.topic || "";
    }
    if (!subject) return question;
    return String(question).trim() + " " + subject + " " + (subject.startsWith("навык ") ? "" : "тема ");
  }

  function rememberAnswer(result, skills) {
    if (!result?.entry) return;
    const entry = result.entry;
    const isOverview = entry.id === "player-skills-overview";
    const skillNames = Array.isArray(skills) ? skills.map(skill => String(skill.name || skill.id)) : [];
    const skillEntry = String(entry.id || "").startsWith("skill-");
    const matchedSkill = skillEntry
      ? skillNames.find(name => entry.questions?.some(question => question.includes(name))) || entry.answer?.split(".")[0]
      : null;
    root.conversationMemory?.setKnowledgeContext?.({
      entryId: entry.id,
      subject: matchedSkill ? "навык " + matchedSkill
        : ([...(entry.questions || []).slice(0, 2), ...(entry.keywords || []).slice(0, 3)].join(" ") || entry.topic || ""),
      items: isOverview ? skillNames : []
    });
    root.conversationMemory?.setTopic(matchedSkill ? "навык " + matchedSkill : entry.topic || entry.questions?.[0] || "Knowcraft");
  }

  let requestId = 0;
  let responseCollector = null;
  const diagnosticHistory = [];
  let latestDiagnostic = {};
  let diagnosticStartedAt = 0;
  const diagnosticTimings = {};
  let pendingUnverifiedAnswer = null;
  let pendingVerificationPrompt = null;
  let verifiedAnswerTurnCount = 0;
  let lastVerificationPromptTurn = 0;
  const monotonicNow = () => typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now() : Date.now();

  function recordStageTiming(name, startedAt) {
    diagnosticTimings[name] = Math.round((monotonicNow() - startedAt) * 100) / 100;
    updateDiagnostic({
      timingsMs: { ...diagnosticTimings },
      totalElapsedMs: diagnosticStartedAt
        ? Math.round((monotonicNow() - diagnosticStartedAt) * 100) / 100
        : null
    });
  }

  function updateDiagnostic(values) {
    latestDiagnostic = { ...latestDiagnostic, ...values };
  }

  function recordDiagnosticTurn(role, text) {
    const value = String(text || "").trim();
    if (!value) return;
    diagnosticHistory.push({ role, text: value });
    if (diagnosticHistory.length > 8) diagnosticHistory.shift();
  }

  root.getDiagnosticReport = function getDiagnosticReport() {
    return [
      "Knowcraft / Комплекс — диагностический контекст",
      "Последние реплики:",
      ...(diagnosticHistory.length
        ? diagnosticHistory.map(turn => (turn.role === "user" ? "Пользователь: " : "Комплекс: ") + turn.text)
        : ["(реплик пока нет)"]),
      "",
      "Последний запрос и обработка:",
      JSON.stringify(latestDiagnostic, null, 2)
    ].join("\n");
  };

  function respond(text, options = {}) {
    const output = String(text ?? "");
    const isProgress = /^(?:сейчас (?:определю|попробую)|сейчас попробую разобраться|прокладываю путь|приняла\. ищу|сохраняю текущие координаты|ищу точку)/i.test(output);
    if (isProgress) {
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: true } }));
      return;
    }
    if (responseCollector && responseCollector.requestId === requestId) {
      responseCollector.answers.push(output);
      recordDiagnosticTurn("assistant", output);
      updateDiagnostic({ answer: output, stage: "answered" });
      return;
    }
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: false } }));
    root.conversationMemory?.addTurn("assistant", output, { act: options.act, topic: options.topic });
    if (!isProgress) {
      recordDiagnosticTurn("assistant", output);
      updateDiagnostic({
        answer: output,
        stage: "answered",
        totalElapsedMs: diagnosticStartedAt
          ? Math.round((monotonicNow() - diagnosticStartedAt) * 100) / 100
          : null,
        timingsMs: { ...diagnosticTimings }
      });
    }
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-message", { detail: { text: output } }));
  }

  function isLiveViewCountQuestion(value) {
    const text=String(value||"").toLocaleLowerCase("ru").replace(/ё/g,"е");
    return /(?:^|\s)сколько(?:\s|$)/u.test(text)
      && /(?:^|\s)(?:видишь|видно|перед тобой|перед собой|в поле зрения|в кадре|в моем обзоре|в моем поле зрения)(?:[\s?!.,;:]|$)/u.test(text);
  }


  function isStopCommand(value) {
    const text = String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ")
      .trim()
      .replace(/\s+/g, " ");
    return new Set([
      "стоп",
      "стой",
      "подожди",
      "погоди",
      "стоп робот",
      "стоп роботик",
      "остановись",
      "останови",
      "останови робота",
      "останови добычу",
      "останови копание",
      "отмени добычу",
      "перестань копать",
      "хватит копать",
      "прекрати добычу",
      "прекрати",
      "прекрати действия",
      "отмена",
      "отмени",
      "хватит"
    ]).has(text);
  }

  function buildUnverifiedCandidate(result) {
    return root.factRealizer?.buildUnverifiedCandidate?.(result?.entry) || "";
  }

  function handlePendingUnverifiedReply(question) {
    if (!pendingUnverifiedAnswer) return false;
    const normalized = String(question || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
    const yes = /^(?:да|давай|конечно|ага|угу|расскажи|расскажи мне|да расскажи|да можешь|хочу|можно)$/.test(normalized);
    const no = /^(?:нет|не|не надо|не нужно|не хочу|не рассказывай|отмена|нет не надо|нет не нужно|не нужно рассказывать)$/.test(normalized);
    if (!yes && !no) {
      pendingUnverifiedAnswer = null;
      return false;
    }
    const pending = pendingUnverifiedAnswer;
    pendingUnverifiedAnswer = null;
    if (yes) {
      // The uncertainty was already disclosed in the consent prompt.
      // After explicit approval, provide the requested content without repeating it.
      const answer = pending.answer;
      updateDiagnostic({
        stage: "answered",
        knowledgeDecision: "unverified-user-approved",
        knowledgeEvidenceReason: "user-consented-to-unverified-disclosure",
        pendingUnverifiedEntryId: pending.entryId,
        answer
      });
      respond(answer, { topic: pending.topic });
      return true;
    }
    const answer = "Хорошо, не буду выдавать неподтверждённые сведения. Если захочешь, мы сможем отдельно проверить их по исходному коду.";
    updateDiagnostic({
      stage: "answered",
      knowledgeDecision: "unverified-declined",
      knowledgeEvidenceReason: "user-declined-unverified-disclosure",
      pendingUnverifiedEntryId: pending.entryId,
      answer
    });
    respond(answer);
    return true;
  }

  function classifyVerificationReply(value) {
    const text = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
    if (!text || text.length > 3000 || /[?？]$/.test(text)) return null;
    if (/^(?:да|верно|точно|именно|подтверждаю|это так|все верно)(?:$|[, .!])/u.test(text)) return "supports";
    if (/^(?:нет|неверно|не так|неправда|не подтверждаю|это не так|ошибка)(?:$|[, .!])/u.test(text)) return "refutes";
    if (/\b(?:по моему опыту|на практике|я видел|я наблюдал|я проверял|я пробовал|кажется|вроде|не уверен|не знаю)\b/u.test(text)) return "unclear";
    return null;
  }

  async function handlePendingVerificationReply(value) {
    if (!pendingVerificationPrompt) return false;
    const text = String(value || "").trim();
    const normalized = text.toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
    const prompt = pendingVerificationPrompt;
    if (/^(?:пропустить|не хочу отвечать|позже|отмена)$/u.test(normalized)) {
      pendingVerificationPrompt = null;
      try {
        await root.knowledgeService.skipVerificationPrompt(prompt.id);
      } catch (error) {
        console.warn("[Knowcraft assistant] Could not skip verification prompt:", error);
      }
      respond("Хорошо, не буду настаивать.");
      return true;
    }
    const stance = classifyVerificationReply(text);
    if (!stance) {
      // Do not misattribute a new question, command, or unrelated message to the pending check.
      pendingVerificationPrompt = null;
      return false;
    }
    pendingVerificationPrompt = null;
    try {
      const result = await root.knowledgeService.submitVerificationResponse(prompt.id, text, stance);
      updateDiagnostic({
        humanVerification: {
          promptId: prompt.id,
          evidenceId: result.evidence_id,
          stance,
          evidenceStatus: result.status,
          conclusionPromoted: false
        }
      });
      respond("Спасибо. Я сохранила это как отдельное свидетельство. Сам по себе ответ не делает вывод достоверным — я сопоставлю его с другими источниками.");
    } catch (error) {
      console.warn("[Knowcraft assistant] Could not store human verification evidence:", error);
      respond("Не удалось сохранить свидетельство проверки. Сам вывод остался без изменений.");
    }
    return true;
  }

  async function offerNextVerificationPrompt(answerResult) {
    if (responseCollector || pendingVerificationPrompt) return;
    verifiedAnswerTurnCount += 1;
    // Keep corroboration conversational: at most one prompt per four substantive answers.
    if (verifiedAnswerTurnCount - lastVerificationPromptTurn < 4) return;
    const answer = answerResult?.knowledgeAnswer || {};
    const relevantFactIds = [...new Set([
      ...(Array.isArray(answer.factProvenance) ? answer.factProvenance : []),
      ...(Array.isArray(answer.answerPlan?.factProvenance) ? answer.answerPlan.factProvenance : []),
      ...(Array.isArray(answer.graphSelectedFacts) ? answer.graphSelectedFacts : [])
    ].filter(value => typeof value === "string" && value))];
    if (!relevantFactIds.length) return;
    try {
      const prompt = await root.knowledgeService.claimNextVerificationPrompt(relevantFactIds);
      if (!prompt) return;
      lastVerificationPromptTurn = verifiedAnswerTurnCount;
      pendingVerificationPrompt = prompt;
      updateDiagnostic({
        humanVerification: {
          promptId: prompt.id,
          targetFactId: prompt.target_fact_id,
          stage: "question-asked"
        }
      });
      respond("Кстати, хочу сверить один вывод: " + prompt.question
        + " Можешь ответить из своего опыта или сказать «пропустить».");
    } catch (error) {
      console.warn("[Knowcraft assistant] Verification dialogue is unavailable:", error);
    }
  }

  async function handleSingleQuestion(event) {
    const question = String(event.detail?.text || "").trim();
    if (!question) return;
    await root.conversationMemory?.ready;
    if (!event.detail?.compoundPart) {
      root.conversationMemory?.addTurn("user", question);
      recordDiagnosticTurn("user", question);
    }
    diagnosticStartedAt = monotonicNow();
    for (const key of Object.keys(diagnosticTimings)) delete diagnosticTimings[key];
    latestDiagnostic = {
      receivedAt: new Date().toISOString(),
      question,
      stage: "received",
      correctedText: null,
      corrections: [],
      intent: null,
      searchQuestion: null,
      answer: null,
      handlerInstanceId,
      handlerInvocation: ++handlerInvocation,
      requestId: null,
      earlyGreetingChecked: false,
      earlyGreetingMatched: false
    };
    const currentRequest = Number.isInteger(event.detail?.requestId)
      ? event.detail.requestId
      : ++requestId;
    updateDiagnostic({ requestId: currentRequest });

    // Text correction is the first processing stage for every incoming message.
    // Exact commands below are still checked against the untouched original text.
    const correctionStartedAt = monotonicNow();
    const correction = typeof root.correctAssistantText === "function"
      ? await root.correctAssistantText(question)
      : { text: question, corrections: [] };
    recordStageTiming("textCorrection", correctionStartedAt);
    if (currentRequest !== requestId) return;
    const understoodQuestion = correction.text || question;

    // Exact emergency stop has priority over dialogue routing after correction.
    if (isStopCommand(question)) {
      const gameAgent = window.KnowcraftGameAgent;
      if (typeof gameAgent?.cancel !== "function") {
        respond("Команда остановки пока недоступна: игровой контроллер ещё не готов.");
        return;
      }
      try {
        await commandExecutor.cancel(gameAgent);
        if (currentRequest !== requestId) return;
        respond("Остановила все текущие действия робота и дождалась выключения добычи.");
      } catch (error) {
        console.error("[Knowcraft assistant] Could not stop game agent:", error);
        respond("Не удалось остановить действия робота. Попробуй ещё раз.");
      }
      return;
    }

    // A pending human-verification question accepts only an explicit answer;
    // unrelated questions and commands continue through normal intent routing.
    if (await handlePendingVerificationReply(question)) return;

    // Consent applies only to the immediately preceding unverified result.
    if (handlePendingUnverifiedReply(question)) return;

    const contextStartedAt = monotonicNow();
    const memoryContext = root.conversationMemory?.resolveFollowUp(understoodQuestion) || null;
    const unresolvedReferences = memoryContext?.unresolvedReferences || [];
    if (unresolvedReferences.length) {
      const candidates = unresolvedReferences[0].candidates || [];
      const prompt = candidates.length
        ? "К какому объекту ты обращаешься: " + candidates.join(" или ") + "?"
        : "Уточни, пожалуйста, к какому объекту относится местоимение.";
      updateDiagnostic({
        stage: "awaiting-clarification", unresolvedReferences,
        responseDecision: "clarification-required",
        responseDecisionReason: "ambiguous-dialogue-reference"
      });
      respond(prompt, { act: "question" });
      return;
    }
    const resolvedReference = memoryContext?.resolvedReference || null;
    const referenceRewrite = resolvedReference
      ? String(understoodQuestion).trim() + " Объект вопроса: " + resolvedReference.entity + "."
      : null;
    const topicEchoQuestion = resolveTopicEcho(understoodQuestion);
    const contextualQuestionForRouting = referenceRewrite
      || resolveEllipticalQuestion(understoodQuestion) || topicEchoQuestion;
    recordStageTiming("contextResolution", contextStartedAt);
    const routedQuestion = contextualQuestionForRouting || understoodQuestion;
    updateDiagnostic({
      stage: "corrected",
      correctedText: understoodQuestion,
      contextualRewrite: contextualQuestionForRouting || null,
      corrections: correction.corrections || []
    });

    respond("Сейчас определю, о чём ты спрашиваешь…");
    try {
      const contextualInformationFollowUp = Boolean(contextualQuestionForRouting && !/помощь/i.test(contextualQuestionForRouting));
      const normalizedRoutingText = String(understoodQuestion || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
      const directMechanicsQuestion = /механик\p{L}*/u.test(normalizedRoutingText)
        && /^(?:а\s+)?(?:какие|какая|какой|что|расскажи|объясни|есть ли)(?:\s|$)/u.test(normalizedRoutingText);
      const directMechanicsRewrite = directMechanicsQuestion
        ? "Какие игровые механики уже реализованы в Knowcraft?"
        : null;
      const classificationStartedAt = monotonicNow();
      // Classify the corrected user message before applying any conversational
      // context rewrite. A topic echo or elliptical follow-up must never replace
      // an independently recognized speech act (greeting, thanks, small talk,
      // identity question, etc.) with a forced knowledge/gameplay query.
      const originalClassification = await root.classifyIntent(question, { correction });
      const hasIndependentIntent = originalClassification
        && originalClassification.intent !== "unknown"
        && originalClassification.intent !== "gameplay"
        && originalClassification.intent !== "continuation";
      const contextualRewriteApplied = !hasIndependentIntent
        && Boolean(topicEchoQuestion || contextualInformationFollowUp || directMechanicsQuestion);
      const classification = hasIndependentIntent
        ? originalClassification
        : contextualRewriteApplied
          ? {
              intent: "gameplay",
              mode: "information",
              score: 1,
              margin: 1,
              method: topicEchoQuestion ? "conversation-topic-echo"
                : directMechanicsQuestion ? "direct-game-mechanics-question"
                : "conversation-context-follow-up",
              correctedText: directMechanicsRewrite || contextualQuestionForRouting
            }
          : await root.classifyIntent(question, {
              correction,
              contextText: contextualQuestionForRouting || undefined
            });
      updateDiagnostic({
        contextualRewrite: contextualRewriteApplied ? contextualQuestionForRouting : null,
        contextualRewriteRejected: hasIndependentIntent ? contextualQuestionForRouting : null
      });
      recordStageTiming("intentClassification", classificationStartedAt);
      if (currentRequest !== requestId) return;

      // Ordinary conversational acts must not enter the knowledge retrieval pipeline.
      const directConversationalIntent = ["greeting", "thanks", "small_talk", "current_activity"].includes(classification.intent);
      updateDiagnostic({ earlyGreetingChecked: true, earlyGreetingMatched: directConversationalIntent && classification.intent === "greeting" });
      if (directConversationalIntent) {
        const conversational = root.conversationalResponseGenerator?.generate(
          understoodQuestion, null, classification.intent, root.conversationMemory?.getContext?.(understoodQuestion) || {}
        );
        if (conversational) {
          updateDiagnostic({
            stage: "answered",
            responseDecision: "conversational",
            responseDecisionReason: "direct-conversational-intent",
            answerGenerationMethod: conversational.generationMethod,
            answerQuestionType: conversational.questionType,
            knowledgeDecision: "not-used-for-conversational-response",
            knowledgeConfidence: null
          });
          respond(conversational.text);
          return;
        }
      }

      const personalEventRecall = root.conversationMemory?.recallPersonalEvent?.(understoodQuestion);
      if (personalEventRecall) {
        updateDiagnostic({
          stage: "answered",
          responseDecision: "personal-dialogue-memory",
          responseDecisionReason: "matched-user-reported-personal-event",
          personalEvent: {
            kind: personalEventRecall.event.kind,
            occurredOn: personalEventRecall.event.occurredOn,
            sourceTurn: personalEventRecall.event.sourceTurn,
            verification: personalEventRecall.event.verification
          }
        });
        respond(personalEventRecall.text);
        return;
      }

      const dialogueContext = root.conversationMemory?.getContext?.(understoodQuestion) || {};
      let extractedMeaning = { entities: [], concepts: [], unresolved: [] };
      try {
        const [ontology, relationSemantics] = await Promise.all([
          typeof root.loadGameOntology === "function" ? root.loadGameOntology() : null,
          typeof root.loadRelationSemantics === "function" ? root.loadRelationSemantics() : null
        ]);
        const ontologyRegistry = root.knowledgeSchema?.buildRegistry({ entries: [] }, ontology);
        extractedMeaning = root.knowledgeSchema?.extractMeaning(ontologyRegistry, understoodQuestion)
          || extractedMeaning;
        extractedMeaning.relations = root.knowledgeSchema?.extractRelationCandidates(
          extractedMeaning, understoodQuestion, relationSemantics
        ) || [];
        extractedMeaning.speechAct = root.knowledgeSchema?.classifySpeechAct(
          understoodQuestion, classification.intent
        ) || "unknown";
        extractedMeaning.claims = root.knowledgeSchema?.extractClaimCandidates(
          extractedMeaning.relations, understoodQuestion, classification.intent
        ) || [];
      } catch (error) {
        console.warn("[Knowcraft assistant] Could not extract ontology mentions:", error);
      }
      if (!root.semanticMessage?.create) {
        throw new Error("SemanticMessage module is not loaded.");
      }
      const semanticTurnId = globalThis.crypto?.randomUUID?.()
        || ("turn-" + Date.now() + "-" + currentRequest);
      const semanticMessage = root.semanticMessage.create({
        source: {
          originalText: question,
          correctedText: understoodQuestion,
          corrections: correction.corrections || [],
          provenance: {
            origin: "conversation",
            speaker: "user",
            turnId: semanticTurnId,
            recordedAt: new Date().toISOString()
          }
        },
        meaning: {
          entities: extractedMeaning.entities,
          concepts: extractedMeaning.concepts,
          relations: extractedMeaning.relations || [],
          claims: extractedMeaning.claims || [],
          unresolved: extractedMeaning.unresolved
        },
        interpretation: {
          intent: classification.intent || "unknown",
          speechAct: extractedMeaning.speechAct || "unknown",
          mode: classification.mode || "unknown",
          // E5 similarity is a ranking score, not a calibrated probability.
          confidence: null,
          score: Number.isFinite(classification.score)
            ? Math.max(0, Math.min(1, classification.score)) : null,
          margin: Number.isFinite(classification.margin)
            ? Math.max(0, Math.min(1, classification.margin)) : null,
          method: classification.method || null,
          alternatives: [
            classification.bestIntent && classification.bestIntent !== classification.intent
              ? { intent: classification.bestIntent, score: classification.score ?? null }
              : null,
            classification.secondIntent
              ? { intent: classification.secondIntent, score: classification.secondScore ?? null }
              : null
          ].filter(Boolean)
        },
        context: {
          topic: dialogueContext.topic || null,
          relatedTurns: (dialogueContext.recent || []).map(turn => ({
            role: turn.role, text: turn.text, timestamp: turn.timestamp
          })),
          unresolvedReferences
        },
        references: resolvedReference ? [resolvedReference] : []
      }) || null;
      if (semanticMessage && root.dialogueKnowledge?.submitSemanticClaims) {
        root.dialogueKnowledge.submitSemanticClaims(semanticMessage).then(result => {
          updateDiagnostic({ semanticClaimSubmission: result });
        }).catch(error => {
          console.warn("[Knowcraft assistant] Semantic claim queue submission failed:", error);
          updateDiagnostic({ semanticClaimSubmission: { error: String(error.message || error) } });
        });
      }
      updateDiagnostic({
        semanticMessage: semanticMessage ? {
          schema: semanticMessage.schema,
          schemaVersion: semanticMessage.schemaVersion,
          intent: semanticMessage.interpretation.intent,
          mode: semanticMessage.interpretation.mode,
          entityCount: semanticMessage.meaning.entities.length,
          conceptCount: semanticMessage.meaning.concepts.length,
          unresolvedMeaningCount: semanticMessage.meaning.unresolved.length,
          relationCandidateCount: semanticMessage.meaning.relations.length,
          claimCandidateCount: semanticMessage.meaning.claims.length,
          speechAct: semanticMessage.interpretation.speechAct,
          contextTurnCount: semanticMessage.context.relatedTurns.length
        } : null
      });
      updateDiagnostic({
        stage: "classified",
        intent: classification.intent || null,
        classificationMethod: classification.method || null,
        classifierCorrectedText: classification.correctedText || null,
        classificationScore: classification.score ?? null,
        classificationMargin: classification.margin ?? null,
        classificationThreshold: classification.threshold ?? null,
        classificationRejectionReason: classification.rejectionReason || null,
        classifierBestIntent: classification.bestIntent || null,
        classifierBestExamples: classification.bestExamples || [],
        classifierSecondIntent: classification.secondIntent || null,
        classifierSecondScore: classification.secondScore ?? null,
        command: classification.command ? {
          type: classification.command.type || classification.command.action || null,
          target: classification.command.target || null
        } : null
      });

      if (classification.intent === "memory_recall") {
        const summary = root.conversationMemory?.getSummary?.();
        const normalizeRecallText = value => String(value || "").toLocaleLowerCase("ru")
          .replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
        const currentMessage = normalizeRecallText(question);
        const dialogue = (summary?.recentDialogue || []).slice();
        if (dialogue.length && dialogue[dialogue.length - 1].role === "user"
          && normalizeRecallText(dialogue[dialogue.length - 1].text) === currentMessage) dialogue.pop();
        const previousTurns = dialogue.slice(-12);
        if (previousTurns.length) {
          respond("В последних разговорах мы обсуждали:\n" + previousTurns.map(turn =>
            (turn.role === "user" ? "Ты: " : "Я: ") + turn.text
          ).join("\n"));
        } else if (summary?.persistenceAvailable === false) {
          respond("Не удалось восстановить историю разговоров с сервера. Я не хочу делать вид, что помню то, к чему сейчас нет доступа.");
        } else {
          respond("В сохранённой истории этой сессии пока нет предыдущих содержательных реплик.");
        }
        updateDiagnostic({ stage: "answered", memoryRecall: {
          scope: "persistent-browser-session", messagesFound: previousTurns.length,
          persistenceAvailable: summary?.persistenceAvailable ?? null
        } });
        return;
      }

      if (classification.intent === "command") {
        await commandExecutor.execute(
          classification.command,
          window.KnowcraftGameAgent,
          currentRequest,
          {
            compoundPart: Boolean(event.detail?.compoundPart),
            isCurrentRequest: value => value === requestId
          }
        );
        return;
      }

      const contextualFollowUp = Boolean(contextualRewriteApplied) || (isContextualFollowUp(classification.correctedText || routedQuestion) && !!root.conversationMemory?.getKnowledgeContext?.()) || !!memoryContext;
      let semanticQuestion = classification.correctedText
        || (hasIndependentIntent ? understoodQuestion : routedQuestion)
        || question;
      if (classification.intent === "assistant_role") {
        // Preserve the user's actual question; append the entity name only to
        // bind retrieval to the assistant's verified fact record.
        semanticQuestion = String(question || routedQuestion || classification.correctedText || "").trim() + " Комплекс";
      } else if (classification.intent === "identity") {
        semanticQuestion = "Кто такая Комплекс?";
      } else if (classification.intent === "player_identity") {
        semanticQuestion = "Кто я в Knowcraft?";
      } else if (resolvedReference) {
        semanticQuestion = String(understoodQuestion).trim() + " " + resolvedReference.entity;
      } else if (classification.intent === "continuation" || classification.intent === "feedback") {
        const topic = memoryContext?.topic || root.conversationMemory?.getKnowledgeContext?.()?.subject;
        semanticQuestion = topic ? "Расскажи подробнее о " + topic + " в Knowcraft." : "О чём можно поговорить в Knowcraft?";
      } else if (classification.intent === "project_about") {
        semanticQuestion = "Что такое Knowcraft?";
      }

      respond("Сейчас попробую разобраться…");
      const knowledgeLoadStartedAt = monotonicNow();
      const baseKnowledge = await root.knowledgeService.loadKnowledge();
      recordStageTiming("knowledgeBaseLoad", knowledgeLoadStartedAt);
      if (currentRequest !== requestId) return;
      let knowledge = baseKnowledge;
      try {
        const skillsLoadStartedAt = monotonicNow();
        const skills = await root.knowledgeService.loadPlayerSkills();
        recordStageTiming("playerSkillsLoad", skillsLoadStartedAt);
        if (currentRequest !== requestId) return;
        knowledge = root.knowledgeService.addSkillKnowledge(baseKnowledge, skills);
      } catch (error) {
        console.warn("[Knowcraft assistant] Could not load dynamic skill knowledge:", error);
      }
      const originalSearchQuestion = semanticQuestion;
      const contextualQuestion = contextualizeQuestion(originalSearchQuestion, knowledge);
      const memoryDetails = memoryContext
        ? [memoryContext.topic ? "Текущая тема: " + memoryContext.topic : "",
            memoryContext.facts.slice(-5).map(item => item.text).join(" "),
            memoryContext.recent.slice(-4).map(turn => turn.role + ": " + turn.text).join(" ")]
            .filter(Boolean).join(" ")
        : "";
      const searchQuestion = contextualFollowUp
        ? [contextualQuestion, memoryDetails].filter(Boolean).join(" Контекст диалога: ")
        : originalSearchQuestion;
      updateDiagnostic({
        stage: "searching",
        contextualQuestion,
        memoryContextUsed: Boolean(memoryContext || root.conversationMemory?.getKnowledgeContext?.()),
        searchQuestion
      });
      const knowledgeSearchStartedAt = monotonicNow();
      const liveWorldRequested = isLiveViewCountQuestion(understoodQuestion);
      const liveWorldSnapshot = liveWorldRequested
        ? window.KnowcraftGameAgent?.getVisibleResources?.() || null
        : null;
      const result = await root.knowledgeService.findAnswer(searchQuestion, knowledge, {
        liveWorldRequested,
        liveWorldSnapshot,
        intent: classification.intent,
        questionText: originalSearchQuestion,
        dialogueContext: memoryDetails,
        semanticMessage,
        onQuestionIntent: selection => updateDiagnostic({ questionIntentSelection: selection })
      });
      recordStageTiming("knowledgeSearchTotal", knowledgeSearchStartedAt);
      if (currentRequest !== requestId) return;
      updateDiagnostic({
        stage: result ? "search-complete" : "no-match",
        searchMethod: result?.method || (typeof root.searchKnowledgeSemantically === "function" ? "keyword-fallback-or-no-semantic-match" : "keyword"),
        resultScore: result?.score ?? null,
        semanticScore: result?.semanticScore ?? null,
        semanticMargin: result?.semanticMargin ?? null,
        keywordScore: result?.keywordScore ?? null,
        keywordAgreement: result?.keywordAgreement ?? null,
        conceptAgreement: result?.conceptAgreement ?? null,
        matchedConcepts: result?.matchedConcepts || [],
        matchedEntryId: result?.entry?.id || null,
        matchedTopic: result?.entry?.topic || null,
        semanticTimingsMs: result?.timingsMs || null,
        knowledgeConfidence: result?.knowledgeEvidence?.confidence ?? 0,
        knowledgeDecision: result?.knowledgeEvidence?.decision || "unknown",
        knowledgeEvidenceReason: result?.knowledgeEvidence?.reason || "no-evidence",
        knownParts: result?.knowledgeAnswer?.knownParts ?? 0,
        unknownParts: result?.knowledgeAnswer?.unknownParts ?? 0,
        partialKnowledgeAnswer: Boolean(result?.knowledgeAnswer?.partial),
        answerGenerationMethod: result?.knowledgeAnswer?.generationMethod || result?.method || null,
        answerQuestionType: result?.knowledgeAnswer?.questionType || null,
        factProvenance: result?.knowledgeAnswer?.factProvenance || [],
        sourceFactKeys: result?.knowledgeAnswer?.answerPlan?.assertions?.map(item => item.factKey) || [],
        answerValidation: result?.knowledgeAnswer?.validation || null,
        logicalFormulaId: result?.knowledgeAnswer?.answerPlan?.formulaId || null,
        logicalFormulaKey: result?.knowledgeAnswer?.answerPlan?.logicalKey || null,
        logicalTruth: result?.knowledgeAnswer?.answerPlan?.formulaTruth || null,
        logicalProofTree: result?.knowledgeAnswer?.answerPlan?.proofTree || null
      });

      const conversationalResponse = (!result?.entry && !result?.knowledgeAnswer
        && result?.knowledgeEvidence?.decision !== "answer")
        ? root.conversationalResponseGenerator?.generate(
          question, knowledge, classification.intent, dialogueContext
        )
        : null;
      if (conversationalResponse) {
        updateDiagnostic({
          stage: "answered",
          responseDecision: "conversational",
          responseDecisionReason: "dialogue-response-generated-outside-knowledge-pipeline",
          responseEpistemicStatus: "not-applicable",
          answerGenerationMethod: conversationalResponse.generationMethod,
          answerQuestionType: conversationalResponse.questionType,
          factProvenance: conversationalResponse.factProvenance || [],
          knowledgeDecision: "not-used-for-conversational-response",
          knowledgeConfidence: null
        });
        pendingUnverifiedAnswer = null;
        respond(conversationalResponse.text);
        return;
      }

      const responsePlan = root.responsePlanner?.plan(result, {
        unverifiedCandidate: buildUnverifiedCandidate(result)
      }) || { decision: "knowledge_gap", reason: "response-planner-unavailable" };
      updateDiagnostic({
        responseDecision: responsePlan.decision,
        responseDecisionReason: responsePlan.reason,
        responseEpistemicStatus: responsePlan.epistemicStatus
      });

      if (responsePlan.decision !== "answer") {
        if (responsePlan.decision === "request_unverified_consent") {
          const candidate = responsePlan.answerText;
          const topic = responsePlan.topic || "Knowcraft";
          const subject = topic === "gameplay" ? "игровых механик Knowcraft" : "темы «" + topic + "»";
          pendingUnverifiedAnswer = {
            entryId: result?.entry?.id || null,
            topic: responsePlan.topic || topic,
            answer: candidate
          };
          const prompt = "Я нашла сведения по теме " + subject
            + ", но они пока не подтверждены независимой проверкой. "
            + "Хочешь, я всё равно расскажу, что мне удалось найти, с явной пометкой о неопределённости?";
          updateDiagnostic({
            stage: "awaiting-confirmation",
            knowledgeDecision: "awaiting-user-confirmation",
            knowledgeEvidenceReason: "unverified-entry-needs-consent",
            pendingUnverifiedEntryId: result?.entry?.id || null,
            answer: prompt
          });
          respond(prompt, { act: "question", topic });
          return;
        }
        pendingUnverifiedAnswer = null;
        respond(root.factRealizer?.buildKnowledgeGapAnswer(question) || "В подтверждённой базе не найдено фактов для ответа на этот запрос.");
        return;
      }
      const verifiedAnswerText = responsePlan.answerText;
      if (!verifiedAnswerText) {
        updateDiagnostic({
          knowledgeDecision: "unknown",
          knowledgeEvidenceReason: "empty-verified-answer"
        });
        respond(root.factRealizer?.buildKnowledgeGapAnswer(question) || "Для этого запроса не удалось сформировать ответ из подтверждённых фактов.");
        return;
      }
      rememberAnswer(result, knowledge.entries.filter(entry => String(entry.id || "").startsWith("skill-")).map(entry => ({
        name: entry.answer?.split(".")[0] || entry.id.replace(/^skill-/, "")
      })));
      respond(verifiedAnswerText);
      await offerNextVerificationPrompt(result);
    } catch (error) {
      console.error("[Knowcraft assistant]", error);
      updateDiagnostic({
        stage: "error",
        error: String(error?.message || error).slice(0, 500)
      });
      if (currentRequest === requestId) {
        respond(root.factRealizer?.buildKnowledgeGapAnswer(question) || "Обработка запроса не завершилась, поэтому ответ не сформирован.");
      }
    }
  }

  function respondOutsideCollector(text, options = {}) {
    const collector = responseCollector;
    responseCollector = null;
    try {
      respond(text, options);
    } finally {
      responseCollector = collector;
    }
  }

  function respondForTask(taskRequestId, text) {
    if (taskRequestId != null && taskRequestId === requestId
      && responseCollector?.requestId === taskRequestId) {
      respond(text);
    } else {
      respondOutsideCollector(text);
    }
  }

  root.commandExecutor = root.commandExecutor || window.KnowcraftAssistant.commandExecutor;
  const commandExecutor = root.commandExecutor.create({
    respond,
    respondForTask,
    onInterrupted() {
      requestId += 1;
      respondOutsideCollector("Отменила своё действие — ты перехватил управление роботом.");
    }
  });

  async function handleQuestion(event) {
    const question = String(event.detail?.text || "").trim();
    if (!question) return;
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: true } }));
    const parts = root.splitCompoundQuestions?.(question) || [question];
    if (parts.length < 2) return handleSingleQuestion(event);

    const currentRequest = ++requestId;
    await root.conversationMemory?.ready;
    root.conversationMemory?.addTurn("user", question);
    recordDiagnosticTurn("user", question);
    latestDiagnostic = {
      receivedAt: new Date().toISOString(),
      question,
      stage: "compound-question",
      compoundParts: parts
    };
    const answers = [];

    for (let index = 0; index < parts.length; index += 1) {
      if (currentRequest !== requestId) return;
      const collector = { requestId: currentRequest, answers: [] };
      responseCollector = collector;
      try {
        await handleSingleQuestion({
          detail: { text: parts[index], compoundPart: true, requestId: currentRequest }
        });
      } finally {
        if (responseCollector === collector) responseCollector = null;
      }
      const answer = collector.answers.filter(Boolean).join(" ");
      answers.push(answer || "Не удалось получить ответ на этот вопрос.");
    }

    if (currentRequest !== requestId) return;
    const combined = answers.map((answer, index) => (index + 1) + ". " + answer).join("\n\n");
    respond(combined);
  }

  window.addEventListener("knowcraft:assistant-query", event => {
    handleQuestion(event).catch(error => {
      console.error("[Knowcraft assistant] Unhandled dialogue error:", error);
      respond(root.factRealizer?.buildKnowledgeGapAnswer(event.detail?.text || "") || "Обработка запроса не завершилась, поэтому ответ не сформирован.");
    });
  });
  root.ready = true;

  // Warm the semantic index during browser idle time, before the first question.
  // Static skill definitions are enough for search text; live progress is rebound
  // to the current entries when a real query arrives.
  function scheduleKnowledgeSearchWarmup() {
    const warmup = async () => {
      try {
        const baseKnowledge = await root.knowledgeService.loadKnowledge();
        const skillDefinitions = (await root.knowledgeService.loadSkillDefinitions())
          .filter(definition => definition.status === "active");
        const searchableKnowledge = root.knowledgeService.addSkillKnowledge(baseKnowledge, skillDefinitions);
        await root.prepareKnowledgeSearch(searchableKnowledge);
        // Keep the embedding worker/model warm even when passage vectors were
        // restored from IndexedDB and no index rebuild was needed.
        await root.embedAssistantTexts(["Инициализация семантического поиска Knowcraft"], "query: ");
        console.info("[Knowcraft assistant] Semantic search index and embedding worker are ready.");
      } catch (error) {
        console.warn("[Knowcraft assistant] Semantic search warm-up skipped:", error);
      }
    };
    const schedule = () => {
      if (document.visibilityState === "hidden") {
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") schedule();
        }, { once: true });
        return;
      }
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(warmup, { timeout: 1500 });
      } else {
        window.setTimeout(warmup, 1500);
      }
    };
    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });
  }
  scheduleKnowledgeSearchWarmup();
})();
