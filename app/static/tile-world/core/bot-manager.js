(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const registry = options.registry;
    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const tileSize = Math.max(1, Number(options.tileSize) || 32);
    const baseId = String(options.baseId || "unassigned").trim();
    if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(baseId)) throw new TypeError("Bot manager requires a valid baseId");
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};
    const processorApi = namespace.BotProcessor;
    const brainApi = namespace.BotBrain;
    const communicationCenter = options.communicationCenter;
    if (!registry || typeof registry.register !== "function" || !processorApi || !brainApi || !communicationCenter) {
      throw new Error("Bot manager requires CharacterRegistry, BotProcessor, BotBrain and a headquarters communication channel");
    }

    const settings = { Bots: { max_bots: 128 } };
    const bots = new Map();
    const image = new Image();
    const spritePath = "/static/worlds/2d/characters/robot/robots.png";
    let nextId = 1;
    let movementFactory = null;
    let destroyed = false;
    image.decoding = "async";
    image.onload = () => publish("sprite-ready", null);
    image.onerror = () => window.dispatchEvent(new CustomEvent("knowcraft:bot-error", {
      detail: { message: "Не удалось загрузить спрайт бота", spritePath }
    }));
    image.src = spritePath + "?v=bot-robot-sprite-1";

    const processor = processorApi.create({
      profile: "eco",
      maxUtilizationPercent: 2,
      onError: detail => {
        window.dispatchEvent(new CustomEvent("knowcraft:bot-error", { detail }));
      }
    });

    function publish(type, bot, extra = {}) {
      const detail = {
        type,
        baseId,
        sourceId: bot?.id || null,
        bot: bot ? getBot(bot.id) : null,
        count: bots.size,
        settings: getSettings(),
        processor: processor.getStatus(),
        ...extra
      };
      window.dispatchEvent(new CustomEvent("knowcraft:bots-changed", { detail }));
      onChange(detail);
    }

    function getBot(id) {
      const entry = bots.get(String(id));
      if (!entry) return null;
      const characterRecord = registry.get(entry.id);
      const brainStatus = entry.brain?.getStatus?.();
      return {
        id: entry.id,
        baseId: characterRecord?.baseId || baseId,
        name: characterRecord?.name || entry.name,
        controllerId: characterRecord?.controllerId || ("bot-manager:" + baseId),
        x: entry.character.x,
        y: entry.character.y,
        role: characterRecord?.role || "bot",
        status: brainStatus?.state || characterRecord?.status || "initializing",
        activeTask: brainStatus?.activeTask || null,
        lastTaskResult: brainStatus?.lastTaskResult || null,
        communication: brainStatus?.communication || null,
        movement: entry.movementController?.getObservation?.()?.movement || null,
        alive: characterRecord?.alive !== false,
        moving: Boolean(entry.movementController?.isMoving()),
        processorActive: processor.isActive(entry.id)
      };
    }

    function listBotIds() {
      return [...bots.keys()];
    }

    function listBots() {
      return [...bots.keys()].map(getBot);
    }

    function attachMovement(entry) {
      if (!movementFactory || entry.movementController) return false;
      entry.movementController = movementFactory({
        id: entry.id,
        actor: entry.character
      });
      return Boolean(entry.movementController);
    }

    function setMovementFactory(factory) {
      if (typeof factory !== "function") throw new TypeError("Bot movement factory must be a function");
      movementFactory = factory;
      for (const entry of bots.values()) attachMovement(entry);
      publish("movement-ready", null);
      return true;
    }

    async function moveTo(id, x, y, context = {}) {
      const entry = bots.get(String(id || ""));
      if (!entry) throw new Error("Unknown bot: " + id);
      if (!entry.movementController) throw new Error("Bot movement controller is not initialized");
      try {
        return await entry.movementController.moveTo({ x, y }, context);
      } catch (error) {
        if (error?.code !== "ROUTE_BLOCKED") throw error;
        const observation = entry.movementController.getObservation?.();
        const blockedAt = observation?.actor
          ? { x: observation.actor.tileX, y: observation.actor.tileY }
          : null;
        const report = context.deferNavigationReport ? null : entry.brain.requestReport({
          kind: "route-blocked",
          observedAt: new Date().toISOString(),
          destination: { x, y },
          blockedTile: error.blockedTile || null,
          botPositionAtBlock: blockedAt,
          routeStepIndex: Number.isInteger(error.routeStepIndex) ? error.routeStepIndex : null,
          message: String(error.message || "Assigned route is blocked").slice(0, 256)
        });
        return {
          reached: false,
          blocked: true,
          returnedToHeadquarters: false,
          reportQueued: Boolean(report?.accepted),
          report,
          blockedTile: error.blockedTile || null
        };
      }
    }

    function sendReport(id, details = {}) {
      const entry = bots.get(String(id || ""));
      if (!entry?.brain) throw new Error("Unknown bot: " + id);
      return entry.brain.requestReport(details);
    }

    function getActor(id) {
      return bots.get(String(id || ""))?.character || null;
    }

    function getObservation(id) {
      return bots.get(String(id || ""))?.movementController?.getObservation?.() || { ready: false };
    }

    function getScanObservation(id) {
      return bots.get(String(id || ""))?.movementController?.getScanObservation?.() || { ready: false };
    }

    function getReturnRoute(id) {
      return bots.get(String(id || ""))?.movementController?.getReturnRoute?.() || null;
    }

    function executeTask(id, task, handler) {
      const entry = bots.get(String(id || ""));
      if (!entry?.brain) throw new Error("Unknown bot: " + id);
      return entry.brain.executeTask(task, handler);
    }

    function setTaskPhase(id, phase, details = {}) {
      const entry = bots.get(String(id || ""));
      if (!entry?.brain) return false;
      const changed = entry.brain.setTaskPhase(phase, details);
      if (changed) publish("state", entry);
      return changed;
    }

    function updateMovement(delta) {
      let moved = false;
      for (const entry of bots.values()) {
        if (entry.movementController?.update(delta)) moved = true;
      }
      return moved;
    }

    function hasMovingMovement() {
      for (const entry of bots.values()) {
        if (entry.movementController?.isMoving() || entry.brain?.getStatus?.().state === "working") return true;
      }
      return false;
    }

    function cancelMovement(id, reason = "cancelled") {
      const entry = bots.get(String(id || ""));
      if (!entry?.movementController) return false;
      entry.movementController.cancel(reason);
      return true;
    }

    function createBot(config = {}) {
      if (destroyed) throw new Error("Bot manager has been destroyed");
      if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw new TypeError("Bot configuration must be an object");
      }
      const maxBots = settings.Bots.max_bots;
      if (bots.size >= maxBots) {
        throw new RangeError("Bot limit reached (Bots.max_bots=" + maxBots + ")");
      }

      const player = getPlayer();
      if (!player || !Number.isFinite(Number(player.x)) || !Number.isFinite(Number(player.y))) {
        throw new Error("Player position is not available");
      }

      const index = bots.size;
      // New bots begin at the terminal so the first task can be delivered
      // through the same physical interaction point as all subsequent tasks.
      const terminal = communicationCenter.terminal?.getPosition?.();
      if (!terminal && (config.x === undefined || config.y === undefined)) {
        throw new Error("Terminal interaction position is unavailable");
      }
      const x = config.x === undefined ? (terminal.x + 0.5) * tileSize : Number(config.x);
      const y = config.y === undefined ? (terminal.y + 0.5) * tileSize : Number(config.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new TypeError("Bot coordinates must be finite world-pixel values");
      }

      const id = "bot-" + baseId + "-" + nextId++;
      const name = String(config.name || ("Бот " + (bots.size + 1))).trim().slice(0, 48) || ("Бот " + id);
      const headquartersPosition = communicationCenter.getHeadquartersPosition?.() || null;
      const character = {
        x, y,
        headquartersPosition: headquartersPosition &&
          Number.isFinite(Number(headquartersPosition.x)) && Number.isFinite(Number(headquartersPosition.y))
          ? { x: Number(headquartersPosition.x), y: Number(headquartersPosition.y) }
          : null,
        facingAngle: Number.isFinite(Number(config.facingAngle)) ? Number(config.facingAngle) : 0,
        attributes: { power: 1.02, movement_speed: 153 }
      };
      fetch(`/api/game/bases/${encodeURIComponent(baseId)}/actors/${encodeURIComponent(id)}/attributes`)
        .then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить характеристики бота");
          return response.json();
        })
        .then(data => {
          character.attributes = { ...character.attributes, ...(data.attributes || {}) };
        })
        .catch(error => console.warn("[2D world] Bot attributes load failed:", id, error));
      const record = registry.register(character, {
        id,
        kind: "robot",
        actorType: "bot",
        role: "bot",
        name,
        baseId,
        controllerId: "bot-manager:" + baseId,
        status: "active",
        depthOffset: tileSize / 2,
        renderOrder: Number.isFinite(Number(config.renderOrder)) ? Number(config.renderOrder) : 0,
        visual: {
          image,
          spritePath,
          spriteSize: tileSize,
          active: true,
          castShadow: true
        }
      });
      const entry = { id, name, character, record, movementController: null, brain: null };
      bots.set(id, entry);
      attachMovement(entry);
      entry.brain = brainApi.create({
        id,
        baseId,
        getObservation: () => entry.movementController?.getObservation?.() || { ready: false },
        communicationCenter,
        onStateChange: state => {
          registry.updateMetadata?.(id, { status: state.state });
          const { id: stateBotId, baseId: stateBaseId, state: taskPhase, activeTask, ...taskPhaseDetails } = state;
          publish("state", entry, {
            taskId: state.taskId || state.activeTask?.id || null,
            taskPhase,
            taskPhaseDetails
          });
        }
      });
      processor.register(id, timing => entry.brain?.update(timing));
      processor.activate(id);
      publish("created", entry);
      return getBot(id);
    }

    function removeBot(id) {
      const key = String(id || "");
      const entry = bots.get(key);
      if (!entry) return false;
      processor.unregister(key);
      entry.brain?.destroy();
      entry.movementController?.destroy();
      registry.remove(key);
      bots.delete(key);
      publish("removed", entry);
      return true;
    }

    function configure(patch = {}) {
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        throw new TypeError("Bot settings must be an object");
      }
      const botSettings = patch.Bots && typeof patch.Bots === "object" ? patch.Bots : patch;
      if (botSettings.max_bots !== undefined) {
        const value = Number(botSettings.max_bots);
        if (!Number.isInteger(value) || value < 0 || value > 1000) {
          throw new RangeError("Bots.max_bots must be an integer from 0 to 1000");
        }
        if (value < bots.size) {
          throw new RangeError("Bots.max_bots cannot be lower than the current bot count");
        }
        settings.Bots.max_bots = value;
      }
      publish("settings", null);
      return getSettings();
    }

    function getSettings() {
      return { Bots: { max_bots: settings.Bots.max_bots } };
    }

    function setProcessorProfile(profile) {
      const limits = processor.setProfile(profile);
      publish("processor-profile", null);
      return limits;
    }

    function setProcessorUtilization(percent) {
      const limits = processor.setMaxUtilization(percent);
      publish("processor-budget", null);
      return limits;
    }

    function destroy() {
      if (destroyed) return;
      for (const [id, entry] of bots) {
        processor.unregister(id);
        entry.brain?.destroy();
        entry.movementController?.destroy();
        registry.remove(id);
        bots.delete(id);
      }
      processor.destroy();
      destroyed = true;
      publish("destroyed", null);
    }

    return Object.freeze({
      createBot,
      removeBot,
      setMovementFactory,
      moveTo,
      cancelMovement,
      sendReport,
      getActor,
      getObservation,
      getScanObservation,
      getReturnRoute,
      executeTask,
      setTaskPhase,
      updateMovement,
      hasMovingMovement,
      getBot,
      listBots,
      listBotIds,
      configure,
      getSettings,
      setProcessorProfile,
      setProcessorUtilization,
      getProcessorStatus: processor.getStatus,
      processor,
      get baseId() { return baseId; },
      destroy,
      get size() { return bots.size; }
    });
  }

  namespace.BotManager = Object.freeze({ create });
})();