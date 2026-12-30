// TODO: Keep stored dialogue acts and turn links aligned with semantic-core and the
// response planner as their contracts evolve. Topic history is contextual evidence,
// not a substitute for speech-act analysis; user statements must retain attribution
// and must not silently become verified world facts.

(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MAX_TURNS = 100, MAX_FACTS = 32, MAX_TEXT = 420, MAX_ASSISTANT_TEXT = 4000;
  const turns = [];
  const semanticRecords = new Map();
  const facts = new Map();
  const personalEvents = new Map();
  const onceKeys = new Set();
  let currentTopic = null, currentTopicTurn = null, sequence = 0, lastAssistantAct = null;
  let knowledgeContext = null;
  let asyncContextQuery = null;
  let asyncContextPromise = null;
  let pendingPrompt = null;
  let pendingTask = null;
  const topicHistory = [];
  const resolvedPrompts = [];
  const SESSION_STORAGE_KEY = "knowcraft-dialogue-session-v1";
  function getDialogueSession() {
    try {
      let value = localStorage.getItem(SESSION_STORAGE_KEY);
      if (!value) {
        value = globalThis.crypto?.randomUUID?.() || (Date.now() + "-" + Math.random().toString(36).slice(2));
        localStorage.setItem(SESSION_STORAGE_KEY, value);
      }
      return value;
    } catch (_) {
      return globalThis.crypto?.randomUUID?.() || (Date.now() + "-" + Math.random().toString(36).slice(2));
    }
  }
  const dialogueSession = getDialogueSession();
  let persistenceAvailable = null;
  let activeDialogueActivityId = null;
  let activeDialogueActivityPromise = null;
  let lastDialogueActivityId = null;
  const pendingDialogueClosures = new Map();
  let dialogueLifecycle = Promise.resolve();
  let activeGoalPlan = null;
  let lastGoalPlan = null;
  let goalPlanActivityId = null;
  let goalPlanRestored = false;
  let goalPlanRestorePromise = null;
  let goalPlanLifecycle = Promise.resolve();
  function queueDialogueLifecycle(operation) {
    const next = dialogueLifecycle.catch(() => null).then(operation);
    dialogueLifecycle = next;
    return next;
  }
  async function persistDialogueClosure(activityId, eventType, payload = {}) {
    const id = String(activityId || "");
    if (!id) return false;
    const pending = pendingDialogueClosures.get(id) || { eventType, payload };
    try {
      await root.agentAwareness.recordActivityEvent(id, pending.eventType, {
        ...pending.payload,
        event_id: "dialogue-terminal:" + id
      });
      pendingDialogueClosures.delete(id);
      return true;
    } catch (error) {
      pendingDialogueClosures.set(id, pending);
      console.warn("[Knowcraft dialogue memory] Could not persist terminal activity event:", error);
      return false;
    }
  }
  async function flushPendingDialogueClosures() {
    for (const [id, pending] of [...pendingDialogueClosures.entries()]) {
      await persistDialogueClosure(id, pending.eventType, pending.payload);
    }
  }
  async function reconcileOrphanedDialogueActivities() {
    if (!root.agentAwareness?.listActivities) return;
    try {
      const [running, paused] = await Promise.all([
        root.agentAwareness.listActivities({ action_type: "dialogue-turn", status: "running", limit: "100" }),
        root.agentAwareness.listActivities({ action_type: "dialogue-turn", status: "paused", limit: "100" })
      ]);
      for (const activity of [...(running.activities || []), ...(paused.activities || [])]) {
        if (activity.context?.session_id !== dialogueSession || activity.id === activeDialogueActivityId) continue;
        await persistDialogueClosure(activity.id, "interrupted-after-runtime-restart", {
          status: "interrupted",
          context: { reason: "dialogue-runtime-restored-without-active-turn", recovered_at: new Date().toISOString() }
        });
      }
      await flushPendingDialogueClosures();
    } catch (error) {
      console.warn("[Knowcraft dialogue memory] Orphaned dialogue activity recovery failed:", error);
    }
  }
  function persistTurn(turn) {
    const turnId = globalThis.crypto?.randomUUID?.() || (Date.now().toString(16) + "-" + Math.random().toString(16).slice(2));
    fetch("/api/assistant/dialogue-memory/turn", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: dialogueSession, turn_id: turnId,
        role: turn.role, text: turn.text, topic: turn.topic,
        act: turn.role === "assistant" ? turn.act || null : null,
        social_rule_id: turn.role === "assistant" ? turn.socialRuleId || null : null,
        social_step_id: turn.role === "assistant" ? turn.socialStepId || null : null })
    }).then(response => {
      if (!response.ok) throw new Error("Dialogue memory write failed: " + response.status);
      persistenceAvailable = true;
    }).catch(error => {
      persistenceAvailable = false;
      console.error("[Knowcraft assistant] Could not persist dialogue turn:", error);
    });
    return turnId;
  }

  function beginDialogueActivity(turn) {
    return queueDialogueLifecycle(async () => {
      await flushPendingDialogueClosures();
      const previousPromise = activeDialogueActivityPromise;
      const previousId = activeDialogueActivityId || (previousPromise ? await previousPromise : null);
      if (previousId) {
        await persistDialogueClosure(previousId, "superseded-by-new-message", {
          status: "interrupted",
          context: { reason: "new-player-message", next_turn_id: turn.id }
        });
      }
      activeDialogueActivityId = null;
      activeDialogueActivityPromise = null;
      lastDialogueActivityId = null;
      if (!root.agentAwareness?.startActivity) return null;
      const promise = root.agentAwareness.startActivity({
        action_type: "dialogue-turn", initiator: "player",
        goal: "Понять исправленное сообщение игрока, определить его смысл и подготовить ответ или действие.",
        context: { session_id: dialogueSession, turn_id: turn.id, topic: turn.topic, message_length: turn.text.length },
        provenance: { channel: "dialogue", source_type: "dialogue-turn", session_id: dialogueSession, speaker: "player" }
      }).then(activity => {
        activeDialogueActivityId = activity.id;
        lastDialogueActivityId = activity.id;
        return activity.id;
      }).catch(error => {
        console.warn("[Knowcraft dialogue memory] Activity start failed:", error);
        return null;
      });
      activeDialogueActivityPromise = promise;
      const id = await promise;
      if (id) await root.agentAwareness.recordActivityEvent(id, "player-message-recorded", {
        progress: { turn_id: turn.id, topic: turn.topic, message_length: turn.text.length }
      }).catch(() => {});
      return id;
    });
  }

  function recordDialogueActivityEvent(eventType, payload = {}) {
    return queueDialogueLifecycle(async () => {
      const pending = activeDialogueActivityPromise;
      const id = activeDialogueActivityId || (pending ? await pending : null);
      if (!id || !root.agentAwareness?.recordActivityEvent) return null;
      return root.agentAwareness.recordActivityEvent(id, eventType, payload).catch(error => {
        console.warn("[Knowcraft dialogue memory] Activity event failed:", error);
        return null;
      });
    });
  }

  function finishDialogueActivity(turn, result = {}) {
    return queueDialogueLifecycle(async () => {
      const pending = activeDialogueActivityPromise;
      const id = activeDialogueActivityId || (pending ? await pending : null);
      if (!id || !root.agentAwareness?.recordActivityEvent) return null;
      const persisted = await persistDialogueClosure(id, "assistant-response", {
        status: "completed",
        result: { assistant_turn_id: turn.id, response_length: turn.text.length,
          response_act: result.act || "answer", topic: turn.topic }
      });
      if (!persisted) return null;
      lastDialogueActivityId = id;
      if (activeDialogueActivityId === id) {
        activeDialogueActivityId = null;
        activeDialogueActivityPromise = null;
      }
      return id;
    });
  }
  function getCurrentActivityId() { return activeDialogueActivityId || lastDialogueActivityId || null; }

  const GOAL_PLAN_SCHEMA = "knowcraft.goal-plan";
  const GOAL_PLAN_VERSION = 1;
  const GOAL_PLAN_STATUSES = new Set(["awaiting-arguments", "ready", "running", "completed", "failed", "interrupted", "cancelled"]);
  const GOAL_STEP_STATUSES = new Set(["pending", "awaiting", "running", "completed", "failed", "interrupted", "cancelled"]);
  function normalizeGoalPlan(plan) {
    if (!plan || typeof plan !== "object" || Array.isArray(plan)) return null;
    return {
      ...plan,
      schema: plan.schema || GOAL_PLAN_SCHEMA,
      version: Number.isInteger(plan.version) ? plan.version : GOAL_PLAN_VERSION,
      steps: Array.isArray(plan.steps) ? plan.steps.map(step => ({ ...step })) : [],
      intent: plan.intent && typeof plan.intent === "object" ? {
        ...plan.intent,
        schema: plan.intent.schema || "knowcraft.intent",
        version: Number.isInteger(plan.intent.version) ? plan.intent.version : 1,
        id: plan.intent.id || plan.id || null,
        action: plan.intent.action || plan.action || null,
        arguments: Array.isArray(plan.intent.arguments) ? plan.intent.arguments : [],
        requiredArguments: Array.isArray(plan.intent.requiredArguments) ? plan.intent.requiredArguments : [],
        missingArguments: Array.isArray(plan.intent.missingArguments) ? plan.intent.missingArguments : []
      } : null,
      provenance: plan.provenance && typeof plan.provenance === "object" ? { ...plan.provenance } : {}
    };
  }
  function validateGoalPlan(plan) {
    const errors = [];
    if (!plan || typeof plan !== "object" || Array.isArray(plan)) return { valid: false, errors: ["plan must be an object"] };
    if (plan.schema !== GOAL_PLAN_SCHEMA) errors.push("schema is invalid");
    if (plan.version !== GOAL_PLAN_VERSION) errors.push("unsupported version");
    if (typeof plan.id !== "string" || !plan.id.trim()) errors.push("id is required");
    if (typeof plan.goal !== "string" || !plan.goal.trim()) errors.push("goal is required");
    if (typeof plan.action !== "string" || !plan.action.trim()) errors.push("action is required");
    if (!GOAL_PLAN_STATUSES.has(plan.status)) errors.push("status is invalid");
    if (!Array.isArray(plan.steps) || !plan.steps.length) errors.push("steps must be a non-empty array");
    else {
      const ids = new Set();
      for (const [index, step] of plan.steps.entries()) {
        if (!step || typeof step !== "object" || Array.isArray(step)) { errors.push("steps[" + index + "] must be an object"); continue; }
        if (typeof step.id !== "string" || !step.id.trim() || ids.has(step.id)) errors.push("steps[" + index + "].id must be unique");
        ids.add(step.id);
        if (!GOAL_STEP_STATUSES.has(step.status)) errors.push("steps[" + index + "].status is invalid");
      }
      for (const id of ["validate-intent", "resolve-arguments", "execute-action", "verify-result"]) {
        if (!ids.has(id)) errors.push("required step is missing: " + id);
      }
    }
    if (!plan.intent || typeof plan.intent !== "object" || Array.isArray(plan.intent)) errors.push("intent is required");
    else {
      if (plan.intent.schema !== "knowcraft.intent") errors.push("intent.schema is invalid");
      if (!Number.isInteger(plan.intent.version) || plan.intent.version < 1) errors.push("intent.version is invalid");
      if (plan.intent.id !== plan.id) errors.push("intent.id must match plan.id");
      if (plan.intent.action !== plan.action) errors.push("intent.action must match plan.action");
      for (const key of ["arguments", "requiredArguments", "missingArguments"]) {
        if (!Array.isArray(plan.intent[key])) errors.push("intent." + key + " must be an array");
      }
    }
    if (!plan.provenance || typeof plan.provenance !== "object" || Array.isArray(plan.provenance)) errors.push("provenance is required");
    if (typeof plan.createdAt !== "string" || typeof plan.updatedAt !== "string") errors.push("timestamps are required");
    if (["completed"].includes(plan.status)) {
      const execute = plan.steps?.find(step => step.id === "execute-action");
      const verify = plan.steps?.find(step => step.id === "verify-result");
      if (execute?.status !== "completed" || verify?.status !== "completed") errors.push("completed plan requires completed execution and verification");
    }
    return { valid: errors.length === 0, errors };
  }
  function assertGoalPlan(plan) {
    const result = validateGoalPlan(plan);
    if (!result.valid) throw new TypeError("Invalid GoalPlan: " + result.errors.join("; "));
    return plan;
  }
  function cloneGoalPlan(plan) {
    return plan ? JSON.parse(JSON.stringify(normalizeGoalPlan(plan))) : null;
  }
  function queueGoalPlan(operation) {
    const next = goalPlanLifecycle.catch(() => null).then(operation);
    goalPlanLifecycle = next;
    return next;
  }
  async function restoreGoalPlan() {
    if (goalPlanRestored) return;
    if (goalPlanRestorePromise) return goalPlanRestorePromise;
    goalPlanRestorePromise = (async () => {
      if (!root.agentAwareness?.listActivities) {
        await new Promise(resolve => window.addEventListener("knowcraft:agent-awareness-ready", resolve, { once: true }));
      }
      if (!root.agentAwareness?.listActivities) return;
      try {
        const [running, paused] = await Promise.all([
          root.agentAwareness.listActivities({ action_type: "assistant-goal-plan", status: "running", limit: "100" }),
          root.agentAwareness.listActivities({ action_type: "assistant-goal-plan", status: "paused", limit: "100" })
        ]);
        const candidate = [...(running.activities || []), ...(paused.activities || [])]
          .filter(item => item.context?.dialogue_session_id === dialogueSession && item.context?.goal_plan?.id)
          .sort((a, b) => String(b.updated_at || b.started_at).localeCompare(String(a.updated_at || a.started_at)))[0];
        if (candidate) {
          activeGoalPlan = normalizeGoalPlan(candidate.context.goal_plan);
          goalPlanActivityId = candidate.id;
          if (activeGoalPlan.status === "awaiting-arguments" && activeGoalPlan.intent) {
            const intent = activeGoalPlan.intent;
            pendingTask = {
              id: activeGoalPlan.id,
              status: "awaiting-argument",
              action: activeGoalPlan.action,
              intent: {
                ...intent,
                schema: intent.schema || "knowcraft.intent",
                version: intent.version || 1,
                id: activeGoalPlan.id,
                status: "incomplete",
                action: activeGoalPlan.action,
                arguments: Array.isArray(intent.arguments) ? intent.arguments : [],
                requiredArguments: Array.isArray(intent.requiredArguments) ? intent.requiredArguments : [],
                missingArguments: Array.isArray(intent.missingArguments) ? intent.missingArguments : []
              },
              arguments: Array.isArray(intent.arguments) ? intent.arguments : [],
              requiredArguments: Array.isArray(intent.requiredArguments) ? intent.requiredArguments : [],
              missingArguments: Array.isArray(intent.missingArguments) ? intent.missingArguments : [],
              sourceTurn: activeGoalPlan.sourceTurn,
              goalPlanId: activeGoalPlan.id,
              promptTurn: pendingPrompt?.turnTimestamp || null,
              promptArgumentRole: intent.missingArguments?.[0]?.role || null
            };
            if (pendingPrompt) {
              pendingPrompt.taskId = activeGoalPlan.id;
              pendingPrompt.expectedArgumentRole = intent.missingArguments?.[0]?.role || null;
            }
          }
        }
        goalPlanRestored = true;
      } catch (error) {
        goalPlanRestored = false;
        console.warn("[Knowcraft dialogue memory] Goal plan restore failed:", error);
      } finally {
        goalPlanRestorePromise = null;
      }
    })();
    return goalPlanRestorePromise;
  }
  function clearPendingGoalContext(planId, reason) {
    if (!planId) return;
    if (pendingTask && (pendingTask.id === planId || pendingTask.goalPlanId === planId)) pendingTask = null;
    if (pendingPrompt?.taskId === planId) {
      resolvedPrompts.push({ ...pendingPrompt, status: reason || "goal-plan-closed" });
      while (resolvedPrompts.length > 8) resolvedPrompts.shift();
      pendingPrompt = null;
    }
  }
  async function finishGoalPlanInternal(status, details = {}) {
    if (!activeGoalPlan || !goalPlanActivityId) {
      if (activeGoalPlan) {
        const terminal = ["completed", "failed", "interrupted", "cancelled"].includes(status) ? status : "failed";
        const finishedAt = new Date().toISOString();
        const steps = activeGoalPlan.steps.map(step => {
          if (terminal !== "completed" && step.id === "execute-action" && ["pending", "running"].includes(step.status)) {
            return { ...step, status: terminal };
          }
          return step;
        });
        const finalPlan = assertGoalPlan({ ...normalizeGoalPlan(activeGoalPlan), steps, status: terminal, finishedAt });
        clearPendingGoalContext(finalPlan.id, "goal-plan-" + terminal);
        lastGoalPlan = finalPlan;
        activeGoalPlan = null;
      }
      goalPlanActivityId = null;
      return cloneGoalPlan(lastGoalPlan);
    }
    const terminal = ["completed", "failed", "interrupted", "cancelled"].includes(status) ? status : "interrupted";
    const finishedAt = new Date().toISOString();
    if (terminal === "completed") {
      const hasResult = Object.prototype.hasOwnProperty.call(details, "result")
        && details.result !== null && details.result !== undefined;
      const explicitlyVerified = details.verification?.status === "verified";
      if (!hasResult && !explicitlyVerified) {
        throw new Error("GoalPlan completion requires a concrete result or explicit verification.");
      }
    }
    const finalSteps = activeGoalPlan.steps.map(step => {
      if (terminal === "completed" && (step.id === "execute-action" || step.id === "verify-result")) {
        return { ...step, status: "completed" };
      }
      if (terminal !== "completed" && step.id === "execute-action"
        && ["pending", "running"].includes(step.status)) return { ...step, status: terminal };
      return step;
    });
    const finalPlan = { ...activeGoalPlan, steps: finalSteps, status: terminal, finishedAt };
    const result = await root.agentAwareness.recordActivityEvent(goalPlanActivityId, "goal-plan-" + terminal, {
      status: terminal,
      event_id: "goal-plan-terminal:" + goalPlanActivityId,
      result: { ...details, goal_plan: finalPlan },
      context: { goal_plan: finalPlan, finished_at: finishedAt }
    });
    clearPendingGoalContext(finalPlan.id, "goal-plan-" + terminal);
    activeGoalPlan = null;
    lastGoalPlan = finalPlan;
    goalPlanActivityId = null;
    return cloneGoalPlan(lastGoalPlan);
  }
  function beginGoalPlan({ id, goal, intent, sourceTurn = null, requiresArguments = false, provenance = {} } = {}) {
    return queueGoalPlan(async () => {
      await restoreGoalPlan();
      const planId = clean(id, 160);
      if (!planId || !clean(goal, 1000)) throw new Error("Goal plan requires a stable ID and a goal description.");
      if (activeGoalPlan?.id === planId) {
        const refreshedIntent = intent || {};
        activeGoalPlan.intent = {
          ...activeGoalPlan.intent,
          schema: refreshedIntent.schema || activeGoalPlan.intent?.schema || "knowcraft.intent",
          version: refreshedIntent.version || activeGoalPlan.intent?.version || 1,
          id: planId,
          action: clean(refreshedIntent.action || activeGoalPlan.action, 80),
          predicate: refreshedIntent.predicate
            ? { lemma: clean(refreshedIntent.predicate.lemma, 100), partOfSpeech: clean(refreshedIntent.predicate.partOfSpeech, 40) }
            : activeGoalPlan.intent?.predicate || null,
          status: clean(refreshedIntent.status || activeGoalPlan.intent?.status, 24),
          certainty: refreshedIntent.certainty
            ? { level: clean(refreshedIntent.certainty.level, 20), score: Number(refreshedIntent.certainty.score) || null }
            : activeGoalPlan.intent?.certainty || null,
          execution: refreshedIntent.execution
            ? { action: clean(refreshedIntent.execution.action, 80), args: refreshedIntent.execution.args || {} }
            : activeGoalPlan.intent?.execution || null,
          target: refreshedIntent.target || activeGoalPlan.intent?.target || null,
          arguments: Array.isArray(refreshedIntent.arguments) ? refreshedIntent.arguments.slice(0, 12) : activeGoalPlan.intent?.arguments || [],
          requiredArguments: Array.isArray(refreshedIntent.requiredArguments) ? refreshedIntent.requiredArguments.slice(0, 12) : activeGoalPlan.intent?.requiredArguments || [],
          missingArguments: Array.isArray(refreshedIntent.missingArguments) ? refreshedIntent.missingArguments.slice(0, 8) : activeGoalPlan.intent?.missingArguments || []
        };
        const argumentStep = activeGoalPlan.steps.find(item => item.id === "resolve-arguments");
        if (activeGoalPlan.status !== "running") {
          if (refreshedIntent.status === "resolved" || !activeGoalPlan.intent.missingArguments.length) {
            activeGoalPlan.status = "ready";
            if (argumentStep) argumentStep.status = "completed";
          } else if (refreshedIntent.status === "incomplete" || activeGoalPlan.intent.missingArguments.length) {
            activeGoalPlan.status = "awaiting-arguments";
            if (argumentStep) argumentStep.status = "awaiting";
          }
        }
        activeGoalPlan.updatedAt = new Date().toISOString();
        assertGoalPlan(activeGoalPlan);
        return cloneGoalPlan(activeGoalPlan);
      }
      if (activeGoalPlan) {
        await finishGoalPlanInternal("interrupted", { reason: "superseded-by-new-goal", next_goal_id: planId });
      }
      const now = new Date().toISOString();
      const action = clean(intent?.action, 80);
      const missing = Boolean(requiresArguments || intent?.status === "incomplete" || intent?.missingArguments?.length);
      activeGoalPlan = {
        schema: GOAL_PLAN_SCHEMA,
        version: GOAL_PLAN_VERSION,
        id: planId,
        goal: clean(goal, 1000),
        action,
        status: missing ? "awaiting-arguments" : "ready",
        sourceTurn: sourceTurn ?? null,
        createdAt: now,
        updatedAt: now,
        steps: [
          { id: "validate-intent", label: "Проверить семантическое намерение", status: "completed" },
          { id: "resolve-arguments", label: "Собрать и проверить обязательные аргументы", status: missing ? "awaiting" : "completed" },
          { id: "execute-action", label: "Выполнить действие", status: "pending" },
          { id: "verify-result", label: "Проверить результат", status: "pending" }
        ],
        intent: {
          schema: intent?.schema || "knowcraft.intent",
          version: intent?.version || 1,
          id: planId,
          action,
          predicate: intent?.predicate
            ? { lemma: clean(intent.predicate.lemma, 100), partOfSpeech: clean(intent.predicate.partOfSpeech, 40) }
            : null,
          status: clean(intent?.status, 24),
          certainty: intent?.certainty
            ? { level: clean(intent.certainty.level, 20), score: Number(intent.certainty.score) || null }
            : null,
          execution: intent?.execution
            ? { action: clean(intent.execution.action, 80), args: intent.execution.args || {} }
            : null,
          target: intent?.target || null,
          arguments: Array.isArray(intent?.arguments) ? intent.arguments.slice(0, 12) : [],
          requiredArguments: Array.isArray(intent?.requiredArguments) ? intent.requiredArguments.slice(0, 12) : [],
          missingArguments: Array.isArray(intent?.missingArguments) ? intent.missingArguments.slice(0, 8) : []
        },
        provenance: { ...provenance, channel: "dialogue", session_id: dialogueSession }
      };
      assertGoalPlan(activeGoalPlan);
      goalPlanActivityId = null;
      if (root.agentAwareness?.startActivity) {
        try {
          const activity = await root.agentAwareness.startActivity({
            action_type: "assistant-goal-plan",
            initiator: "player",
            goal: activeGoalPlan.goal,
            context: { dialogue_session_id: dialogueSession, goal_plan: activeGoalPlan },
            provenance: {
              channel: "dialogue", source_type: "goal-plan",
              session_id: dialogueSession, source_turn: sourceTurn ?? null
            }
          });
          goalPlanActivityId = activity.id;
          if (missing) await root.agentAwareness.recordActivityEvent(goalPlanActivityId, "goal-awaiting-arguments", {
            status: "paused",
            progress: { step_id: "resolve-arguments", step_status: "awaiting" },
            context: { goal_plan: activeGoalPlan }
          });
        } catch (error) {
          try {
            const [running, paused] = await Promise.all([
              root.agentAwareness.listActivities({ action_type: "assistant-goal-plan", status: "running", limit: "100" }),
              root.agentAwareness.listActivities({ action_type: "assistant-goal-plan", status: "paused", limit: "100" })
            ]);
            const existing = [...(running.activities || []), ...(paused.activities || [])]
              .find(item => item.context?.goal_plan?.id === planId
                && item.context?.dialogue_session_id === dialogueSession);
            if (existing) {
              goalPlanActivityId = existing.id;
              if (missing && existing.status === "running") {
                await root.agentAwareness.recordActivityEvent(existing.id, "goal-awaiting-arguments", {
                  status: "paused",
                  event_id: "goal-plan-awaiting:" + existing.id,
                  progress: { step_id: "resolve-arguments", step_status: "awaiting" },
                  context: { goal_plan: activeGoalPlan }
                });
              }
            }
          } catch (recoveryError) {
            console.warn("[Knowcraft dialogue memory] Goal plan activity lookup failed:", recoveryError);
          }
          console.warn("[Knowcraft dialogue memory] Goal plan persistence failed:", error);
        }
      }
      return cloneGoalPlan(activeGoalPlan);
    });
  }
  function updateGoalPlanStep(stepId, status, details = {}) {
    return queueGoalPlan(async () => {
      if (!activeGoalPlan) return null;
      const step = activeGoalPlan.steps.find(item => item.id === stepId);
      if (!step) throw new Error("Unknown GoalPlan step: " + String(stepId));
      if (!GOAL_STEP_STATUSES.has(status)) throw new Error("Invalid GoalPlan step status: " + String(status));
      if (["completed", "failed", "interrupted", "cancelled"].includes(step.status) && step.status !== status) {
        throw new Error("Cannot change terminal GoalPlan step status: " + stepId);
      }
      const allowed = {
        pending: new Set(["running", "awaiting", "completed", "failed", "interrupted", "cancelled"]),
        awaiting: new Set(["running", "completed", "failed", "interrupted", "cancelled"]),
        running: new Set(["completed", "failed", "interrupted", "cancelled"])
      };
      if (step.status !== status && !allowed[step.status]?.has(status)) {
        throw new Error("Invalid GoalPlan step transition: " + step.status + " -> " + status);
      }
      step.status = status;
      if (details.task_id != null) step.taskId = String(details.task_id);
      step.updatedAt = new Date().toISOString();
      activeGoalPlan.updatedAt = step.updatedAt;
      if (stepId === "resolve-arguments" && status === "completed") activeGoalPlan.status = "ready";
      if (stepId === "execute-action" && status === "running") activeGoalPlan.status = "running";
      assertGoalPlan(activeGoalPlan);
      if (goalPlanActivityId && root.agentAwareness?.recordActivityEvent) {
        const persistedStatus = activeGoalPlan.status === "awaiting-arguments" ? "paused" : "running";
        await root.agentAwareness.recordActivityEvent(goalPlanActivityId, "goal-step-" + status, {
          status: persistedStatus,
          progress: { step_id: stepId, step_status: status, details },
          context: { goal_plan: activeGoalPlan }
        });
      }
      return cloneGoalPlan(activeGoalPlan);
    });
  }
  function finishGoalPlan(status, details = {}) {
    return queueGoalPlan(async () => {
      if (!activeGoalPlan) return cloneGoalPlan(lastGoalPlan);
      const terminal = ["completed", "failed", "interrupted", "cancelled"].includes(status) ? status : "failed";
      if (terminal === "completed") {
        const execution = activeGoalPlan.steps.find(step => step.id === "execute-action");
        const verification = activeGoalPlan.steps.find(step => step.id === "verify-result");
        const hasResult = Object.prototype.hasOwnProperty.call(details, "result")
          && details.result !== null && details.result !== undefined;
        const explicitlyVerified = details.verification?.status === "verified";
        if (!hasResult && !explicitlyVerified) {
          throw new Error("GoalPlan completion requires a concrete result or explicit verification.");
        }
        if (execution && !["completed"].includes(execution.status)) execution.status = "completed";
        if (verification && !["completed"].includes(verification.status)) verification.status = "completed";
      } else {
        const step = activeGoalPlan.steps.find(item => item.id === "execute-action");
        if (step && ["pending", "running"].includes(step.status)) step.status = terminal;
      }
      return finishGoalPlanInternal(terminal, details);
    });
  }
  function getGoalPlan() { return cloneGoalPlan(activeGoalPlan || lastGoalPlan); }
  function reconcileGoalPlan(agentStatus = {}) {
    return queueGoalPlan(async () => {
      await restoreGoalPlan();
      if (!activeGoalPlan || activeGoalPlan.status !== "running") return cloneGoalPlan(activeGoalPlan);
      const execution = activeGoalPlan.steps.find(step => step.id === "execute-action");
      const expectedTaskId = execution?.taskId == null ? null : String(execution.taskId);
      const activeTaskId = agentStatus.activeTask?.taskId ?? agentStatus.activeTask?.id;
      if (activeTaskId != null && expectedTaskId && String(activeTaskId) === expectedTaskId) {
        return cloneGoalPlan(activeGoalPlan);
      }
      if (agentStatus.lastResult?.taskId != null && expectedTaskId
        && String(agentStatus.lastResult.taskId) === expectedTaskId) {
        return finishGoalPlanInternal("completed", { result: agentStatus.lastResult.result || agentStatus.lastResult, verification: { status: "verified", method: "recovered-agent-result" } });
      }
      if (agentStatus.lastError?.taskId != null && expectedTaskId
        && String(agentStatus.lastError.taskId) === expectedTaskId) {
        return finishGoalPlanInternal("failed", { recovered_error: agentStatus.lastError.message || "task-failed" });
      }
      return finishGoalPlanInternal("interrupted", {
        reason: "runtime-restored-without-matching-active-task",
        expected_task_id: expectedTaskId,
        active_task_id: activeTaskId == null ? null : String(activeTaskId)
      });
    });
  }

  window.addEventListener("knowcraft:agent-awareness-ready", () => {
    restoreGoalPlan().catch(error => console.warn("[Knowcraft dialogue memory] Goal plan restore failed:", error));
  });

  window.addEventListener("knowcraft:agent-interrupted", event => {
    if (event.detail?.reason !== "player_input") return;
    queueGoalPlan(async () => {
      const execution = activeGoalPlan?.steps?.find(step => step.id === "execute-action");
      if (!activeGoalPlan || (activeGoalPlan.status !== "running" && execution?.status !== "running")) return;
      return finishGoalPlanInternal("interrupted", {
        reason: "player-input", input: event.detail?.input || null
      });
    }).catch(error => console.warn("[Knowcraft dialogue memory] Goal interruption could not be persisted:", error));
  });

  const ready = fetch("/api/assistant/dialogue-memory?session_id=" + encodeURIComponent(dialogueSession), {
    credentials: "same-origin"
  }).then(response => {
    if (!response.ok) throw new Error("Dialogue memory restore failed: " + response.status);
    return response.json();
  }).then(async result => {
    const restoredSemanticRecords = Array.isArray(result.semantic_records) ? result.semantic_records : [];
    for (const item of restoredSemanticRecords) {
      if (!item?.turn_id || !item.semantic_record) continue;
      semanticRecords.set(String(item.turn_id), {
        turnId: String(item.turn_id),
        semanticRecord: item.semantic_record,
        createdAt: item.created_at || null,
        updatedAt: item.updated_at || null
      });
    }
    const restored = Array.isArray(result.turns) ? result.turns : [];
    for (const item of restored) {
      const turn = {
        id: item.id || item.turn_id || null,
        role: item.role, text: cleanTurnText(item.text, item.role), topic: item.topic || null,
        timestamp: ++sequence, createdAt: item.created_at || null,
        ...(item.role === "assistant" && item.act ? { act: item.act } : {}),
        ...(item.role === "assistant" && item.social_rule_id ? { socialRuleId: item.social_rule_id } : {}),
        ...(item.role === "assistant" && item.social_step_id ? { socialStepId: item.social_step_id } : {})
      };
      turns.push(turn);
      if (turn.role === "user") { extractUserFacts(turn.text, turn.timestamp); extractPersonalEvents(turn.text, turn.timestamp, turn.createdAt); }
      if (turn.topic) updateTopic(turn.topic, turn.timestamp);
      if (turn.role === "user" && pendingPrompt && lastAssistantAct?.timestamp === pendingPrompt.turnTimestamp) {
        pendingPrompt.candidateTurn = turn.timestamp;
        pendingPrompt.candidateText = turn.text;
      }
      if (turn.role === "assistant") {
        if (pendingPrompt?.candidateTurn) pendingPrompt = null;
        const act = /можешь спросить|могу (подсказать|рассказать)|давай поговорим/i.test(turn.text)
          ? "offer" : /\?\s*$/.test(turn.text) ? "question" : "answer";
        lastAssistantAct = {
          act: turn.act || act, text: turn.text, topic: turn.topic || currentTopic,
          timestamp: turn.timestamp, socialRuleId: turn.socialRuleId || null,
          socialStepId: turn.socialStepId || null
        };
        if (act === "question") bindTaskPrompt(turn, lastAssistantAct);
      }
    }
    while (turns.length > MAX_TURNS) turns.shift();
    persistenceAvailable = true;
    await restoreGoalPlan();
    await reconcileOrphanedDialogueActivities();
  }).catch(async error => {
    persistenceAvailable = false;
    console.error("[Knowcraft assistant] Could not restore dialogue memory:", error);
    await restoreGoalPlan();
    await reconcileOrphanedDialogueActivities();
  });
  function updateTopic(topic, sourceTurn = null) {
    const value = clean(topic);
    if (!value || value === currentTopic) return;
    if (currentTopic) {
      topicHistory.push({ topic: currentTopic, turnTimestamp: currentTopicTurn, returnedAt: null });
      while (topicHistory.length > 12) topicHistory.shift();
    }
    currentTopic = value;
    currentTopicTurn = sourceTurn;
  }
function bindTaskPrompt(turn, act) {
    pendingPrompt = createPrompt(turn, act);
    if (pendingTask && turn.topic === "intent-clarification") {
      pendingPrompt.taskId = pendingTask.id;
      pendingPrompt.expectedArgumentRole = pendingTask.missingArguments?.[0]?.role || null;
      pendingTask.promptTurn = turn.timestamp;
      pendingTask.promptArgumentRole = pendingPrompt.expectedArgumentRole;
    }
  }
  function createPrompt(turn, act) {
    const question = clean(turn.text);
    const clarification = /уточни|уточните|какой именно|какая именно|какое именно|какие именно|что именно|куда именно|кого именно|чего именно/i.test(question)
      || /intent-clarification/i.test(String(turn.topic || ""));
    const expectedResponse = /куда|где|место назначения/i.test(question) ? "location"
      : /кого|что именно|какой(?: именно)? объект|какую скалу|какой(?: именно)? кристалл/i.test(question) ? "object"
      : /почему|зачем/i.test(question) ? "reason"
      : /какой|какая|какое|какие|уточни|уточните/i.test(question) ? "clarification"
      : "free-form";
    return { id: "prompt-" + turn.timestamp, type: clarification ? "clarification" : "question",
      question, expectedResponse, topic: act.topic || null, turnTimestamp: turn.timestamp,
      candidateTurn: null, status: "pending" };
  }
  function clean(value) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  }
  function cleanTurnText(value, role) {
    const limit = role === "assistant" ? MAX_ASSISTANT_TEXT : MAX_TEXT;
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
  }
  function normalize(value) {
    return clean(value).toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^\p{L}\p{N}-]+/gu, " ").trim().replace(/\s+/g, " ");
  }
  function rememberFact(text, kind, confidence, details = {}) {
    const value = clean(text), key = normalize(value);
    if (!key || key.length < 5) return;
    facts.delete(key);
    const sourceTurn = details.sourceTurn || null;
    const sourceMessage = turns.find(turn => turn.timestamp === sourceTurn) || null;
    const sourceMessageId = String(details.sourceMessageId || sourceMessage?.id || "").trim()
      || (sourceTurn !== null ? "dialogue-turn:" + sourceTurn : "dialogue-memory:" + key);
    const recordedAt = details.sourceRecordedAt || sourceMessage?.createdAt || new Date().toISOString();
    facts.set(key, {
      schema: "knowcraft.dialogue-memory-record",
      schemaVersion: 1,
      recordType: "assertion",
      text: value, kind, confidence: null,
      extractionConfidence: Number.isFinite(confidence) ? confidence : null,
      epistemic: { status: "unverified", confidence: null, scope: "user-dialogue-statement" },
      provenance: {
        channel: "dialogue",
        sourceId: sourceMessageId,
        author: "user",
        recordedAt,
        method: "dialogue-memory-extraction",
        messageId: sourceMessageId,
        recordType: "assertion"
      },
      updatedAt: ++sequence,
      subject: details.subject || "user",
      predicate: details.predicate || kind,
      value: details.value || value,
      polarity: details.polarity || "positive",
      temporalScope: details.temporalScope || "unspecified",
      sourceTurn,
      sourceMessageId,
      sourceRecordedAt: recordedAt,
      references: Array.isArray(details.references) ? details.references : []
    });
    while (facts.size > MAX_FACTS) facts.delete(facts.keys().next().value);
  }

  function splitIntoClauses(text) {
    return clean(text).replace(/([.!?;])\s+/gu, "$1|")
      .replace(/\s+\b(но|однако|а также)\b\s+/giu, "|$1 ")
      .split("|").map(part => part.replace(/^[.!?;,:\s]+|[.!?;,:\s]+$/gu, "").trim())
      .filter(Boolean);
  }

  function findRecentReferent(pronoun, sourceTurn) {
    const normalized = String(pronoun || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
    const feminine = /^(она|ее|ей|нее|ней)$/u.test(normalized);
    const masculine = /^(он|его|ему|него|нему)$/u.test(normalized);
    const plural = /^(они|их|ним)$/u.test(normalized);
    const candidates = [
      { name: "Комплекс", aliases: ["комплекс", "помощница", "ассистентка"], gender: "f" },
      { name: "Knowcraft", aliases: ["knowcraft", "проект"], gender: "m" },
      { name: "робот", aliases: ["робот", "персонаж"], gender: "m" },
      { name: "игрок", aliases: ["игрок", "пользователь"], gender: "m" },
      { name: "кристалл", aliases: ["кристалл"], gender: "m" },
      { name: "скала", aliases: ["скала"], gender: "f" },
      { name: "игра", aliases: ["игра"], gender: "f" },
      { name: "карточки", aliases: ["карточки", "карточка"], gender: "p" }
    ];
    for (const turn of [...turns].filter(item => item.timestamp !== sourceTurn).reverse()) {
      const text = normalize(turn.text);
      const matches = candidates.filter(item =>
        item.aliases.some(alias => text.includes(normalize(alias))) &&
        (plural ? item.gender === "p" : feminine ? item.gender === "f" : masculine ? item.gender === "m" : true)
      );
      if (matches.length === 1) {
        return { entity: matches[0].name, turnTimestamp: turn.timestamp, pronoun: normalized };
      }
      if (matches.length > 1) return null;
    }
    return null;
  }

  function classifyClause(clause, sourceTurn) {
    const value = clean(clause);
    const lower = value.toLocaleLowerCase("ru").replace(/ё/g, "е");
    const negative = /(?:^|\s)(?:не|нет|никогда|ни)(?=\s|$)/iu.test(lower);
    const details = { sourceTurn, polarity: negative ? "negative" : "positive" };
    const referenceMatch = value.match(/^(она|он|они|ее|его|их|это|этот|эта|эти)\s+(.+)$/iu);
    if (referenceMatch) {
      const reference = findRecentReferent(referenceMatch[1], sourceTurn);
      if (reference) {
        rememberFact(value, "contextual_statement", 0.68, {
          ...details,
          subject: reference.entity,
          predicate: "contextual_statement",
          value: clean(referenceMatch[2]),
          references: [reference]
        });
        return true;
      }
    }
    const rules = [
      { kind: "goal", predicate: "wants", re: /^(?:я хочу|мне нужно|мне надо|планирую|моя цель|хочу научиться)\s+(.+)/iu },
      { kind: "preference", predicate: "prefers", re: /^(?:мне нравится|мне не нравится|предпочитаю|не хочу|не используй|давай без)\s*(.*)$/iu },
      { kind: "correction", predicate: "corrects", re: /^(?:нет[, ]|не так|я имел в виду|я имела в виду|исправь|на самом деле)\s*(.*)$/iu },
      { kind: "fact", predicate: "has_experience", re: /^(?:я уже|я умею|я не умею|у меня есть|я использую|я работаю с)\s+(.+)/iu },
      { kind: "identity", predicate: "is", re: /^я\s+(?:создатель|автор|разработчик|пользователь)\b(.+)$/iu },
      { kind: "identity", predicate: "named", re: /^(?:меня зовут|мое имя)\s+(.+)$/iu },
      { kind: "relationship", predicate: "named_entity", re: /^я назвал(?:а)?\s+(.+)$/iu }
    ];
    for (const rule of rules) {
      const match = value.match(rule.re);
      if (!match) continue;
      details.predicate = rule.predicate;
      details.value = clean(match[1] || value);
      details.temporalScope = rule.kind === "goal" ? "current_intent"
        : rule.kind === "preference" ? "preference"
        : rule.kind === "fact" ? "user_statement" : "unspecified";
      rememberFact(value, rule.kind, rule.kind === "correction" ? 1 : 0.86, details);
      return true;
    }
    return false;
  }

  function extractUserFacts(text, sourceTurn) {
    const clauses = splitIntoClauses(text);
    let extracted = 0;
    for (const clause of clauses) {
      if (classifyClause(clause, sourceTurn)) extracted += 1;
    }
    return extracted;
  }
  function parseRelativeDate(value, recordedAt) {
    const base = recordedAt && !Number.isNaN(Date.parse(recordedAt)) ? new Date(recordedAt) : new Date();
    const date = new Date(base.getFullYear(), base.getMonth(), base.getDate());
    const normalized = normalize(value);
    if (/(?<![\p{L}\p{N}_])позавчера(?![\p{L}\p{N}_])/u.test(normalized)) date.setDate(date.getDate() - 2);
    else if (/(?<![\p{L}\p{N}_])вчера(?![\p{L}\p{N}_])/u.test(normalized)) date.setDate(date.getDate() - 1);
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  }
  function extractPersonalEvents(text, sourceTurn, recordedAt = null) {
    const value = clean(text);
    const match = value.match(/^я\s+(?:(сегодня|вчера|позавчера)\s+)?(обедал(?:а)?|ужинал(?:а)?|завтракал(?:а)?|ел(?:а)?|кушал(?:а)?|питался(?:ась)?)\s+(.+)$/iu);
    if (!match) return 0;
    const when = match[1] || "сегодня";
    const action = /обедал/iu.test(match[2]) ? "обедал" : /ужинал/iu.test(match[2]) ? "ужинал"
      : /завтракал/iu.test(match[2]) ? "завтракал" : "ел";
    const object = clean(match[3]).replace(/[.!?]+$/u, "");
    if (!object) return 0;
    const event = {
      kind: "personal_event", eventType: "meal", action, object,
      occurredOn: parseRelativeDate(when, recordedAt),
      timeExpression: when, sourceText: value, sourceTurn,
      sourceRecordedAt: recordedAt || new Date().toISOString(),
      source: "user-reported", verification: "not_independently_verified",
      recordType: "assertion",
      epistemic: { status: "unverified", confidence: null, scope: "user-reported-personal-event" },
      provenance: {
        channel: "dialogue",
        sourceId: String(turns.find(turn => turn.timestamp === sourceTurn)?.id || "dialogue-turn:" + sourceTurn),
        author: "user",
        recordedAt: recordedAt || new Date().toISOString(),
        method: "user-reported-event",
        messageId: String(turns.find(turn => turn.timestamp === sourceTurn)?.id || "dialogue-turn:" + sourceTurn),
        recordType: "assertion"
      }
    };
    const key = [event.eventType, event.action, normalize(event.object), event.occurredOn].join("|");
    personalEvents.set(key, event);
    while (personalEvents.size > MAX_FACTS) personalEvents.delete(personalEvents.keys().next().value);
    return 1;
  }
  function recallPersonalEvent(question) {
    const normalized = normalize(question);
    if (!/(?<![\p{L}\p{N}_])(?:ел|ела|обедал|обедала|питался|питалась|кушал|кушала)(?![\p{L}\p{N}_])/u.test(normalized)
      || !/(?<![\p{L}\p{N}_])я(?![\p{L}\p{N}_])/u.test(normalized)) return null;
    const requestedTimeExpression = normalized.match(
      /(?<![\p{L}\p{N}_])(позавчера|вчера|сегодня)(?![\p{L}\p{N}_])/u
    )?.[1] || null;
    const referenceAt = turns.length ? turns[turns.length - 1].createdAt : null;
    const requestedDate = requestedTimeExpression ? parseRelativeDate(requestedTimeExpression, referenceAt) : null;
    const tokens = normalized.split(" ").filter(word => !new Set(["питался","питалась","ел","ела","обедал","обедала","кушал","кушала","ли","я","вчера","сегодня","позавчера","что","чем","на","обед"]).has(word));
    const stem = word => word.replace(/(?:ом|ем|ой|ей|ами|ями|ах|ях|ов|ев|а|я|у|ю|е|ы)$/u, "");
    const candidates = [...personalEvents.values()].filter(event => {
      if (requestedDate && event.occurredOn !== requestedDate) return false;
      const objectWords = normalize(event.object).split(" ").map(stem).filter(word => word.length > 2);
      return objectWords.length > 0 && objectWords.some(word => tokens.some(token => stem(token) === word));
    });
    if (candidates.length !== 1) return null;
    const event = candidates[0];
    const dateLabel = event.timeExpression === "вчера" ? "вчера" : event.timeExpression === "позавчера" ? "позавчера" : "сегодня";
    return {
      text: "Да. Ты сообщал, что " + dateLabel + " " + event.action + " " + event.object
        + ". Я опираюсь на твоё сообщение, а не на независимую проверку.",
      event
    };
  }

  function addTurn(role, text, metadata = {}) {
    const value = cleanTurnText(text, role);
    if (!value) return;
    if (metadata.onceKey && onceKeys.has(metadata.onceKey)) {
      const existing = [...turns].reverse().find(turn => turn.role === role && turn.text === value);
      return existing ? { id: existing.id || null, timestamp: existing.timestamp, role: existing.role, duplicate: true } : null;
    }
    if (metadata.onceKey) onceKeys.add(metadata.onceKey);
    // Loading/progress messages are not part of the meaningful conversation.
    if (role === "assistant" && /^(сейчас (определю|попробую)|приняла\. ищу|сохраняю текущие координаты|прокладываю путь|ищу точку)/i.test(value)) return;
    const turn = {
      role, text: value, topic: metadata.topic || currentTopic || null,
      timestamp: ++sequence, createdAt: new Date().toISOString(),
      ...(role === "assistant" && metadata.act ? { act: metadata.act } : {}),
      ...(role === "assistant" && metadata.socialRuleId ? { socialRuleId: metadata.socialRuleId } : {}),
      ...(role === "assistant" && metadata.socialStepId ? { socialStepId: metadata.socialStepId } : {}),
      ...(role === "user" && metadata.interaction && typeof metadata.interaction === "object"
        ? { interaction: JSON.parse(JSON.stringify(metadata.interaction)) } : {})
    };
    turn.id = persistTurn(turn);
    turns.push(turn);
    asyncContextQuery = null;
    asyncContextPromise = null;
    if (role === "user" && pendingPrompt && lastAssistantAct?.timestamp === pendingPrompt.turnTimestamp) {
      pendingPrompt.candidateTurn = turn.timestamp;
      pendingPrompt.candidateText = value;
    }
    if (role === "assistant") {
      if (pendingPrompt?.candidateTurn) {
        resolvedPrompts.push({ ...pendingPrompt, status: "unresolved-after-following-response" });
        while (resolvedPrompts.length > 8) resolvedPrompts.shift();
        pendingPrompt = null;
      }
      const act = metadata.act || (/можешь спросить|могу (подсказать|рассказать)|давай поговорим/i.test(value)
        ? "offer" : /\?\s*$/.test(value) ? "question" : "answer");
      lastAssistantAct = { act, text: value, topic: metadata.topic || currentTopic, timestamp: turn.timestamp, socialRuleId: metadata.socialRuleId || null, socialStepId: metadata.socialStepId || null };
      if (act === "question") bindTaskPrompt(turn, lastAssistantAct);
      finishDialogueActivity(turn, { act }).catch(() => {});
    }
    while (turns.length > MAX_TURNS) turns.shift();
    if (role === "user") {
      if (!metadata.suppressActivity) beginDialogueActivity(turn).catch(() => {});
      // UI interactions are contextual events, not natural-language claims.
      if (!metadata.interaction) {
        extractUserFacts(value, turn.timestamp);
        extractPersonalEvents(value, turn.timestamp, turn.createdAt);
        root.dialogueKnowledge?.submitDialogueClaims?.(turn, [...facts.values()], dialogueSession);
      }
    }
    if (metadata.topic) updateTopic(metadata.topic, turn.timestamp);
    return { id: turn.id, timestamp: turn.timestamp, role: turn.role };
  }
  function recordDialogueEvent({
    diagnosticKind = null, trigger = "assistant-ui", action = null, reaction = null,
    assistantReady = true, delayMs = 0, greetingTiming = null
  } = {}) {
    const eventId = globalThis.crypto?.randomUUID?.()
      || ("dialogue-event:" + Date.now().toString(16) + ":" + Math.random().toString(16).slice(2));
    const turnReference = turn => turn?.id || (turn?.timestamp ? "turn:" + turn.timestamp : null);
    let actionTurn = null;
    let reactionTurn = null;
    const reactionText = String(reaction?.text || "").trim();
    const actionName = String(action?.action || "").trim();
    const actionText = String(action?.text || "").trim();
    if (actionName) {
      const interaction = {
        type: "ui-action",
        action: actionName,
        target: String(action.target || "assistant"),
        source: String(action.source || "assistant-widget"),
        ...(action.details && typeof action.details === "object"
          ? { details: JSON.parse(JSON.stringify(action.details)) } : {})
      };
      actionTurn = addTurn("user", actionText || ("Выполнил действие интерфейса: " + actionName + "."),
        { interaction, suppressActivity: !reactionText });
    }
    if (reactionText) {
      reactionTurn = addTurn("assistant", reactionText, {
        act: reaction.act || "offer",
        ...(reaction.onceKey ? { onceKey: reaction.onceKey } : {})
      });
    }
    const kind = diagnosticKind || (reactionText
      ? "system-dialogue" : "user-action");
    const detail = {
      eventId, diagnosticKind: kind, trigger, assistantReady: assistantReady === true,
      delayMs: Math.max(0, Number(delayMs) || 0),
      ...(diagnosticKind === "initial-greeting" && greetingTiming && typeof greetingTiming === "object"
        ? { greetingTiming: JSON.parse(JSON.stringify(greetingTiming)) } : {}),
      action: actionName ? {
        action: actionName,
        text: actionText || ("Выполнил действие интерфейса: " + actionName + "."),
        target: String(action.target || "assistant"),
        source: String(action.source || "assistant-widget"),
        turnId: turnReference(actionTurn)
      } : null,
      reaction: reactionText ? {
        text: reactionText, turnId: turnReference(reactionTurn)
      } : null,
      dialogueTurnId: turnReference(reactionTurn) || turnReference(actionTurn),
      occurredAt: new Date().toISOString()
    };
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-dialogue-event", { detail }));
    return JSON.parse(JSON.stringify(detail));
  }

  function resolvePendingPrompt({ promptTimestamp, responseTurn, relation = "answer" } = {}) {
    if (!pendingPrompt || pendingPrompt.turnTimestamp !== promptTimestamp
      || pendingPrompt.candidateTurn !== responseTurn) return false;
    resolvedPrompts.push({ ...pendingPrompt, status: "answered", responseTurn, relation });
    while (resolvedPrompts.length > 8) resolvedPrompts.shift();
    pendingPrompt = null;
    return true;
  }
  function resolveTopicReturn(query) {
    const normalized = normalize(query);
    const match = normalized.match(/^(?:а )?(?:вернемся к|возвращаемся к|возвращаясь к|снова о|снова про)\s+(.+)$/u);
    if (!match) return null;
    const requested = match[1];
    const found = [...topicHistory].reverse().find(item => {
      const topic = normalize(item.topic);
      return topic && (requested === topic || requested.includes(topic) || topic.includes(requested));
    });
    if (!found) return null;
    const previousTopic = currentTopic;
    if (previousTopic && previousTopic !== found.topic) topicHistory.push({ topic: previousTopic, turnTimestamp: currentTopicTurn, returnedAt: null });
    currentTopic = found.topic;
    currentTopicTurn = found.turnTimestamp || null;
    found.returnedAt = ++sequence;
    return { topic: currentTopic, sourceTurn: found.turnTimestamp || null, previousTopic };
  }
  function getRevisionHistory(targetTurnId) {
    const target = String(targetTurnId ?? "");
    if (!target) return [];
    return [...semanticRecords.values()]
      .filter(item => item.semanticRecord?.learning?.revision
        && String(item.semanticRecord.learning.revision.targetTurnId || "") === target)
      .sort((a, b) => Number(a.semanticRecord.learning.revision.revisionNumber || 0)
        - Number(b.semanticRecord.learning.revision.revisionNumber || 0)
        || String(a.turnId).localeCompare(String(b.turnId)))
      .map(item => ({
        ...JSON.parse(JSON.stringify(item.semanticRecord.learning.revision)),
        sourceRecordId: item.turnId,
        correctedText: String(item.semanticRecord.source?.text
          || item.semanticRecord.learning?.text || "")
      }));
  }

  function buildSemanticHistory(limit = 12, query = "", preferredTurnIds = null) {
    const allRecords = [...semanticRecords.values()]
      .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || ""))
        || String(a.turnId).localeCompare(String(b.turnId)));
    const queryTokens = [...new Set(normalize(query).split(/\s+/u).filter(token => token.length > 1))];
    let selectedRecords = allRecords.slice(-limit);
    if (Array.isArray(preferredTurnIds) && preferredTurnIds.length) {
      const byId = new Map(allRecords.map(item => [String(item.turnId), item]));
      selectedRecords = preferredTurnIds.map(id => byId.get(String(id))).filter(Boolean).slice(0, limit);
      const selectedIds = new Set(selectedRecords.map(item => String(item.turnId)));
      for (const item of allRecords.slice().reverse()) {
        if (selectedRecords.length >= limit) break;
        if (selectedIds.has(String(item.turnId))) continue;
        selectedRecords.push(item);
        selectedIds.add(String(item.turnId));
      }
      selectedRecords.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || ""))
        || String(a.turnId).localeCompare(String(b.turnId)));
    } else if (queryTokens.length) {
      const ranked = allRecords.map(item => {
        const record = item.semanticRecord || {};
        const message = record.message || {};
        const meaning = message.meaning || record.learning?.meaning || {};
        const learning = record.learning || {};
        const searchText = normalize([
          record.source?.text, message.source?.text, learning.text,
          ...(meaning.entities || []).map(entity => entity?.name || entity?.lemma || ""),
          ...(meaning.relations || []).flatMap(relation => [relation?.subject, relation?.predicate, relation?.object]),
          ...(record.analysis?.semanticRoles || learning.semanticRoles || []).map(role => role?.lemma || ""),
          ...(Array.isArray(learning.items) ? learning.items.map(entry =>
            [entry?.kind, JSON.stringify(entry?.content ?? "")].filter(Boolean).join(" ")) : []),
          record.analysis?.discourse?.speechAct,
          learning.revision?.targetText,
          learning.revision?.targetTurnId,
          learning.revision?.kind
        ].filter(Boolean).join(" "));
        const score = queryTokens.reduce((total, token) => total + (searchText.includes(token) ? 1 : 0), 0);
        return { item, score };
      }).filter(entry => entry.score > 0)
        .sort((a, b) => b.score - a.score
          || String(b.item.createdAt || "").localeCompare(String(a.item.createdAt || "")));
      selectedRecords = ranked.slice(0, limit).map(entry => entry.item);
      const selectedIds = new Set(selectedRecords.map(item => item.turnId));
      for (const item of allRecords.slice().reverse()) {
        if (selectedRecords.length >= limit) break;
        if (selectedIds.has(item.turnId)) continue;
        selectedRecords.push(item);
        selectedIds.add(item.turnId);
      }
      selectedRecords.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || ""))
        || String(a.turnId).localeCompare(String(b.turnId)));
    }
    return selectedRecords.map(item => {
      const record = item.semanticRecord || {};
      const message = record.message || {};
      const analysis = record.analysis || {};
      const meaning = message.meaning || record.learning?.meaning || {};
      const entities = Array.isArray(meaning.entities) ? meaning.entities : [];
      const roles = Array.isArray(analysis.semanticRoles) ? analysis.semanticRoles
        : Array.isArray(record.learning?.semanticRoles) ? record.learning.semanticRoles : [];
      const relations = Array.isArray(meaning.relations) ? meaning.relations : [];
      const learningItems = Array.isArray(record.learning?.items) ? record.learning.items : [];
      const revision = record.learning?.revision || null;
      const rawRevisionHistory = revision?.targetTurnId
        ? getRevisionHistory(revision.targetTurnId) : [];
      const revisionHistory = rawRevisionHistory.map((entry, index) => ({
        ...entry, status: index === rawRevisionHistory.length - 1 ? "active" : "superseded"
      }));
      const activeRevision = revisionHistory.length
        ? revisionHistory[revisionHistory.length - 1] : null;
      const targetRevisionHistory = getRevisionHistory(item.turnId).map((entry, index, history) => ({
        ...entry, status: index === history.length - 1 ? "active" : "superseded"
      }));
      const activeTargetRevision = targetRevisionHistory.length
        ? targetRevisionHistory[targetRevisionHistory.length - 1] : null;
      const dialogueActs = Array.isArray(message.dialogue?.acts) ? message.dialogue.acts
        : Array.isArray(record.learning?.dialogueActs) ? record.learning.dialogueActs : [];
      return {
        turnId: item.turnId,
        createdAt: item.createdAt || null,
        semanticRecord: JSON.parse(JSON.stringify(record)),
        learning: record.learning ? JSON.parse(JSON.stringify(record.learning)) : null,
        learningItems: JSON.parse(JSON.stringify(learningItems)),
        revision: revision ? JSON.parse(JSON.stringify(revision)) : null,
        revisionHistory,
        activeRevision,
        targetRevisionHistory,
        activeTargetRevision,
        isActiveRevision: Boolean(revision && activeRevision?.id === revision.id),
        text: cleanTurnText(record.source?.text || message.source?.text || record.learning?.text || "", "user"),
        speechAct: analysis.discourse?.speechAct || message.interpretation?.speechAct || record.learning?.speechAct || null,
        dialogueActs: dialogueActs.map(act => ({
          id: act.id || null, type: act.type || "undetermined",
          function: act.function || "undetermined",
          proposition: act.proposition ? JSON.parse(JSON.stringify(act.proposition)) : null,
          unresolved: Array.isArray(act.unresolved) ? JSON.parse(JSON.stringify(act.unresolved)) : []
        })),
        dialogueIntent: analysis.dialogueIntent || record.learning?.dialogueIntent || null,
        intent: analysis.intent || record.learning?.intent || null,
        entities: entities.map(entity => ({
          name: clean(entity?.name || entity?.lemma),
          type: entity?.type || null,
          role: entity?.role || null
        })).filter(entity => entity.name),
        semanticRoles: roles.map(role => ({
          role: role?.role || null, lemma: clean(role?.lemma), partOfSpeech: role?.partOfSpeech || null
        })).filter(role => role.lemma),
        relations: relations.map(relation => ({
          subject: clean(relation?.subject), predicate: clean(relation?.predicate),
          object: clean(relation?.object), polarity: relation?.polarity || null
        })).filter(relation => relation.subject || relation.object)
      };
    }).filter(item => item.text || item.entities.length || item.semanticRoles.length);
  }

  function collectDialogueTurnReferences(record) {
    const semantic = record?.semanticRecord || {};
    const message = semantic.message || {};
    const analysis = semantic.analysis || {};
    const learning = semantic.learning || {};
    const references = [];
    const add = (value, relation) => {
      if (value === null || value === undefined || value === "") return;
      if (typeof value === "string" || typeof value === "number") {
        references.push({ turnId: String(value), relation });
        return;
      }
      if (Array.isArray(value)) {
        value.forEach(item => add(item, relation));
        return;
      }
      if (typeof value === "object") {
        for (const key of ["turnId", "turn_id", "linkedTurn", "sourceTurn", "targetTurn", "promptTurn", "timestamp"]) {
          if (value[key] !== undefined) add(value[key], relation);
        }
        if (value.id && /turn|dialogue|revision/i.test(String(value.type || value.kind || ""))) {
          add(value.id, relation);
        }
      }
    };
    add(analysis.discourse?.linkedTurn, "discourse-link");
    add(message.context?.discourse?.linkedTurn, "discourse-link");
    add(learning.revision?.targetTurnId, "correction-target");
    add(learning.revision?.sourceTurnId, "correction-source");
    add(learning.taskResolution?.sourceTurn, "task-continuation");
    add(analysis.taskResolution?.sourceTurn, "task-continuation");
    add(analysis.contextResolution?.sourceTurn, "context-resolution");
    add(learning.contextResolution?.resolvedReference?.sourceTurn, "context-resolution");
    add(message.context?.resolution?.references, "resolved-reference");
    add(message.references, "resolved-reference");
    add(message.context?.dialogueState?.pendingTask?.sourceTurn, "task-continuation");
    add(message.context?.dialogueState?.pendingTask?.promptTurn, "task-prompt");
    add(message.context?.dialogueState?.pendingPrompt?.turnTimestamp, "prompt-response");
    add(message.context?.relatedTurns, "related-turn");
    const unique = new Map();
    references.forEach(item => {
      if (item.turnId) unique.set(item.turnId, item);
    });
    return [...unique.values()];
  }

  function resolveDialogueChains(rankedMatches, records) {
    const all = Array.isArray(records) ? records : [];
    const byId = new Map(all.map(item => [String(item.turnId), item]));
    const turnById = new Map(turns.map((turn, index) => [String(turn.id || ""), { turn, index }])
      .filter(([id]) => id));
    const reverse = new Map();
    const references = new Map();
    for (const record of all) {
      const sourceId = String(record.turnId);
      const links = collectDialogueTurnReferences(record);
      references.set(sourceId, links);
      for (const link of links) {
        const resolved = turns.find(turn => String(turn.id || "") === link.turnId
          || String(turn.timestamp) === link.turnId);
        const targetId = byId.has(link.turnId) ? link.turnId
          : resolved && byId.has(String(resolved.id || "")) ? String(resolved.id) : null;
        if (!targetId) continue;
        if (!reverse.has(targetId)) reverse.set(targetId, []);
        reverse.get(targetId).push({ turnId: sourceId, relation: link.relation });
      }
    }

    const scores = new Map();
    const relations = new Map();
    const queue = [];
    for (const match of (rankedMatches || []).slice(0, 12)) {
      const id = String(match.turnId || "");
      if (!byId.has(id)) continue;
      scores.set(id, Number(match.score || 0));
      relations.set(id, { type: "semantic-match", rootTurnId: id, depth: 0 });
      queue.push({ id, depth: 0, rootTurnId: id });
    }
    const visited = new Set(queue.map(item => item.id));
    while (queue.length && scores.size < 24) {
      const current = queue.shift();
      if (current.depth >= 2) continue;
      const neighbors = [
        ...(references.get(current.id) || []),
        ...(reverse.get(current.id) || [])
      ];
      for (const neighbor of neighbors) {
        const resolvedTurn = turns.find(turn => String(turn.id || "") === neighbor.turnId
          || String(turn.timestamp) === neighbor.turnId);
        const id = byId.has(neighbor.turnId) ? neighbor.turnId
          : resolvedTurn && byId.has(String(resolvedTurn.id || "")) ? String(resolvedTurn.id) : null;
        if (!id || visited.has(id)) continue;
        visited.add(id);
        scores.set(id, 0);
        relations.set(id, {
          type: neighbor.relation || "linked-dialogue-turn",
          rootTurnId: current.rootTurnId,
          depth: current.depth + 1
        });
        queue.push({ id, depth: current.depth + 1, rootTurnId: current.rootTurnId });
        if (scores.size >= 24) break;
      }
    }

    const chainTurns = new Map();
    const addTurn = (turn, relation, rootTurnId) => {
      if (!turn) return;
      const id = String(turn.id || turn.timestamp || "");
      if (!id) return;
      const previous = chainTurns.get(id);
      if (!previous || previous.relation === "adjacent-dialogue-turn") {
        chainTurns.set(id, {
          id, role: turn.role, text: turn.text, topic: turn.topic || null,
          timestamp: turn.timestamp, createdAt: turn.createdAt || null,
          relation, rootTurnId
        });
      }
    };
    for (const [id, relation] of relations) {
      const turnEntry = turnById.get(id);
      if (!turnEntry) continue;
      addTurn(turnEntry.turn, relation.type, relation.rootTurnId);
      // Restore the local exchange around each semantic episode, including the
      // assistant's response and the user's immediate continuation.
      for (const offset of [-1, 1, 2]) {
        const adjacent = turns[turnEntry.index + offset];
        if (adjacent) addTurn(adjacent, "adjacent-dialogue-turn", relation.rootTurnId);
      }
    }
    for (const [id, relation] of relations) {
      for (const link of references.get(id) || []) {
        const turn = turns.find(item => String(item.id || "") === link.turnId
          || String(item.timestamp) === link.turnId);
        addTurn(turn, link.relation, relation.rootTurnId);
      }
    }
    const orderedTurnIds = [...scores.keys()].sort((a, b) => {
      const left = byId.get(a), right = byId.get(b);
      return String(left?.createdAt || "").localeCompare(String(right?.createdAt || ""))
        || a.localeCompare(b);
    });
    return {
      turnIds: orderedTurnIds,
      matches: [...scores].map(([turnId, score]) => ({
        turnId, score, ...relations.get(turnId)
      })),
      turns: [...chainTurns.values()].sort((a, b) =>
        Number(a.timestamp || 0) - Number(b.timestamp || 0)),
      links: [...relations].filter(([id, relation]) => relation.type !== "semantic-match")
        .map(([turnId, relation]) => ({ turnId, ...relation }))
    };
  }

  function getContext(query = "", preferredTurnIds = null, dialogueChain = null) {
    const recent = turns.slice(-8);
    const lastUser = [...recent].reverse().find(turn => turn.role === "user");
    const relevantFacts = [...facts.values()].slice(-12);
    const semanticHistory = buildSemanticHistory(24, query, preferredTurnIds);
    const semanticContextText = semanticHistory.map(item => {
      const parts = [
        item.text ? "Реплика: " + item.text : "",
        item.speechAct ? "Речевой акт: " + item.speechAct : "",
        item.dialogueActs?.length ? "Диалоговые акты: " + item.dialogueActs.map(act =>
          act.type + (act.function ? " / " + act.function : "")
        ).join(", ") : "",
        item.entities.length ? "Сущности: " + item.entities.map(entity => entity.name).join(", ") : "",
        item.semanticRoles.length ? "Семантические роли: " + item.semanticRoles.map(role => role.role + "=" + role.lemma).join(", ") : "",
        item.relations.length ? "Связи: " + item.relations.map(relation => [relation.subject, relation.predicate, relation.object].filter(Boolean).join(" ")).join("; ") : "",
        item.learningItems?.length ? "Материал обучения: " + item.learningItems.slice(0, 16).map(entry =>
          entry.kind + "=" + JSON.stringify(entry.content).slice(0, 500)).join("; ") : "",
        dialogueChain?.matches?.some(match => match.turnId === item.turnId)
          ? "Связь в цепочке диалога: " + (dialogueChain.matches.find(match => match.turnId === item.turnId)?.type || "related") : "",
        item.activeTargetRevision?.correctedText
          ? "Актуальное исправленное понимание реплики " + item.turnId + ": " + item.activeTargetRevision.correctedText : "",
        item.revision ? "Исправление контекста: " + (item.isActiveRevision ? "актуальное" : "историческое")
          + "; относится к реплике " + (item.revision.targetTurnId || "без установленной связи")
          + (item.revision.targetText ? "; исходный контекст: " + item.revision.targetText : "")
          + (item.activeRevision?.correctedText
            ? "; актуальное понимание: " + item.activeRevision.correctedText : "")
          + "; уточнение: " + item.text : ""
      ].filter(Boolean);
      return parts.join("; ");
    });
    return {
      topic: currentTopic, recent, facts: relevantFacts, semanticHistory,
      dialogueChain: dialogueChain ? JSON.parse(JSON.stringify(dialogueChain)) : null,
      lastUserMessage: lastUser?.text || "", lastAssistant: lastAssistantAct,
      pendingPrompt: pendingPrompt ? { ...pendingPrompt } : null,
      pendingTask: pendingTask ? JSON.parse(JSON.stringify(pendingTask)) : null,
      goalPlan: getGoalPlan(),
      previousTopics: topicHistory.slice(-8).map(item => ({ ...item })),
      lastResolvedPrompt: resolvedPrompts[resolvedPrompts.length - 1] || null,
      text: [
        currentTopic ? "Текущая тема: " + currentTopic : "",
        relevantFacts.length ? "Изученный материал из диалога: " + relevantFacts.map(item => "[" + item.kind + "] " + item.text).join(" | ") : "",
        recent.length ? "Последние реплики: " + recent.map(turn =>
          (turn.role === "user" ? "Пользователь: " : "Комплекс: ") + turn.text
          + (turn.interaction?.type === "ui-action"
            ? " [действие интерфейса: " + String(turn.interaction.action || "ui-action")
              + "; цель: " + String(turn.interaction.target || "—")
              + (turn.interaction.details ? "; параметры: " + JSON.stringify(turn.interaction.details) : "") + "]" : "")
        ).join(" | ") : "",
        semanticContextText.length ? "Полный семантический контекст диалога: " + semanticContextText.join(" || ") : "",
        dialogueChain?.turns?.length ? "Восстановленная цепочка диалога: " + dialogueChain.turns.map(turn =>
          (turn.role === "assistant" ? "Комплекс: " : "Пользователь: ") + turn.text
          + (turn.relation !== "adjacent-dialogue-turn" ? " [" + turn.relation + "]" : "")
        ).join(" | ") : "",
        activeGoalPlan ? "Текущая цель: " + activeGoalPlan.goal + " (статус: " + activeGoalPlan.status + ")" : "",
        query ? "Новый вопрос: " + clean(query) : ""
      ].filter(Boolean).join("\n")
    };
  }
  async function getContextAsync(query = "", excludeTurnId = null) {
    const normalizedQuery = normalize(query);
    const excludedId = String(excludeTurnId || "").trim();
    const cacheKey = normalizedQuery + "::exclude:" + excludedId;
    if (asyncContextQuery === cacheKey && asyncContextPromise) return asyncContextPromise;
    const fallback = getContext(query);
    if (!String(query || "").trim() || typeof root.searchDialogueSemantically !== "function") return fallback;
    asyncContextQuery = cacheKey;
    asyncContextPromise = (async () => {
      const records = [...semanticRecords.values()]
        .filter(item => !excludedId || String(item.turnId) !== excludedId)
        .map(item => ({
          turnId: item.turnId, semanticRecord: item.semanticRecord, createdAt: item.createdAt
        }));
      if (!records.length) return fallback;
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      let timeoutId = null;
      try {
        // Only a previously completed background index may serve live retrieval.
        // Missing/new records are indexed after the current turn has completed.
        const ranked = await Promise.race([
          root.searchDialogueSemantically(query, records, { signal: controller?.signal }),
          new Promise(resolve => {
            timeoutId = setTimeout(() => {
              controller?.abort();
              resolve(null);
            }, 1200);
          })
        ]);
        if (!ranked || !ranked.length) return fallback;
        const chain = resolveDialogueChains(ranked, records);
        return chain.turnIds.length ? getContext(query, chain.turnIds, chain) : fallback;
      } catch (error) {
        if (error?.name !== "AbortError") {
          console.warn("[Knowcraft assistant] Semantic dialogue retrieval unavailable; using lexical context:", error);
        }
        return fallback;
      } finally {
        if (timeoutId !== null) clearTimeout(timeoutId);
      }
    })();
    return asyncContextPromise;
  }

  function isTechnicalFallback(value) {
    const text = String(value || "").trim();
    return /^по запросу\s+.+\s+генератор не наш[её]л достаточн\w+ подтвержденн\w+ фактов/iu.test(text)
      || /^(?:обработка запроса не завершилась|для этого запроса не удалось сформировать ответ из подтверждённых фактов)/iu.test(text);
  }
  function summarizeDialogue() {
    const userTurns = turns.filter(turn => turn.role === "user").slice(-16);
    const candidates = [];
    const seen = new Set();
    for (const turn of userTurns) {
      for (const clause of splitIntoClauses(turn.text)) {
        const normalized = normalize(clause);
        if (!normalized || seen.has(normalized) || normalized.length < 18) continue;
        if (/^(привет|здравствуй|доброе утро|добрый вечер|спасибо|благодарю|ок|хорошо|понятно)\b/u.test(normalized)) continue;
        if (/^(?:что ты помнишь|о чем мы говорили|про что мы говорили|что я тебе говорил)\b/u.test(normalized)) continue;
        seen.add(normalized);
        candidates.push({ text: clause, timestamp: turn.timestamp });
      }
    }
    // Preserve short questions, commands, hypotheses and incomplete utterances
    // from the full semantic archive in conversation summaries as dialogue,
    // without reclassifying them as factual claims.
    const semanticHistory = buildSemanticHistory(16);
    semanticHistory.forEach((item, index) => {
      const value = String(item.text || "").trim();
      const normalized = normalize(value);
      if (!normalized || seen.has(normalized)) return;
      seen.add(normalized);
      candidates.push({ text: value, timestamp: sequence - semanticHistory.length + index });
    });
    const recentFacts = [...facts.values()].slice(-8);
    const factGroups = [
      { kind: "goal", label: "Ты хочешь" },
      { kind: "preference", label: "Ты предпочитаешь" },
      { kind: "fact", label: "Ты рассказывал, что" },
      { kind: "identity", label: "Ты уточнял, что" },
      { kind: "correction", label: "Ты уточнил, что" }
    ];
    const factEssence = factGroups.map(group => {
      const item = [...recentFacts].reverse().find(fact => fact.kind === group.kind);
      if (!item) return "";
      const detail = String(item.value || item.text || "").replace(/[.!?]+$/u, "").trim();
      return detail ? group.label + " " + detail : "";
    }).filter(Boolean).slice(0, 3);
    if (factEssence.length) return factEssence.join("; ") + ".";
    if (!candidates.length) return "";
    // If no structured personal facts were extracted, keep a few
    // representative user statements rather than returning a transcript.
    const ranked = candidates.map(item => {
      const normalized = normalize(item.text);
      const lengthScore = Math.min(normalized.length, 110) / 110;
      const questionPenalty = /[?？]$/.test(item.text) ? 0.12 : 0;
      const commandPenalty = /^(?:сделай|добавь|удали|исправь|покажи|открой|запусти)\b/iu.test(item.text) ? 0.18 : 0;
      return { ...item, score: lengthScore - questionPenalty - commandPenalty };
    }).sort((a, b) => b.score - a.score || b.timestamp - a.timestamp);
    const selected = ranked.slice(0, 3).sort((a, b) => a.timestamp - b.timestamp);
    const compact = selected.map(item => item.text.replace(/[.!?]+$/u, "").trim())
      .map(value => value.length > 105 ? value.slice(0, 102).trimEnd() + "…" : value);
    if (compact.length === 1) return compact[0] + ".";
    if (compact.length === 2) return compact[0] + "; также " + compact[1] + ".";
    return compact[0] + "; кроме того, " + compact[1] + " и " + compact[2] + ".";
  }

  function getSummary() {
    return {
      topic: currentTopic,
      persistenceAvailable,
      essence: summarizeDialogue(),
      semanticHistory: buildSemanticHistory(16),
      facts: [...facts.values()].slice(-8)
    };
  }

  function resolveAssistantReply(query) {
    const normalized = normalize(query);
    if (!lastAssistantAct || normalized.length > 100) return null;
    const asksForTopics = /^(а )?(о чем|про что)( еще)?$/.test(normalized)
      || /^(какие темы|о чем можно поговорить|что ты можешь рассказать)$/.test(normalized);
    if (lastAssistantAct.act === "offer" && asksForTopics) {
      return { type: "offer_reply", previous: lastAssistantAct, topic: lastAssistantAct.topic };
    }
    const shortFollowUp = /^(а )?(почему|зачем|как|каким образом|быстрее|медленнее|эффективнее|дольше|сколько|и что|что еще|а еще|а если|подробнее|расскажи подробнее|а дальше|что дальше)$/.test(normalized);
    if (shortFollowUp && (currentTopic || lastAssistantAct.topic)) {
      return { type: "follow_up", previous: lastAssistantAct, topic: currentTopic || lastAssistantAct.topic };
    }
    return null;
  }

  function resolveFollowUp(query, suppliedContext = null) {
    const context = suppliedContext && typeof suppliedContext === "object" ? suppliedContext : getContext();
    const normalized = normalize(query);
    const refersBack = /^(?:а |и )?(?:он|она|оно|они|его|ее|их|это|этот|эта|эти|там|туда|так)(?=$|\s)/u.test(normalized)
      || /^(?:подробнее|расскажи подробнее|а подробнее|(?:что|а) насчет (?:него|нее|этого|этой|них)|а почему так|почему так|а зачем так|что дальше|а дальше)$/u.test(normalized)
      || /^(?:а |и )?(?:первый|второй|третий|четвертый|последний|предыдущий)$/u.test(normalized);
    if (normalized.length > 80 || !refersBack || (!context.topic && !context.lastUserMessage)) return null;

    // JavaScript's word boundary is ASCII-only; use whitespace boundaries
    // for normalized Russian tokens instead.
    const ordinal = normalized.match(/(?:^|\s)(первый|второй|третий|четвертый|последний|предыдущий)(?=$|\s)/u);
    const items = knowledgeContext?.items || [];
    let entity = knowledgeContext?.subject || "";
    let evidenceTerm = entity;
    if (ordinal) {
      const indexes = { первый: 0, второй: 1, третий: 2, четвертый: 3,
        последний: items.length - 1, предыдущий: items.length - 2 };
      evidenceTerm = items[indexes[ordinal[1]]] || "";
      entity = evidenceTerm ? "навык " + evidenceTerm : "";
    } else if (items.length > 1 && /(?:^|\s)(?:он|она|оно|они|его|ее|их|это|этот|эта|эти)(?=$|\s)/u.test(normalized)) {
      return { ...context, resolvedReference: null, unresolvedReferences: [{
        text: query, candidates: items.map(item => "навык " + item),
        reason: "multiple-recent-knowledge-items"
      }] };
    }

    const matchedRoot = (context.dialogueChain?.matches || [])
      .filter(match => match.type === "semantic-match")
      .sort((a, b) => Number(b.score || 0) - Number(a.score || 0))[0] || null;
    const rootTurn = matchedRoot
      ? (context.dialogueChain?.turns || []).find(turn => turn.id === matchedRoot.turnId) : null;
    const chainAssistant = rootTurn
      ? [...(context.dialogueChain?.turns || [])].reverse().find(turn =>
          turn.role === "assistant" && Number(turn.timestamp || 0) < Number(rootTurn.timestamp || 0))
      : null;
    const previousAssistant = chainAssistant
      || [...context.recent].reverse().find(turn => turn.role === "assistant");
    if (entity && previousAssistant && evidenceTerm
      && normalize(previousAssistant.text).includes(normalize(evidenceTerm))) {
      return {
        ...context,
        resolvedReference: { entity, source: "knowledge-context", sourceTurn: previousAssistant.timestamp || null },
        unresolvedReferences: []
      };
    }

    // Full semantic records are first-class dialogue context. Their epistemic
    // status is intentionally ignored here: verification applies to knowledge
    // claims, never to whether a prior utterance may be recalled or referenced.
    const matchedSemantic = matchedRoot
      ? (context.semanticHistory || []).find(item => item.turnId === matchedRoot.turnId) : null;
    const latestSemantic = matchedSemantic || [...(context.semanticHistory || [])].reverse().find(item =>
      item.text || item.entities?.length || item.semanticRoles?.length
    );
    if (latestSemantic) {
      const activeCorrection = latestSemantic.activeTargetRevision
        ? (context.semanticHistory || []).find(item =>
            item.turnId === latestSemantic.activeTargetRevision.sourceRecordId) : null;
      const referentRecord = activeCorrection
        && (activeCorrection.entities?.length || activeCorrection.semanticRoles?.length)
        ? activeCorrection : latestSemantic;
      const candidates = new Map();
      for (const item of referentRecord.entities || []) {
        if (!item.name || item.type === "event-predicate") continue;
        candidates.set(normalize(item.name), item.name);
      }
      for (const role of referentRecord.semanticRoles || []) {
        if (!role.lemma || role.role === "predicate") continue;
        candidates.set(normalize(role.lemma), role.lemma);
      }
      const names = [...candidates.values()];
      if (names.length === 1) {
        return {
          ...context,
          resolvedReference: {
            entity: names[0], source: "semantic-dialogue-record",
            sourceTurn: referentRecord.turnId || latestSemantic.turnId || null
          },
          unresolvedReferences: []
        };
      }
      if (names.length > 1) {
        return {
          ...context, resolvedReference: null,
          unresolvedReferences: [{
            text: query, candidates: names,
            reason: "multiple-semantic-dialogue-referents",
            sourceTurn: latestSemantic.turnId || null
          }]
        };
      }
    }
    return { ...context, resolvedReference: null, unresolvedReferences: [{
      text: query, candidates: entity ? [entity] : [],
      reason: entity ? "referent-not-confirmed-in-previous-answer" : "no-grounded-dialogue-referent"
    }] };
  }


  window.addEventListener("knowcraft:assistant-semantic-analysis", event => {
    const analysis = event.detail?.analysis;
    if (!analysis) return;
    recordDialogueActivityEvent("semantic-analysis-completed", { progress: {
      request_id: event.detail?.requestId ?? null,
      speech_act: analysis.discourse?.speechAct || analysis.message?.interpretation?.speechAct || null,
      syntax_status: analysis.message?.syntax?.status || analysis.syntax?.status || null,
      intent_type: analysis.dialogueIntent?.type || analysis.intent?.type || null,
      action: analysis.intent?.action || null
    } }).catch(() => {});
  });
  window.addEventListener("knowcraft:assistant-semantic-analysis-error", event => {
    recordDialogueActivityEvent("semantic-analysis-failed", { error: String(event.detail?.error || event.detail?.message || "semantic-analysis-error") }).catch(() => {});
  });
  window.addEventListener("knowcraft:assistant-turn-complete", event => {
    // The complete semantic episode is already persisted by the time the turn
    // completion event is emitted. Index it only after the response path ends.
    setTimeout(() => {
      if (typeof root.prepareDialogueMemoryIndex !== "function") return;
      const records = [...semanticRecords.values()].map(item => ({
        turnId: item.turnId, semanticRecord: item.semanticRecord, createdAt: item.createdAt
      }));
      root.prepareDialogueMemoryIndex(records).catch(error => {
        console.warn("[Knowcraft dialogue memory] Background semantic indexing failed:", error);
      });
    }, 0);
    queueDialogueLifecycle(async () => {
      await flushPendingDialogueClosures();
      const pending = activeDialogueActivityPromise;
      const id = activeDialogueActivityId || (pending ? await pending : null);
      if (!id || !root.agentAwareness?.recordActivityEvent) return;
      const persisted = await persistDialogueClosure(id, "turn-completed-without-spoken-response", {
        status: "completed",
        result: { request_id: event.detail?.requestId ?? null, response_suppressed: true }
      });
      if (!persisted) return;
      lastDialogueActivityId = id;
      if (activeDialogueActivityId === id) {
        activeDialogueActivityId = null;
        activeDialogueActivityPromise = null;
      }
    }).catch(() => {});
  });
  root.conversationMemory = Object.freeze({
    ready, addTurn, recordDialogueEvent, getContext, getContextAsync, getSummary, getCurrentActivityId, resolveFollowUp, resolveAssistantReply, recallPersonalEvent,
    rememberSemanticRecord({ turnId, semanticRecord, createdAt = null, updatedAt = null } = {}) {
      const id = String(turnId || "").trim();
      if (!id || !semanticRecord || typeof semanticRecord !== "object") return false;
      semanticRecords.set(id, {
        turnId: id, semanticRecord: JSON.parse(JSON.stringify(semanticRecord)),
        createdAt: createdAt || new Date().toISOString(),
        updatedAt: updatedAt || createdAt || new Date().toISOString()
      });
      return true;
    },
    getSemanticRecord(turnId) {
      const item = semanticRecords.get(String(turnId || ""));
      return item ? JSON.parse(JSON.stringify(item)) : null;
    },
    getTurnByTimestamp(timestamp) {
      const turn = turns.find(item => String(item.id || "") === String(timestamp)
        || String(item.timestamp) === String(timestamp));
      return turn ? JSON.parse(JSON.stringify(turn)) : null;
    },
    getRevisionHistory,
    getSemanticRecords() {
      return [...semanticRecords.values()].map(item => JSON.parse(JSON.stringify(item)));
    },
    resolvePendingPrompt, resolveTopicReturn,
    setPendingTask(task) {
      if (!task || typeof task !== "object" || !task.id || !task.intent) { pendingTask = null; return null; }
      pendingTask = JSON.parse(JSON.stringify(task));
      if (activeGoalPlan?.id) pendingTask.goalPlanId = activeGoalPlan.id;
      return JSON.parse(JSON.stringify(pendingTask));
    },
    getPendingTask() { return pendingTask ? JSON.parse(JSON.stringify(pendingTask)) : null; },
    beginGoalPlan, updateGoalPlanStep, finishGoalPlan, getGoalPlan, reconcileGoalPlan,
    validateGoalPlan,
    clearPendingTask(taskId = null) {
      if (taskId && pendingTask?.id !== taskId) return false;
      pendingTask = null;
      return true;
    },
    setTopic(topic) { if (topic) updateTopic(topic); },
    setKnowledgeContext(context) {
      knowledgeContext = context && typeof context === "object"
        ? { entryId: context.entryId || null, subject: clean(context.subject),
            items: Array.isArray(context.items) ? context.items.map(clean).filter(Boolean) : [] }
        : null;
    },
    getKnowledgeContext() {
      return knowledgeContext ? { ...knowledgeContext, items: [...knowledgeContext.items] } : null;
    },
    clear() { turns.length = 0; semanticRecords.clear(); facts.clear(); personalEvents.clear(); onceKeys.clear(); topicHistory.length = 0; resolvedPrompts.length = 0; pendingTask = null; currentTopic = null; currentTopicTurn = null; lastAssistantAct = null; pendingPrompt = null; knowledgeContext = null; }
  });
})();