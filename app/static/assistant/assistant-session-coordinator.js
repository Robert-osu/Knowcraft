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
    
      async function handlePendingVerificationReply(value, dialogueIntent = null) {
        if (!pendingVerificationPrompt) return false;
        const text = String(value || "").trim();
        const prompt = pendingVerificationPrompt;
        if (dialogueIntent?.verificationReply === "verification_prompt_skip") {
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
        const semanticStance = {
          verification_prompt_supports: "supports",
          verification_prompt_refutes: "refutes",
          verification_prompt_unclear: "unclear"
        }[dialogueIntent?.verificationReply] || null;
        const stance = semanticStance || (hasRequirementMatch ? "unclear" : null);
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
  function rememberAnswer(result, skills) {
    if (!result?.entry) return;
    const entry = result.entry;
    const isOverview = entry.id === "player-skills-overview";
    const skillNames = Array.isArray(skills) ? skills.map(skill => String(skill.name || skill.id)) : [];
    const skillEntry = String(entry.id || "").startsWith("skill-");
    const matchedSkill = skillEntry
      ? skillNames.find(name => entry.questions?.some(question => question.includes(name))) || null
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

  const diagnosticHistory = [];
  let latestDiagnostic = {};
  let diagnosticStartedAt = 0;
  let diagnosticCompletedAt = 0;
  const diagnosticTimings = {};
  const monotonicNow = () => typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now() : Date.now();

  function publishDiagnosticTimings() {
    updateDiagnostic({
      timingsMs: { ...diagnosticTimings },
      totalElapsedMs: diagnosticStartedAt
        ? Math.round((monotonicNow() - diagnosticStartedAt) * 100) / 100
        : null
    });
  }

  function recordStageTiming(name, startedAt) {
    diagnosticTimings[name] = Math.round((monotonicNow() - startedAt) * 100) / 100;
    publishDiagnosticTimings();
  }

  function recordStageDuration(name, durationMs) {
    diagnosticTimings[name] = Math.round(Math.max(0, Number(durationMs) || 0) * 100) / 100;
    publishDiagnosticTimings();
  }

  let diagnosticStageTrace = [];
  let diagnosticStageStartedAt = 0;

  function updateDiagnostic(values) {
    const nextStage = typeof values?.stage === "string" ? values.stage : null;
    const currentStage = latestDiagnostic.stage || null;
    const now = monotonicNow();

    if (nextStage && nextStage !== currentStage) {
      if (!diagnosticStageTrace.length && currentStage) {
        diagnosticStageTrace.push({ stage: currentStage, durationMs: null });
        diagnosticStageStartedAt = now;
      } else if (diagnosticStageTrace.length) {
        diagnosticStageTrace[diagnosticStageTrace.length - 1].durationMs =
          Math.max(0, Math.round((now - diagnosticStageStartedAt) * 100) / 100);
      }
      diagnosticStageTrace.push({ stage: nextStage, durationMs: null });
      diagnosticStageStartedAt = now;
    } else if (!diagnosticStageTrace.length && currentStage) {
      diagnosticStageTrace.push({ stage: currentStage, durationMs: null });
      diagnosticStageStartedAt = now;
    }

    const previousActionResponseTrace = latestDiagnostic.actionResponseTrace || null;
    const nextActionResponseTrace = values?.actionResponseTrace || null;
    const previousActionDebugTrace = latestDiagnostic.actionDebugTrace || {};
    const nextActionDebugTrace = values?.actionDebugTrace || null;
    const previousCommunicativeDebugTrace = latestDiagnostic.communicativeDebugTrace || {};
    const nextCommunicativeDebugTrace = values?.communicativeDebugTrace || null;
    latestDiagnostic = {
      ...latestDiagnostic,
      ...values,
      ...(nextActionResponseTrace ? {
        actionResponseTrace: {
          ...(previousActionResponseTrace || {}),
          ...nextActionResponseTrace
        }
      } : {}),
      ...(nextActionDebugTrace ? {
        actionDebugTrace: { ...previousActionDebugTrace, ...nextActionDebugTrace }
      } : {}),
      ...(nextCommunicativeDebugTrace ? {
        communicativeDebugTrace: { ...previousCommunicativeDebugTrace, ...nextCommunicativeDebugTrace }
      } : {}),
      stageTrace: diagnosticStageTrace.map(item => ({ ...item }))
    };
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

  const systemDialogueDiagnosticEvents = [];
  function beginDialogueEventDiagnostic(detail) {
    const message = String(detail.reaction?.text || "").trim();
    const diagnosticKind = detail.diagnosticKind
      || (message ? "system-dialogue" : "user-action");
    if (!message && !detail.action?.action) return;
    diagnosticStartedAt = monotonicNow();
    diagnosticCompletedAt = 0;
    for (const key of Object.keys(diagnosticTimings)) delete diagnosticTimings[key];
    diagnosticStageTrace = [];
    diagnosticStageStartedAt = diagnosticStartedAt;
    systemDialogueDiagnosticEvents.length = 0;
    latestDiagnostic = {
      diagnosticKind,
      eventId: detail.eventId || null,
      trigger: detail.trigger || (diagnosticKind === "initial-greeting" ? "first-user-interaction" : "assistant-ui"),
      delayMs: Number(detail.delayMs) || 0,
      assistantReady: detail.assistantReady === true,
      greetingTiming: detail.greetingTiming && typeof detail.greetingTiming === "object"
        ? { ...detail.greetingTiming } : null,
      dialogueTurnId: detail.dialogueTurnId || null,
      userAction: detail.action || null,
      greeting: message, answer: message || "—", originalText: null, correctedText: null,
      semanticApplicability: "not-applicable", searchApplicability: "not-applicable",
      receivedAt: new Date().toISOString(),
      stage: diagnosticKind === "initial-greeting" ? "initial-greeting-scheduled"
        : message ? "system-dialogue-started" : "user-action-recorded",
      stageTrace: []
    };
    if (detail.action?.text) recordDiagnosticTurn("user", detail.action.text);
    if (message) recordDiagnosticTurn("assistant", message);
    updateDiagnostic({
      stage: diagnosticKind === "initial-greeting" ? "initial-greeting-dispatched"
        : message ? "system-dialogue-dispatched" : "user-action-recorded"
    });
  }

  window.addEventListener("knowcraft:assistant-dialogue-event", event => {
    beginDialogueEventDiagnostic(event.detail || {});
  });

  function recordSystemDialogueTts(event, name) {
    const kind = latestDiagnostic.diagnosticKind;
    const isSystemDialogue = ["initial-greeting", "system-dialogue"].includes(kind)
      && event.detail?.purpose === kind
      && (!latestDiagnostic.eventId || !event.detail?.dialogueEventId
        || latestDiagnostic.eventId === event.detail.dialogueEventId);
    const isCurrentRequest = Number.isInteger(latestDiagnostic.requestId)
      && event.detail?.requestId === latestDiagnostic.requestId;
    if (!isSystemDialogue && !isCurrentRequest) return;
    const detail = event.detail || {};
    const error = detail.error ? String(detail.error).slice(0, 500) : null;
    systemDialogueDiagnosticEvents.push({
      event: name, audioBytes: Number(detail.audioBytes) || null,
      error, occurredAt: new Date().toISOString(),
      performanceTime: Number.isFinite(detail.performanceTime) ? detail.performanceTime : null
    });
    if (isSystemDialogue && kind === "initial-greeting" && Number.isFinite(detail.performanceTime)) {
      const timing = { ...(latestDiagnostic.greetingTiming || {}) };
      const elapsed = Number.isFinite(timing.firstInteractionAt)
        ? Math.round(Math.max(0, detail.performanceTime - timing.firstInteractionAt)) : null;
      if (name === "synthesis-requested") timing.synthesisRequestedElapsedMs = elapsed;
      if (name === "synthesis-completed") {
        timing.synthesisCompletedElapsedMs = elapsed;
        timing.synthesisDurationMs = Number.isFinite(timing.synthesisRequestedAt)
          ? Math.round(Math.max(0, detail.performanceTime - timing.synthesisRequestedAt)) : null;
      }
      if (name === "playback-started") {
        timing.playbackStartedElapsedMs = elapsed;
        timing.audioReadyToPlaybackMs = Number.isFinite(timing.synthesisCompletedAt)
          ? Math.round(Math.max(0, detail.performanceTime - timing.synthesisCompletedAt)) : null;
      }
      if (name === "synthesis-requested") timing.synthesisRequestedAt = detail.performanceTime;
      if (name === "synthesis-completed") timing.synthesisCompletedAt = detail.performanceTime;
      updateDiagnostic({ greetingTiming: timing });
    }
    const cancelled = name === "playback-cancelled";
    const failed = Boolean(error);
    if (isSystemDialogue && (name === "playback-completed" || cancelled || failed)) diagnosticCompletedAt = monotonicNow();
    const prefix = isSystemDialogue
      ? (kind === "initial-greeting" ? "initial-greeting" : "system-dialogue")
      : "assistant-response";
    const ttsTrace = [...(latestDiagnostic.ttsTrace || []), {
      event: name, requestId: detail.requestId ?? null,
      audioBytes: Number(detail.audioBytes) || null, error,
      occurredAt: new Date().toISOString(),
      performanceTime: Number.isFinite(detail.performanceTime) ? detail.performanceTime : null
    }];
    updateDiagnostic({
      ...(isSystemDialogue ? {
        stage: failed ? prefix + "-tts-failed"
          : cancelled ? prefix + "-tts-cancelled"
            : name === "playback-started" ? prefix + "-playing"
              : name === "synthesis-completed" ? prefix + "-tts-ready"
                : name === "synthesis-requested" ? prefix + "-tts-requested" : prefix + "-tts-progress",
        answer: latestDiagnostic.greeting,
        totalElapsedMs: diagnosticCompletedAt ? Math.round((diagnosticCompletedAt - diagnosticStartedAt) * 100) / 100 : null
      } : {}),
      ttsError: error,
      ttsTrace
    });
  }
  window.addEventListener("knowcraft:assistant-speech-synthesis-requested", event => recordSystemDialogueTts(event, "synthesis-requested"));
  window.addEventListener("knowcraft:assistant-speech-synthesis-completed", event => recordSystemDialogueTts(event, "synthesis-completed"));
  window.addEventListener("knowcraft:assistant-speech-start", event => recordSystemDialogueTts(event, "playback-started"));
  window.addEventListener("knowcraft:assistant-speech-end", event => recordSystemDialogueTts(event,
    event.detail?.cancelled ? "playback-cancelled" : event.detail?.error ? "playback-failed" : "playback-completed"));

  root.getDiagnosticReport = function getDiagnosticReport() {
    const moduleNames = [
      "semanticMessage", "knowledgeService", "semanticCore", "intentDispatcher", "syntaxGenerator",
      "morphologyEngine", "syntaxParser", "gfRglAdapter", "commandExecutor"
    ];
    const missingModules = moduleNames.filter(name => !root[name]);
    if (typeof root.syntaxParser?.parse !== "function") missingModules.push("syntaxParser.parse");
    const latest = latestDiagnostic || {};
    const isInitialGreeting = latest.diagnosticKind === "initial-greeting";
    const isSystemDialogue = isInitialGreeting || latest.diagnosticKind === "system-dialogue";
    const isUserAction = latest.diagnosticKind === "user-action";
    const greetingTiming = latest.greetingTiming || {};
    const greetingTimingLine = isInitialGreeting ? [
      "От первого взаимодействия до отправки приветствия в TTS: " + String(greetingTiming.firstInteractionToDispatchMs ?? "—") + " мс",
      "  готовность Комплекса: " + String(greetingTiming.interactionToReadyMs ?? "—") + " мс",
      "  ожидание перед запуском: " + String(greetingTiming.scheduledWaitMs ?? "—") + " мс",
      "  синтез начат: " + String(greetingTiming.synthesisRequestedElapsedMs ?? "—") + " мс от первого взаимодействия",
      "  аудио готово: " + String(greetingTiming.synthesisCompletedElapsedMs ?? "—") + " мс от первого взаимодействия",
      "  воспроизведение началось: " + String(greetingTiming.playbackStartedElapsedMs ?? "—") + " мс от первого взаимодействия",
      "  ожидание после готовности аудио: " + String(greetingTiming.audioReadyToPlaybackMs ?? "—") + " мс",
      "  повторных планирований таймера: " + String(Math.max(0, Number(greetingTiming.scheduleCount || 0) - 1))
    ].join("\n") : null;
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
    const responseTrace = [
      latest.answerSource || latest.searchMethod || null,
      latest.responseDecision || null,
      latest.responseEpistemicStatus || null,
      latest.answerGenerationMethod || null,
      latest.answerQuestionType || null
    ].filter(Boolean).join(" · ") || "—";
    const factIds = latest.factProvenance || latest.answerProvenance || [];
    const validationStatus = latest.answerValidation?.status || null;
    const stageLabels = {
      received: "получено",
      corrected: "текст исправлен",
      "semantic-core": "Semantic Core",
      "intent-resolved": "намерение определено",
      "intent-unresolved": "намерение не определено",
      "semantic-analysis-complete": "семантика построена",
      "knowledge-retrieval": "поиск знаний",
      "knowledge-result-ready": "поиск завершён",
      "response-planned": "ответ спланирован",
      "surface-realization": "формирование ответа",
      "answer-generated": "ответ сформирован",
      answered: "ответ отправлен",
      error: "ошибка",
      "knowledge-answer-error": "ошибка поиска ответа",
      "user-action-recorded": "действие пользователя зарегистрировано",
      "initial-greeting-scheduled": "приветствие запланировано",
      "initial-greeting-dispatched": "приветствие передано в TTS",
      "initial-greeting-tts-requested": "запрос синтеза приветствия",
      "initial-greeting-tts-ready": "аудио приветствия готово",
      "initial-greeting-playing": "воспроизведение приветствия",
      "initial-greeting-completed": "приветствие завершено",
      "initial-greeting-tts-failed": "ошибка TTS приветствия",
      "initial-greeting-tts-cancelled": "воспроизведение приветствия отменено",
      "initial-greeting-tts-progress": "воспроизведение приветствия",
      "system-dialogue-started": "системная реплика подготовлена",
      "system-dialogue-dispatched": "реплика передана в TTS",
      "system-dialogue-tts-requested": "запрос синтеза реплики",
      "system-dialogue-tts-ready": "аудио реплики готово",
      "system-dialogue-playing": "воспроизведение реплики",
      "system-dialogue-completed": "реплика завершена",
      "system-dialogue-tts-failed": "ошибка TTS реплики",
      "system-dialogue-tts-cancelled": "воспроизведение реплики отменено",
      "system-dialogue-tts-progress": "воспроизведение реплики"
    };
    const trace = (Array.isArray(latest.stageTrace) ? latest.stageTrace : [])
      .map((item, index, items) => {
        const duration = Number.isFinite(item.durationMs)
          ? item.durationMs
          : index === items.length - 1 && !diagnosticCompletedAt
            ? Math.max(0, Math.round((monotonicNow() - diagnosticStageStartedAt) * 100) / 100)
            : null;
        return (stageLabels[item.stage] || String(item.stage || "этап"))
          + (duration == null ? "" : " " + Math.round(duration) + "мс");
      }).join(" → ");
    const timings = Object.entries(latest.timingsMs || {})
      .filter(([, value]) => Number.isFinite(value))
      .map(([name, value]) => name + " " + Math.round(value) + "мс")
      .join(" · ");
    const embedding = root.__lastEmbeddingDiagnostics || null;
    const embeddingJobs = embedding?.byTask
      ? Object.values(embedding.byTask).map(item =>
        String(item.taskType || "unspecified") + "/" + String(item.priority || "interactive")
        + ": очередь " + Math.round(item.queueWaitMs || 0) + "мс"
        + ", round-trip " + Math.round(item.mainThreadRoundTripMs || 0) + "мс"
        + ", ONNX " + Math.round(item.sessionRunMs || 0) + "мс/" + Number(item.batchCount || 0) + " batch"
      )
      : [];
    const embeddingSummary = embedding ? [
      "запросов " + Number(embedding.requestCount || 0),
      "текстов " + Number(embedding.textCount || 0),
      "создание Worker " + Math.round(embedding.workerStartupMs || 0) + "мс",
      "суммарный round-trip задач " + Math.round(embedding.mainThreadRoundTripMs || 0) + "мс",
      "очередь суммарно " + Math.round(embedding.queueWaitMs || 0) + "мс",
      "runtime " + Math.round(embedding.runtimeLoadMs || 0) + "мс",
      "tokenizer " + Math.round(embedding.tokenizerLoadMs || 0) + "мс",
      "модель " + Math.round(embedding.sessionLoadMs || 0) + "мс",
      "токенизация " + Math.round(embedding.tokenizationMs || 0) + "мс",
      "ONNX " + Math.round(embedding.sessionRunMs || 0) + "мс/" + Number(embedding.batchCount || 0) + " batch",
      "постобработка " + Math.round(embedding.postprocessMs || 0) + "мс",
      embeddingJobs.length ? "задачи: " + embeddingJobs.join(" | ") : null
    ].filter(Boolean).join(" · ") : null;
    const errorSummary = failures
      ? [failures.code, failures.stage || latest.failedAtStage, failures.summary || failures.message]
          .filter(Boolean).join(" · ") || "есть (подробности во внутренней диагностике)"
      : "нет";
    const warningSummary = diagnosticReporter.getWarnings().map(item =>
      [item.code, item.stage, item.summary].filter(Boolean).join(": ")
    ).filter(Boolean);
    const semanticSummary = conciseAnalysis
      ? [
          conciseAnalysis.speechAct,
          conciseAnalysis.syntax?.status,
          conciseAnalysis.syntax?.category,
          conciseAnalysis.syntax?.construction,
          "неизвестных слов: " + String(conciseAnalysis.lexical.unknown),
          "неоднозначных: " + String(conciseAnalysis.lexical.ambiguous)
        ].filter(Boolean).join(" · ")
      : "нет";
    const answerBasis = [
      factIds.length ? "факты: " + factIds.slice(0, 5).join(", ") : null,
      latest.answerPlanType ? "план: " + latest.answerPlanType : null,
      validationStatus ? "проверка: " + validationStatus : null
    ].filter(Boolean).join(" · ") || "—";
    const debugTrace = latest.actionDebugTrace || {};
    const actionResponsePlanTrace = root.__lastActionResponsePlanTrace || null;
    const propositionRealizationDiagnostic = root.__lastPropositionRealizationDiagnostic || null;
    const debugTraceParts = [
      propositionRealizationDiagnostic
        ? "GF/RGL: " + JSON.stringify(propositionRealizationDiagnostic).slice(0, 1100)
        : null,
      actionResponsePlanTrace
        ? "выбор ответа: " + JSON.stringify(actionResponsePlanTrace).slice(0, 900)
        : null,
      debugTrace.semantic ? "ядро: " + String(debugTrace.semantic.speechAct || "—") + "/" + String(debugTrace.semantic.intent || "без action") + (debugTrace.semantic.predicate ? " (" + (typeof debugTrace.semantic.predicate === "string" ? debugTrace.semantic.predicate : JSON.stringify(debugTrace.semantic.predicate)) + ")" : "") : null,
      debugTrace.dispatch ? "dispatch: " + String(debugTrace.dispatch.route || "—") + "/" + String(debugTrace.dispatch.action || "—") + (debugTrace.dispatch.reason ? " [" + debugTrace.dispatch.reason + "]" : "") : null,
      debugTrace.handler ? "handler: " + String(debugTrace.handler.action || "—") + (debugTrace.handler.args ? " " + JSON.stringify(debugTrace.handler.args).slice(0, 100) : "") : null,
      debugTrace.executor ? "executor: " + String(debugTrace.executor.action || "—") + (debugTrace.executor.result ? " → " + String(debugTrace.executor.result) : "") : null,
      debugTrace.plan ? "план: " + String(debugTrace.plan.decision || debugTrace.plan.act || "—")
        + (debugTrace.plan.verb ? " [" + debugTrace.plan.verb + (debugTrace.plan.object ? " → " + debugTrace.plan.object : "") + "]" : "") : null,
      debugTrace.realization ? "реализация: " + String(debugTrace.realization.text || "текст не получен").slice(0, 100)
        + (debugTrace.realization.method ? " {" + debugTrace.realization.method + "}" : "")
        + (debugTrace.realization.complementCount != null ? " [complements:" + debugTrace.realization.complementCount + "]" : "")
        + (debugTrace.realization.typedSyntax ? " [VP:" + JSON.stringify(debugTrace.realization.typedSyntax).slice(0, 700) + "]" : "")
        + (debugTrace.realization.valencyFrames ? " [frames:" + JSON.stringify(debugTrace.realization.valencyFrames).slice(0, 300) + "]" : "")
        + (debugTrace.realization.suppliedComplements ? " [objects:" + JSON.stringify(debugTrace.realization.suppliedComplements).slice(0, 180) + "]" : "")
        + (debugTrace.realization.vpRealization ? " [VP-result:" + JSON.stringify(debugTrace.realization.vpRealization).slice(0, 700) + "]" : "")
        + (debugTrace.realization.complementRealizations?.length ? " [NP-result:" + JSON.stringify(debugTrace.realization.complementRealizations).slice(0, 900) + "]" : "") : null
    ].filter(Boolean);
    const debugTraceText = debugTraceParts.length ? debugTraceParts.join(" → ") : "—";
    const actionTrace = window.KnowcraftGameActionTrace;
    const latestCommandEvent = actionTrace?.getRecent?.(700)?.slice().reverse()
      .find(event => event.source === "command-executor" && event.requestId != null);
    const tracedRequestId = latestCommandEvent?.requestId ?? null;
    const gameActionEvents = tracedRequestId != null && typeof actionTrace?.getForRequest === "function"
      ? actionTrace.getForRequest(tracedRequestId, 650)
      : actionTrace?.getRecent?.(100) || [];
    const gameActionTraceText = gameActionEvents.length
      ? gameActionEvents.map(event => JSON.stringify(event)).join("\n")
      : tracedRequestId != null
        ? "для requestId=" + tracedRequestId + " событий нет"
        : "нет событий";
    const gameActionTraceHeader = tracedRequestId != null
      ? "Трассировка requestId=" + tracedRequestId + " (" + gameActionEvents.length + " событий):"
      : "Последние игровые события (" + gameActionEvents.length + "):";
    const communicativeTrace = latest.communicativeDebugTrace || {};
    const plannerResult = communicativeTrace["plan-result"] || {};
    const plannerStart = communicativeTrace["start"] || {};
    const contractDecision = plannerResult.contractDecision || null;
    const realizationResult = communicativeTrace["realization-result"] || {};
    const realizationSkipped = communicativeTrace["realization-skipped"] || {};
    const fallbackResult = communicativeTrace["fallback-result"] || {};
    const plannerSteps = Array.isArray(plannerResult.plannerSteps) ? plannerResult.plannerSteps : [];
    const socialInferenceStep = plannerSteps.find(item => item.stage === "social-inference") || {};
    const socialSituationStep = plannerSteps.find(item => item.stage === "social-situation") || {};
    const contentCandidatesStep = plannerSteps.find(item => item.stage === "content-candidates") || {};
    const plannerDetail = [
      socialInferenceStep.status ? "social:" + socialInferenceStep.status
        + (socialInferenceStep.responseAct ? "/" + socialInferenceStep.responseAct : "") : null,
      socialSituationStep.status ? "situation:" + socialSituationStep.status : null,
      contentCandidatesStep.selectedResponseAct
        ? "responseAct:" + contentCandidatesStep.selectedResponseAct
        : contentCandidatesStep.stage ? "responseAct:нет" : null,
      plannerResult.contractValidation?.valid === false
        ? "contract-invalid:" + (plannerResult.contractValidation.errors || []).join(",")
        : null
    ].filter(Boolean).join("; ");
    const communicativeTraceParts = [
      plannerStart.speechAct
        ? "ядро: " + String(plannerStart.speechAct) + "/" + String(plannerStart.intentAction || "без action")
          + (plannerStart.predicate ? " (" + (typeof plannerStart.predicate === "string" ? plannerStart.predicate : JSON.stringify(plannerStart.predicate)) + ")" : "")
          + (plannerStart.syntax?.status ? " [syntax:" + plannerStart.syntax.status
            + (plannerStart.syntax.reason ? "/" + plannerStart.syntax.reason : "") + "]" : "")
        : null,
      plannerResult.planAvailable != null
        ? "план: " + (plannerResult.planAvailable ? String(plannerResult.goal || "создан")
          : "не создан [" + String(plannerResult.plannerReason || "причина неизвестна") + "]")
          + (plannerDetail ? " {" + plannerDetail + "}" : "") : null,
      plannerResult.contractAvailable != null
        ? "контракт: " + (plannerResult.contractAvailable ? String(contractDecision || "без решения") : "отсутствует")
          + (plannerResult.contractReason ? " [" + plannerResult.contractReason + "]" : "")
        : null,
      realizationResult.generationMethod || realizationResult.text
        ? "реализация: " + String(realizationResult.text || "текст не получен")
          + (realizationResult.generationMethod ? " {" + realizationResult.generationMethod + "}" : "")
        : realizationSkipped.reason ? "реализация: пропущена [" + realizationSkipped.reason + "]" : null,
      fallbackResult.available != null
        ? "fallback: " + (fallbackResult.available ? "есть" : "нет")
          + (fallbackResult.strategy ? " [" + fallbackResult.strategy + "]" : "")
        : null,
      communicativeTrace.final
        ? "итог: " + String(communicativeTrace.final.decision || "—")
          + " [" + String(communicativeTrace.final.reason || "—") + "]"
        : null
    ].filter(Boolean);
    const communicativeTraceText = communicativeTraceParts.join(" → ") || "—";
    return [
      "Knowcraft / Комплекс — краткий диагностический отчёт",
      "Запрос: " + String(latest.originalText || latest.question || "—"),
      ...(isUserAction ? ["Тип события: действие пользователя (без речевого запроса)"] : []),
      ...(latest.userAction ? [
        "Действие пользователя: " + String(latest.userAction.text || latest.userAction.action || "—")
          + " [" + String(latest.userAction.action || "ui-action") + "]; запись диалога: "
          + String(latest.userAction.turnId || "не получен")
      ] : []),
      ...(isSystemDialogue ? [
        "Тип события: " + (isInitialGreeting ? "начальное приветствие Комплекса" : "системная реплика Комплекса") + " (без пользовательского запроса)",
        "Причина запуска: " + String(latest.trigger || "—")
          + (isInitialGreeting ? "; задержка: " + String(latest.delayMs ?? "—") + " мс; готовность: " + (latest.assistantReady ? "да" : "нет") : "")
          + "; запись диалога: " + String(latest.dialogueTurnId || "не получен"),
      ] : []),
      "Исправленный текст: " + String(latest.correctedText || conciseAnalysis?.correctedText || "—"),
      "Цепочка: " + (trace || String(latest.stage || "—")),
      "Отсутствующие модули: " + (missingModules.length ? missingModules.join(", ") : "нет"),
      "Семантика: " + (isSystemDialogue || isUserAction ? "не применимо — событие интерфейса" : semanticSummary),
      "Поиск и ответ: " + (isSystemDialogue || isUserAction ? "не применимо — обработка Semantic Core не запускалась" : responseTrace),
      "Основания: " + answerBasis,
      "Краткая трассировка действия: " + debugTraceText,
      "Краткая трассировка ответа: " + communicativeTraceText,
      "Подробная трассировка игровых действий — " + gameActionTraceHeader + "\n" + gameActionTraceText,
      "Ответ Комплекса: " + String(typeof latest.answer === "string" && latest.answer.trim() ? latest.answer : "—"),
      greetingTimingLine,
      ...(latest.ttsTrace?.length ? ["Трассировка TTS: " + latest.ttsTrace.map((item, index, items) => item.event
        + (index ? " +" + Math.max(0, Date.parse(item.occurredAt) - Date.parse(items[index - 1].occurredAt)) + "мс" : "")
        + (item.audioBytes ? " (" + item.audioBytes + " байт)" : "")
        + (item.error ? ": " + item.error : "")).join(" → ")] : []),
      ...(latest.ttsError ? ["Ошибка TTS: " + latest.ttsError] : []),
      ...(latest.eventId ? ["Идентификатор события: " + latest.eventId] : []),
      "Ошибки: " + errorSummary,
      "Предупреждения: " + (warningSummary.length ? warningSummary.join(" | ") : "нет"),
      timings ? "Замеры: " + timings : null,
      embeddingSummary ? "Эмбеддинги: " + embeddingSummary : null,
      root.__lastKnowledgeIndexDiagnostics
        ? "Семантический индекс: " + JSON.stringify(root.__lastKnowledgeIndexDiagnostics) : null,
      ...(latest.semanticCoreTimingsMs ? ["Этапы Semantic Core: " + Object.entries(latest.semanticCoreTimingsMs).map(([name, ms]) => name + "=" + ms + "мс").join(" → ")] : []),
      (isInitialGreeting ? "Время после регистрации приветствия: " : "Время ответа: ")
        + String(diagnosticStartedAt ? Math.round(((diagnosticCompletedAt || monotonicNow()) - diagnosticStartedAt) * 100) / 100 : latest.totalElapsedMs ?? "—") + " мс"
    ].filter(Boolean).join("\n");
  };

  function respond(text, options = {}) {
    const output = String(text ?? "");
    if (!output.trim()) {
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: false } }));
      updateDiagnostic({
        stage: "response-suppressed-empty",
        answer: null,
        responseDecision: "no-realization",
        responseDecisionReason: "empty-response-not-delivered"
      });
      console.warn("[Knowcraft assistant] Пустой ответ подавлен до записи в диалог и отправки TTS.");
      return;
    }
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
      diagnosticCompletedAt = monotonicNow();
      updateDiagnostic({
        answer: output,
        stage: "answered",
        totalElapsedMs: diagnosticStartedAt
          ? Math.round((diagnosticCompletedAt - diagnosticStartedAt) * 100) / 100
          : null,
        timingsMs: { ...diagnosticTimings }
      });
      root.freezeEmbeddingDiagnostics?.();
      return;
    }
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: false } }));
    root.conversationMemory?.addTurn("assistant", output, { act: options.act, topic: options.topic, socialRuleId: options.socialRuleId, socialStepId: options.socialStepId });
    if (!isProgress) {
      recordDiagnosticTurn("assistant", output);
      diagnosticCompletedAt = monotonicNow();
      updateDiagnostic({
        answer: output,
        stage: "answered",
        totalElapsedMs: diagnosticStartedAt
          ? Math.round((diagnosticCompletedAt - diagnosticStartedAt) * 100) / 100
          : null,
        timingsMs: { ...diagnosticTimings }
      });
      root.freezeEmbeddingDiagnostics?.();
    }
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-message", {
      detail: { text: output, requestId: turnController.getRequestId() }
    }));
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


  const knowledgeResponseHandler = root.createKnowledgeResponseHandler({
    root,
    window,
    turnController,
    respond,
    updateDiagnostic,
    monotonicNow,
    recordStageTiming,
    recordStageDuration,
    buildArgumentationThreadId,
    rememberAnswer,
    verificationDialogue
  });

  const discourseHandler = root.createDiscourseHandler({
    root,
    turnController,
    respond,
    updateDiagnostic,
    executeKnowledgeGapResearch: knowledgeResponseHandler.executeKnowledgeGapResearch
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
    recordStageDuration,
    recordDiagnosticTurn,
    diagnostics: {
      get latestDiagnostic() { return latestDiagnostic; },
      set latestDiagnostic(value) {
        latestDiagnostic = value || {};
        diagnosticCompletedAt = 0;
        diagnosticStageTrace = latestDiagnostic.stage
          ? [{ stage: latestDiagnostic.stage, durationMs: null }]
          : [];
        diagnosticStageStartedAt = monotonicNow();
        latestDiagnostic.stageTrace = diagnosticStageTrace.map(item => ({ ...item }));
      },
      get diagnosticStartedAt() { return diagnosticStartedAt; },
      set diagnosticStartedAt(value) { diagnosticStartedAt = value; },
      get handlerInvocation() { return handlerInvocation; },
      set handlerInvocation(value) { handlerInvocation = value; },
      diagnosticTimings
    },
    handlerInstanceId
  });

  // Runtime wiring is complete, but user input stays locked until the
  // game bootstrap finishes the first-use data warm-up.
  root.ready = false;

  // Prepare the single semantic index after the initial page workload settles.
  const scheduleKnowledgeIndexWarmup = () => {
    const prepare = () => {
      root.knowledgeService?.loadKnowledge?.()
        .then(knowledge => root.prepareKnowledgeSearch?.(knowledge, { priority: "background" }))
        .catch(error => console.warn("[Knowcraft assistant] Background knowledge index preparation failed:", error));
    };
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(prepare, { timeout: 2500 });
    } else {
      window.setTimeout(prepare, 1000);
    }
  };
  scheduleKnowledgeIndexWarmup();

  };
})();
