(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});

  function create(options = {}) {
    const registry = options.registry;
    const getPlayer = typeof options.getPlayer === "function" ? options.getPlayer : () => null;
    const tileSize = Math.max(1, Number(options.tileSize) || 32);
    const onChange = typeof options.onChange === "function" ? options.onChange : () => {};
    const processorApi = namespace.BotProcessor;
    if (!registry || typeof registry.register !== "function" || !processorApi) {
      throw new Error("Bot manager requires CharacterRegistry and BotProcessor");
    }

    const settings = { Bots: { max_bots: 128 } };
    const bots = new Map();
    const image = new Image();
    const spritePath = "/static/worlds/2d/characters/robot/robots.png";
    let nextId = 1;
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

    function publish(type, bot) {
      const detail = {
        type,
        bot: bot ? getBot(bot.id) : null,
        count: bots.size,
        settings: getSettings(),
        processor: processor.getStatus()
      };
      window.dispatchEvent(new CustomEvent("knowcraft:bots-changed", { detail }));
      onChange(detail);
    }

    function getBot(id) {
      const entry = bots.get(String(id));
      if (!entry) return null;
      return {
        id: entry.id,
        name: entry.name,
        x: entry.character.x,
        y: entry.character.y,
        role: "bot",
        processorActive: processor.isActive(entry.id)
      };
    }

    function listBots() {
      return [...bots.keys()].map(getBot);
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
      const x = config.x === undefined ? Number(player.x) + tileSize * (1 + (index % 4)) : Number(config.x);
      const y = config.y === undefined ? Number(player.y) + tileSize * (1 + Math.floor(index / 4)) : Number(config.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new TypeError("Bot coordinates must be finite world-pixel values");
      }

      const id = "bot-" + nextId++;
      const name = String(config.name || ("Бот " + (bots.size + 1))).trim().slice(0, 48) || ("Бот " + id);
      const character = {
        x, y,
        facingAngle: Number.isFinite(Number(config.facingAngle)) ? Number(config.facingAngle) : 0
      };
      const record = registry.register(character, {
        id,
        kind: "robot",
        actorType: "bot",
        role: "bot",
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
      const entry = { id, name, character, record };
      bots.set(id, entry);
      publish("created", entry);
      return getBot(id);
    }

    function removeBot(id) {
      const key = String(id || "");
      const entry = bots.get(key);
      if (!entry) return false;
      processor.unregister(key);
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
      for (const id of [...bots.keys()]) {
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
      getBot,
      listBots,
      configure,
      getSettings,
      setProcessorProfile,
      setProcessorUtilization,
      getProcessorStatus: processor.getStatus,
      processor,
      destroy,
      get size() { return bots.size; }
    });
  }

  namespace.BotManager = Object.freeze({ create });
})();