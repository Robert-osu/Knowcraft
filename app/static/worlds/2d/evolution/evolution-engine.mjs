/**
 * Data-driven evolution graph evaluator.
 *
 * The module is intentionally independent from UI and persistence. The game
 * loads graph/stage JSON, stores the returned state in the world save, and
 * supplies current skill levels as evaluation context.
 */

export function createEvolutionState(startingFormId) {
  if (typeof startingFormId !== "string" || !startingFormId.trim()) {
    throw new TypeError("startingFormId must be a non-empty string");
  }

  return {
    schema_version: 1,
    starting_form_id: startingFormId,
    evolution_level: 0,
    history: [{
      sequence: 0,
      type: "starting_form",
      choice_id: "initial-form-choice",
      stage_id: null,
      option_id: startingFormId,
      target_evolution_id: null,
      direction_id: null,
      evolution_level: 0
    }]
  };
}

export function evaluateEvolutionCondition(condition, state, context = {}) {
  if (condition == null) return true;
  if (!condition || typeof condition !== "object" || Array.isArray(condition)) return false;

  if (Array.isArray(condition.all)) {
    return condition.all.every(item => evaluateEvolutionCondition(item, state, context));
  }
  if (Array.isArray(condition.any)) {
    return condition.any.some(item => evaluateEvolutionCondition(item, state, context));
  }
  if (condition.not) {
    return !evaluateEvolutionCondition(condition.not, state, context);
  }

  const history = Array.isArray(state?.history) ? state.history : [];
  switch (condition.type) {
    case "starting_form_is":
      return state?.starting_form_id === condition.form_id;
    case "choice_selected":
      return history.some(item =>
        item.type === "evolution_choice" &&
        (!condition.stage_id || item.stage_id === condition.stage_id) &&
        (!condition.option_id || item.option_id === condition.option_id)
      );
    case "direction_selected":
      return history.some(item =>
        item.type === "evolution_choice" && item.direction_id === condition.direction_id
      );
    case "evolution_selected":
      return history.some(item =>
        item.type === "evolution_choice" &&
        item.target_evolution_id === condition.evolution_id
      );
    case "evolution_level_at_least":
      return Number(state?.evolution_level || 0) >= Number(condition.level);
    case "skill_level_at_least":
      return Number(context.skillLevels?.[condition.skill_id] || 0) >= Number(condition.level);
    default:
      return false;
  }
}

export function getAvailableStages(state, graph, stageCatalog, context = {}) {
  if (!state || !graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new TypeError("A valid state and graph are required");
  }

  const completed = new Set(
    (state.history || [])
      .filter(item => item.type === "evolution_choice" && item.stage_id)
      .map(item => item.stage_id)
  );

  return graph.nodes
    .filter(node => {
      if (completed.has(node.id)) return false;

      const incoming = graph.edges.filter(edge => edge.to === node.id);
      let reachable = false;

      if (node.unlock_policy === "entry") {
        reachable = (node.entry_forms || []).includes(state.starting_form_id);
      } else if (incoming.length) {
        const completedParents = incoming.filter(edge => completed.has(edge.from)).length;
        reachable = node.unlock_policy === "all_parents_completed"
          ? completedParents === incoming.length
          : completedParents > 0;
      }

      return reachable &&
        evaluateEvolutionCondition(node.requirements, state, context) &&
        Boolean(stageCatalog?.[node.id]);
    })
    .sort((a, b) => (a.level || 0) - (b.level || 0))
    .map(node => ({ ...node, stage: stageCatalog[node.id] }));
}

export function recordEvolutionChoice(state, graph, stageCatalog, stageId, optionId, context = {}) {
  const available = getAvailableStages(state, graph, stageCatalog, context);
  const node = available.find(item => item.id === stageId);
  if (!node) throw new Error(`Evolution stage "${stageId}" is not available`);

  const option = (node.stage.options || []).find(item => item.id === optionId);
  if (!option) throw new Error(`Option "${optionId}" does not exist in stage "${stageId}"`);

  const nextLevel = Number(state.evolution_level || 0) + 1;
  if (nextLevel > 100) throw new Error("The evolution path is already complete");

  const event = {
    sequence: (state.history || []).length,
    type: "evolution_choice",
    choice_id: node.stage.id,
    stage_id: node.id,
    option_id: option.id,
    target_evolution_id: option.target_evolution_id || option.id,
    direction_id: option.shared_direction_id || null,
    evolution_level: nextLevel
  };

  return {
    ...state,
    evolution_level: nextLevel,
    history: [...(state.history || []), event]
  };
}
