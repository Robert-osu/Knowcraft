const test = require("node:test");
const assert = require("node:assert/strict");

(async () => {
  const engine = await import("../app/static/worlds/2d/evolution/evolution-engine.mjs");

  const graph = {
    nodes: [
      { id: "round-robot-stage-1", level: 1, entry_forms: ["current-explorer"], unlock_policy: "entry" },
      { id: "square-robot-stage-1", level: 1, entry_forms: ["cube-robot"], unlock_policy: "entry" },
      { id: "robot-stage-2", level: 2, unlock_policy: "any_parent_completed" }
    ],
    edges: [
      { from: "round-robot-stage-1", to: "robot-stage-2" },
      { from: "square-robot-stage-1", to: "robot-stage-2" }
    ]
  };
  const stages = {
    "round-robot-stage-1": { id: "round-robot-stage-1", options: [
      { id: "round-focus-lens", target_evolution_id: "round-focus-lens", shared_direction_id: "mining_power" },
      { id: "round-energy-reservoir", target_evolution_id: "round-energy-reservoir", shared_direction_id: "mining_efficiency" }
    ] },
    "square-robot-stage-1": { id: "square-robot-stage-1", options: [
      { id: "square-reinforced-eye" }, { id: "square-beam-stabilizer" }
    ] },
    "robot-stage-2": { id: "robot-stage-2", options: [{ id: "robot-defense" }, { id: "robot-mobility" }] }
  };

  test("only the entry stage for the chosen starting form is available", () => {
    const state = engine.createEvolutionState("current-explorer");
    assert.deepEqual(
      engine.getAvailableStages(state, graph, stages).map(item => item.id),
      ["round-robot-stage-1"]
    );
  });

  test("a shared stage becomes available after either parent stage", () => {
    let state = engine.createEvolutionState("current-explorer");
    state = engine.recordEvolutionChoice(state, graph, stages, "round-robot-stage-1", "round-focus-lens");
    assert.deepEqual(
      engine.getAvailableStages(state, graph, stages).map(item => item.id),
      ["robot-stage-2"]
    );
  });

  test("conditions can combine distant choices and skill levels", () => {
    const state = {
      starting_form_id: "current-explorer",
      evolution_level: 2,
      history: [
        { type: "evolution_choice", stage_id: "round-robot-stage-1", option_id: "round-focus-lens", direction_id: "mining_power" },
        { type: "evolution_choice", stage_id: "robot-stage-2", option_id: "robot-mobility", direction_id: "movement" }
      ]
    };
    assert.equal(engine.evaluateEvolutionCondition({
      all: [
        { type: "choice_selected", option_id: "round-focus-lens" },
        { type: "direction_selected", direction_id: "movement" },
        { type: "skill_level_at_least", skill_id: "movement", level: 3 }
      ]
    }, state, { skillLevels: { movement: 3 } }), true);
  });

  test("invalid options and unreachable stages are rejected", () => {
    const state = engine.createEvolutionState("current-explorer");
    assert.throws(
      () => engine.recordEvolutionChoice(state, graph, stages, "robot-stage-2", "robot-defense"),
      /not available/
    );
    assert.throws(
      () => engine.recordEvolutionChoice(state, graph, stages, "round-robot-stage-1", "missing"),
      /does not exist/
    );
  });
})();
