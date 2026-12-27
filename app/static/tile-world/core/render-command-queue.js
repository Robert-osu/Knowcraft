(() => {
  "use strict";

  function create(options = {}) {
    const depthResolver = options.depthResolver || null;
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
      const ordered = depthResolver?.sort
        ? depthResolver.sort(commands)
        : commands.slice().sort((a, b) =>
            a.depth - b.depth || a.renderOrder - b.renderOrder || a.sequence - b.sequence
          );
      for (const command of ordered) command.draw(context);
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
