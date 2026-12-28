(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const handlers = new Map();
    const queue = [];
    const maxQueueSize = Math.max(1, Number(options.maxQueueSize) || 8);
    let activeTask = null;
    let nextTaskId = 1;
    let destroyed = false;
    let pumping = false;
    const idleWaiters = new Set();
    let status = { state: "idle", activeTask: null, queuedTasks: 0, lastResult: null, lastError: null };

    const onStatusChange = typeof options.onStatusChange === "function"
      ? options.onStatusChange : () => {};
    const onTaskEvent = typeof options.onTaskEvent === "function"
      ? options.onTaskEvent : () => {};

    function notifyTaskEvent(type, task, detail = {}) {
      try {
        onTaskEvent({
          type,
          taskId: task.id,
          action: task.action,
          ...(typeof task.args?.actorId === "string" && task.args.actorId.trim()
            ? { actorId: task.args.actorId.trim() } : {}),
          ...(task.baseId ? { baseId: task.baseId } : {}),
          ...detail
        });
      } catch (error) {
        console.error("[Knowcraft agent runtime] Task event callback failed:", error);
      }
    }

    function publish(patch = {}) {
      status = {
        ...status,
        ...patch,
        activeTask: activeTask ? {
          id: activeTask.id,
          action: activeTask.action,
          ...(typeof activeTask.args.actorId === "string" ? { actorId: activeTask.args.actorId } : {}),
          ...(activeTask.baseId ? { baseId: activeTask.baseId } : {})
        } : null,
        queuedTasks: queue.length
      };
      onStatusChange(getStatus());
    }

    function getStatus() {
      return {
        ...status,
        activeTask: status.activeTask ? { ...status.activeTask } : null
      };
    }

    function resolveIdleWaiters() {
      if (activeTask || queue.length || pumping) return;
      for (const resolve of idleWaiters) resolve();
      idleWaiters.clear();
    }

    function waitForIdle() {
      if (!activeTask && !queue.length && !pumping) return Promise.resolve();
      return new Promise(resolve => idleWaiters.add(resolve));
    }

    function registerAction(name, handler) {
      const action = String(name || "").trim();
      if (!/^[a-z][a-z0-9_]{1,47}$/.test(action) || typeof handler !== "function") {
        throw new TypeError("Agent actions require a valid name and handler");
      }
      if (handlers.has(action)) throw new Error("Agent action is already registered: " + action);
      handlers.set(action, handler);
      return () => handlers.delete(action);
    }

    async function pump() {
      if (pumping || destroyed) return;
      pumping = true;
      try {
        while (queue.length && !destroyed) {
          const task = queue.shift();
          activeTask = task;
          publish({ state: "running", lastError: null });
          notifyTaskEvent("started", task);
          try {
            const result = await handlers.get(task.action)(task.args, {
              signal: task.abortController.signal,
              taskId: task.id,
              ...(task.baseId ? { baseId: task.baseId } : {}),
              ...(typeof task.args.actorId === "string" ? { actorId: task.args.actorId } : {})
            });
            if (task.abortController.signal.aborted) {
              publish({ state: "idle", lastResult: null });
            } else {
              notifyTaskEvent("completed", task);
              publish({ state: "idle", lastResult: { taskId: task.id, action: task.action, result }, lastError: null });
            }
          } catch (error) {
            if (task.abortController.signal.aborted) {
              publish({ state: "idle", lastResult: null });
            } else {
              notifyTaskEvent("failed", task, { message: error?.message || String(error) });
              publish({
                state: "error",
                lastError: { taskId: task.id, action: task.action, message: error?.message || String(error) }
              });
            }
          } finally {
            activeTask = null;
            if (status.state === "error") publish();
            else publish({ state: "idle" });
          }
        }
      } finally {
        pumping = false;
        if (!destroyed && queue.length) pump();
        else resolveIdleWaiters();
      }
    }

    function submit(action, args = {}) {
      if (destroyed) throw new Error("Agent runtime has been destroyed");
      const name = String(action || "").trim();
      if (!handlers.has(name)) throw new Error("Unsupported agent action: " + name);
      if (queue.length + (activeTask ? 1 : 0) >= maxQueueSize) {
        throw new Error("Agent task queue is full");
      }
      if (!args || typeof args !== "object" || Array.isArray(args)) {
        throw new TypeError("Agent task arguments must be an object");
      }
      const actorId = typeof args.actorId === "string" ? args.actorId.trim() : "";
      const baseId = typeof args.baseId === "string" ? args.baseId.trim() : "";
      if ((args.actorId !== undefined && !actorId) || (args.baseId !== undefined && !baseId) ||
          Boolean(actorId) !== Boolean(baseId)) {
        throw new TypeError("Agent bot tasks require matching non-empty actorId and baseId");
      }
      const task = {
        id: nextTaskId++,
        action: name,
        baseId: baseId || null,
        args: { ...args },
        abortController: new AbortController()
      };
      queue.push(task);
      publish({ state: activeTask ? "running" : "queued" });
      pump();
      return { taskId: task.id, action: name, ...(task.baseId ? { baseId: task.baseId } : {}) };
    }

    function cancel(reason = "cancelled") {
      if (activeTask) {
        notifyTaskEvent("cancelled", activeTask, { reason });
        activeTask.abortController.abort();
      }
      queue.splice(0).forEach(task => {
        notifyTaskEvent("cancelled", task, { reason });
        task.abortController.abort();
      });
      publish({ state: "idle", lastResult: null });
    }

    function destroy() {
      cancel("destroyed");
      destroyed = true;
      handlers.clear();
    }

    return Object.freeze({
      registerAction,
      submit,
      cancel,
      getStatus,
      waitForIdle,
      getActions: () => [...handlers.keys()],
      destroy
    });
  }

  namespace.AgentRuntime = Object.freeze({ create });
})();