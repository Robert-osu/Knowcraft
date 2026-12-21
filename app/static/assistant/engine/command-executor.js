(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function create(options = {}) {
    const respond = typeof options.respond === "function" ? options.respond : () => {};
    const respondForTask = typeof options.respondForTask === "function"
      ? options.respondForTask : (_requestId, message) => respond(message);
    const onInterrupted = typeof options.onInterrupted === "function"
      ? options.onInterrupted : () => {};
    let activeTaskId = null;
    let activeTaskAction = null;
    let activeTaskTypes = null;
    let activeRequestId = null;

    function clearActiveTask() {
      activeTaskId = null;
      activeTaskAction = null;
      activeTaskTypes = null;
      activeRequestId = null;
    }

    async function cancel(gameAgent) {
      if (typeof gameAgent?.cancel !== "function") {
        throw new Error("Команда остановки пока недоступна: игровой контроллер ещё не готов.");
      }
      const result = await gameAgent.cancel();
      clearActiveTask();
      return result;
    }

    async function waitForCompoundTask(gameAgent, task, currentRequest, isCurrentRequest) {
      if (!task?.taskId || typeof gameAgent.waitForIdle !== "function") return;
      await gameAgent.waitForIdle();
      if (!isCurrentRequest(currentRequest)) return;
    }

    async function realizeResponse(responsePlan) {
      if (!responsePlan) return null;
      const generated = responsePlan.communicativePlan
        ? await root.utterancePlanner?.realizeCommunicativePlan?.(responsePlan.communicativePlan)
        : null;
      return generated?.text || responsePlan.text || null;
    }

    async function execute(command, gameAgent, currentRequest, context = {}) {
      if (!command || typeof gameAgent?.submitTask !== "function") {
        respond("Игровой исполнитель пока не готов. Попробуй повторить команду после загрузки мира.");
        return;
      }

      try {
        if (command.action === "save_location") {
          if (typeof gameAgent.saveLocation !== "function") {
            respond("Сохранение координат пока недоступно.");
            return;
          }
          const task = gameAgent.saveLocation(command.args?.name);
          activeTaskId = task.taskId;
          activeTaskAction = command.action;
          activeRequestId = currentRequest;
          respond("Сохраняю текущие координаты под именем «" + command.args.name + "»…");
          if (context.compoundPart) {
            await waitForCompoundTask(gameAgent, task, currentRequest, context.isCurrentRequest);
          }
          return;
        }

        if (command.action === "move_to" || command.action === "go_to_location") {
          await cancel(gameAgent);
          if (!context.isCurrentRequest(currentRequest)) return;
          const task = gameAgent.submitTask(command.action, command.args || {});
          activeTaskId = task.taskId;
          activeTaskAction = command.action;
          activeRequestId = currentRequest;
          if (command.action === "move_to") {
            respond("Прокладываю путь к координатам " + command.args.x + ", " + command.args.y + "…");
          } else {
            respond("Ищу точку «" + command.args.name + "» и прокладываю маршрут…");
          }
          if (context.compoundPart) {
            await waitForCompoundTask(gameAgent, task, currentRequest, context.isCurrentRequest);
          }
          return;
        }

        if (command.action === "mine") {
          const runtimeStatus = gameAgent.getStatus?.() || {};
          const requestedTypes = [...new Set(command.args?.types || [])].sort();
          const sameTrackedMining = activeTaskId != null && activeTaskAction === "mine"
            && JSON.stringify(requestedTypes) === JSON.stringify(activeTaskTypes || []);
          const miningAlreadyActive = sameTrackedMining
            || (activeTaskId == null && runtimeStatus.activeTask?.action === "mine");
          if (miningAlreadyActive) {
            const responsePlan = context.planResponse?.({
              accepted: true,
              alreadyActive: true,
              task: { taskId: activeTaskId || runtimeStatus.activeTask?.id || null },
              command
            });
            const responseText = await realizeResponse(responsePlan);
            respond(responseText || "Я уже выполняю эту задачу. Продолжаю.", {
              act: responsePlan?.act || "action-status",
              topic: "gameplay"
            });
            return;
          }
          if (typeof gameAgent.submitTask !== "function") {
            respond("Команда добычи пока недоступна: игровой исполнитель не принимает задачи.");
            return;
          }
          // Replace the previous autonomous task before submitting another one.
          await cancel(gameAgent);
          if (!context.isCurrentRequest(currentRequest)) return;
          const types = command.args?.types;
          if (!Array.isArray(types) || !types.length
            || types.some(type => type !== "crystal" && type !== "rock")) {
            respond("Не удалось определить допустимые типы ресурсов для добычи.");
            return;
          }
          const task = gameAgent.submitTask("mine", { types });
          activeTaskId = task.taskId;
          activeTaskAction = "mine";
          activeTaskTypes = [...new Set(types)].sort();
          activeRequestId = currentRequest;
          // Acknowledge only after the bridge accepted the task and returned its task id.
          const responsePlan = context.planResponse?.({
            accepted: true,
            task,
            command
          });
          const responseText = await realizeResponse(responsePlan);
          respond(responseText || "Приняла команду. Игровая задача поставлена в очередь.", {
            act: responsePlan?.act || "action-acknowledgement",
            topic: "gameplay"
          });
          if (context.compoundPart) {
            await waitForCompoundTask(gameAgent, task, currentRequest, context.isCurrentRequest);
          }
          return;
        }

        respond("Я распознала команду, но пока не умею выполнять это действие.");
      } catch (error) {
        console.error("[Knowcraft assistant] Game command failed:", error);
        const failure = root.reportDiagnosticFailure?.(error, {
          stage: "command-execution", action: command.action
        });
        respond(failure
          ? failure.summary + " " + failure.userInstruction + " Код: " + failure.code + "."
          : "Не получилось запустить действие. Проверь, что игровой мир загружен, и повтори команду.");
      }
    }

    function handleStatus(event) {
      const status = event.detail || {};
      if (activeTaskId == null) return;

      const result = status.lastResult;
      if (result?.taskId === activeTaskId) {
        const taskRequestId = activeRequestId;
        clearActiveTask();
        const details = result.result || {};
        if (result.action === "mine" && details.mined) {
          respondForTask(taskRequestId, "Готово! Ресурс добыт.", {
            act: "action-completion", topic: "gameplay"
          });
        } else if ((result.action === "move_to" || result.action === "go_to_location") && details.reached) {
          const movement = details.movement || details;
          const location = details.location;
          const destination = movement.destination || (location
            ? { x: location.tileX, y: location.tileY }
            : details.destination);
          const label = result.action === "go_to_location"
            ? "«" + (location?.name || "сохранённой точке") + "»"
            : destination.x + ", " + destination.y;
          const stoppingAt = movement.stoppingAt;
          const stoppedAdjacent = stoppingAt && destination
            && (stoppingAt.x !== destination.x || stoppingAt.y !== destination.y);

          if (stoppedAdjacent) {
            const actualPosition = stoppingAt.x + ", " + stoppingAt.y;
            respondForTask(taskRequestId, "Точка " + label + " занята или недоступна. Я подошла к ней и остановилась рядом, на координатах " + actualPosition + ".");
          } else {
            respondForTask(taskRequestId, "Я пришла к точке " + label + ".");
          }
        } else if (result.action === "save_location" && details.saved) {
          const point = details.location;
          respondForTask(taskRequestId, "Запомнила «" + point.name + "»: координаты " + point.tileX + ", " + point.tileY + ". Точка сохранена для этого мира.");
        } else {
          respondForTask(taskRequestId, "Действие завершилось, но я не смогла подтвердить результат.");
        }
        return;
      }

      const failure = status.lastError;
      if (failure?.taskId === activeTaskId) {
        const taskRequestId = activeRequestId;
        clearActiveTask();
        const diagnostic = root.reportDiagnosticFailure?.(new Error(failure.message || "Task failed"), {
          stage: "command-task", action: failure.action || null
        });
        respondForTask(taskRequestId, diagnostic
          ? diagnostic.summary + " " + diagnostic.userInstruction + " Код: " + diagnostic.code + "."
          : "Не удалось выполнить команду. Проверь, что цель доступна, и повтори действие.", {
            act: "action-failure", topic: "gameplay"
          });
      }
    }

    function handleInterrupted() {
      if (activeTaskId == null) return;
      clearActiveTask();
      onInterrupted();
    }

    window.addEventListener("knowcraft:agent-status", handleStatus);
    window.addEventListener("knowcraft:agent-interrupted", handleInterrupted);

    return Object.freeze({
      execute,
      cancel,
      hasActiveTask: () => activeTaskId != null,
      destroy() {
        window.removeEventListener("knowcraft:agent-status", handleStatus);
        window.removeEventListener("knowcraft:agent-interrupted", handleInterrupted);
        clearActiveTask();
      }
    });
  }

  root.commandExecutor = Object.freeze({ create });
})();
