(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const actionTrace = window.KnowcraftGameActionTrace || (window.KnowcraftGameActionTrace = {
    events: [],
    record(event) {
      this.events.push({ timestamp: new Date().toISOString(), ...event });
      if (this.events.length > 700) this.events.splice(0, this.events.length - 700);
    },
    getRecent(limit = 80) { return this.events.slice(-Math.max(1, limit)); },
    getForRequest(requestId, limit = 650) {
      return this.events.filter(event => event.requestId === requestId).slice(-Math.max(1, limit));
    }
  });
  function traceGameAction(stage, details = {}) {
    const entry = { source: "command-executor", stage, ...details };
    actionTrace.record(entry);
    console.info("[KnowcraftGameAction]", entry);
  }
  function create(options = {}) {
    const respond = typeof options.respond === "function" ? options.respond : () => {};
    const updateDiagnostic = typeof options.updateDiagnostic === "function" ? options.updateDiagnostic : () => {};
    const onInterrupted = typeof options.onInterrupted === "function" ? options.onInterrupted : () => {};
    const gameEvents = browserWindow.KnowcraftTileWorld?.GameEvents || null;
    let activeTaskId = null, activeTaskAction = null, activeTaskTypes = null;
    let activeTaskRequest = null, activeTaskIsCurrentRequest = null, activeTaskAwaitingResult = false;
    let activeTaskGoalPlanId = null;

    function clearActiveTask() {
      activeTaskId = null; activeTaskAction = null; activeTaskTypes = null;
      activeTaskRequest = null; activeTaskIsCurrentRequest = null; activeTaskAwaitingResult = false;
      activeTaskGoalPlanId = null;
    }
    async function cancel(gameAgent, reason = "assistant-command-replacement") {
      if (typeof gameAgent?.cancel !== "function") throw new Error("Команда остановки пока недоступна: игровой контроллер ещё не готов.");
      const status = gameAgent.getStatus?.() || {};
      const hadTask = activeTaskId != null || Boolean(status.activeTask) || Number(status.queuedTasks || 0) > 0;
      const task = status.activeTask || null;
      const trackedTaskId = activeTaskId;
      // Detach the old task before awaiting shutdown. A newer request may
      // already be tracking a different task when the old shutdown settles.
      clearActiveTask();
      traceGameAction("cancel-requested", { reason, taskId: trackedTaskId, activeTaskId: task?.taskId || task?.id || null, queuedTasks: Number(status.queuedTasks) || 0 });
      const shutdown = gameAgent.cancel(reason);
      if (hadTask) {
        gameEvents?.publish?.("agent.task.interrupted", {
          worldId: "assistant-command",
          reason,
          source: "assistant-command",
          taskId: task?.taskId || task?.id || trackedTaskId || null,
          action: task?.action || activeTaskAction || null,
          queuedTasks: Number(status.queuedTasks) || 0,
          input: {}
        });
        // Compatibility for integrations not yet migrated to GameEvents.
        window.dispatchEvent(new CustomEvent("knowcraft:agent-interrupted", {
          detail: {
            reason,
            source: "assistant-command",
            task_id: task?.taskId || task?.id || trackedTaskId || null,
            queued_tasks: Number(status.queuedTasks) || 0
          }
        }));
      }
      return await shutdown;
    }
    function trackTask(task, action, requestId, context = {}) {
      if (!task?.taskId) throw new Error("Игровой агент не вернул идентификатор принятой задачи.");
      activeTaskId = task.taskId; activeTaskAction = action; activeTaskRequest = requestId;
      activeTaskIsCurrentRequest = context.isCurrentRequest;
      activeTaskAwaitingResult = Boolean(context.awaitingResult || context.compoundPart);
      traceGameAction("task-accepted", { taskId: task.taskId, action, requestId: requestId ?? null, sequenceId: context.sequenceId || null, sequenceIndex: context.sequenceIndex ?? null, sequenceLength: context.sequenceLength ?? null, goalPlanId: context.goalPlanId || null, awaitingResult: activeTaskAwaitingResult });
      activeTaskGoalPlanId = context.goalPlanId || null;
      if (activeTaskGoalPlanId && root.conversationMemory?.getGoalPlan?.()?.id === activeTaskGoalPlanId) {
        root.conversationMemory.updateGoalPlanStep("execute-action", "running", {
          task_id: task.taskId, action
        }).catch(error => console.warn("[Knowcraft goal plan] Could not mark action as running:", error));
      }
      return task;
    }
    function taskResultFailure(action, result) {
      if (!result || typeof result !== "object") return "Игровой агент не вернул проверяемый результат задачи.";
      if ((action === "move_to" || action === "go_to_location") && result.reached !== true) {
        return "Робот не подтвердил достижение места назначения.";
      }
      if (action === "mine" && result.mined !== true) {
        return "Добыча не подтверждена: ресурс не был извлечён.";
      }
      if (action === "save_location" && result.saved !== true) {
        return "Сохранение координат не подтверждено.";
      }
      return null;
    }

    async function waitForTaskOutcome(gameAgent, task, requestId, isCurrentRequest) {
      if (!task?.taskId || typeof gameAgent.waitForIdle !== "function" || typeof gameAgent.getStatus !== "function") {
        throw new Error("Игровой агент не предоставляет контракт получения результата задачи.");
      }
      traceGameAction("waiting-task-result", { taskId: task.taskId, action: task.action, requestId: requestId ?? null });
      await gameAgent.waitForIdle();
      if (typeof isCurrentRequest === "function" && !isCurrentRequest(requestId)) {
        return { accepted: false, interrupted: true, task };
      }
      const status = gameAgent.getStatus();
      if (status.lastResult?.taskId === task.taskId) {
        const result = status.lastResult.result;
        const failure = taskResultFailure(task.action, result);
        if (failure) {
          traceGameAction("task-result-rejected", { taskId: task.taskId, action: task.action, failure, result });
          throw new Error(failure);
        }
        traceGameAction("task-result-verified", { taskId: task.taskId, action: task.action, result });
        return { accepted: true, completed: true, task, result };
      }
      if (status.lastError?.taskId === task.taskId) {
        traceGameAction("task-error-result", { taskId: task.taskId, action: task.action, error: status.lastError.message || null });
        throw new Error(status.lastError.message || "Игровая задача завершилась ошибкой.");
      }
      if (status.state === "idle" && status.activeTask == null) {
        throw new Error("Игровой агент завершил очередь без результата ожидаемой задачи.");
      }
      throw new Error("Не удалось подтвердить конечный результат игровой задачи.");
    }
    function buildActionCompletionFallback(responsePlan) {
      if (responsePlan?.decision !== "confirm_action_completion") return null;
      const semantic = responsePlan.communicativePlan || {};
      if (semantic.content?.kind === "action-state" && semantic.content.state === "completed"
        && semantic.content.action === "mine") {
        const resource = semantic.content.result?.resource || semantic.content.target;
        if (resource === "rock") return "Готово, скала разрушена.";
        if (resource === "crystal") return "Готово, кристалл добыт.";
        return "Готово, ресурс добыт.";
      }
      return "Готово, действие выполнено.";
    }

    async function realizeResponse(responsePlan, context = {}, outcome = {}) {
      console.info("[Knowcraft action-trace] realization-start", { hasPlan: Boolean(responsePlan), decision: responsePlan?.decision || null, act: responsePlan?.act || null, action: responsePlan?.action || null, responseContract: responsePlan?.communicativeResponseContract || null, hasRealizer: typeof root.utterancePlanner?.realizeResponseContract === "function" });
      if (!responsePlan) return null;
      const contract = responsePlan.communicativeResponseContract;
      const generated = contract
        ? await root.utterancePlanner?.realizeResponseContract?.(contract)
        : null;
      const realizedContract = generated?.responseContract || contract || null;
      console.info("[Knowcraft action-trace] realization-result", { generated: generated ? { text: generated.text || null, generationMethod: generated.generationMethod || null, validation: generated.validation || null, diagnostics: generated.diagnostics || null } : null, realizedContract });
      updateDiagnostic({ actionDebugTrace: { realization: {
        text: generated?.text || null,
        method: generated?.generationMethod || null,
        validation: generated?.validation?.status || null,
        complementCount: generated?.validation?.complementCount ?? null,
        typedSyntax: generated?.validation?.syntaxInput || null,
        valencyFrames: generated?.validation?.valencyFrames || null,
        suppliedComplements: generated?.validation?.suppliedComplements || null,
        vpRealization: generated?.validation?.vpRealization || null,
        complementRealizations: generated?.validation?.complementRealizations || []
      } } });
      updateDiagnostic({
        actionResponseTrace: {
          phase: "realized",
          decision: responsePlan.decision || null,
          act: responsePlan.act || null,
          action: responsePlan.action || null,
          communicativePlan: responsePlan.communicativePlan || null,
          inputContract: contract || null,
          generated: generated ? {
            text: generated.text || null,
            generationMethod: generated.generationMethod || null,
            validation: generated.validation || null,
            diagnostics: generated.diagnostics || null,
            responseContract: realizedContract
          } : null,
          outputText: generated?.text || null,
          status: generated?.text ? "generated" : "no-realization"
        }
      });
      const fallbackText = generated?.text ? null : buildActionCompletionFallback(responsePlan);
      let failedResponseContract = realizedContract;
      if (fallbackText) {
        if (realizedContract) {
          failedResponseContract = root.communicativeResponsePlan?.recordDelivery?.(
            realizedContract, "failed", {
              reason: "gf-rgl-realization-empty",
              fallbackDelivered: true
            }
          ) || realizedContract;
        }
        traceGameAction("response-fallback-selected", {
          requestId: context.requestId ?? null,
          taskId: outcome.task?.taskId || null,
          action: responsePlan.action || null,
          decision: responsePlan.decision || null,
          reason: generated?.diagnostics || ["gf-rgl-realization-empty"],
          text: fallbackText
        });
        updateDiagnostic({ actionResponseTrace: {
          phase: "fallback-realized",
          decision: responsePlan.decision || null,
          act: responsePlan.act || null,
          action: responsePlan.action || null,
          generated: generated ? { text: generated.text || null, diagnostics: generated.diagnostics || null } : null,
          outputText: fallbackText,
          realizationMethod: "verified-action-completion-fallback",
          responseContract: failedResponseContract,
          status: "fallback"
        } });
      }
      return {
        text: generated?.text || fallbackText || "",
        responseContract: generated?.text ? realizedContract : null,
        fallback: Boolean(fallbackText)
      };
    }
    function buildVerifiedMiningCompletionFallback(outcome) {
      if (outcome?.completed !== true || outcome.result?.mined !== true) return null;
      const resource = outcome.result.resource || outcome.result.target?.type || null;
      if (resource === "rock") return "Готово, скала разрушена.";
      if (resource === "crystal") return "Готово, кристалл добыт.";
      return "Готово, ресурс добыт.";
    }

    async function sendActionResponse(context, outcome) {
      const responsePlan = context.planResponse?.(outcome);
      if (Number.isInteger(context.sequenceIndex) && Number.isInteger(context.sequenceLength)
        && context.sequenceIndex < context.sequenceLength - 1) return responsePlan;
      traceGameAction("response-planning", {
        requestId: context.requestId ?? null,
        taskId: outcome.task?.taskId || null,
        action: outcome.command?.action || outcome.task?.action || null,
        completed: Boolean(outcome.completed),
        result: outcome.result || null,
        decision: responsePlan?.decision || null,
        hasResponseContract: Boolean(responsePlan?.communicativeResponseContract),
        sequenceIndex: context.sequenceIndex ?? null,
        sequenceLength: context.sequenceLength ?? null
      });

      // A verified mining result is authoritative. Do not let a missing GF/RGL
      // lexical realization suppress the only completion notification.
      const verifiedFallback = (outcome.command?.action || outcome.task?.action) === "mine"
        ? buildVerifiedMiningCompletionFallback(outcome) : null;
      if (verifiedFallback) {
        const failedContract = responsePlan?.communicativeResponseContract
          ? root.communicativeResponsePlan?.recordDelivery?.(
            responsePlan.communicativeResponseContract, "failed", {
              reason: "verified-mining-completion-fallback",
              fallbackDelivered: true
            }
          ) || responsePlan.communicativeResponseContract
          : null;
        traceGameAction("response-fallback-selected", {
          requestId: context.requestId ?? null,
          taskId: outcome.task?.taskId || null,
          action: "mine",
          decision: responsePlan?.decision || null,
          reason: "verified-mining-result",
          text: verifiedFallback
        });
        updateDiagnostic({ actionResponseTrace: {
          phase: "fallback-realized",
          decision: responsePlan?.decision || null,
          act: responsePlan?.act || null,
          action: "mine",
          outputText: verifiedFallback,
          realizationMethod: "verified-action-completion-fallback",
          responseContract: failedContract,
          status: "fallback"
        } });
        traceGameAction("response-delivered", {
          requestId: context.requestId ?? null,
          taskId: outcome.task?.taskId || null,
          action: "mine",
          text: verifiedFallback,
          act: "action-completion",
          realizationMethod: "verified-action-completion-fallback"
        });
        respond(verifiedFallback, {
          act: "action-completion",
          topic: "gameplay",
          communicativeResponseContract: null
        });
        return responsePlan;
      }

      const generated = await realizeResponse(responsePlan, context, outcome);
      if (generated?.text) {
        const responseContract = generated.responseContract
          ? root.communicativeResponsePlan.recordDelivery(generated.responseContract, "delivered") : null;
        traceGameAction("response-delivered", { requestId: context.requestId ?? null, taskId: outcome.task?.taskId || null, action: outcome.command?.action || outcome.task?.action || null, text: generated.text, act: responsePlan?.act || null, realizationMethod: generated.fallback ? "verified-action-completion-fallback" : "gf-rgl" });
        respond(generated.text, {
          act: responsePlan?.act || (outcome.completed ? "action-completion" : "action-acknowledgement"),
          topic: "gameplay",
          communicativeResponseContract: responseContract
        });
      }
      return responsePlan;
    }
    async function finishCompletedGoalPlan(context, task, outcome) {
      const sequenceHasNextStep = Number.isInteger(context.sequenceIndex)
        && Number.isInteger(context.sequenceLength)
        && context.sequenceIndex < context.sequenceLength - 1;
      const planId = context.goalPlanId || null;
      if (sequenceHasNextStep || !planId
        || root.conversationMemory?.getGoalPlan?.()?.id !== planId) return;
      try {
        await root.conversationMemory.finishGoalPlan("completed", {
          task_id: task.taskId,
          action: task.action,
          result: outcome.result || outcome,
          verification: { status: "verified", method: "executor-success-result" }
        });
      } catch (error) {
        console.warn("[Knowcraft goal plan] Action completed but its plan could not be finalized:", error);
      }
    }

    async function execute(command, gameAgent, currentRequest, context = {}) {
      context = { ...context, requestId: currentRequest ?? null };
      traceGameAction("executor-enter", { command: command || null, requestId: currentRequest ?? null, compoundPart: Boolean(context.compoundPart), sequenceId: context.sequenceId || null, sequenceIndex: context.sequenceIndex ?? null, sequenceLength: context.sequenceLength ?? null, goalPlanId: context.goalPlanId || null, gameAgentAvailable: Boolean(gameAgent) });
      console.info("[Knowcraft action-trace] executor-enter", { command: command || null, requestId: currentRequest ?? null, context: { compoundPart: Boolean(context.compoundPart), sequenceId: context.sequenceId || null, goalPlanId: context.goalPlanId || null }, gameAgentAvailable: Boolean(gameAgent), submitTaskAvailable: typeof gameAgent?.submitTask === "function" });
      updateDiagnostic({ actionDebugTrace: { executor: { action: command?.action || null, args: command?.args || null } } });
      if (!command || typeof gameAgent?.submitTask !== "function") {
        console.warn("[Knowcraft action-trace] executor-rejected", { reason: "game-agent-unavailable", command: command || null });
        updateDiagnostic({ actionDebugTrace: { executor: { action: command?.action || null, result: "rejected: game-agent-unavailable" } } });
        return { accepted: false, reason: "game-agent-unavailable" };
      }
      const isCurrent = typeof context.isCurrentRequest === "function" ? context.isCurrentRequest : () => true;
      const traceContext = {
        requestId: currentRequest ?? null,
        sequenceId: context.sequenceId || null,
        sequenceIndex: context.sequenceIndex ?? null,
        sequenceLength: context.sequenceLength ?? null,
        goalPlanId: context.goalPlanId || null
      };
      const monitorMiningTask = (task, started, alreadyActive = false) => {
        void (async () => {
          try {
            const outcome = await waitForTaskOutcome(gameAgent, task, currentRequest, isCurrent);
            if (!outcome.accepted) return;
            const completed = { ...outcome, started, alreadyActive, command };
            await sendActionResponse(context, completed);
            await finishCompletedGoalPlan(context, task, completed);
          } catch (error) {
            traceGameAction("background-mining-error", {
              requestId: currentRequest ?? null, taskId: task?.taskId || null,
              name: error?.name || "Error", message: error?.message || String(error)
            });
            if (isCurrent(currentRequest)) {
              if (context.goalPlanId && root.conversationMemory?.getGoalPlan?.()?.id === context.goalPlanId) {
                root.conversationMemory.finishGoalPlan("failed", {
                  task_id: task?.taskId || null, action: "mine", error: String(error?.message || error)
                }).catch(planError => console.warn("[Knowcraft goal plan] Could not fail mining plan:", planError));
              }
              respond("Не удалось завершить добычу: " + String(error?.message || error));
            }
          }
        })();
      };
      try {
        if (command.action === "save_location") {
          if (typeof gameAgent.saveLocation !== "function") return { accepted: false, reason: "save-location-unavailable" };
          const name = String(command.args?.name || "").trim();
          if (!name) return { accepted: false, reason: "location-name-required" };
          const task = trackTask(gameAgent.saveLocation(name), command.action, currentRequest, { ...context, awaitingResult: true });
          const outcome = await waitForTaskOutcome(gameAgent, task, currentRequest, isCurrent);
          if (!outcome.accepted) return outcome;
          await sendActionResponse(context, { ...outcome, command });
          await finishCompletedGoalPlan(context, task, outcome);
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
          const task = trackTask(gameAgent.submitTask(command.action, {
            ...(command.args || {}),
            __traceContext: traceContext
          }), command.action, currentRequest, { ...context, awaitingResult: true });
          const outcome = await waitForTaskOutcome(gameAgent, task, currentRequest, isCurrent);
          if (!outcome.accepted) return outcome;
          await sendActionResponse(context, { ...outcome, command });
          await finishCompletedGoalPlan(context, task, outcome);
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
          // An untracked runtime task has no verified resource types. Do not
          // mistake it for this request, especially when switching resources.
          const miningAlreadyActive = sameTrackedMining;
          if (miningAlreadyActive) {
            const existingTaskId = activeTaskId || runtimeStatus.activeTask?.taskId || runtimeStatus.activeTask?.id || null;
            if (existingTaskId) {
              trackTask({ taskId: existingTaskId }, "mine", currentRequest, {
                ...context, awaitingResult: true
              });
              activeTaskTypes = requestedTypes;
            }
            if (!existingTaskId) throw new Error("Не удалось определить идентификатор уже выполняемой добычи.");
            const existingTask = { taskId: existingTaskId, action: "mine" };
            const acknowledgement = { accepted: true, completed: false, started: true, alreadyActive: true, task: existingTask, command };
            const isSequenced = Boolean(context.compoundPart)
              || Number.isInteger(context.sequenceIndex) || Number.isInteger(context.sequenceLength);
            if (isSequenced) {
              const completed = await waitForTaskOutcome(gameAgent, existingTask, currentRequest, isCurrent);
              if (!completed.accepted) return completed;
              const outcome = { ...completed, alreadyActive: true, command };
              await sendActionResponse(context, outcome);
              await finishCompletedGoalPlan(context, existingTask, outcome);
              return outcome;
            }
            await sendActionResponse(context, acknowledgement);
            traceGameAction("mining-acknowledged", { requestId: currentRequest ?? null, taskId: existingTaskId, alreadyActive: true });
            monitorMiningTask(existingTask, true, true);
            return { ...acknowledgement, pending: true };
          }
          await cancel(gameAgent);
          if (!isCurrent(currentRequest)) return { accepted: false, reason: "stale-request" };
          const task = trackTask(gameAgent.submitTask("mine", { types, __traceContext: traceContext }), "mine", currentRequest,
            { ...context, awaitingResult: true });
          activeTaskTypes = [...new Set(types)].sort();
          const latestRuntimeStatus = typeof gameAgent.getStatus === "function" ? gameAgent.getStatus() : null;
          const activeTask = latestRuntimeStatus?.activeTask || null;
          const started = Boolean(activeTask && task?.taskId
            && (activeTask.taskId === task.taskId || activeTask.id === task.taskId));
          const acknowledgement = { accepted: true, completed: false, started, task, command, result: { started: true } };
          const isSequenced = Boolean(context.compoundPart)
            || Number.isInteger(context.sequenceIndex) || Number.isInteger(context.sequenceLength);
          if (isSequenced) {
            const outcome = await waitForTaskOutcome(gameAgent, task, currentRequest, isCurrent);
            if (!outcome.accepted) return outcome;
            const completed = { ...outcome, started, command };
            await sendActionResponse(context, completed);
            await finishCompletedGoalPlan(context, task, completed);
            return completed;
          }
          await sendActionResponse(context, acknowledgement);
          traceGameAction("mining-acknowledged", { requestId: currentRequest ?? null, taskId: task.taskId, started });
          monitorMiningTask(task, started);
          return { ...acknowledgement, pending: true };
        }
        return { accepted: false, reason: "unsupported-game-action" };
      } catch (error) {
        traceGameAction("executor-error", {
          requestId: currentRequest ?? null,
          action: command?.action || null,
          name: error?.name || "Error",
          message: error?.message || String(error)
        });
        console.error("[Knowcraft assistant] Game command failed:", error);
        if (isCurrent(currentRequest) && context.goalPlanId
          && root.conversationMemory?.getGoalPlan?.()?.id === context.goalPlanId) {
          root.conversationMemory.finishGoalPlan("failed", {
            action: command.action, error: String(error?.message || error)
          }).catch(planError => console.warn("[Knowcraft goal plan] Could not fail goal plan:", planError));
        }
        const failure = root.reportDiagnosticFailure?.(error, { stage: "command-execution", action: command.action });
        if (isCurrent(currentRequest)) respond("Не удалось выполнить действие: " + String(error?.message || error));
        return { accepted: false, reason: failure?.code || "command-execution-failed" };
      }
    }

    function handleStatus(event) {
      const status = event?.data?.status || event?.detail || {};
      if (activeTaskId == null) return;
      if (status.lastResult?.taskId === activeTaskId) {
        const result = status.lastResult;
        const resultFailure = taskResultFailure(activeTaskAction, result.result);
        if (resultFailure) {
          const shouldRespond = !activeTaskAwaitingResult
            && (typeof activeTaskIsCurrentRequest !== "function" || activeTaskIsCurrentRequest(activeTaskRequest));
          const label = activeTaskAction === "move_to" || activeTaskAction === "go_to_location"
            ? "достичь места назначения" : activeTaskAction === "save_location" ? "сохранить точку" : "выполнить команду";
          clearActiveTask();
          if (shouldRespond) respond("Не удалось " + label + ": " + resultFailure);
          return;
        }
        clearActiveTask();
        return;
      }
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
    function handleInterrupted(event) {
      const detail = event?.data || event?.detail || {};
      const interruptedAction = activeTaskAction;
      const interruptedTaskId = activeTaskId;
      if (activeTaskId != null) clearActiveTask();
      onInterrupted({
        ...detail,
        action: detail.action || interruptedAction || null,
        task_id: detail.taskId || detail.task_id || interruptedTaskId || null
      });
    }
    const unsubscribeStatus = gameEvents?.on?.("agent.status.changed", handleStatus) || (() => {});
    const unsubscribeInterrupted = gameEvents?.on?.("agent.task.interrupted", handleInterrupted) || (() => {});
    return Object.freeze({
      execute, cancel, hasActiveTask: () => activeTaskId != null,
      destroy() {
        unsubscribeStatus();
        unsubscribeInterrupted();
        clearActiveTask();
      }
    });
  }
  root.commandExecutor = Object.freeze({ create });
})();
