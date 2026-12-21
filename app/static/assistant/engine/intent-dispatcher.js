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

    async function dispatch(intent, context = {}) {
      if (!intent || intent.schema !== "knowcraft.intent" || intent.version !== 1
        || !VALID_STATUSES.has(intent.status)) {
        return { route: "invalid", handled: false, reason: "invalid-intent-contract" };
      }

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