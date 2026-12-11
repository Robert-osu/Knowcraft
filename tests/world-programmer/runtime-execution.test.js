import test from "node:test";
import assert from "node:assert/strict";
import { executeProgramSteps } from "../../app/static/world-programmer-core.js";

test("runtime повторно выполняет ноды цикла, показывая только текущую ноду", () => {
  const plan = {
    entryIndex: 0,
    commands: [
      {
        type: "set",
        nodeId: "first",
        name: "current",
        scope: "global",
        value: "first",
        nextIndex: 1
      },
      {
        type: "set",
        nodeId: "second",
        name: "current",
        scope: "global",
        value: "second",
        nextIndex: 0
      }
    ]
  };

  // Храним только последнее событие, а не всю историю выполнения.
  let currentNodeId = null;
  const result = executeProgramSteps(plan, {
    maxSteps: 5,
    onStep: step => {
      currentNodeId = step.nodeId;
    }
  });

  assert.equal(result.status, "step-limit");
  assert.equal(result.stepsExecuted, 5);
  assert.equal(result.currentNodeId, "first");
  assert.equal(currentNodeId, "first");
  assert.equal(result.context.variables.global.current, "first");
});
