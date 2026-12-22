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

  window.addEventListener("knowcraft:assistant-semantic-analysis", event => {
    Promise.resolve(processSemanticAnalysis(event))
      .catch(error => {
        console.error("[Knowcraft assistant] Semantic analysis handler failed:", error);
        const detail = event.detail || {};
        if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
          respond("Не удалось завершить обработку сообщения: " + String(error?.message || error));
        }
      })
      .finally(() => {
        window.dispatchEvent(new CustomEvent("knowcraft:assistant-turn-complete", {
          detail: { requestId: event.detail?.requestId ?? null }
        }));
      });
  });

  async function processSemanticAnalysis(event) {
    const detail = event.detail || {};
    if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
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
      if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
        respond(question, { act: "question", topic: analysis.message?.context?.topic || null });
      }
      // respond() records the completed turn as "answered". Restore the
      // semantic decision stage afterwards so diagnostics retain the reason
      // this turn was routed to clarification rather than knowledge retrieval.
      updateDiagnostic({ stage: "semantic-clarification", clarification: {
        reason: ambiguousReference ? "unresolved-dialogue-reference" : "competing-core-roles",
        alternatives: unresolvedMeaning
      } });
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
        if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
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
        if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
          respond("Я распознала причинное утверждение, но не смогла сохранить его в граф знаний.");
        }
      }
      return;
    }

    if (analysis.intent?.action === "generate_communicative_response") {
      try {
        await discourseHandler.handleSemanticDiscourseResponse(analysis, detail);
      } catch (error) {
        console.error("[Knowcraft communicative response]", error);
        const failure = root.reportDiagnosticFailure?.(error, {
          stage: "communicative-response-generation"
        }) || diagnosticReporter.describeProcessingFailure(error);
        updateDiagnostic({
          stage: "communicative-response-error",
          error: failure.technicalDetails
        });
        if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
          respond(failure.summary + " " + failure.userInstruction + " Код: " + failure.code + ".");
        }
      }
      return;
    }

    const actionOutcomes = analysis.message?.outcomes?.actions || [];
    if (!actionOutcomes.length && analysis.discourse?.speechAct !== "Directive") {
      try {
        await knowledgeResponseHandler.handleSemanticKnowledgeQuestion(analysis, detail);
      } catch (error) {
        console.error("[Knowcraft knowledge response pipeline]", error);
        const failure = root.reportDiagnosticFailure?.(error, {
          stage: latestDiagnostic.stage || "knowledge-response-pipeline"
        }) || diagnosticReporter.describeProcessingFailure(error);
        updateDiagnostic({
          stage: "knowledge-response-error",
          failedAtStage: failure.stage,
          error: failure.technicalDetails
        });
        if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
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
        requestId: detail.requestId ?? turnController.getRequestId(),
        isCurrentRequest: value => turnController.isCurrent(value),
        analysis,
        semanticMessage: analysis.message || null
      });
      if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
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

  async function handleSingleQuestion(event) {
    const receivedText = String(event.detail?.text ?? "").trim();
    if (!receivedText) return;

    const receivedAt = new Date().toISOString();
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
      : turnController.beginRequest();
    updateDiagnostic({ requestId: currentRequest });

    // Correction creates the sole canonical input for every downstream stage.
    const correctionStartedAt = monotonicNow();
    const correction = typeof root.correctAssistantText === "function"
      ? await root.correctAssistantText(receivedText)
      : { text: receivedText, corrections: [] };
    recordStageTiming("textCorrection", correctionStartedAt);
    if (!turnController.isCurrent(currentRequest)) return;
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
    const analysisCompleted = new Promise(resolve => {
      const onComplete = completionEvent => {
        if (completionEvent.detail?.requestId !== currentRequest) return;
        window.removeEventListener("knowcraft:assistant-turn-complete", onComplete);
        resolve();
      };
      window.addEventListener("knowcraft:assistant-turn-complete", onComplete);
    });
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-corrected-message", {
      detail: {
        text: understoodQuestion,
        corrections: correction.corrections || [],
        requestId: currentRequest,
        receivedAt
      }
    }));
    // Keep compound-question collectors alive until the semantic route has
    // finished producing its response for this corrected part.
    await analysisCompleted;
    return;
  }

  const commandExecutor = root.createActionBindings({
    root,
    window,
    intentDispatcher,
    respond,
    turnController,
    updateDiagnostic
  });

  async function handleQuestion(event) {
    const question = String(event.detail?.text || "").trim();
    if (!question) return;
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: true } }));
    const parts = root.splitCompoundQuestions?.(question) || [question];
    if (parts.length < 2) return handleSingleQuestion(event);

    const currentRequest = turnController.beginRequest();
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
      if (!turnController.isCurrent(currentRequest)) return;
      const collector = { requestId: currentRequest, answers: [] };
      turnController.setResponseCollector(collector);
      try {
        await handleSingleQuestion({
          detail: { text: parts[index], compoundPart: true, requestId: currentRequest }
        });
      } finally {
        turnController.clearResponseCollector(collector);
      }
      const answer = collector.answers.filter(Boolean).join(" ");
      answers.push(answer || "Не удалось получить ответ на этот вопрос.");
    }

    if (!turnController.isCurrent(currentRequest)) return;
    const combined = answers.map((answer, index) => (index + 1) + ". " + answer).join("\n\n");
    respond(combined);
  }

  window.addEventListener("knowcraft:assistant-query", event => {
    handleQuestion(event)
      .catch(error => {
        console.error("[Knowcraft assistant] Unhandled dialogue error:", error);
        const failure = root.reportDiagnosticFailure?.(error, { stage: "dialogue-dispatch" })
          || diagnosticReporter.describeProcessingFailure(error, { stage: "dialogue-dispatch" });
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
