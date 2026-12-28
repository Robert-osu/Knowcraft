(() => {
  "use strict";

  function create(options = {}) {
    const depthResolver = options.depthResolver || null;
    const profiler = options.profiler || null;
    const clock = () => typeof performance !== "undefined" ? performance.now() : Date.now();
    const commands = [];
    let sequence = 0;

    function clear() {
      commands.length = 0;
      sequence = 0;
    }

    function push(command) {
      if (!command || typeof command.draw !== "function") {
        throw new TypeError("A render command must provide a draw function");
      }
      const depth = Number(command.depth);
      if (!Number.isFinite(depth)) throw new TypeError("A render command must provide finite depth");
      commands.push({
        ...command,
        depth,
        renderOrder: Number.isFinite(Number(command.renderOrder)) ? Number(command.renderOrder) : 0,
        id: String(command.id || "render-command-" + sequence),
        sequence: sequence++
      });
      return commands[commands.length - 1];
    }

    function flush(context) {
      if (!context) return 0;
      const sortStartedAt = profiler?.enabled ? clock() : 0;
      const ordered = depthResolver?.sort
        ? depthResolver.sort(commands)
        : commands.slice().sort((a, b) =>
            a.depth - b.depth || a.renderOrder - b.renderOrder || a.sequence - b.sequence
          );
      if (profiler?.enabled) profiler.record("render.scene-queue-sort",
        clock() - sortStartedAt, { commands: ordered.length });
      const typeCounts = Object.create(null);
      const typeTimings = Object.create(null);
      for (const command of ordered) {
        const profileName = command.profileName || "render.command.unclassified";
        const startedAt = profiler?.enabled ? clock() : 0;
        try {
          command.draw(context);
        } finally {
          const durationMs = profiler?.enabled ? clock() - startedAt : 0;
          if (profiler?.enabled) profiler.record(profileName, durationMs,
            command.profileDetails || {
              id: command.id,
              renderOrder: command.renderOrder
            });
          if (profiler?.enabled) {
            const timing = typeTimings[profileName] || (typeTimings[profileName] = { totalMs: 0, maxMs: 0 });
            timing.totalMs += durationMs;
            timing.maxMs = Math.max(timing.maxMs, durationMs);
          }
        }
        typeCounts[profileName] = (typeCounts[profileName] || 0) + 1;
      }
      if (profiler?.enabled) {
        profiler.gauge("render.scene-queue-commands", ordered.length);
        for (const [name, count] of Object.entries(typeCounts)) {
          profiler.gauge(name + ".count", count);
          const timing = typeTimings[name];
          profiler.record("render.command-type-total." + name, timing.totalMs, {
            commandType: name, commandCount: count, maxCommandMs: timing.maxMs
          });
        }
      }
      return ordered.length;
    }

    return Object.freeze({
      clear, push, flush,
      get size() { return commands.length; }
    });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.RenderCommandQueue = Object.freeze({ create });
})();
