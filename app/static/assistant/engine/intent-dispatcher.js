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
        minimumCertainty: config.minimumCertainty || "high"
      });
      return () => handlers.delete(key);
    }

    function validateSequenceStep(step) {
      if (!step || step.schema !== "knowcraft.intent" || step.version !== 1
        || step.status !== "resolved" || !step.id || !step.action
        || (step.missingArguments || []).length
        || step.certainty?.level !== "high"
        || step.execution?.action !== step.action) {
        return { valid: false, reason: "sequence-step-incomplete-or-unresolved" };
      }
      const args = step.execution.args || {};
      if (step.action === "mine") {
        if (!Array.isArray(args.types) || !args.types.length
          || args.types.some(type => type !== "crystal" && type !== "rock")) {
          return { valid: false, reason: "sequence-step-invalid-mining-target" };
        }
      } else if (step.action === "move_to") {
        if (!Number.isSafeInteger(args.x) || !Number.isSafeInteger(args.y)) {
          return { valid: false, reason: "sequence-step-invalid-coordinate-pair" };
        }
      } else if (step.action === "go_to_location" || step.action === "save_location") {
        if (!String(args.name || "").trim()) {
          return { valid: false, reason: "sequence-step-missing-name" };
        }
      } else {
        return { valid: false, reason: "sequence-step-action-not-allowed" };
      }
      const handler = handlers.get(step.action);
      return handler ? { valid: true, handler } : { valid: false, reason: "sequence-step-handler-unavailable" };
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
      hasHandler: action => handlers.has(String(action || ""))
    });
  }

  root.intentDispatcher = Object.freeze({ create });
})();