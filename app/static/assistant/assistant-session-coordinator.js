(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  // Owns the assistant's shared session state, diagnostics, response policy,
  // subsystem wiring, topic identity, and idle-time knowledge warm-up.
root.createDiagnosticReporter = function createDiagnosticReporter({ updateDiagnostic, getLatestDiagnostic }) {
    const warnings = [];

    function describeProcessingFailure(error, context = {}) {
      const latestDiagnostic = getLatestDiagnostic() || {};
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
        code, stage, action: context.action || null, summary, userInstruction,
        technicalDetails: message,
        sourceLocation: context.fileName ? {
          fileName: String(context.fileName).slice(0, 500),
          line: Number(context.line) || null,
          column: Number(context.column) || null
        } : null,
        occurredAt: new Date().toISOString()
      };
    }

    function reportDiagnosticFailure(error, context = {}) {
      const failure = describeProcessingFailure(error, context);
      updateDiagnostic({ stage: "error", failedAtStage: failure.stage, failure });
      return failure;
    }

    function reportDiagnosticWarning(error, context = {}) {
      const warning = describeProcessingFailure(error, context);
      warnings.push({ ...warning, severity: "degraded" });
      if (warnings.length > 20) warnings.shift();
      return warning;
    }

    window.addEventListener("error", event => {
      const failure = reportDiagnosticFailure(
        event.error || new Error(event.message || "Uncaught browser error"),
        {
          stage: "window-error", fileName: event.filename || null,
          line: Number(event.lineno) || null, column: Number(event.colno) || null
        }
      );
      updateDiagnostic({ runtimeFailure: failure });
    });

    window.addEventListener("unhandledrejection", event => {
      const failure = reportDiagnosticFailure(
        event.reason instanceof Error ? event.reason : new Error(String(event.reason || "Unhandled promise rejection")),
        { stage: "unhandled-rejection" }
      );
      updateDiagnostic({ runtimeFailure: failure });
    });

    root.reportDiagnosticFailure = reportDiagnosticFailure;
    root.reportDiagnosticWarning = reportDiagnosticWarning;
    return { describeProcessingFailure, getWarnings: () => warnings };
  };

root.createTurnController = function createTurnController() {
    let requestId = 0;
    let responseCollector = null;
    let currentTurnAllowsResponse = true;

    return Object.freeze({
      beginRequest() { requestId += 1; return requestId; },
      invalidate() { requestId += 1; return requestId; },
      getRequestId() { return requestId; },
      isCurrent(value) { return value === requestId; },
      getResponseCollector() { return responseCollector; },
      setResponseCollector(value) { responseCollector = value || null; return responseCollector; },
      clearResponseCollector(expected) {
        if (responseCollector === expected) responseCollector = null;
      },
      allowsResponse() { return currentTurnAllowsResponse; },
      setResponseAllowed(value) { currentTurnAllowsResponse = value !== false; }
    });
  };

root.createVerificationDialogue = function createVerificationDialogue({
    root,
    turnController,
    respond,
    updateDiagnostic,
    isTrainingModeEnabled
  }) {
    let pendingVerificationPrompt = null;
    let verifiedAnswerTurnCount = 0;
    let lastVerificationPromptTurn = 0;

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
          || turnController.getResponseCollector() || pendingVerificationPrompt) return;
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

    return Object.freeze({
      handlePendingVerificationReply,
      offerNextVerificationPrompt
    });
  };

root.createIntentBindings = function createIntentBindings({ root, respond, updateDiagnostic }) {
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
            updateDiagnostic({
              stage: "intent-unresolved",
              responseDecision: "no-realization",
              responseDecisionReason: "semantic-core-did-not-produce-a-supported-intent"
            });
          }
          return { reason: "intent-unresolved" };
        },
        onUnsupported(intent, context) {
          if (context.isCurrentRequest?.(context.requestId) !== false) {
            updateDiagnostic({
              stage: "intent-unsupported",
              responseDecision: "no-realization",
              unsupportedAction: intent.action || null
            });
          }
          return { action: intent.action };
        },
        onRoute(destination, context) {
          if (context.isCurrentRequest?.(context.requestId) === false) return;
          if (destination.action === "mine" || destination.action === "stop_current_action") return;
          updateDiagnostic({
            stage: "intent-routed",
            responseDecision: "awaiting-action-result",
            routedAction: destination.action || null
          });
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

    return intentDispatcher;
  };

  root.createAssistantSessionCoordinator = function createAssistantSessionCoordinator() {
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

  };
})();
