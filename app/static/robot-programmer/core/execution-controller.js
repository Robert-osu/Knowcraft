"use strict";

(function (root, factory) {
  let compiler = root?.RobotProgrammerCore?.CommandCompiler || null;
  if (typeof module !== "undefined" && module.exports) {
    compiler = compiler || require("./command-compiler.js");
    module.exports = factory(compiler);
  } else {
    const api = factory(compiler);
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.ExecutionController = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function (CommandCompiler) {
  function createExecutionController(sessionManager) {
    if (!sessionManager) throw new TypeError("World session manager is required");
    const activeRuns = new Map();

    function compileFor(world, program) {
      if (!world) throw new Error("No execution world selected");
      return CommandCompiler.compile(program, {
        targetWorldId: world.id,
        worldCapabilities: world.getCapabilities()
      });
    }

    async function runOnce(program, worldId) {
      const world = worldId ? sessionManager.get(worldId) : sessionManager.getActive();
      if (!world) throw new Error("Selected world is not connected");
      if (activeRuns.has(world.id)) throw new Error("World is already executing a program");
      const plan = compileFor(world, program);
      let unsubscribe = () => {};
      activeRuns.set(world.id, { mode: "once", plan, unsubscribe });
      try {
        unsubscribe = world.subscribe(event => {
          if (event?.mode === "once" && event.running === false) {
            activeRuns.delete(world.id);
            unsubscribe();
          }
        });
        activeRuns.set(world.id, { mode: "once", plan, unsubscribe });
        const result = await world.run(plan);
        if (!result?.accepted) throw new Error("World rejected the program");
        return { ...result, plan };
      } catch (error) {
        unsubscribe();
        activeRuns.delete(world.id);
        throw error;
      }
    }

    async function startLoop(program, worldId) {
      const world = worldId ? sessionManager.get(worldId) : sessionManager.getActive();
      if (!world) throw new Error("Selected world is not connected");
      if (activeRuns.has(world.id)) throw new Error("World is already executing a program");
      const plan = compileFor(world, program);
      let unsubscribe = () => {};
      activeRuns.set(world.id, { mode: "loop", plan, unsubscribe });
      try {
        unsubscribe = world.subscribe(event => {
          if ((event?.mode === "loop" || event?.mode === undefined) &&
              (event?.running === false || ["stopped", "blocked", "fall"].includes(event?.reason))) {
            activeRuns.delete(world.id);
            unsubscribe();
          }
        });
        activeRuns.set(world.id, { mode: "loop", plan, unsubscribe });
        const result = await world.startLoop(plan);
        if (!result?.accepted) throw new Error("World rejected the program loop");
        return { ...result, plan };
      } catch (error) {
        unsubscribe();
        activeRuns.delete(world.id);
        throw error;
      }
    }

    async function stop(worldId) {
      const world = worldId ? sessionManager.get(worldId) : sessionManager.getActive();
      if (!world) return { stopped: false, reason: "not-connected" };
      const current = activeRuns.get(world.id);
      try {
        return await world.stop();
      } finally {
        current?.unsubscribe?.();
        activeRuns.delete(world.id);
      }
    }

    function getState(worldId) {
      const run = activeRuns.get(worldId);
      return run ? { running: true, mode: run.mode, plan: run.plan } : { running: false };
    }

    function destroy() {
      activeRuns.forEach(run => run.unsubscribe?.());
      activeRuns.clear();
    }

    return Object.freeze({ runOnce, startLoop, stop, getState, destroy });
  }

  return Object.freeze({ createExecutionController });
});
