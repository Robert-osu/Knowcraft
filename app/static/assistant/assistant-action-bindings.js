(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createActionBindings = function createActionBindings({
    root: assistant,
    window: browserWindow,
    intentDispatcher,
    respond,
    turnController,
    updateDiagnostic
  }) {
    assistant.commandExecutor = assistant.commandExecutor || browserWindow.KnowcraftAssistant.commandExecutor;
    const commandExecutor = assistant.commandExecutor.create({
      respond,
      onInterrupted() {
        turnController.invalidate();
        updateDiagnostic({
          stage: "action-interrupted-by-player",
          responseDecision: "no-realization"
        });
      }
    });

    intentDispatcher.register("stop_current_action", async (_intent, context) => {
      const gameAgent = browserWindow.KnowcraftGameAgent;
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
      browserWindow.KnowcraftGameAgent,
      context.requestId,
      {
        compoundPart: false,
        isCurrentRequest: context.isCurrentRequest,
        planResponse: outcome => {
          const plan = assistant.responsePlanner?.planActionOutcome?.(intent, outcome) || null;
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

    return commandExecutor;
  };
})();