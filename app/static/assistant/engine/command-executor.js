(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function create(options = {}) {
    const respond = typeof options.respond === "function" ? options.respond : () => {};
    const onInterrupted = typeof options.onInterrupted === "function" ? options.onInterrupted : () => {};
    let activeTaskId = null, activeTaskAction = null, activeTaskTypes = null;
    let activeTaskRequest = null, activeTaskIsCurrentRequest = null, activeTaskAwaitingResult = false;

    function clearActiveTask() {
      activeTaskId = null; activeTaskAction = null; activeTaskTypes = null;
      activeTaskRequest = null; activeTaskIsCurrentRequest = null; activeTaskAwaitingResult = false;
    }
    async function cancel(gameAgent) {
      if (typeof gameAgent?.cancel !== "function") throw new Error("Команда остановки пока недоступна: игровой контроллер ещё не готов.");
      const result = await gameAgent.cancel(); clearActiveTask(); return result;
    }
    function trackTask(task, action, requestId, context = {}) {
      if (!task?.taskId) throw new Error("Игровой агент не вернул идентификатор принятой задачи.");
      activeTaskId = task.taskId; activeTaskAction = action; activeTaskRequest = requestId;
      activeTaskIsCurrentRequest = context.isCurrentRequest;
      activeTaskAwaitingResult = Boolean(context.awaitingResult || context.compoundPart);
      return task;
    }
    async function waitForTaskOutcome(gameAgent, task, requestId, isCurrentRequest) {
      if (!task?.taskId || typeof gameAgent.waitForIdle !== "function" || typeof gameAgent.getStatus !== "function") {
        throw new Error("Игровой агент не предоставляет контракт получения результата задачи.");
      }
      await gameAgent.waitForIdle();
      if (typeof isCurrentRequest === "function" && !isCurrentRequest(requestId)) {
        return { accepted: false, interrupted: true, task };
      }
      const status = gameAgent.getStatus();
      if (status.lastResult?.taskId === task.taskId) {
        return { accepted: true, completed: true, task, result: status.lastResult.result };
      }
      if (status.lastError?.taskId === task.taskId) throw new Error(status.lastError.message || "Игровая задача завершилась ошибкой.");
      if (status.state === "idle" && status.activeTask == null) {
        throw new Error("Игровой агент завершил очередь без результата ожидаемой задачи.");
      }
      throw new Error("Не удалось подтвердить конечный результат игровой задачи.");
    }
    async function realizeResponse(responsePlan) {
      if (!responsePlan) return null;
      const generated = responsePlan.communicativePlan
        ? await root.utterancePlanner?.realizeCommunicativePlan?.(responsePlan.communicativePlan) : null;
      return generated?.text || null;
    }
    async function sendActionResponse(context, outcome) {
      const responsePlan = context.planResponse?.(outcome);
      const responseText = await realizeResponse(responsePlan);
      if (responseText) respond(responseText, {
        act: responsePlan?.act || (outcome.completed ? "action-completion" : "action-acknowledgement"),
        topic: "gameplay"
      });
      return responsePlan;
    }
    function throwIfTaskAlreadyFailed(gameAgent, task) {
      const failure = gameAgent.getStatus?.().lastError;
      if (failure?.taskId === task.taskId) throw new Error(failure.message || "Игровая задача завершилась ошибкой.");
    }
    function finishAcknowledgement(task) {
      if (activeTaskId === task.taskId) activeTaskAwaitingResult = false;
    }

    async function execute(command, gameAgent, currentRequest, context = {}) {
      if (!command || typeof gameAgent?.submitTask !== "function") return { accepted: false, reason: "game-agent-unavailable" };
      const isCurrent = typeof context.isCurrentRequest === "function" ? context.isCurrentRequest : () => true;
      try {
        if (command.action === "save_location") {
          if (typeof gameAgent.saveLocation !== "function") return { accepted: false, reason: "save-location-unavailable" };
          const name = String(command.args?.name || "").trim();
          if (!name) return { accepted: false, reason: "location-name-required" };
          const task = trackTask(gameAgent.saveLocation(name), command.action, currentRequest, { ...context, awaitingResult: true });
          const outcome = await waitForTaskOutcome(gameAgent, task, currentRequest, isCurrent);
          if (!outcome.accepted) return outcome;
          await sendActionResponse(context, { ...outcome, command });
          return outcome;
        }

        if (command.action === "move_to" || command.action === "go_to_location") {
          if (command.action === "move_to" && (!Number.isSafeInteger(command.args?.x) || !Number.isSafeInteger(command.args?.y))) {
            return { accepted: false, reason: "integer-destination-required" };
          }
          if (command.action === "go_to_location" && !String(command.args?.name || "").trim()) {
            return { accepted: false, reason: "saved-location-name-required" };
          }
          await cancel(gameAgent);
          if (!isCurrent(currentRequest)) return { accepted: false, reason: "stale-request" };
          const task = trackTask(gameAgent.submitTask(command.action, command.args || {}),
            command.action, currentRequest, { ...context, awaitingResult: true });
          let outcome = { accepted: true, completed: false, task };
          if (context.compoundPart) {
            outcome = await waitForTaskOutcome(gameAgent, task, currentRequest, isCurrent);
            if (!outcome.accepted) return outcome;
          }
          await sendActionResponse(context, { ...outcome, command });
          if (!context.compoundPart) {
            throwIfTaskAlreadyFailed(gameAgent, task);
            finishAcknowledgement(task);
          }
          return outcome;
        }

        if (command.action === "mine") {
          const types = command.args?.types;
          if (!Array.isArray(types) || !types.length || types.some(type => type !== "crystal" && type !== "rock")) {
            return { accepted: false, reason: "invalid-mining-resource-types" };
          }
          const runtimeStatus = gameAgent.getStatus?.() || {};
          const requestedTypes = [...new Set(types)].sort();
          const sameTrackedMining = activeTaskId != null && activeTaskAction === "mine"
            && JSON.stringify(requestedTypes) === JSON.stringify(activeTaskTypes || []);
          const miningAlreadyActive = sameTrackedMining
            || (activeTaskId == null && runtimeStatus.activeTask?.action === "mine");
          if (miningAlreadyActive) {
            const outcome = { accepted: true, alreadyActive: true,
              task: { taskId: activeTaskId || runtimeStatus.activeTask?.id || null }, command };
            await sendActionResponse(context, outcome);
            return outcome;
          }
          await cancel(gameAgent);
          if (!isCurrent(currentRequest)) return { accepted: false, reason: "stale-request" };
          const task = trackTask(gameAgent.submitTask("mine", { types }), "mine", currentRequest,
            { ...context, awaitingResult: true });
          activeTaskTypes = [...new Set(types)].sort();
          const outcome = { accepted: true, completed: false, task, command };
          await sendActionResponse(context, outcome);
          if (context.compoundPart) {
            const completed = await waitForTaskOutcome(gameAgent, task, currentRequest, isCurrent);
            return { ...completed, command };
          }
          throwIfTaskAlreadyFailed(gameAgent, task);
          finishAcknowledgement(task);
          return outcome;
        }
        return { accepted: false, reason: "unsupported-game-action" };
      } catch (error) {
        console.error("[Knowcraft assistant] Game command failed:", error);
        const failure = root.reportDiagnosticFailure?.(error, { stage: "command-execution", action: command.action });
        if (isCurrent(currentRequest)) respond("Не удалось выполнить действие: " + String(error?.message || error));
        return { accepted: false, reason: failure?.code || "command-execution-failed" };
      }
    }

    function handleStatus(event) {
      const status = event.detail || {};
      if (activeTaskId == null) return;
      if (status.lastResult?.taskId === activeTaskId) { clearActiveTask(); return; }
      const failure = status.lastError;
      if (failure?.taskId === activeTaskId) {
        const message = failure.message || "Task failed";
        const shouldRespond = !activeTaskAwaitingResult
          && (typeof activeTaskIsCurrentRequest !== "function" || activeTaskIsCurrentRequest(activeTaskRequest));
        const label = activeTaskAction === "move_to" || activeTaskAction === "go_to_location"
          ? "достичь места назначения" : activeTaskAction === "save_location" ? "сохранить точку" : "выполнить команду";
        clearActiveTask();
        root.reportDiagnosticFailure?.(new Error(message), { stage: "command-task", action: failure.action || null });
        if (shouldRespond) respond("Не удалось " + label + ": " + message);
      }
    }
    function handleInterrupted() {
      if (activeTaskId == null) return;
      clearActiveTask(); onInterrupted();
    }
    window.addEventListener("knowcraft:agent-status", handleStatus);
    window.addEventListener("knowcraft:agent-interrupted", handleInterrupted);
    return Object.freeze({
      execute, cancel, hasActiveTask: () => activeTaskId != null,
      destroy() {
        window.removeEventListener("knowcraft:agent-status", handleStatus);
        window.removeEventListener("knowcraft:agent-interrupted", handleInterrupted);
        clearActiveTask();
      }
    });
  }
  root.commandExecutor = Object.freeze({ create });
})();
