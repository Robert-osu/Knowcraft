(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  const VALID_STATUSES = new Set(["resolved", "incomplete", "unresolved"]);
  const CERTAINTY_RANK = Object.freeze({ low: 0, medium: 1, high: 2 });

  function create(options = {}) {
    const handlers = new Map();
    const onClarification = typeof options.onClarification === "function"
      ? options.onClarification : () => {};
    const onUnresolved = typeof options.onUnresolved === "function"
      ? options.onUnresolved : () => {};
    const onUnsupported = typeof options.onUnsupported === "function"
      ? options.onUnsupported : () => {};
    const onRoute = typeof options.onRoute === "function"
      ? options.onRoute : () => {};

    function register(action, handler, config = {}) {
      const key = String(action || "").trim();
      if (!key || typeof handler !== "function") {
        throw new TypeError("Intent handler requires an action name and a function.");
      }
      handlers.set(key, {
        run: handler,
        label: String(config.label || key),
        minimumCertainty: config.minimumCertainty || "high",
        description: String(config.description || ""),
        capability: String(config.capability || ""),
        requiredArguments: Array.isArray(config.requiredArguments)
          ? config.requiredArguments.map(item => ({ ...item })) : [],
        validateArguments: typeof config.validateArguments === "function" ? config.validateArguments : null,
        sequenceAllowed: config.sequenceAllowed !== false
      });
      return () => handlers.delete(key);
    }

    function validateActionArguments(handler, args, intent) {
      if (!handler.validateArguments) return { valid: false, reason: "action-argument-validator-unavailable" };
      try {
        const result = handler.validateArguments(args || {}, intent || null);
        if (result === true) return { valid: true };
        if (result && typeof result === "object" && result.valid === true) return { valid: true };
        return {
          valid: false,
          reason: result && typeof result === "object" && result.reason
            ? String(result.reason) : "action-arguments-invalid"
        };
      } catch (_error) {
        return { valid: false, reason: "action-argument-validation-failed" };
      }
    }

    function validateSequenceStep(step) {
      if (!step || step.schema !== "knowcraft.intent" || step.version !== 1
        || step.status !== "resolved" || !step.id || !step.action
        || (step.missingArguments || []).length
        || step.certainty?.level !== "high"
        || step.execution?.action !== step.action) {
        return { valid: false, reason: "sequence-step-incomplete-or-unresolved" };
      }
      const handler = handlers.get(step.action);
      if (!handler) return { valid: false, reason: "sequence-step-handler-unavailable" };
      if (!handler.sequenceAllowed) return { valid: false, reason: "sequence-step-action-not-allowed" };
      const validation = validateActionArguments(handler, step.execution.args || {}, step);
      return validation.valid ? { valid: true, handler }
        : { valid: false, reason: validation.reason };
    }

    async function dispatchSequence(intent, context) {
      const steps = intent.execution?.args?.steps;
      if (intent.status !== "resolved" || intent.certainty?.level !== "high"
        || !Array.isArray(steps) || steps.length < 2) {
        const result = intent.status === "incomplete"
          ? await onClarification(intent, { ...context, reason: "sequence-not-fully-resolved" })
          : await onUnresolved(intent, { ...context, reason: "invalid-or-unresolved-action-sequence" });
        return { route: intent.status === "incomplete" ? "clarification" : "unresolved",
          handled: true, reason: "sequence-not-fully-resolved", result };
      }
      const validated = steps.map((step, index) => ({ step, index, validation: validateSequenceStep(step) }));
      const invalid = validated.find(item => !item.validation.valid);
      if (invalid) {
        const incomplete = invalid.step?.status === "incomplete"
          || invalid.validation.reason === "sequence-step-incomplete-or-unresolved";
        const callback = incomplete ? onClarification : onUnresolved;
        const result = await callback(intent, {
          ...context,
          reason: invalid.validation.reason,
          failedStep: invalid.index,
          stepIntent: invalid.step
        });
        return {
          route: incomplete ? "clarification" : "unresolved",
          handled: true,
          reason: invalid.validation.reason,
          failedStep: invalid.index,
          result
        };
      }

      const outcomes = [];
      for (const item of validated) {
        if (typeof context.isCurrentRequest === "function"
          && !context.isCurrentRequest(context.requestId)) {
          return { route: "sequence", handled: true, completed: false,
            interrupted: true, completedSteps: outcomes.length, outcomes };
        }
        await onRoute({
          action: item.step.action,
          label: item.validation.handler.label,
          intent: item.step,
          sequenceId: intent.id,
          sequenceIndex: item.index
        }, { ...context, compoundPart: true });
        const result = await item.validation.handler.run(item.step, {
          ...context,
          compoundPart: true,
          sequenceId: intent.id,
          sequenceIndex: item.index,
          sequenceLength: validated.length
        });
        outcomes.push({ index: item.index, action: item.step.action, result });
        if (!result || result.accepted !== true || result.completed !== true) {
          return {
            route: "sequence",
            handled: true,
            completed: false,
            failedStep: item.index,
            completedSteps: outcomes.length - 1,
            reason: result?.reason || "sequence-step-not-completed",
            outcomes
          };
        }
      }
      return { route: "sequence", handled: true, completed: true,
        completedSteps: outcomes.length, outcomes };
    }

    async function dispatch(intent, context = {}) {
      if (!intent || intent.schema !== "knowcraft.intent" || intent.version !== 1
        || !VALID_STATUSES.has(intent.status)) {
        return { route: "invalid", handled: false, reason: "invalid-intent-contract" };
      }

      if (intent.action === "execute_action_sequence") return dispatchSequence(intent, context);

      if (intent.status === "unresolved" || !intent.id || !intent.action) {
        const result = await onUnresolved(intent, context);
        return { route: "unresolved", handled: true, result };
      }

      if (intent.status === "incomplete" || (intent.missingArguments || []).length) {
        const result = await onClarification(intent, context);
        return { route: "clarification", handled: true, result };
      }

      const handler = handlers.get(intent.action);
      if (!handler) {
        const result = await onUnsupported(intent, context);
        return { route: "unsupported", handled: true, result };
      }

      const argumentValidation = validateActionArguments(handler, intent.execution?.args || {}, intent);
      if (!argumentValidation.valid) {
        const result = await onClarification(intent, {
          ...context, reason: argumentValidation.reason
        });
        return { route: "clarification", handled: true, reason: argumentValidation.reason, result };
      }

      const certainty = CERTAINTY_RANK[intent.certainty?.level] ?? 0;
      const requiredCertainty = CERTAINTY_RANK[handler.minimumCertainty] ?? 2;
      if (certainty < requiredCertainty) {
        const result = await onClarification(intent, {
          ...context,
          reason: "certainty-below-handler-threshold"
        });
        return { route: "clarification", handled: true, result };
      }

      await onRoute({
        action: intent.action,
        label: handler.label,
        intent
      }, context);
      const result = await handler.run(intent, context);
      return { route: "handler", action: intent.action, target: handler.label, handled: true, result };
    }

    return Object.freeze({
      register,
      dispatch,
      hasHandler: action => handlers.has(String(action || "")),
      getAction: action => {
        const handler = handlers.get(String(action || ""));
        return handler ? {
          id: String(action),
          label: handler.label,
          description: handler.description,
          capability: handler.capability,
          requiredArguments: handler.requiredArguments.map(item => ({ ...item })),
          minimumCertainty: handler.minimumCertainty,
          sequenceAllowed: handler.sequenceAllowed
        } : null;
      },
      listActions: () => [...handlers.entries()].map(([id, handler]) => ({
        id,
        label: handler.label,
        description: handler.description,
        capability: handler.capability,
        requiredArguments: handler.requiredArguments.map(item => ({ ...item })),
        minimumCertainty: handler.minimumCertainty,
        sequenceAllowed: handler.sequenceAllowed
      }))
    });
  }

  root.intentDispatcher = Object.freeze({ create });
})();