(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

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
})();
