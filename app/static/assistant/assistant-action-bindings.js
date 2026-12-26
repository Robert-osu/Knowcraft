(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createActionBindings = function createActionBindings({
    root: assistant, window: browserWindow, intentDispatcher, respond, turnController, updateDiagnostic
  }) {
    assistant.commandExecutor = assistant.commandExecutor || browserWindow.KnowcraftAssistant.commandExecutor;
    const commandExecutor = assistant.commandExecutor.create({
      respond,
      onInterrupted(detail = {}) {
        const playerInput = detail.reason === "player_input";
        if (playerInput) turnController.invalidate();
        updateDiagnostic({
          stage: playerInput ? "action-interrupted-by-player" : "action-cancelled",
          interruptionReason: detail.reason || "unknown",
          responseDecision: "no-realization"
        });
      }
    });
    function planActionOutcome(intent, context, outcome) {
      const plan = assistant.responsePlanner?.planActionOutcome?.(intent, outcome) || null;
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
              action: "stop_current_action", had_active_task: hadActiveTask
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
    }, { label: "остановка текущего действия", minimumCertainty: "high" });

    const labels = {
      mine: "добыча ближайшего ресурса",
      move_to: "перемещение к координатам",
      go_to_location: "переход к сохранённой точке",
      save_location: "сохранение текущей точки"
    };
    for (const action of Object.keys(labels)) {
      intentDispatcher.register(action, (intent, context) => commandExecutor.execute(
        { action, args: intent.execution?.args || {} },
        browserWindow.KnowcraftGameAgent,
        context.requestId,
        {
          compoundPart: Boolean(context.compoundPart),
          sequenceId: context.sequenceId || null,
          sequenceIndex: Number.isInteger(context.sequenceIndex) ? context.sequenceIndex : null,
          sequenceLength: Number.isInteger(context.sequenceLength) ? context.sequenceLength : null,
          goalPlanId: context.goalPlanId || null,
          isCurrentRequest: context.isCurrentRequest,
          planResponse: outcome => planActionOutcome(intent, context, outcome)
        }
      ), { label: labels[action], minimumCertainty: "high" });
    }
    return commandExecutor;
  };
})();
