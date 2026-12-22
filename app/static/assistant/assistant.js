(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  // Wait until the Russian grammar API is actually registered before asking
  // the adapter to inspect coverage. assistant.js may be loaded before the
  // game's ordered script bundle, so script onload alone is not sufficient.
  if (!root.gfRglAdapterReady) {
    root.gfRglAdapterReady = (async () => {
      if (!root.russianGrammar) {
        await new Promise(resolve => {
          window.addEventListener("knowcraft:russian-grammar-ready", resolve, { once: true });
        });
      }
      if (!root.russianGrammar) {
        throw new Error("Knowcraft Russian grammar API did not become available.");
      }
      if (!root.gfRglAdapter) {
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = "/static/assistant/engine/gf-rgl-adapter.js?v=155";
          script.onload = resolve;
          script.onerror = () => reject(new Error("GF RGL adapter failed to load."));
          document.head.appendChild(script);
        });
      }
      const adapter = root.gfRglAdapter || null;
      if (!adapter?.loadCoverage) {
        throw new Error("GF RGL adapter API is unavailable.");
      }
      root.gfRglCoverage = await adapter.loadCoverage();
      console.info("[Knowcraft assistant] GF RGL coverage inventory loaded.", root.gfRglCoverage.counts);
      return adapter;
    })();
  }
  const handlerInstanceId = "assistant-" + ((root.__assistantInstanceSequence = (root.__assistantInstanceSequence || 0) + 1));
  let handlerInvocation = 0;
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
  let currentTurnAllowsResponse = true;
  const TRAINING_MODE_KEY = "knowcraft-assistant-training-mode";

  function isTrainingModeEnabled() {
    try { return localStorage.getItem(TRAINING_MODE_KEY) !== "0"; }
    catch (_) { return true; }
  }

  function isDirectQuestion(value) {
    const text = String(value || "").trim().toLocaleLowerCase("ru").replace(/ё/g, "е");
    return /[?？]\s*$/.test(text)
      || /^(?:кто|что|где|куда|откуда|когда|почему|зачем|как|сколько|какой|какая|какое|какие|чей|чья|чье|чьи|ты знаешь|можешь ли|можешь|расскажи|объясни|назови|помоги|подскажи|скажи)\b/u.test(text);
  }

  function isOperationalCommand(value) {
    const text = String(value || "").trim().toLocaleLowerCase("ru").replace(/ё/g, "е");
    return /^(?:иди|двигайся|перейди|добудь|найди|собери|остановись|стоп|отмени|сохрани|запомни|открой|закрой|покажи|посмотри|сканируй|переместись|следуй|выполни|построй|удали|создай)\b/u.test(text);
  }

  const diagnosticHistory = [];
  const diagnosticWarnings = [];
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

  function describeProcessingFailure(error, context = {}) {
    const message = String(error?.message || error || "Unknown error").slice(0, 500);
    const stage = String(context.stage || latestDiagnostic.stage || "assistant-processing");
    let code = "ASSISTANT_PROCESSING_FAILED";
    let summary = "Не удалось завершить обработку запроса.";
    let userInstruction = "Повтори запрос один раз. Если ошибка повторится, отправь диагностический отчёт.";
    if (/Failed to fetch|NetworkError|Network request failed|Load failed|fetch failed/i.test(message)) {
      code = "NETWORK_REQUEST_FAILED";
      summary = "Не удалось получить данные из сети или локального сервера.";
      userInstruction = "Проверь соединение и доступность Knowcraft, затем повтори запрос. Если повторится, отправь отчёт.";
    } else if (error?.name === "SyntaxError"
      || /Unexpected token|JSON.*(?:parse|valid)|not valid JSON|Unexpected end of JSON/i.test(message)) {
      code = "DATA_FORMAT_INVALID";
      summary = "Один из загруженных файлов данных имеет неверный формат.";
      userInstruction = "Обнови страницу без кэша. Если ошибка останется, отправь отчёт — в нём будет указан этап и исходная ошибка.";
    } else if (/not loaded|is not a function|Cannot read properties of undefined|undefined.*(?:method|function)/i.test(message)) {
      code = "MODULE_OR_API_UNAVAILABLE";
      summary = "Не загрузился необходимый модуль или его API.";
      userInstruction = "Обнови страницу без кэша. Если ошибка повторится, отправь отчёт — он покажет, какой модуль отсутствует.";
    } else if (stage === "knowledgeBaseLoad") {
      code = "KNOWLEDGE_BASE_LOAD_FAILED";
      summary = "Не удалось загрузить базу знаний Комплекс.";
      userInstruction = "Проверь доступность Knowcraft и обнови страницу. Если база знаний снова не загрузится, отправь отчёт.";
    }
    return {
      code,
      stage,
      action: context.action || null,
      summary,
      userInstruction,
      technicalDetails: message,
      sourceLocation: context.fileName ? {
        fileName: String(context.fileName).slice(0, 500),
        line: Number(context.line) || null,
        column: Number(context.column) || null
      } : null,
      occurredAt: new Date().toISOString()
    };
  }

  root.reportDiagnosticFailure = function reportDiagnosticFailure(error, context = {}) {
    const failure = describeProcessingFailure(error, context);
    updateDiagnostic({ stage: "error", failedAtStage: failure.stage, failure });
    return failure;
  };

  root.reportDiagnosticWarning = function reportDiagnosticWarning(error, context = {}) {
    const warning = describeProcessingFailure(error, context);
    diagnosticWarnings.push({ ...warning, severity: "degraded" });
    if (diagnosticWarnings.length > 20) diagnosticWarnings.shift();
    return warning;
  };

  // Capture failures that escape module-level handlers, including detached async work.
  window.addEventListener("error", event => {
    const failure = root.reportDiagnosticFailure(
      event.error || new Error(event.message || "Uncaught browser error"),
      {
        stage: "window-error",
        fileName: event.filename || null,
        line: Number(event.lineno) || null,
        column: Number(event.colno) || null
      }
    );
    updateDiagnostic({ runtimeFailure: failure });
  });

  window.addEventListener("unhandledrejection", event => {
    const failure = root.reportDiagnosticFailure(
      event.reason instanceof Error ? event.reason : new Error(String(event.reason || "Unhandled promise rejection")),
      { stage: "unhandled-rejection" }
    );
    updateDiagnostic({ runtimeFailure: failure });
  });

  function recordDiagnosticTurn(role, text) {
    const value = String(text || "").trim();
    if (!value) return;
    diagnosticHistory.push({ role, text: value });
    if (diagnosticHistory.length > 8) diagnosticHistory.shift();
  }

  root.getDiagnosticReport = function getDiagnosticReport() {
    const moduleNames = [
      "semanticMessage", "knowledgeService", "semanticCore", "intentDispatcher", "syntaxGenerator",
      "morphologyEngine", "gfRglAdapter", "commandExecutor"
    ];
    const missingModules = moduleNames.filter(name => !root[name]);
    const latest = latestDiagnostic || {};
    const analysis = latest.semanticAnalysis || null;
    const lexical = analysis?.lexical || {};
    const tokens = Array.isArray(lexical.tokens) ? lexical.tokens : [];
    const conciseAnalysis = analysis ? {
      correctedText: analysis.source?.text || latest.correctedText || null,
      lexical: {
        unknown: lexical.unknownTokenCount ?? 0,
        ambiguous: lexical.ambiguousTokenCount ?? 0,
        tokens: tokens.map(token => ({
          word: token.surface,
          unknown: Boolean(token.unknown),
          candidates: (token.candidates || []).map(candidate =>
            candidate.lemma + "/" + candidate.partOfSpeech
          )
        }))
      },
      syntax: analysis.syntax ? {
        status: analysis.syntax.status,
        reason: analysis.syntax.reason || undefined,
        predicate: analysis.syntax.predicate?.lemma || undefined,
        object: analysis.syntax.object?.lemma || undefined
      } : null,
      speechAct: analysis.discourse?.speechAct || null
    } : null;
    const failures = latest.failure || latest.semanticAnalysisError || latest.runtimeFailure || null;
    return [
      "Knowcraft / Комплекс — краткий диагностический отчёт",
      "Запрос: " + String(latest.question || "—"),
      "Исправленный текст: " + String(latest.correctedText || conciseAnalysis?.correctedText || "—"),
      "Этап: " + String(latest.stage || "—"),
      "Отсутствующие модули: " + (missingModules.length ? missingModules.join(", ") : "нет"),
      "Ошибки: " + (failures ? JSON.stringify(failures) : "нет"),
      "Предупреждения: " + (diagnosticWarnings.length
        ? JSON.stringify(diagnosticWarnings.map(item => ({
            code: item.code, stage: item.stage, summary: item.summary,
            technicalDetails: item.technicalDetails
          })))
        : "нет"),
      "Семантический результат: " + (conciseAnalysis ? JSON.stringify(conciseAnalysis) : "нет"),
      "Время обработки: " + String(latest.totalElapsedMs ?? "—") + " мс"
    ].join("\n");
  };

  function respond(text, options = {}) {
    const output = String(text ?? "");
    const isProgress = /^(?:сейчас (?:определю|попробую)|сейчас попробую разобраться|прокладываю путь|сохраняю текущие координаты|ищу точку)/i.test(output);
    if (isProgress) {
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: true } }));
      return;
    }
    if (isTrainingModeEnabled() && !currentTurnAllowsResponse) {
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: false } }));
      updateDiagnostic({
        stage: "silent-learning",
        answer: null,
        responseDecision: "silenced-by-training-mode",
        responseDecisionReason: "message-is-not-a-direct-question-or-operational-command",
        trainingMode: true
      });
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

  const intentDispatcher = root.intentDispatcher.create({
    onClarification(intent, context) {
      const missing = Array.isArray(intent.missingArguments) ? intent.missingArguments : [];
      if (intent.status === "incomplete" && missing.length) {
        const priorResolution = context.analysis?.taskResolution || null;
        const sourceTurn = priorResolution?.sourceTurn || context.semanticMessage?.source?.provenance?.turnId || null;
        const taskId = priorResolution?.id || intent.id + ":" + String(sourceTurn || "unknown");
        const existingTask = root.conversationMemory?.getPendingTask?.();
        root.conversationMemory?.setPendingTask?.({
          id: taskId, status: "awaiting-argument", action: intent.action,
          intent: JSON.parse(JSON.stringify(intent)),
          arguments: Array.isArray(intent.arguments) ? intent.arguments : [],
          requiredArguments: Array.isArray(intent.requiredArguments) ? intent.requiredArguments : [],
          missingArguments: missing, sourceTurn,
          provenance: { origin: "conversation", speaker: "user", turnId: sourceTurn, status: "user-provided" },
          promptTurn: existingTask?.id === taskId ? existingTask.promptTurn : null,
          promptArgumentRole: missing[0]?.role || null
        });
      }
      const taskResolution = context.analysis?.taskResolution || null;
      const compatibilityStatus = taskResolution?.compatibility?.status || null;
      const requestedArguments = missing.length ? [missing[0]] : [];
      const labels = requestedArguments.map(argument => {
        const role = argument.role === "object" ? "объект действия"
          : argument.role === "recipient" ? "получателя"
            : argument.role === "location" ? "место назначения"
              : argument.role || "недостающий аргумент";
        const grammaticalCase = argument.grammaticalCase === "accusative" ? " (кого/что?)"
          : argument.grammaticalCase === "dative" ? " (кому/чему?)"
            : argument.grammaticalCase === "genitive" ? " (кого/чего?)" : "";
        return role + grammaticalCase;
      });
      const subject = intent.predicate?.lemma ? " для действия «" + intent.predicate.lemma + "»" : "";
      const question = compatibilityStatus === "incompatible"
        ? "Этот объект не подходит для действия" + subject + ". Назови совместимый объект."
        : compatibilityStatus === "ambiguous"
          ? "Я вижу несколько возможных значений этого объекта. Уточни, какой именно объект ты имеешь в виду."
          : compatibilityStatus === "unresolved"
            ? "Я пока не могу связать это название с объектом, допустимым для действия" + subject + ". Назови объект иначе."
            : labels.length
              ? "Уточни, пожалуйста, " + labels.join(" и ") + subject + "."
              : "Уточни, пожалуйста, что именно нужно сделать.";
      if (context.isCurrentRequest?.(context.requestId) !== false) {
        respond(question, { act: "question", topic: "intent-clarification" });
      }
      return { requested: labels };
    },
    onUnresolved(_intent, context) {
      if (context.isCurrentRequest?.(context.requestId) !== false) {
        respond("Пока не удалось определить намерение по исправленному сообщению. Скажи, пожалуйста, иначе.");
      }
      return { reason: "intent-unresolved" };
    },
    onUnsupported(intent, context) {
      if (context.isCurrentRequest?.(context.requestId) !== false) {
        respond("Я распознала действие «" + String(intent.predicate?.lemma || intent.action)
          + "», но исполнитель для него пока не подключён.");
      }
      return { action: intent.action };
    },
    onRoute(destination, context) {
      if (context.isCurrentRequest?.(context.requestId) === false) return;
      if (destination.action === "mine" || destination.action === "stop_current_action") return;
      respond("Передаю запрос: " + destination.label + ".");
    }
  });
  // TEMPORARY FIXED REPLY — DO NOT ADD OR EXPAND CANNED CONVERSATIONAL ANSWERS HERE.
  // Keep this route only as a compatibility placeholder until greeting generation is
  // handled by the semantic response pipeline. Implement it in
  // engine/conversational-response-generator.js using the semantic act/context,
  // then realize the utterance through engine/utterance-planner.js and
  // engine/syntax-generator.js (GF/RGL). See docs/assistant-response-generation.md.
  intentDispatcher.register("respond_with_greeting", () => {
    // Disabled: ordinary conversational input must go through semantic analysis
    // and knowledge retrieval. This legacy route must never emit a canned reply.
    return { skipped: true, reason: "handled-by-knowledge-response-pipeline" };
  }, { label: "устаревший обработчик приветствий", minimumCertainty: "medium" });

  const argumentationThreadIds = new Map();

  function buildArgumentationThreadId(topic) {
    const normalized = String(topic || "").normalize("NFKC").toLocaleLowerCase()
      .replace(/[^\\p{L}\\p{N}]+/gu, " ").trim().slice(0, 1000);
    let first = 2166136261;
    let second = 0x9e3779b9;
    for (const character of normalized) {
      const code = character.codePointAt(0);
      first = Math.imul(first ^ code, 16777619);
      second = Math.imul(second ^ code, 2246822519);
    }
    const topicKey = (first >>> 0).toString(16).padStart(8, "0")
      + (second >>> 0).toString(16).padStart(8, "0");
    const storageKey = "knowcraft.argumentation.thread." + topicKey;
    if (argumentationThreadIds.has(topicKey)) return argumentationThreadIds.get(topicKey);
    try {
      const existing = window.localStorage.getItem(storageKey);
      if (/^[a-f0-9]{32}$/.test(existing || "")) {
        argumentationThreadIds.set(topicKey, existing);
        return existing;
      }
    } catch (error) {
      console.warn("[Knowcraft assistant] Topic thread storage unavailable:", error);
    }
    const bytes = new Uint8Array(16);
    if (!window.crypto?.getRandomValues) {
      throw new Error("Для сохранения истории требуется безопасный генератор случайных идентификаторов.");
    }
    window.crypto.getRandomValues(bytes);
    const threadId = [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
    argumentationThreadIds.set(topicKey, threadId);
    try {
      window.localStorage.setItem(storageKey, threadId);
    } catch (error) {
      console.warn("[Knowcraft assistant] Topic thread ID will not survive a reload:", error);
    }
    return threadId;
  }

  function reportUnknownLexicalTokens(analysis) {
    const lexical = analysis?.lexical || {};
    const tokens = Array.isArray(lexical.tokens) ? lexical.tokens : [];
    const unknownWords = [...new Set(tokens
      .filter(token => token.unknown)
      .map(token => String(token.surface || "").trim())
      .filter(Boolean))];
    if (!unknownWords.length) return;
    console.warn("[Knowcraft] Слова отсутствуют в лексиконе:", {
      text: String(analysis?.source?.text || ""),
      words: unknownWords
    });
  }

  async function handleSemanticDiscourseResponse(analysis, detail = {}) {
    const activeRequestId = detail.requestId ?? requestId;
    if (activeRequestId !== requestId) return;
    const correctedText = String(analysis?.source?.text || "").trim();
    const dialogueContext = root.conversationMemory?.getContext?.(correctedText) || {};
    let communicativeKnowledge = null;
    if (analysis?.discourse?.speechAct === "Greeting") {
      try {
        communicativeKnowledge = await root.knowledgeService?.loadKnowledge?.() || null;
      } catch (error) {
        console.warn("[Knowcraft communicative response] Knowledge grounding unavailable:", error);
      }
    }
    const plan = await root.communicativeContentPlanner?.plan?.(
      analysis, dialogueContext, communicativeKnowledge
    );
    let realized = plan
      ? await root.utterancePlanner?.realizeCommunicativePlan?.(plan)
      : null;
    let dialogueFallback = null;
    if (!realized?.text && analysis?.discourse?.speechAct === "Question") {
      dialogueFallback = await root.conversationalResponseGenerator?.generateKnowledgeGap?.(
        analysis, dialogueContext, null, communicativeKnowledge
      ) || null;
      if (dialogueFallback?.argumentation?.researchPlan?.length
        && root.knowledgeService?.executeAlternativeResearchPlan) {
        try {
          dialogueFallback.researchExecution = await root.knowledgeService.executeAlternativeResearchPlan(
            dialogueFallback.argumentation
          );
          if (activeRequestId !== requestId) return;
          const execution = dialogueFallback.researchExecution;
          const explicitLinks = (execution.assessments || []).filter(item =>
            item.supportFactIds.length || item.refutationFactIds.length
          ).length;
          const sourceReviews = execution.sourceReviews || [];
          const explicitContradictions = (execution.retrievedPolarityContradictions || []).length;
          const documentedDependencyPairs = (execution.sourceLineageGraph?.comparisons || [])
            .filter(item => item.relationship === "documented-dependency").length;
          const sourceConflicts = sourceReviews.filter(item =>
            item.conflict?.status !== "no-reviewed-cross-stance-conflict-found"
            && item.acceptedEvidenceRecordCount > 0
          ).length;
          const methodGaps = sourceReviews.reduce((sum, item) =>
            sum + Number(item.methodQuality?.missingMethodCount || 0)
              + Number(item.methodQuality?.missingReproducibilityCount || 0), 0);
          const distinctOrigins = sourceReviews.filter(item =>
            item.sourceIndependence?.status === "multiple-declared-origins-independence-unverified"
          ).length;
          if (execution.queryCount) {
            dialogueFallback.text += explicitLinks
              ? " По дополнительному поиску проверено " + execution.queryCount
                + " направлений; для " + explicitLinks
                + " причинных версий найдены факты с явными ссылками поддержки или опровержения. Это требует отдельной оценки, а не автоматически доказывает вывод."
              : " Я выполнила дополнительный поиск по " + execution.queryCount
                + " направлениям. Среди найденных проверенных записей пока нет явных ссылок, которые подтверждали бы или опровергали эти причинные версии.";
            if (sourceConflicts || methodGaps || distinctOrigins || explicitContradictions || documentedDependencyPairs) {
              dialogueFallback.text += " При проверке источников обнаружено: "
                + explicitContradictions + " пар утверждений с противоположной полярностью, "
                + sourceConflicts + " версий с разнонаправленными принятыми свидетельствами, "
                + methodGaps + " пробелов в описании метода или воспроизводимости и "
                + distinctOrigins + " случаев с разными заявленными происхождениями. "
                + "Независимость источников пока не доказана.";
              if (documentedDependencyPairs) {
                dialogueFallback.text += " Граф происхождения выявил "
                  + documentedDependencyPairs + " пар свидетельств с явной общей зависимостью.";
              }
            }
          }
        } catch (error) {
          console.warn("[Knowcraft dialogue] Alternative research unavailable:", error);
          dialogueFallback.researchExecution = { attempted: false, error: String(error?.message || error) };
        }
      }
      if (dialogueFallback?.text) {
        realized = {
          text: dialogueFallback.text,
          generated: true,
          generationMethod: "contextual-dialogue-gap-strategy",
          strategy: dialogueFallback.strategy
        };
      }
    }
    if (activeRequestId !== requestId) return;
    updateDiagnostic({
      stage: realized ? "communicative-response-generated" : "communicative-generation-gap",
      correctedText,
      semanticSpeechAct: analysis?.discourse?.speechAct || null,
      semanticIntent: analysis?.intent || null,
      communicativePlan: plan,
      dialogueResolution: plan?.context?.dialogue || realized?.dialogueResolution || null,
      answerGenerationMethod: realized?.generationMethod || null,
      answer: realized?.text || null,
      responseDecision: realized ? "generated" : "unsupported-communicative-construction",
      knowledgeGapStrategy: dialogueFallback?.strategy || null,
      knowledgeGapFocus: dialogueFallback?.focus || [],
      knowledgeGapSourceEntryIds: dialogueFallback?.sourceEntryIds || [],
      knowledgeGapSourceFactIds: dialogueFallback?.sourceFactIds || [],
      knowledgeGapRelationLinks: dialogueFallback?.relationLinks || [],
      knowledgeGapRelationAnalysis: dialogueFallback?.relationAnalysis || null,
      knowledgeGapArgumentation: dialogueFallback?.argumentation || null,
      knowledgeGapThesisAssessment: dialogueFallback?.argumentation?.thesis || null,
      knowledgeGapAlternativeExplanations: dialogueFallback?.argumentation?.alternativeExplanations || [],
      knowledgeGapResearchPlan: dialogueFallback?.argumentation?.researchPlan || [],
      knowledgeGapResearchExecution: dialogueFallback?.researchExecution || null,
      knowledgeGapSourceReviews: dialogueFallback?.researchExecution?.sourceReviews || [],
      knowledgeGapRetrievedPolarityContradictions: dialogueFallback?.researchExecution?.retrievedPolarityContradictions || [],
      knowledgeGapSourceLineageGraph: dialogueFallback?.researchExecution?.sourceLineageGraph || null
    });
    if (realized?.text) {
      respond(realized.text);
      return;
    }
    respond("Я распознала коммуникативное намерение, но пока не могу построить для него грамматическую реализацию.");
  }

  async function handleSemanticKnowledgeQuestion(analysis, detail = {}) {
    const correctedText = String(analysis?.source?.text || "").trim();
    if (!correctedText) throw new TypeError("Knowledge retrieval requires corrected semantic input.");
    const activeRequestId = detail.requestId ?? requestId;
    const isCurrent = () => activeRequestId === requestId;
    const stageStartedAt = monotonicNow();

    updateDiagnostic({
      stage: "knowledge-base-loading",
      correctedText,
      semanticSpeechAct: analysis.discourse?.speechAct || null,
      semanticIntent: analysis.intent || null,
      answer: null
    });

    const baseKnowledge = await root.knowledgeService.loadKnowledge();
    recordStageTiming("knowledgeBaseLoad", stageStartedAt);
    if (!isCurrent()) return;

    let knowledge = baseKnowledge;
    let skills = [];
    try {
      const skillsStartedAt = monotonicNow();
      skills = await root.knowledgeService.loadPlayerSkills();
      recordStageTiming("playerSkillsLoad", skillsStartedAt);
      if (!isCurrent()) return;
      knowledge = root.knowledgeService.addSkillKnowledge(baseKnowledge, skills);
    } catch (error) {
      console.warn("[Knowcraft assistant] Dynamic skill knowledge is unavailable:", error);
      root.reportDiagnosticWarning?.(error, { stage: "playerSkillsLoad" });
    }

    const dialogueContext = root.conversationMemory?.getContext?.(correctedText) || {};
    const resolvedAbout = (analysis?.intent?.arguments || []).find(item =>
      item?.role === "about" && typeof item.value === "string" && item.value.trim()
    )?.value || "";
    const retrievalDialogueContext = [
      dialogueContext.topic,
      resolvedAbout ? "Объект текущего вопроса: " + resolvedAbout : ""
    ].filter(Boolean).join(". ");
    const argumentationThreadId = buildArgumentationThreadId(dialogueContext.topic || resolvedAbout || correctedText);
    let priorArgumentationHistory = [];
    try {
      priorArgumentationHistory = await root.knowledgeService.loadArgumentationHistory(argumentationThreadId, 12);
    } catch (error) {
      console.warn("[Knowcraft assistant] Persistent argumentation history unavailable:", error);
    }
    if (!isCurrent()) return;
    const liveWorldRequested = isLiveViewCountQuestion(correctedText);
    const liveWorldSnapshot = liveWorldRequested
      ? window.KnowcraftGameAgent?.getVisibleResources?.() || null
      : null;
    updateDiagnostic({
      stage: "knowledge-retrieval",
      searchQuestion: correctedText,
      semanticAnalysisUsed: true,
      knowledgeContextUsed: Boolean(dialogueContext?.topic || dialogueContext?.recent?.length || resolvedAbout),
      retrievalSource: "knowledge-service"
    });

    const searchStartedAt = monotonicNow();
    const result = await root.knowledgeService.findAnswer(correctedText, knowledge, {
      liveWorldRequested,
      liveWorldSnapshot,
      intent: analysis.intent?.id || "knowledge-query",
      questionText: correctedText,
      dialogueContext: retrievalDialogueContext,
      semanticAnalysis: analysis,
      deferRealization: true
    });
    recordStageTiming("knowledgeSearchTotal", searchStartedAt);
    if (!isCurrent()) return;
    if (result?.knowledgeAnswer) {
      result.knowledgeAnswer.argumentationThreadId = argumentationThreadId;
      result.knowledgeAnswer.argumentationHistory = priorArgumentationHistory;
    }

    const answerFactIds = result?.knowledgeAnswer?.factProvenance || [];
    if (answerFactIds.length && root.knowledgeService?.assessAnswerEvidenceQuality) {
      result.knowledgeAnswer.evidenceQuality = await root.knowledgeService
        .assessAnswerEvidenceQuality(answerFactIds);
      if (!isCurrent()) return;
    }
    if (result?.knowledgeAnswer?.evidenceQuality) {
      const quality = result.knowledgeAnswer.evidenceQuality;
      quality.research = result.knowledgeAnswer.research || null;
      const map = result.knowledgeAnswer.argumentationMap;
      if (map?.schema === "knowcraft.argumentation-map") {
        quality.argumentationMap = map;
        const nodes = Array.isArray(map.nodes) ? map.nodes : (map.nodes = []);
        const edges = Array.isArray(map.edges) ? map.edges : (map.edges = []);
        const knownNodes = new Set(nodes.map(item => item.id));
        const knownEdges = new Set(edges.map(item => item.id));
        const explicitStances = {
          support: "support", supports: "support", for: "support", confirms: "support",
          refute: "refutation", refutes: "refutation", against: "refutation",
          contradicts: "refutation"
        };
        for (const record of quality.evidenceRecords || []) {
          const evidenceId = "evidence:" + record.id;
          const claimId = "claim:" + record.factId;
          if (!knownNodes.has(evidenceId) && nodes.length < 160) {
            nodes.push({
              id: evidenceId, type: "evidence",
              label: "Свидетельство " + record.id,
              status: record.assessmentStatus || "unknown",
              stance: explicitStances[String(record.stance || "").toLowerCase()] || "unknown",
              independenceGroup: record.independenceGroup || null,
              qualityProfile: record.profile || null
            });
            knownNodes.add(evidenceId);
          }
          if (knownNodes.has(claimId)) {
            const stance = explicitStances[String(record.stance || "").toLowerCase()] || "context";
            const edgeId = "evidence-link:" + record.id;
            if (!knownEdges.has(edgeId) && edges.length < 320) {
              edges.push({ id: edgeId, from: evidenceId, to: claimId, type: stance });
              knownEdges.add(edgeId);
            }
          }
        }
        map.evidenceRecordCount = (quality.evidenceRecords || []).length;
        map.evidenceCoverage = {
          accepted: quality.acceptedCount || 0,
          pending: quality.pendingCount || 0,
          rejected: quality.rejectedCount || 0
        };
      }
    }

    const argumentationMap = result?.knowledgeAnswer?.argumentationMap;
    if (argumentationMap?.schema === "knowcraft.argumentation-map"
      && root.responsePlanner?.analyzeArgumentationMap) {
      const initialGapAnalysis = root.responsePlanner.analyzeArgumentationMap(argumentationMap);
      argumentationMap.gapAnalysis = initialGapAnalysis;
      if (initialGapAnalysis?.gaps?.length && root.knowledgeService?.researchArgumentationGaps) {
        const gapResearch = await root.knowledgeService.researchArgumentationGaps(
          argumentationMap, initialGapAnalysis,
          result.knowledgeAnswer.research || (result.knowledgeAnswer.research = { steps: [] }),
          correctedText, result.knowledgeAnswer, priorArgumentationHistory
        );
        if (!isCurrent()) return;
        const discoveredFactIds = gapResearch?.addedFactIds || [];
        if (discoveredFactIds.length && root.knowledgeService?.assessAnswerEvidenceQuality) {
          try {
            const candidateEvidence = await root.knowledgeService.assessAnswerEvidenceQuality(discoveredFactIds);
            if (!isCurrent()) return;
            if (candidateEvidence) {
              gapResearch.evidenceAssessment = {
                factIds: candidateEvidence.factIds, acceptedCount: candidateEvidence.acceptedCount,
                pendingCount: candidateEvidence.pendingCount, rejectedCount: candidateEvidence.rejectedCount,
                comparisons: candidateEvidence.comparisons, weaknesses: candidateEvidence.weaknesses,
                missingInformation: candidateEvidence.missingInformation,
                note: "Оценка относится к исследовательским кандидатам; она не добавляет их в provenance исходного ответа."
              };
              const nodes = argumentationMap.nodes || (argumentationMap.nodes = []);
              const edges = argumentationMap.edges || (argumentationMap.edges = []);
              const nodeIds = new Set(nodes.map(node => node.id)), edgeIds = new Set(edges.map(edge => edge.id));
              const stances = { support:"support", supports:"support", for:"support", confirms:"support",
                refute:"refutation", refutes:"refutation", against:"refutation", contradicts:"refutation" };
              for (const record of candidateEvidence.evidenceRecords || []) {
                const evidenceId = "evidence:" + record.id, claimId = "claim:" + record.factId;
                if (!nodeIds.has(evidenceId) && nodes.length < 160) {
                  nodes.push({ id:evidenceId, type:"evidence", label:"Свидетельство " + record.id,
                    status:record.assessmentStatus || "unknown",
                    stance:stances[String(record.stance || "").toLowerCase()] || "unknown",
                    independenceGroup:record.independenceGroup || null,
                    qualityProfile:record.profile || null, researchCandidate:true });
                  nodeIds.add(evidenceId);
                }
                const edgeId = "evidence-link:" + record.id;
                if (nodeIds.has(claimId) && nodeIds.has(evidenceId) && !edgeIds.has(edgeId) && edges.length < 320) {
                  edges.push({ id:edgeId, from:evidenceId, to:claimId,
                    type:stances[String(record.stance || "").toLowerCase()] || "context" });
                  edgeIds.add(edgeId);
                }
              }
            }
          } catch (error) {
            console.warn("[Knowcraft assistant] Gap-candidate evidence assessment unavailable:", error);
            gapResearch.evidenceAssessmentError = String(error?.message || "assessment-failed");
          }
        }
        argumentationMap.gapDirectedResearch = gapResearch;
      }
      argumentationMap.gapAnalysis = root.responsePlanner.analyzeArgumentationMap(argumentationMap);
    }

    const communicativePlan = root.communicativeContentPlanner?.planKnowledgeResponse?.(
      analysis, dialogueContext, result
    ) || null;
    const responsePlan = root.responsePlanner?.plan(result, {
      unverifiedCandidate: buildUnverifiedCandidate(result),
      communicativePlan
    }) || {
      decision: "knowledge_gap",
      reason: "response-planner-unavailable",
      epistemicStatus: "unknown"
    };

    if (responsePlan.decision === "realize") {
      updateDiagnostic({
        stage: "surface-realization",
        responseDecision: "realize",
        responseDecisionReason: responsePlan.reason
      });
      const realizationStartedAt = monotonicNow();
      const realizedAnswer = await root.knowledgeService.realizePlannedAnswer(
        result, correctedText, knowledge, communicativePlan
      );
      recordStageTiming("postPlanRealization", realizationStartedAt);
      if (!isCurrent()) return;
      if (realizedAnswer?.text && String(realizedAnswer.text).trim()) {
        realizedAnswer.evidenceQuality = result.knowledgeAnswer?.evidenceQuality || null;
        realizedAnswer.argumentationMap = result.knowledgeAnswer?.argumentationMap || null;
        realizedAnswer.research = result.knowledgeAnswer?.research || null;
        result.knowledgeAnswer = realizedAnswer;
        const realizedResponsePlan = root.responsePlanner?.plan?.(result, {
          unverifiedCandidate: buildUnverifiedCandidate(result),
          communicativePlan
        });
        if (realizedResponsePlan?.decision === "answer") {
          Object.assign(responsePlan, realizedResponsePlan);
          responsePlan.reason = "verified-content-plan-realized";
        } else {
          responsePlan.decision = "knowledge_gap";
          responsePlan.answerText = "";
          responsePlan.reason = "realized-content-failed-epistemic-replanning";
        }
      } else {
        responsePlan.decision = "knowledge_gap";
        responsePlan.answerText = "";
        responsePlan.reason = "planned-content-could-not-be-realized";
      }
    }

    const answer = result?.knowledgeAnswer || {};
    if (argumentationThreadId && root.knowledgeService?.saveArgumentationRevision) {
      try {
        const snapshot = {
          responseDecision: responsePlan.decision,
          responseDecisionReason: responsePlan.reason,
          answerText: String(responsePlan.answerText || answer.text || ""),
          answerFactIds: [...(answer.factProvenance || [])],
          answerPlan: answer.answerPlan || null,
          epistemicStatus: responsePlan.epistemicStatus || answer.epistemicStatus || "unknown",
          gapAnalysis: answer.argumentationMap?.gapAnalysis || null,
          argumentationMap: answer.argumentationMap || null,
          research: answer.research || null
        };
        const persistedRevision = await root.knowledgeService.saveArgumentationRevision(
          argumentationThreadId, correctedText, snapshot
        );
        if (!isCurrent()) return;
        answer.argumentationPersistence = {
          status: "saved", threadId: argumentationThreadId,
          revisionNumber: persistedRevision.revision_number,
          recordedAt: persistedRevision.recorded_at,
          loadedPreviousRevisions: priorArgumentationHistory.length
        };
      } catch (error) {
        console.warn("[Knowcraft assistant] Persistent argumentation save failed:", error);
        answer.argumentationPersistence = {
          status: "failed", threadId: argumentationThreadId,
          error: String(error?.message || error)
        };
      }
    }
    updateDiagnostic({
      stage: "response-planned",
      searchMethod: result?.method || null,
      matchedEntryId: result?.entry?.id || null,
      matchedTopic: result?.entry?.topic || null,
      knowledgeDecision: result?.knowledgeEvidence?.decision || "unknown",
      knowledgeEvidenceReason: result?.knowledgeEvidence?.reason || "no-evidence",
      knowledgeConfidence: result?.knowledgeEvidence?.confidence ?? null,
      communicativePlan,
      responseDecision: responsePlan.decision,
      responseDecisionReason: responsePlan.reason,
      responseEpistemicStatus: responsePlan.epistemicStatus,
      epistemicAssessment: responsePlan.epistemicAssessment || null,
      answerGenerationMethod: answer.generationMethod || result?.method || null,
      answerQuestionType: answer.questionType || null,
      factProvenance: answer.factProvenance || [],
      answerValidation: answer.validation || null,
      knownParts: answer.knownParts ?? 0,
      unknownParts: answer.unknownParts ?? 0,
      partialKnowledgeAnswer: Boolean(answer.partial),
      evidenceQuality: answer.evidenceQuality || null,
      researchHistory: answer.research?.steps || [],
      researchFactIds: answer.research?.finalFactIds || [],
      researchRelationIds: answer.research?.finalRelationIds || [],
      argumentationMap: answer.argumentationMap || null,
      argumentationGaps: answer.argumentationMap?.gapAnalysis || null,
      argumentationPaths: answer.argumentationMap?.gapAnalysis?.recoveredPaths || [],
      argumentationPersistence: answer.argumentationPersistence || null,
      priorArgumentationRevisions: priorArgumentationHistory.map(item => ({
        revisionNumber: item.revision_number, question: item.question, recordedAt: item.recorded_at
      }))
    });

    if (responsePlan.decision === "request_unverified_consent") {
      const topic = responsePlan.topic || result?.entry?.topic || "Knowcraft";
      pendingUnverifiedAnswer = {
        entryId: result?.entry?.id || result?.dialogueClaim?.id || null,
        topic,
        answer: responsePlan.answerText,
        deferredResult: responsePlan.deferredRealization ? result : null,
        question: correctedText,
        knowledge: responsePlan.deferredRealization ? knowledge : null
      };
      const isDialogueClaim = responsePlan.deferredRealization
        && result?.dialogueClaim?.id;
      const subject = topic === "gameplay" ? "игровых механик Knowcraft" : "темы «" + topic + "»";
      const prompt = isDialogueClaim
        ? "В истории разговоров найдено утверждение, которое пока не подтверждено независимо. Рассказать его, сохранив указание на источник и неопределённость?"
        : "Я нашла сведения по теме " + subject
          + ", но они пока не подтверждены независимой проверкой. "
          + "Хочешь, я расскажу, что удалось найти, с явной пометкой о неопределённости?";
      updateDiagnostic({
        stage: "awaiting-confirmation",
        knowledgeDecision: "awaiting-user-confirmation",
        pendingUnverifiedEntryId: result?.entry?.id || null,
        answer: prompt
      });
      respond(prompt, { act: "question", topic });
      return;
    }

    if (responsePlan.decision !== "answer" || !String(responsePlan.answerText || "").trim()) {
      pendingUnverifiedAnswer = null;
      updateDiagnostic({
        stage: "knowledge-gap",
        responseDecision: "knowledge_gap",
        answer: null
      });
      const conversationalGap = await root.conversationalResponseGenerator?.generateKnowledgeGap?.(
        analysis, dialogueContext, result, knowledge
      ) || null;
      if (conversationalGap?.argumentation?.researchPlan?.length
        && root.knowledgeService?.executeAlternativeResearchPlan) {
        try {
          conversationalGap.researchExecution = await root.knowledgeService.executeAlternativeResearchPlan(
            conversationalGap.argumentation
          );
          if (!isCurrent()) return;
          const execution = conversationalGap.researchExecution;
          const explicitLinks = (execution.assessments || []).filter(item =>
            item.supportFactIds.length || item.refutationFactIds.length
          ).length;
          const sourceReviews = execution.sourceReviews || [];
          const explicitContradictions = (execution.retrievedPolarityContradictions || []).length;
          const documentedDependencyPairs = (execution.sourceLineageGraph?.comparisons || [])
            .filter(item => item.relationship === "documented-dependency").length;
          const sourceConflicts = sourceReviews.filter(item =>
            item.conflict?.status !== "no-reviewed-cross-stance-conflict-found"
            && item.acceptedEvidenceRecordCount > 0
          ).length;
          const methodGaps = sourceReviews.reduce((sum, item) =>
            sum + Number(item.methodQuality?.missingMethodCount || 0)
              + Number(item.methodQuality?.missingReproducibilityCount || 0), 0);
          const distinctOrigins = sourceReviews.filter(item =>
            item.sourceIndependence?.status === "multiple-declared-origins-independence-unverified"
          ).length;
          if (execution.queryCount) {
            conversationalGap.text += explicitLinks
              ? " Дополнительный поиск проверил " + execution.queryCount
                + " направлений и обнаружил явные ссылки поддержки или опровержения для "
                + explicitLinks + " причинных версий. Это основание для пересмотра сравнения, но не готовый вывод."
              : " Я проверила " + execution.queryCount
                + " поисковых направлений. Среди найденных проверенных записей явных ссылок поддержки или опровержения пока нет.";
            if (sourceConflicts || methodGaps || distinctOrigins || explicitContradictions || documentedDependencyPairs) {
              conversationalGap.text += " Проверка качества также выявила: "
                + explicitContradictions + " пар утверждений с противоположной полярностью, "
                + sourceConflicts + " версий с разнонаправленными принятыми свидетельствами, "
                + methodGaps + " пробелов в описании метода или воспроизводимости и "
                + distinctOrigins + " случаев с разными заявленными происхождениями. "
                + "Это ещё не подтверждает независимость источников.";
              if (documentedDependencyPairs) {
                conversationalGap.text += " В графе происхождения найдено "
                  + documentedDependencyPairs + " пар свидетельств с явной общей зависимостью.";
              }
            }
          }
        } catch (error) {
          console.warn("[Knowcraft knowledge gap] Alternative research unavailable:", error);
          conversationalGap.researchExecution = { attempted: false, error: String(error?.message || error) };
        }
      }
      updateDiagnostic({
        responseDecision: "knowledge_gap",
        responseDecisionReason: responsePlan.reason,
        answerSource: conversationalGap ? "dialogue-gap-strategy" : "generic-knowledge-gap",
        knowledgeGapStrategy: conversationalGap?.strategy || "generic-fallback",
        knowledgeGapFocus: conversationalGap?.focus || [],
        knowledgeGapSourceEntryIds: conversationalGap?.sourceEntryIds || [],
        knowledgeGapSourceFactIds: conversationalGap?.sourceFactIds || [],
        knowledgeGapRelationLinks: conversationalGap?.relationLinks || [],
        knowledgeGapRelationAnalysis: conversationalGap?.relationAnalysis || null,
        knowledgeGapArgumentation: conversationalGap?.argumentation || null,
        knowledgeGapThesisAssessment: conversationalGap?.argumentation?.thesis || null,
        knowledgeGapAlternativeExplanations: conversationalGap?.argumentation?.alternativeExplanations || [],
        knowledgeGapResearchPlan: conversationalGap?.argumentation?.researchPlan || [],
        knowledgeGapResearchExecution: conversationalGap?.researchExecution || null,
        knowledgeGapSourceReviews: conversationalGap?.researchExecution?.sourceReviews || [],
        knowledgeGapRetrievedPolarityContradictions: conversationalGap?.researchExecution?.retrievedPolarityContradictions || [],
        knowledgeGapSourceLineageGraph: conversationalGap?.researchExecution?.sourceLineageGraph || null
      });
      respond(conversationalGap?.text
        || root.factRealizer?.buildKnowledgeGapAnswer(correctedText)
        || "Я пока не нашла подтверждённых сведений, чтобы ответить на этот вопрос.", {
          act: conversationalGap ? "question" : "answer",
          topic: dialogueContext.topic || "knowledge-gap"
        });
      return;
    }

    pendingUnverifiedAnswer = null;
    rememberAnswer(result, (knowledge.entries || [])
      .filter(entry => String(entry.id || "").startsWith("skill-"))
      .map(entry => ({ name: entry.answer?.split(".")[0] || entry.id.replace(/^skill-/, "") })));
    updateDiagnostic({
      stage: "answer-generated",
      answer: responsePlan.answerText,
      answerSource: "verified-knowledge",
      answerProvenance: responsePlan.provenance || answer.factProvenance || []
    });
    respond(responsePlan.answerText);
    await offerNextVerificationPrompt(result);
  }

  window.addEventListener("knowcraft:assistant-semantic-analysis", async event => {
    const detail = event.detail || {};
    if (detail.requestId != null && detail.requestId !== requestId) return;
    const analysis = detail.analysis;
    if (!analysis || analysis.schema !== "knowcraft.semantic-analysis") return;
    reportUnknownLexicalTokens(analysis);
    updateDiagnostic({
      stage: "semantic-analysis-complete",
      semanticAnalysis: analysis,
      answer: null
    });

    // Clarify grounded alternatives before knowledge retrieval or execution.
    // A coverage gap alone is not ambiguity; only explicit competing readings
    // or a recognized unresolved dialogue reference require clarification.
    const unresolvedMeaning = analysis.message?.meaning?.unresolved || [];
    const ambiguousReference = unresolvedMeaning.find(item => item.type === "dialogue-reference");
    const competingRoles = unresolvedMeaning.find(item => item.type === "competing-core-role-assignments");
    if (!analysis.causalClaim && (ambiguousReference || competingRoles)) {
      const candidates = Array.isArray(ambiguousReference?.candidates)
        ? ambiguousReference.candidates.filter(value => typeof value === "string" && value.trim()) : [];
      const question = ambiguousReference
        ? candidates.length > 1
          ? "Уточни, пожалуйста, о чём именно ты говоришь: " + candidates.join(" или ") + "?"
          : "Уточни, пожалуйста, на что ты ссылаешься."
        : "Уточни, пожалуйста, кто выполняет действие и на что оно направлено.";
      updateDiagnostic({ stage: "semantic-clarification", clarification: {
        reason: ambiguousReference ? "unresolved-dialogue-reference" : "competing-core-roles",
        alternatives: unresolvedMeaning
      } });
      if (detail.requestId == null || detail.requestId === requestId) {
        respond(question, { act: "question", topic: analysis.message?.context?.topic || null });
      }
      return;
    }

    if (analysis.causalClaim) {
      try {
        const storedClaim = await root.knowledgeService.recordExplicitCausalClaim(
          analysis.causalClaim,
          {
            turnId: detail.requestId,
            correctedText: analysis.source?.text || ""
          }
        );
        if (detail.requestId != null && detail.requestId !== requestId) return;
        updateDiagnostic({
          stage: "causal-claim-recorded",
          causalClaimStorage: {
            status: storedClaim?.status || "unknown",
            verification: storedClaim?.verification || "unknown",
            causeEvent: storedClaim?.cause_event?.name || analysis.causalClaim.causeEvent,
            effectEvent: storedClaim?.effect_event?.name || analysis.causalClaim.effectEvent,
            factIds: [
              storedClaim?.cause_event?.fact_id,
              storedClaim?.effect_event?.fact_id,
              storedClaim?.causal_fact_id
            ].filter(Boolean)
          }
        });
        respond("Сохранила причинное утверждение в графе знаний. Оно пока неподтверждённое: я зафиксировала формулировку и связь, но не считаю причинность установленным фактом.");
      } catch (error) {
        console.error("[Knowcraft causal claim storage]", error);
        root.reportDiagnosticWarning?.(error, { stage: "causal-claim-storage" });
        updateDiagnostic({
          stage: "causal-claim-storage-error",
          causalClaimStorage: { status: "failed", error: String(error?.message || error) }
        });
        if (detail.requestId == null || detail.requestId === requestId) {
          respond("Я распознала причинное утверждение, но не смогла сохранить его в граф знаний.");
        }
      }
      return;
    }

    if (analysis.intent?.action === "generate_communicative_response") {
      try {
        await handleSemanticDiscourseResponse(analysis, detail);
      } catch (error) {
        console.error("[Knowcraft communicative response]", error);
        const failure = root.reportDiagnosticFailure?.(error, {
          stage: "communicative-response-generation"
        }) || describeProcessingFailure(error);
        updateDiagnostic({
          stage: "communicative-response-error",
          error: failure.technicalDetails
        });
        if (detail.requestId == null || detail.requestId === requestId) {
          respond(failure.summary + " " + failure.userInstruction + " Код: " + failure.code + ".");
        }
      }
      return;
    }

    const actionOutcomes = analysis.message?.outcomes?.actions || [];
    if (!actionOutcomes.length && analysis.discourse?.speechAct !== "Directive") {
      try {
        await handleSemanticKnowledgeQuestion(analysis, detail);
      } catch (error) {
        console.error("[Knowcraft knowledge response pipeline]", error);
        const failure = root.reportDiagnosticFailure?.(error, {
          stage: latestDiagnostic.stage || "knowledge-response-pipeline"
        }) || describeProcessingFailure(error);
        updateDiagnostic({
          stage: "knowledge-response-error",
          failedAtStage: failure.stage,
          error: failure.technicalDetails
        });
        if (detail.requestId == null || detail.requestId === requestId) {
          respond(failure.summary + " " + failure.userInstruction + " Код: " + failure.code + ".");
        }
      }
      return;
    }

    if (!analysis.intent) {
      respond("Семантическое ядро не сформировало контракт намерения.");
      updateDiagnostic({ stage: "intent-dispatch-error", intentDispatch: { route: "invalid" } });
      return;
    }

    try {
      const actionIntent = actionOutcomes[0]?.intent || analysis.intent;
      const dispatch = await intentDispatcher.dispatch(actionIntent, {
        requestId: detail.requestId ?? requestId,
        isCurrentRequest: value => value === requestId,
        analysis,
        semanticMessage: analysis.message || null
      });
      if (detail.requestId != null && detail.requestId !== requestId) return;
      if (analysis.taskResolution?.status === "ready") root.conversationMemory?.clearPendingTask?.(analysis.taskResolution.id);
      updateDiagnostic({
        stage: "intent-dispatched",
        intent: analysis.intent,
        intentDispatch: {
          route: dispatch.route,
          action: dispatch.action || analysis.intent.action || null,
          handled: dispatch.handled,
          reason: dispatch.reason || null
        }
      });
    } catch (error) {
      console.error("[Knowcraft intent dispatcher] Dispatch failed:", error);
      updateDiagnostic({
        stage: "intent-dispatch-error",
        intentDispatchError: String(error?.message || error)
      });
      respond("Не удалось передать намерение обработчику. Подробности записаны в консоль.");
    }
  });

  window.addEventListener("knowcraft:assistant-semantic-analysis-error", event => {
    const detail = event.detail || {};
    if (detail.requestId != null && detail.requestId !== requestId) return;
    const message = String(detail.message || "неизвестная ошибка");
    updateDiagnostic({
      stage: "semantic-analysis-error",
      semanticAnalysisError: message
    });
    respond("Не удалось выполнить текущий этап семантического анализа: " + message);
  });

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

  async function handlePendingUnverifiedReply(question) {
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
      // Consent authorizes disclosure, not verification. Deferred source claims
      // are framed only now and retain their original dialogue provenance.
      let answer = pending.answer || "";
      if (pending.deferredResult) {
        const realized = await root.knowledgeService?.realizePlannedAnswer?.(
          pending.deferredResult, pending.question, pending.knowledge
        );
        answer = String(realized?.text || "").trim();
        if (!answer) {
          updateDiagnostic({
            stage: "knowledge-gap",
            knowledgeDecision: "unverified-disclosure-realization-failed",
            knowledgeEvidenceReason: "dialogue-claim-provenance-or-realization-invalid"
          });
          respond(root.factRealizer?.buildKnowledgeGapAnswer(pending.question)
            || "Не удалось безопасно восстановить это утверждение из истории.");
          return true;
        }
      }
      if (!answer) {
        respond(root.factRealizer?.buildKnowledgeGapAnswer(pending.question)
          || "Не удалось восстановить сохранённое утверждение.");
        return true;
      }
      updateDiagnostic({
        stage: "answered",
        knowledgeDecision: "unverified-user-approved",
        knowledgeEvidenceReason: "user-consented-to-unverified-disclosure",
        pendingUnverifiedEntryId: pending.entryId,
        answer,
        responseEpistemicStatus: "unverified"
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

  function parseVerificationRequirements(prompt) {
    try {
      const metadata = JSON.parse(String(prompt?.rationale || ""));
      return Array.isArray(metadata.requirements)
        ? [...new Set(metadata.requirements.filter(item =>
          typeof item === "string" && item.trim()
        ).map(item => item.trim()))].slice(0, 12)
        : [];
    } catch (_) {
      return [];
    }
  }

  function responseNegationNearMatches(responseTokens, matchedPairs, negationTerms) {
    return responseTokens.some((token, index) =>
      negationTerms.has(token)
      && matchedPairs.some(item => Math.abs(index - item.responseIndex) <= 3)
    );
  }

  function assessVerificationRequirements(requirements, responseText) {
    const tokenize = value => String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е").match(/[а-яa-z0-9]+/giu) || [];
    const responseTokens = tokenize(responseText);
    const negationTerms = new Set([
      "не", "нет", "без", "отсутствие", "отсутствия",
      "отсутствует", "отсутствуют", "отсутствовал", "отсутствовала"
    ]);
        const assessment = {};
    for (const requirement of requirements) {
      const requirementTokens = [...new Set(tokenize(requirement)
        .filter(token => token.length >= 3 && !negationTerms.has(token)))];
      const matchedPairs = requirementTokens.flatMap(required => {
        const responseIndex = responseTokens.findIndex(actual =>
          actual === required
          || (Math.min(actual.length, required.length) >= 5
            && (actual.startsWith(required.slice(0, 5))
              || required.startsWith(actual.slice(0, 5))))
        );
        return responseIndex >= 0 ? [{ required, responseIndex }] : [];
      });
      const matchedTerms = matchedPairs.map(item => item.required);
      const matchRatio = requirementTokens.length ? matchedTerms.length / requirementTokens.length : 0;
      if (!matchedTerms.length || (requirementTokens.length > 1 && matchRatio < 0.5)) {
        assessment[requirement] = { status: "unknown", matched_terms: [] };
        continue;
      }
      const expectedAbsence = tokenize(requirement).some(token => negationTerms.has(token));
      const reportedAbsence = responseNegationNearMatches(responseTokens, matchedPairs, negationTerms);
      assessment[requirement] = {
        status: expectedAbsence === reportedAbsence
          ? "reported_consistent" : "reported_conflict",
        matched_terms: matchedTerms.slice(0, 12)
      };
    }
    return assessment;
  }

  function classifyVerificationReply(value) {
    const text = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
    if (!text || text.length > 3000 || /[?？]$/.test(text)) return null;
    if (/^(?:да|верно|точно|именно|подтверждаю|это так|все верно)(?:$|[, .!])/u.test(text)) return "supports";
    if (/^(?:нет|неверно|не так|неправда|не подтверждаю|это не так|ошибка)(?:$|[, .!])/u.test(text)) return "refutes";
    if (/\b(?:по моему опыту|на практике|я видел|я наблюдал|я проверял|я пробовал|кажется|вроде|не уверен|не знаю)\\b/u.test(text)) return "unclear";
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
    const requirements = parseVerificationRequirements(prompt);
    const requirementAssessment = assessVerificationRequirements(requirements, text);
    const hasRequirementMatch = Object.values(requirementAssessment)
      .some(item => item.status !== "unknown");
    const stance = classifyVerificationReply(text) || (hasRequirementMatch ? "unclear" : null);
    if (!stance) {
      // Do not misattribute a new question, command, or unrelated message to the pending check.
      pendingVerificationPrompt = null;
      return false;
    }
    pendingVerificationPrompt = null;
    try {
      const result = await root.knowledgeService.submitVerificationResponse(
        prompt.id, text, stance, requirementAssessment
      );
      const consistent = Object.entries(requirementAssessment)
        .filter(([, item]) => item.status === "reported_consistent").map(([name]) => name);
      const conflicting = Object.entries(requirementAssessment)
        .filter(([, item]) => item.status === "reported_conflict").map(([name]) => name);
      const unknown = Object.entries(requirementAssessment)
        .filter(([, item]) => item.status === "unknown").map(([name]) => name);
      const evidenceSummary = result.evidence_summary || {
        requirements: {}, history: [], evidence_count: 1,
        distinct_declared_source_groups: 1, independence_status: "unverified"
      };
      let evidenceQuality = null;
      try {
        evidenceQuality = await root.knowledgeService.loadFactEvidenceQuality(prompt.target_fact_id);
      } catch (qualityError) {
        console.warn("[Knowcraft assistant] Evidence quality profile unavailable:", qualityError);
      }
      const aggregateRequirements = Object.entries(evidenceSummary.requirements || {});
      const crossSourceConflicts = aggregateRequirements
        .filter(([, item]) => item.status === "cross_source_conflict").map(([name]) => name);
      const singleSourceInconsistencies = aggregateRequirements
        .filter(([, item]) => item.status === "single_source_inconsistency").map(([name]) => name);
      const stanceConflict = ["cross_source_conflict", "single_source_inconsistency"]
        .includes(evidenceSummary.stance_summary?.status)
        ? evidenceSummary.stance_summary.status : null;
      const graphEvidenceConflict = evidenceSummary.graph_evidence_summary?.conflict_status || "none";
      updateDiagnostic({
        humanVerification: {
          promptId: prompt.id,
          evidenceId: result.evidence_id,
          stance,
          evidenceStatus: result.status,
          requirementAssessment,
          aggregateRequirements: evidenceSummary.requirements,
          evidenceCount: evidenceSummary.evidence_count,
          distinctDeclaredSourceGroups: evidenceSummary.distinct_declared_source_groups,
          independenceStatus: evidenceSummary.independence_status,
          crossSourceConflicts,
          singleSourceInconsistencies,
          stanceSummary: evidenceSummary.stance_summary || null,
          stanceConflict,
          graphEvidenceSummary: evidenceSummary.graph_evidence_summary || null,
          graphEvidenceConflict,
          evidenceQuality: evidenceQuality?.quality || null,
          evidenceQualityRecords: evidenceQuality?.records || [],
          history: evidenceSummary.history,
          conclusionPromoted: false
        }
      });
      const summary = [
        consistent.length ? "По ответу пользователя согласуются требования: " + consistent.join("; ") + "." : "",
        conflicting.length ? "Есть возможное расхождение с требованиями: " + conflicting.join("; ") + "." : "",
        unknown.length ? "Остались неуточнёнными: " + unknown.join("; ") + "." : ""
      ].filter(Boolean).join(" ");
      respond("Спасибо. Я сохранила ответ как отдельное неподтверждённое свидетельство. "
        + (summary ? summary + " " : "")
        + (stanceConflict === "cross_source_conflict"
          ? "Между заявленными источниками есть противоположные оценки самого вывода. "
          : "")
        + (stanceConflict === "single_source_inconsistency"
          ? "В ответах одного источника есть противоположные оценки самого вывода. "
          : "")
        + (graphEvidenceConflict.startsWith("reviewed_")
          ? "В графе есть противоречащие свидетельства, прошедшие проверку. "
          : "")
        + (graphEvidenceConflict.startsWith("potential_")
          ? "В графе есть потенциально противоречащие свидетельства, часть из них ещё ожидает проверки. "
          : "")
        + (crossSourceConflicts.length
          ? "Между заявленными источниками расходятся сведения по требованиям: "
            + crossSourceConflicts.join("; ") + ". "
          : "")
        + (singleSourceInconsistencies.length
          ? "В истории одного и того же источника есть несовпадающие ответы по требованиям: "
            + singleSourceInconsistencies.join("; ") + ". "
          : "")
        + (evidenceQuality?.quality
          ? "Профили качества заполнены для "
            + evidenceQuality.quality.profiled_records + " из "
            + evidenceQuality.quality.assessed_records
            + " свидетельств; остальные имеют неполные исходные данные. "
          : "")
        + "История ответов сохранена. Независимость источников пока не установлена; "
        + "качество происхождения, прямоты и метода учитывается отдельно от согласия источников. "
        + "Это сопоставление свидетельств, а не проверка фактов. Статус вывода не изменён.");
    } catch (error) {
      console.warn("[Knowcraft assistant] Could not store human verification evidence:", error);
      respond("Не удалось сохранить свидетельство проверки. Сам вывод остался без изменений.");
    }
    return true;
  }

  async function offerNextVerificationPrompt(answerResult) {
    const answer = answerResult?.knowledgeAnswer || {};
    const hypothesisFacts = (answer.answerPlan?.hypotheses || [])
      .map(item => item?.derivedFactId)
      .filter(value => typeof value === "string" && value);
    if ((isTrainingModeEnabled() && !hypothesisFacts.length)
      || responseCollector || pendingVerificationPrompt) return;
    verifiedAnswerTurnCount += 1;
    // Keep corroboration conversational: at most one prompt per four substantive answers.
    const hasCurrentHypothesisPrompt = hypothesisFacts.length > 0;
    if (!hasCurrentHypothesisPrompt
      && verifiedAnswerTurnCount - lastVerificationPromptTurn < 4) return;
    const relevantFactIds = [...new Set([
      ...(Array.isArray(answer.factProvenance) ? answer.factProvenance : []),
      ...(Array.isArray(answer.answerPlan?.factProvenance) ? answer.answerPlan.factProvenance : []),
      ...(Array.isArray(answer.graphSelectedFacts) ? answer.graphSelectedFacts : []),
      ...hypothesisFacts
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
      if (!String(answer.text || "").includes(prompt.question)) {
        respond("Кстати, хочу сверить один вывод: " + prompt.question
          + " Можешь ответить из своего опыта или сказать «пропустить».");
      }
    } catch (error) {
      console.warn("[Knowcraft assistant] Verification dialogue is unavailable:", error);
    }
  }

  async function handleSingleQuestion(event) {
    const receivedText = String(event.detail?.text ?? "").trim();
    if (!receivedText) return;

    const receivedAt = new Date().toISOString();
    const semanticTurnId = globalThis.crypto?.randomUUID?.()
      || ("turn-" + Date.now() + "-" + (++handlerInvocation));
    await root.conversationMemory?.ready;
    diagnosticStartedAt = monotonicNow();
    for (const key of Object.keys(diagnosticTimings)) delete diagnosticTimings[key];
    latestDiagnostic = {
      receivedAt: new Date().toISOString(),
      question: null,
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
      earlyGreetingMatched: false,
    };
    const currentRequest = Number.isInteger(event.detail?.requestId)
      ? event.detail.requestId
      : ++requestId;
    updateDiagnostic({ requestId: currentRequest });

    // Correction creates the sole canonical input for every downstream stage.
    const correctionStartedAt = monotonicNow();
    const correction = typeof root.correctAssistantText === "function"
      ? await root.correctAssistantText(receivedText)
      : { text: receivedText, corrections: [] };
    recordStageTiming("textCorrection", correctionStartedAt);
    if (currentRequest !== requestId) return;
    const understoodQuestion = String(correction.text ?? receivedText).trim();
    if (!understoodQuestion) return;

    // Dialogue memory also stores only the corrected canonical user turn.
    // This keeps context retrieval aligned with the same source used by semantics.
    root.conversationMemory?.addTurn("user", understoodQuestion);
    recordDiagnosticTurn("user", understoodQuestion);

    // The corrected utterance is the only handoff to the rebuilt pipeline.
    // SemanticCore analyzes it and emits knowcraft:assistant-semantic-analysis;
    // the listener below routes questions through knowledge retrieval and
    // response planning. Keep this return to prevent a parallel legacy route.
    updateDiagnostic({
      stage: "corrected",
      question: understoodQuestion,
      correctedText: understoodQuestion,
      corrections: correction.corrections || [],
      handoff: "knowcraft:assistant-corrected-message"
    });
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-corrected-message", {
      detail: {
        text: understoodQuestion,
        corrections: correction.corrections || [],
        requestId: currentRequest,
        receivedAt
      }
    }));
    // Preserve the former route in a dormant closure; it is never invoked.
    const disabledLegacyRoute = async () => {
    // УСТАРЕВШАЯ LEGACY-ЦЕПОЧКА (недостижимый код).
    // Не удалять исходники и не подключать старый маршрут обратно.
    // Рабочая последовательность: corrected-message -> semantic-core ->
    // semantic-analysis -> knowledge-service -> response-planner -> realization.
    // Старые classifier/router/memory branches не должны интерпретировать запрос параллельно.
    if (!root.semanticMessage?.create) {
      throw new Error("SemanticMessage module is not loaded.");
    }
    const incomingMessage = root.semanticMessage.create({
      id: semanticTurnId,
      source: {
        text: understoodQuestion,
        corrections: correction.corrections || [],
        provenance: {
          origin: "conversation",
          speaker: "user",
          turnId: semanticTurnId,
          recordedAt: receivedAt
        }
      }
    });
    updateDiagnostic({
      correctedText: understoodQuestion,
      inputMessage: {
        id: incomingMessage.id,
        language: incomingMessage.language,
        textLength: understoodQuestion.length,
        receivedAt
      }
    });

    // Exact emergency stop has priority over dialogue routing after correction.
    if (isStopCommand(understoodQuestion)) {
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
    if (await handlePendingVerificationReply(understoodQuestion)) return;

    // Consent applies only to the immediately preceding unverified result.
    if (await handlePendingUnverifiedReply(understoodQuestion)) return;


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
    const contextResolution = {
      status: unresolvedReferences.length ? "ambiguous"
        : resolvedReference ? "resolved"
        : memoryContext ? "contextual"
        : "none",
      strategy: resolvedReference ? resolvedReference.source || "dialogue-reference"
        : memoryContext ? "dialogue-context"
        : null,
      references: resolvedReference ? [resolvedReference] : [],
      unresolved: unresolvedReferences
    };
    recordStageTiming("contextResolution", contextStartedAt);

    const routedQuestion = understoodQuestion;
    updateDiagnostic({
      stage: "corrected",
      correctedText: understoodQuestion,
      contextualRewrite: null,
      contextResolution,
      corrections: correction.corrections || []
    });

    respond("Сейчас определю, о чём ты спрашиваешь…");
    try {

      const classificationStartedAt = monotonicNow();
      // Classify only the user's corrected utterance. Dialogue context is
      // carried separately and is never converted into replacement wording.
      let classification = await root.classifyIntent(understoodQuestion, {
        correction
      });
      const contextualFollowUp = Boolean(memoryContext || (isContextualFollowUp(understoodQuestion) && root.conversationMemory?.getKnowledgeContext?.()));
      if (classification?.intent === "unknown" && contextualFollowUp) {
        classification = {
          ...classification,
          intent: "continuation",
          mode: "information",
          method: "structured-dialogue-reference"
        };
      }

      updateDiagnostic({
        contextualRewrite: null,
        contextualRewriteRejected: null,
        contextResolution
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
      const semanticMessage = root.semanticMessage.create({
        ...incomingMessage,
        source: {
          ...incomingMessage.source,
          text: understoodQuestion,
          corrections: correction.corrections || []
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
          unresolvedReferences,
          resolution: contextResolution
        },
        references: resolvedReference ? [resolvedReference] : []
      }) || null;
      const logicalMessage = root.logicLanguage?.parse?.(understoodQuestion);
      if (logicalMessage?.kind === "FACT") {
        try {
          const stored = await root.dialogueKnowledge?.submitLogicalProposition?.(logicalMessage, semanticMessage);
          updateDiagnostic({ logicalLanguage: { ...logicalMessage, storage: stored || { stored: false }, stage: "fact_recorded_without_reply" } });
        } catch (error) {
          console.warn("[Knowcraft assistant] Logical fact submission failed:", error);
          updateDiagnostic({ logicalLanguage: { ...logicalMessage, storage: { stored: false, error: String(error.message || error) }, stage: "storage_failed" } });
        }
        window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: false } }));
        return;
      }
      if (logicalMessage?.kind === "QUERY") {
        try {
          const recalled = await root.dialogueKnowledge?.queryLogicalProposition?.(logicalMessage);
          const match = recalled?.match || null;
          if (match) {
            const speaker = match.source?.speaker === "user" ? "ты" : "в разговоре";
            respond("Да. Ранее " + speaker + " сообщал мне, что " + logicalMessage.display + ". Это сохранённое сообщение, а не независимая проверка.");
          } else {
            respond("Я пока не нашла такого факта в наших разговорах. Значит, сейчас для меня это неизвестно.");
          }
          updateDiagnostic({ logicalLanguage: { ...logicalMessage, queryResult: match ? "reported_match" : "unknown" } });
        } catch (error) {
          console.warn("[Knowcraft assistant] Logical query failed:", error);
          respond("Не удалось проверить это по сохранённым сведениям.");
          updateDiagnostic({ logicalLanguage: { ...logicalMessage, queryError: String(error.message || error) } });
        }
        return;
      }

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
        const storedFacts = (summary?.facts || []).map(item => String(item.text || "").trim())
          .filter(Boolean);
        const essence = String(summary?.essence || "").trim()
          || storedFacts.slice(-2).join("; ");
        if (essence) {
          respond("Если кратко: " + essence.replace(/[.!?]+$/u, "") + ".");
        } else if (summary?.persistenceAvailable === false) {
          respond("Не удалось восстановить историю разговоров, поэтому я не могу достоверно пересказать её суть.");
        } else {
          respond("В сохранённой истории пока недостаточно содержательных сведений, чтобы кратко передать суть разговора.");
        }
        updateDiagnostic({ stage: "answered", memoryRecall: {
          scope: "persistent-browser-session",
          summaryAvailable: Boolean(essence),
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


      let semanticQuestion = classification.correctedText || understoodQuestion || question;
      if (classification.intent === "assistant_role") {
        const normalizedQuestion = String(understoodQuestion || classification.correctedText || "")
          .toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[?!.,;:]+/gu, "").replace(/\s+/gu, " ").trim();
        // Identity questions need the canonical ontology form so the fact
        // realizer can compose an answer from the verified assistant-role entry.
        semanticQuestion = /^(?:ты )?(?:и есть )?комплекс$/u.test(normalizedQuestion)
          ? "Кто такая Комплекс?"
          : String(understoodQuestion || classification.correctedText || "").trim() + " Комплекс";
      } else if (classification.intent === "identity") {
        semanticQuestion = "Кто такая Комплекс?";
      } else if (classification.intent === "player_identity") {
        semanticQuestion = "Кто я в Knowcraft?";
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
      const memoryDetails = memoryContext
        ? [memoryContext.topic ? "Текущая тема: " + memoryContext.topic : "",
            (memoryContext.facts || []).slice(-5).map(item => item.text).join(" "),
            (memoryContext.recent || []).slice(-4).map(turn => turn.role + ": " + turn.text).join(" ")]
            .filter(Boolean).join(" ")
        : "";
      // Keep the retrieval query faithful to the user's words. Context is a
      // separate input, not text appended to or substituted for the query.
      const searchQuestion = originalSearchQuestion;
      updateDiagnostic({
        stage: "searching",
        contextualQuestion: originalSearchQuestion,
        contextResolution,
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

      // Transitional conversational fallback. Do not add canned phrases or intent-to-string
      // branches here. Move conversational content generation into the semantic response
      // pipeline: use semantic intent/context, retrieve facts from the knowledge graph when
      // relevant, build an utterance plan, and realize it with GF/RGL. See
      // docs/assistant-response-generation.md.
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
        respond(root.factRealizer?.buildKnowledgeGapAnswer(question) || "Я пока не знаю ответа на этот вопрос.");
        return;
      }
      const verifiedAnswerText = responsePlan.answerText;
      if (!verifiedAnswerText) {
        updateDiagnostic({
          knowledgeDecision: "unknown",
          knowledgeEvidenceReason: "empty-verified-answer"
        });
        respond(root.factRealizer?.buildKnowledgeGapAnswer(question) || "Я пока не знаю ответа на этот вопрос.");
        return;
      }
      rememberAnswer(result, knowledge.entries.filter(entry => String(entry.id || "").startsWith("skill-")).map(entry => ({
        name: entry.answer?.split(".")[0] || entry.id.replace(/^skill-/, "")
      })));
      respond(verifiedAnswerText);
      await offerNextVerificationPrompt(result);
    } catch (error) {
      console.error("[Knowcraft assistant]", error);
      const failure = root.reportDiagnosticFailure?.(error, {
        stage: latestDiagnostic.stage || "assistant-processing"
      }) || describeProcessingFailure(error);
      updateDiagnostic({ error: failure.technicalDetails });
      if (currentRequest === requestId) {
        respond(failure.summary + " " + failure.userInstruction + " Код: " + failure.code + ".");
      }
    }
    };
    return;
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

  function respondForTask(taskRequestId, text, options = {}) {
    if (taskRequestId != null && taskRequestId === requestId
      && responseCollector?.requestId === taskRequestId) {
      respond(text, options);
    } else {
      respondOutsideCollector(text, options);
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

  intentDispatcher.register("stop_current_action", async (_intent, context) => {
    const gameAgent = window.KnowcraftGameAgent;
    if (context.isCurrentRequest?.(context.requestId) === false) return { cancelled: false, reason: "stale-request" };
    if (typeof gameAgent?.cancel !== "function") {
      respond("Команда остановки пока недоступна: игровой контроллер ещё не готов.");
      return { cancelled: false, reason: "agent-unavailable" };
    }
    const status = gameAgent.getStatus?.() || {};
    const hadActiveTask = commandExecutor.hasActiveTask()
      || Boolean(status.activeTask)
      || Number(status.queuedTasks || 0) > 0;
    try {
      await commandExecutor.cancel(gameAgent);
      if (context.isCurrentRequest?.(context.requestId) === false) return { cancelled: true, stale: true };
      respond(hadActiveTask
        ? "Остановила текущее действие робота и дождалась завершения остановки."
        : "Сейчас нет активных действий робота.");
      if (context.semanticMessage?.outcomes) {
        const outcome = context.semanticMessage.outcomes.actions?.find(item => item.id === "directive:stop-current-action");
        if (outcome) outcome.status = "completed";
        context.semanticMessage.outcomes.communication = { act: "confirm-stop", status: "completed" };
      }
      return { cancelled: true, hadActiveTask };
    } catch (error) {
      console.error("[Knowcraft assistant] Could not stop game agent:", error);
      respond("Не удалось остановить действия робота. " + String(error?.message || error));
      return { cancelled: false, reason: "cancel-failed" };
    }
  }, { label: "остановка текущего действия", minimumCertainty: "high" });

  intentDispatcher.register("mine", (intent, context) => commandExecutor.execute(
    {
      action: "mine",
      args: intent.execution?.args || {}
    },
    window.KnowcraftGameAgent,
    context.requestId,
    {
      compoundPart: false,
      isCurrentRequest: context.isCurrentRequest,
      planResponse: outcome => {
        const plan = root.responsePlanner?.planActionOutcome?.(intent, outcome) || null;
        if (plan && context.semanticMessage?.outcomes) {
          const actionOutcome = context.semanticMessage.outcomes.actions?.find(item => item.id === intent.id);
          if (actionOutcome) actionOutcome.status = "accepted";
          context.semanticMessage.outcomes.communication = {
            act: plan.act || "acknowledge-command",
            status: "completed"
          };
        }
        return plan;
      }
    }
  ), { label: "добыча ближайшего ресурса", minimumCertainty: "high" });

  async function handleQuestion(event) {
    const question = String(event.detail?.text || "").trim();
    if (!question) return;
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: true } }));
    const parts = root.splitCompoundQuestions?.(question) || [question];
    if (parts.length < 2) return handleSingleQuestion(event);

    const currentRequest = ++requestId;
    await root.conversationMemory?.ready;
    // Each part is recorded after correction by handleSingleQuestion().
    // Do not persist the uncorrected compound source as a parallel input.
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
    handleQuestion(event)
      .catch(error => {
        console.error("[Knowcraft assistant] Unhandled dialogue error:", error);
        const failure = root.reportDiagnosticFailure?.(error, { stage: "dialogue-dispatch" })
          || describeProcessingFailure(error, { stage: "dialogue-dispatch" });
        respond(failure.summary + " " + failure.userInstruction + " Код: " + failure.code + ".");
      })
      .finally(() => {
        // The thinking indicator belongs to the whole incoming turn, not to
        // individual response branches. Always release it, including silent
        // learning turns, compound-question collectors and early returns.
        window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", {
          detail: { thinking: false }
        }));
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
