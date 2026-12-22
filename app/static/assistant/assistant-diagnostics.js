(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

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
})();
