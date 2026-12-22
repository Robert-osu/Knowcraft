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
      return generated?.text || null;
    }

    async function execute(command, gameAgent, currentRequest, context = {}) {
      if (!command || typeof gameAgent?.submitTask !== "function") {
        return { accepted: false, reason: "game-agent-unavailable" };
      }

      try {
        if (command.action === "save_location") {
          if (typeof gameAgent.saveLocation !== "function") {
            return { accepted: false, reason: "save-location-unavailable" };
          }
          const task = gameAgent.saveLocation(command.args?.name);
          activeTaskId = task.taskId;
          activeTaskAction = command.action;
          activeRequestId = currentRequest;
          root.reportDiagnosticWarning?.(new Error("Location save task started."), { stage: "command-progress", action: command.action });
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
            root.reportDiagnosticWarning?.(new Error("Movement task started."), { stage: "command-progress", action: command.action });
          } else {
            root.reportDiagnosticWarning?.(new Error("Saved-location navigation task started."), { stage: "command-progress", action: command.action });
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
            if (responseText) respond(responseText, {
              act: responsePlan?.act || "action-status",
              topic: "gameplay"
            });
            return;
          }
          if (typeof gameAgent.submitTask !== "function") {
            return { accepted: false, reason: "mining-task-unavailable" };
          }
          // Replace the previous autonomous task before submitting another one.
          await cancel(gameAgent);
          if (!context.isCurrentRequest(currentRequest)) return;
          const types = command.args?.types;
          if (!Array.isArray(types) || !types.length
            || types.some(type => type !== "crystal" && type !== "rock")) {
            return { accepted: false, reason: "invalid-mining-resource-types" };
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
          if (responseText) respond(responseText, {
            act: responsePlan?.act || "action-acknowledgement",
            topic: "gameplay"
          });
          if (context.compoundPart) {
            await waitForCompoundTask(gameAgent, task, currentRequest, context.isCurrentRequest);
          }
          return;
        }

        return { accepted: false, reason: "unsupported-game-action" };
      } catch (error) {
        console.error("[Knowcraft assistant] Game command failed:", error);
        const failure = root.reportDiagnosticFailure?.(error, {
          stage: "command-execution", action: command.action
        });
        return { accepted: false, reason: failure?.code || "command-execution-failed" };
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
          root.reportDiagnosticWarning?.(new Error("Mining task completed."), { stage: "command-completion", action: result.action });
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
            root.reportDiagnosticWarning?.(new Error("Movement completed adjacent to blocked destination: " + actualPosition), { stage: "command-completion", action: result.action });
          } else {
            root.reportDiagnosticWarning?.(new Error("Movement task reached destination: " + label), { stage: "command-completion", action: result.action });
          }
        } else if (result.action === "save_location" && details.saved) {
          const point = details.location;
          root.reportDiagnosticWarning?.(new Error("Location saved: " + point.name), { stage: "command-completion", action: result.action });
        } else {
          root.reportDiagnosticWarning?.(new Error("Task completed without a recognized success condition."), { stage: "command-completion", action: result.action });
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
        root.reportDiagnosticWarning?.(new Error(diagnostic?.technicalDetails || failure.message || "Task failed."), {
          stage: "command-task", action: failure.action || null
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
