(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const getAvailableActions = typeof options.getAvailableActions === "function"
      ? options.getAvailableActions : () => [];
    const maxSteps = Math.max(1, Math.min(16, Number(options.maxSteps) || 8));

    function validate(plan) {
      if (!plan || typeof plan !== "object" || Array.isArray(plan)) {
        throw new TypeError("An agent plan must be an object");
      }
      const goal = String(plan.goal || "").trim();
      if (!goal || goal.length > 160) throw new TypeError("An agent plan needs a short goal");
      if (!Array.isArray(plan.steps) || plan.steps.length === 0 || plan.steps.length > maxSteps) {
        throw new RangeError("An agent plan must contain between 1 and " + maxSteps + " steps");
      }

      const available = new Set(getAvailableActions());
      const steps = plan.steps.map((step, index) => {
        if (!step || typeof step !== "object" || Array.isArray(step)) {
          throw new TypeError("Invalid agent plan step at index " + index);
        }
        const action = String(step.action || "").trim();
        if (!available.has(action)) throw new Error("Plan uses an unavailable action: " + action);
        const args = step.args == null ? {} : step.args;
        if (!args || typeof args !== "object" || Array.isArray(args)) {
          throw new TypeError("Step arguments must be an object at index " + index);
        }
        return Object.freeze({ action, args: Object.freeze({ ...args }) });
      });

      return Object.freeze({ goal, steps: Object.freeze(steps) });
    }

    return Object.freeze({ validate });
  }

  namespace.AgentTaskPlanner = Object.freeze({ create });
})();