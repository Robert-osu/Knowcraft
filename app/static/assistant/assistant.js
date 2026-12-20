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
    if (/^(?:а )?(?:что это|что значит|что означает|как это|как это работает|почему|зачем|а почему|а зачем|а как|и как|подробнее|расскажи подробнее|что дальше|а дальше)$/.test(normalized)) {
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
    let output = options.vary && typeof root.varyResponse === "function"
      ? root.varyResponse(text, options.key || "assistant")
      : text;
    output = root.responseStyle?.apply(output) ?? output;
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
      && /\b(?:видишь|видно|перед тобой|перед собой|в поле зрения|в кадре|в моем обзоре|в моем поле зрения)\b/u.test(text);
  }

  async function answerLiveViewCount(question) {
    const gameAgent=window.KnowcraftGameAgent;
    if(typeof gameAgent?.getVisibleResources!=="function") {
      return "Я пока не могу проверить содержимое текущего обзора: игровой интерфейс не предоставил мне эти данные.";
    }
    const snapshot=gameAgent.getVisibleResources();
    if(!snapshot?.ready) {
      return "Я пока не могу определить, что находится в текущем окне мира: игровая область ещё не готова.";
    }
    const text=String(question||"").toLocaleLowerCase("ru").replace(/ё/g,"е");
    const wantsRock=/\b(?:скал|камн)\w*/u.test(text);
    const wantsCrystal=/\bкристалл\w*/u.test(text);
    const includeBoth=!wantsRock&&!wantsCrystal;
    const counts=snapshot.counts||{};
    const parts=[];
    const morphology=root.morphologyEngine;
    if(typeof morphology?.realizeCountedNoun!=="function") {
      return "Я получила данные обзора, но пока не могу надёжно сформулировать количество.";
    }
    if(wantsRock||includeBoth) {
      const phrase=await morphology.realizeCountedNoun("скала",Number(counts.rocks)||0);
      if(!phrase)return "Я вижу данные о скалах, но не могу надёжно согласовать числительное.";
      parts.push(phrase);
    }
    if(wantsCrystal||includeBoth) {
      const phrase=await morphology.realizeCountedNoun("кристалл",Number(counts.crystals)||0);
      if(!phrase)return "Я вижу данные о кристаллах, но не могу надёжно согласовать числительное.";
      parts.push(phrase);
    }
    const extent="в пределах текущего окна мира";
    return "Сейчас " + extent + ": " + parts.join(" и ") + ".";
  }

  function isStopCommand(value) {
    const text = String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ")
      .trim()
      .replace(/\s+/g, " ");
    return new Set([
      "стоп",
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
    const entry = result?.entry;
    if (!entry) return "";
    const parts = Array.isArray(entry.knowledgeParts) ? entry.knowledgeParts : [];
    if (parts.length) {
      const recorded = parts.filter(part => part?.status === "known" && String(part.text || "").trim());
      const unknown = parts.filter(part => part?.status === "unknown" && String(part.text || "").trim());
      const sections = [];
      if (recorded.length) {
        sections.push("В найденной записи указано (это пока не подтверждено):\n"
          + recorded.map(part => "• " + part.text.trim()).join("\n"));
      }
      if (unknown.length) {
        sections.push("Что в записи пока не установлено:\n"
          + unknown.map(part => "• " + part.text.trim()).join("\n"));
      }
      if (sections.length) return sections.join("\n\n");
    }
    return String(entry.plannedAnswer || result.knowledgeAnswer?.text || entry.answer || "").trim();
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
      const answer = "Предупреждение: эта информация взята из записи, которая пока не подтверждена проверкой исходного кода проекта. Не воспринимай её как установленный факт.\n\n"
        + pending.answer;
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

  async function handleSingleQuestion(event) {
    const question = String(event.detail?.text || "").trim();
    if (!question) return;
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

    // Greetings are checked immediately after correction, before context restoration.
    const greetingText = understoodQuestion.toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z]+/gi, " ").trim().replace(/\\s+/g, " ");
    const greetingMatched = /^(?:привет|приветик|здравствуй|здравствуйте|хай|хей|доброе утро|добрый день|добрый вечер)$/.test(greetingText);
    updateDiagnostic({
      earlyGreetingChecked: true,
      earlyGreetingMatched: greetingMatched,
      earlyGreetingNormalized: greetingText
    });
    if (greetingMatched) {
      pendingUnverifiedAnswer = null;
      const answer = "Привет! Я на связи. Можешь спросить меня о Knowcraft или просто поболтать.";
      updateDiagnostic({
        stage: "answered",
        correctedText: understoodQuestion,
        corrections: correction.corrections || [],
        intent: "greeting",
        classificationMethod: "direct-greeting",
        classificationScore: 1,
        classificationMargin: 1,
        answer
      });
      respond(answer);
      return;
    }

    // Consent applies only to the immediately preceding unverified result.
    if (handlePendingUnverifiedReply(question)) return;

    const contextStartedAt = monotonicNow();
    const topicEchoQuestion = resolveTopicEcho(understoodQuestion);
    const contextualQuestionForRouting = resolveEllipticalQuestion(understoodQuestion) || topicEchoQuestion;
    recordStageTiming("contextResolution", contextStartedAt);
    const routedQuestion = contextualQuestionForRouting || understoodQuestion;
    updateDiagnostic({
      stage: "corrected",
      correctedText: understoodQuestion,
      contextualRewrite: contextualQuestionForRouting || null,
      corrections: correction.corrections || []
    });

    if(isLiveViewCountQuestion(understoodQuestion)) {
      try {
        const answer=await answerLiveViewCount(understoodQuestion);
        if(currentRequest!==requestId)return;
        updateDiagnostic({
          stage:"answered",
          intent:"live_world_observation",
          classificationMethod:"direct-live-viewport-query",
          liveWorldSnapshot:window.KnowcraftGameAgent?.getVisibleResources?.()||null,
          answer
        });
        respond(answer);
      } catch(error) {
        console.error("[Knowcraft assistant] Live viewport query failed:",error);
        if(currentRequest===requestId)respond("Не удалось получить сведения о текущем обзоре мира. Попробуй спросить ещё раз.");
      }
      return;
    }

    if (root.dialogManager.isConversationSummaryRequest(understoodQuestion)) {
      const summary = root.conversationMemory?.getSummary?.();
      const hasPriorMessages = (summary?.userMessages || []).some(root.dialogManager.isSubstantiveConversationMessage);
      respond(root.dialogManager.buildConversationSummary(), { act: hasPriorMessages ? "answer" : "offer" });
      return;
    }

    if (await root.dialogManager.matchesAssistantCapabilitiesRequest(routedQuestion)) {
      updateDiagnostic({
        stage: "classified",
        intent: "assistant_capabilities",
        classificationMethod: "direct-dialog-rule",
        classificationScore: 1,
        classificationMargin: 1
      });
      respond(root.dialogManager.buildAssistantCapabilitiesAnswer(), { act: "offer" });
      return;
    }

    const conversationalReply = root.conversationMemory?.resolveAssistantReply?.(routedQuestion);
    if (conversationalReply?.type === "offer_reply") {
      respond("Можем поговорить о подтверждённых механиках Knowcraft — например, о перемещении, добыче или сканировании. Или обсудить что-нибудь вне игры — выбирай, что тебе интереснее.");
      return;
    }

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
      const classification = topicEchoQuestion || contextualInformationFollowUp || directMechanicsQuestion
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
        : await root.classifyIntent(question, { correction, contextText: contextualQuestionForRouting || undefined });
      recordStageTiming("intentClassification", classificationStartedAt);
      if (currentRequest !== requestId) return;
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

      if (root.dialogManager.handleSmallTalk(classification.intent, classification.correctedText || question, respond)) return;

      if (classification.intent === "ambiguous_action") {
        respond("Ты спрашиваешь, могу ли я это сделать, или поручаешь выполнить? Если хочешь, чтобы я начала, скажи команду прямо — например: «добудь кристалл».");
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

      const memoryContext = root.conversationMemory?.resolveFollowUp(classification.correctedText || routedQuestion)
        || (conversationalReply?.type === "follow_up" ? root.conversationMemory?.getContext(question) : null);
      const contextualFollowUp = Boolean(contextualQuestionForRouting) || (isContextualFollowUp(classification.correctedText || routedQuestion) && !!root.conversationMemory?.getKnowledgeContext?.()) || !!memoryContext;
      if (classification.intent !== "gameplay" && classification.intent !== "assistant_role" && classification.intent !== "project_about" && classification.intent !== "topic_suggestions" && !contextualFollowUp) {
        respond("Не совсем поняла, что ты имеешь в виду. Можешь уточнить вопрос или связать его с механикой игры?");
        return;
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
      if (classification.intent === "topic_suggestions") {
        const suggestions = root.knowledgeService.buildTopicSuggestions(knowledge, 6);
        updateDiagnostic({
          stage: "answered",
          knowledgeDecision: "verified-topic-index",
          knowledgeEvidenceReason: "topics-derived-from-source-verified-entries",
          topicSuggestions: suggestions.topics.map(item => ({
            topic: item.topic,
            label: item.label,
            question: item.question,
            sourceEntryId: item.sourceEntryId
          })),
          answer: suggestions.text
        });
        respond(suggestions.text);
        return;
      }

      const originalSearchQuestion = classification.correctedText || question;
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
      const result = await root.knowledgeService.findAnswer(searchQuestion, knowledge);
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
        partialKnowledgeAnswer: Boolean(result?.knowledgeAnswer?.partial)
      });

      if (!result || result.knowledgeEvidence?.decision !== "answer") {
        const candidate = buildUnverifiedCandidate(result);
        if (result?.entry && candidate) {
          const topic = result.entry.topic || "Knowcraft";
          const subject = topic === "gameplay" ? "игровых механик Knowcraft" : "темы «" + topic + "»";
          pendingUnverifiedAnswer = {
            entryId: result.entry.id || null,
            topic,
            answer: candidate
          };
          const prompt = "Я нашла сведения по теме " + subject
            + ", но эта запись пока не подтверждена проверкой исходного кода. "
            + "Хочешь, я всё равно расскажу, что в ней указано, с явной пометкой, что информация не проверена?";
          updateDiagnostic({
            stage: "awaiting-confirmation",
            knowledgeDecision: "awaiting-user-confirmation",
            knowledgeEvidenceReason: "unverified-entry-needs-consent",
            pendingUnverifiedEntryId: result.entry.id || null,
            answer: prompt
          });
          respond(prompt, { act: "question", topic });
          return;
        }
        pendingUnverifiedAnswer = null;
        respond("Я пока не нашла достаточно надёжных сведений по этому вопросу. Это не означает, что факт неверен или что такой механики не существует.");
        return;
      }
      const verifiedAnswerText = String(result.knowledgeAnswer?.text || "").trim();
      if (!verifiedAnswerText) {
        updateDiagnostic({
          knowledgeDecision: "unknown",
          knowledgeEvidenceReason: "empty-verified-answer"
        });
        respond("Я пока не знаю этого факта: для него не удалось сформировать подтверждённый ответ.");
        return;
      }
      rememberAnswer(result, knowledge.entries.filter(entry => String(entry.id || "").startsWith("skill-")).map(entry => ({
        name: entry.answer?.split(".")[0] || entry.id.replace(/^skill-/, "")
      })));
      if (result.knowledgeEvidence?.level === "medium") {
        respond("По найденным сведениям, вероятно, речь о теме «" + result.entry.topic + "». " + verifiedAnswerText, { vary: true, key: "knowledge:" + result.entry.id });
        return;
      }
      respond(verifiedAnswerText, { vary: true, key: "knowledge:" + result.entry.id });
    } catch (error) {
      console.error("[Knowcraft assistant]", error);
      updateDiagnostic({
        stage: "error",
        error: String(error?.message || error).slice(0, 500)
      });
      if (currentRequest === requestId) {
        respond("Не удалось обработать сообщение. Попробуй ещё раз немного позже.");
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
      respond("Не удалось обработать сообщение. Попробуй ещё раз немного позже.");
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
