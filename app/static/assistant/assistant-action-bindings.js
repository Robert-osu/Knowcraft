(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createActionBindings = function createActionBindings({
    root: assistant, window: browserWindow, intentDispatcher, respond, turnController, updateDiagnostic
  }) {
    assistant.commandExecutor = assistant.commandExecutor || browserWindow.KnowcraftAssistant.commandExecutor;
    const commandExecutor = assistant.commandExecutor.create({
      respond,
      updateDiagnostic,
      onInterrupted(detail = {}) {
        const playerInput = detail.reason === "player_input";
        if (playerInput) {
          const action = detail.action || null;
          const text = action === "mine"
            ? "Остановила добычу по твоему вводу."
            : action === "move_to" || action === "go_to_location"
              ? "Остановила движение по твоему вводу."
              : "Остановила текущее действие по твоему вводу.";
          // Deliver the interruption notice before invalidating the old turn.
          // Player control still cancels the task immediately; this is only a
          // short acknowledgement and must not resume or replace the action.
          respond(text, { act: "action-interrupted", topic: "gameplay" });
          updateDiagnostic({
            stage: "action-interruption-response-delivered",
            interruptionReason: detail.reason,
            interruptedAction: action,
            taskId: detail.task_id || null,
            responseDecision: "confirmed-player-interruption",
            responseText: text
          });
          turnController.invalidate();
          return;
        }
        updateDiagnostic({
          stage: "action-cancelled",
          interruptionReason: detail.reason || "unknown",
          interruptedAction: detail.action || null,
          responseDecision: "no-realization"
        });
      }
    });
    function planActionOutcome(intent, context, outcome) {
      console.info("[Knowcraft action-trace] response-plan-start", { intent: intent ? { id: intent.id || null, action: intent.action || null, predicate: intent.predicate || null, execution: intent.execution || null } : null, outcome: outcome || null, context: { requestId: context?.requestId ?? null, compoundPart: Boolean(context?.compoundPart), sequenceId: context?.sequenceId || null } });
      const plan = assistant.responsePlanner?.planActionOutcome?.(intent, outcome, context) || null;
      console.info("[Knowcraft action-trace] response-plan-result", { available: Boolean(assistant.responsePlanner?.planActionOutcome), plan: plan ? { decision: plan.decision || null, act: plan.act || null, action: plan.action || null, communicativePlan: plan.communicativePlan || null, responseContract: plan.communicativeResponseContract || null } : null });
      const proposition = plan?.communicativePlan?.content?.proposition || null;
      updateDiagnostic({ actionDebugTrace: { plan: {
        decision: plan?.decision || null, act: plan?.act || null, action: plan?.action || null,
        responseAct: plan?.communicativePlan?.responseAct || null,
        verb: proposition?.verb?.lemma || null,
        object: proposition?.object?.name || proposition?.complements?.[0]?.value?.name || null,
        features: proposition?.features || null
      } } });
      updateDiagnostic({
        actionResponseTrace: {
          phase: "planned",
          intent: intent || null,
          execution: outcome || null,
          decision: plan?.decision || null,
          communicativePlan: plan?.communicativePlan || null,
          responseContract: plan?.communicativeResponseContract || null
        }
      });
      if (plan && context.semanticMessage?.outcomes) {
        const actionOutcome = context.semanticMessage.outcomes.actions?.find(item => item.id === intent.id);
        if (actionOutcome) actionOutcome.status = outcome.completed ? "completed" : outcome.accepted ? "accepted" : "rejected";
        context.semanticMessage.outcomes.communication = {
          act: plan.act || (outcome.completed ? "confirm-action-completion" : "acknowledge-command"),
          status: "completed"
        };
      }
      return plan;
    }
    intentDispatcher.register("stop_current_action", async (_intent, context) => {
      const gameAgent = browserWindow.KnowcraftGameAgent;
      if (context.isCurrentRequest?.(context.requestId) === false) return { cancelled: false, reason: "stale-request" };
      if (typeof gameAgent?.cancel !== "function") {
        respond("Команда остановки пока недоступна: игровой контроллер ещё не готов.");
        return { cancelled: false, reason: "agent-unavailable" };
      }
      const status = gameAgent.getStatus?.() || {};
      const hadActiveTask = commandExecutor.hasActiveTask() || Boolean(status.activeTask) || Number(status.queuedTasks || 0) > 0;
      try {
        await commandExecutor.cancel(gameAgent, "assistant-stop-command");
        const activePlan = assistant.conversationMemory?.getGoalPlan?.();
        if (activePlan?.id === context.goalPlanId) {
          try {
            await assistant.conversationMemory?.updateGoalPlanStep?.("execute-action", "running", {
              action: "stop_current_action"
            });
            await assistant.conversationMemory?.finishGoalPlan?.("completed", {
              action: "stop_current_action", had_active_task: hadActiveTask, result: { stopped: true, had_active_task: hadActiveTask }, verification: { status: "verified", method: "stop-command-result" }
            });
          } catch (error) {
            console.warn("[Knowcraft goal plan] Stop action completed but its plan could not be persisted:", error);
          }
        }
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
    }, {
      label: "остановка текущего действия",
      description: "Прервать выполняемое или ожидающее действие робота.",
      capability: "task-control",
      validateArguments: () => true,
      sequenceAllowed: false,
      minimumCertainty: "high"
    });

    function registerAction(definition) {
      if (!definition || typeof definition.id !== "string" || !definition.id.trim()
        || typeof definition.execute !== "function"
        || typeof definition.validateArguments !== "function") {
        throw new TypeError("An action requires id, execute and validateArguments.");
      }
      const id = definition.id.trim();
      return intentDispatcher.register(id, (intent, context) => definition.execute({
        intent,
        args: intent.execution?.args || {},
        context,
        gameAgent: browserWindow.KnowcraftGameAgent,
        commandExecutor,
        respond,
        planOutcome: outcome => planActionOutcome(intent, context, outcome)
      }), {
        label: definition.label || id,
        minimumCertainty: definition.minimumCertainty || "high",
        description: definition.description || "",
        capability: definition.capability || "",
        requiredArguments: definition.requiredArguments || [],
        validateArguments: definition.validateArguments,
        sequenceAllowed: definition.sequenceAllowed !== false
      });
    }

    assistant.registerAction = registerAction;
    assistant.getAvailableActions = () => intentDispatcher.listActions();

    const gameActions = [
      {
        id: "mine",
        label: "добыча ближайшего ресурса",
        description: "Найти доступный ресурс, добыть его и подтвердить получение.",
        capability: "resource-gathering",
        requiredArguments: [{ role: "target", required: false }],
        validateArguments: args => Array.isArray(args.types) && args.types.length > 0
          && args.types.every(type => type === "crystal" || type === "rock")
      },
      {
        id: "move_to",
        label: "перемещение к координатам",
        description: "Переместить робота к целочисленным координатам мира.",
        capability: "movement",
        requiredArguments: [{ role: "destination", required: true, shape: "integer-coordinate-pair" }],
        validateArguments: args => Number.isSafeInteger(args.x) && Number.isSafeInteger(args.y)
      },
      {
        id: "go_to_location",
        label: "переход к сохранённой точке",
        description: "Переместить робота к ранее сохранённой именованной точке.",
        capability: "movement",
        requiredArguments: [{ role: "location", required: true, shape: "saved-location-name" }],
        validateArguments: args => typeof args.name === "string" && Boolean(args.name.trim())
      },
      {
        id: "save_location",
        label: "сохранение текущей точки",
        description: "Сохранить текущие координаты робота под заданным именем.",
        capability: "world-memory",
        requiredArguments: [{ role: "name", required: true, shape: "location-name" }],
        validateArguments: args => typeof args.name === "string" && Boolean(args.name.trim())
      }
    ];

    for (const definition of gameActions) {
      registerAction({
        ...definition,
        execute: ({ intent, args, context, gameAgent, planOutcome }) => {
          console.info("[Knowcraft action-trace] action-handler-enter", { actionId: intent?.action || intent?.id || null, intent: intent ? { id: intent.id || null, action: intent.action || null, status: intent.status || null, execution: intent.execution || null } : null, args: args || null, requestId: context?.requestId ?? null, hasGameAgent: Boolean(gameAgent), hasSubmitTask: typeof gameAgent?.submitTask === "function" });
          updateDiagnostic({ actionDebugTrace: { handler: { action: intent?.action || intent?.id || null, args: args || null, gameAgent: Boolean(gameAgent), submitTask: typeof gameAgent?.submitTask === "function" } } });
          return commandExecutor.execute(
            { action: intent.action, args },
            gameAgent,
            context.requestId,
            {
              compoundPart: Boolean(context.compoundPart),
              sequenceId: context.sequenceId || null,
              sequenceIndex: Number.isInteger(context.sequenceIndex) ? context.sequenceIndex : null,
              sequenceLength: Number.isInteger(context.sequenceLength) ? context.sequenceLength : null,
              goalPlanId: context.goalPlanId || null,
              isCurrentRequest: context.isCurrentRequest,
              planResponse: planOutcome
            }
          );
        }
      });
    }
    return commandExecutor;
  };
})();
