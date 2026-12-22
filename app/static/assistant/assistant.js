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
  const turnController = root.createTurnController();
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

  const diagnosticReporter = root.createDiagnosticReporter({
    updateDiagnostic,
    getLatestDiagnostic: () => latestDiagnostic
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
      "morphologyEngine", "syntaxParser", "gfRglAdapter", "commandExecutor"
    ];
    const missingModules = moduleNames.filter(name => !root[name]);
    if (typeof root.syntaxParser?.parse !== "function") missingModules.push("syntaxParser.parse");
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
        category: analysis.syntax.category || null,
        construction: analysis.syntax.construction || null,
        predicate: analysis.syntax.predicate?.lemma || undefined,
        object: analysis.syntax.object?.lemma || undefined,
        parser: analysis.message?.syntax?.parser || null,
        parseCount: analysis.message?.syntax?.parses?.length || 0,
        semanticRoles: analysis.message?.syntax?.semanticRoles || [],
        diagnostics: analysis.message?.syntax?.diagnostics || analysis.syntax.diagnostics || [],
        unconsumedTokenIndexes: analysis.message?.syntax?.unconsumedTokenIndexes || []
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
      "Предупреждения: " + (diagnosticReporter.getWarnings().length
        ? JSON.stringify(diagnosticReporter.getWarnings().map(item => ({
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
    if (isTrainingModeEnabled() && !turnController.allowsResponse()) {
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
    const activeCollector = turnController.getResponseCollector();
    if (activeCollector && activeCollector.requestId === turnController.getRequestId()) {
      activeCollector.answers.push(output);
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

  const verificationDialogue = root.createVerificationDialogue({
    root,
    turnController,
    respond,
    updateDiagnostic,
    isTrainingModeEnabled
  });

  const intentDispatcher = root.createIntentBindings({
    root,
    respond,
    updateDiagnostic
  });


  const discourseHandler = root.createDiscourseHandler({
    root,
    turnController,
    respond,
    updateDiagnostic
  });

  const knowledgeResponseHandler = root.createKnowledgeResponseHandler({
    root,
    window,
    turnController,
    respond,
    updateDiagnostic,
    monotonicNow,
    recordStageTiming,
    buildArgumentationThreadId,
    isLiveViewCountQuestion,
    buildUnverifiedCandidate,
    rememberAnswer,
    verificationDialogue,
    pendingAnswerState: {
      get value() { return pendingUnverifiedAnswer; },
      set value(value) { pendingUnverifiedAnswer = value; }
    }
  });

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

  window.addEventListener("knowcraft:assistant-semantic-analysis-error", event => {
    const detail = event.detail || {};
    if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
    const message = String(detail.message || "неизвестная ошибка");
    updateDiagnostic({
      stage: "semantic-analysis-error",
      semanticAnalysisError: message
    });
    respond("Не удалось выполнить текущий этап семантического анализа: " + message);
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-turn-complete", {
      detail: { requestId: detail.requestId ?? null }
    }));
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
          updateDiagnostic({
            responseDecision: "no-realization",
            responseDecisionReason: "unverified-dialogue-claim-could-not-be-safely-reconstructed"
          });
          return true;
        }
      }
      if (!answer) {
        updateDiagnostic({
          responseDecision: "no-realization",
          responseDecisionReason: "stored-dialogue-claim-could-not-be-reconstructed"
        });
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
    updateDiagnostic({
      stage: "unverified-disclosure-declined",
      knowledgeDecision: "unverified-declined",
      knowledgeEvidenceReason: "user-declined-unverified-disclosure",
      pendingUnverifiedEntryId: pending.entryId,
      responseDecision: "no-realization"
    });
    return true;
  }

  const commandExecutor = root.createActionBindings({
    root,
    window,
    intentDispatcher,
    respond,
    turnController,
    updateDiagnostic
  });

  root.createConversationTurnRuntime({
    root,
    window,
    turnController,
    respond,
    updateDiagnostic,
    diagnosticReporter,
    verificationDialogue,
    intentDispatcher,
    discourseHandler,
    knowledgeResponseHandler,
    monotonicNow,
    recordStageTiming,
    recordDiagnosticTurn,
    diagnostics: {
      get latestDiagnostic() { return latestDiagnostic; },
      set latestDiagnostic(value) { latestDiagnostic = value; },
      get diagnosticStartedAt() { return diagnosticStartedAt; },
      set diagnosticStartedAt(value) { diagnosticStartedAt = value; },
      get handlerInvocation() { return handlerInvocation; },
      set handlerInvocation(value) { handlerInvocation = value; },
      diagnosticTimings
    },
    handlerInstanceId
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
