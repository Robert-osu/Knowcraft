(() => {
  "use strict";


  const versionedScripts = [
    "/static/tile-world/runtime/shared/runtime-contracts.js?v=world-runtime-foundation-1",
    "/static/tile-world/runtime/client/activity-manager.js?v=world-runtime-foundation-1",
    "/static/tile-world/runtime/client/render-scheduler.js?v=world-runtime-foundation-1",
    "/static/tile-world/runtime/client/client-world-runtime.js?v=world-runtime-foundation-1",
    "/static/tile-world/runtime/client/network-client.js?v=active-region-streaming-5",
    "/static/tile-world/core/runtime-activity-monitor.js?v=runtime-activity-monitor-4-microtasks-workers",
    "/static/tile-world/core/game-event-contracts.js?v=agent-task-actor-contract-1",
    "/static/tile-world/core/game-events.js?v=runtime-measured-subscribers-1",
    "/static/tile-world/core/world-skills.js?v=world-skills-catalog-1",
    "/static/tile-world/core/world-profiler.js?v=runtime-activity-tab-1",
    "/static/tile-world/core/tile-definition.js?v=tile-core-1",
    "/static/tile-world/core/texture-loader.js?v=tile-core-1",
    "/static/tile-world/core/tile-registry.js?v=tile-core-1",
    "/static/tile-world/core/tile-map.js?v=tile-map-revision-2",
    "/static/tile-world/core/tile-navigation.js?v=expanded-obstacle-profiler-1",
    "/static/tile-world/core/tile-variation-generator.js?v=ground-biome-profiler-1",
    "/static/tile-world/core/tile-distribution.js?v=expanded-obstacle-profiler-1",
    "/static/tile-world/core/robot-attributes.js?v=robot-attributes-domain-event-1",
    "/static/tile-world/core/world-durability.js?v=world-durability-2",
    "/static/tile-world/core/mining-effects-renderer.js?v=expanded-obstacle-profiler-1",
    "/static/tile-world/core/mining-action.js?v=mining-strike-break-event-2",
    "/static/tile-world/core/bitmap-cache.js?v=bitmap-cache-1",
    "/static/tile-world/core/ground-chunk-cache.js?v=ground-idle-prefetch-1",
    "/static/tile-world/core/ground-layer-renderer.js?v=ground-layer-draw-profiler-2",
    "/static/tile-world/core/obstacle-layer-renderer.js?v=obstacle-layer-renderer-1",
    "/static/tile-world/core/rock-surface-renderer.js?v=rock-surface-state-clip-3",
    "/static/tile-world/core/lighting-config.js?v=lighting-config-1",
    "/static/tile-world/core/shadow-renderer.js?v=shadow-direct-chunk-draw-1",
    "/static/tile-world/core/drawable-renderer.js?v=drawable-renderer-1",
    "/static/tile-world/core/world-viewport-renderer.js?v=world-viewport-render-frame-profiler-1",
    "/static/tile-world/core/world-skills-dialog.js?v=world-skills-dialog-catalog-3",
    "/static/tile-world/core/world-achievements-dialog.js?v=world-achievements-dialog-1",
    "/static/tile-world/core/world-assistant-widget.js?v=world-assistant-widget-1",
    "/static/tile-world/core/world-game-action-buttons.js?v=world-game-action-buttons-1",
    "/static/tile-world/core/world-viewport-lifecycle.js?v=world-viewport-lifecycle-145-action-buttons-module",
    "/static/tile-world/core/depth-resolver.js?v=depth-resolver-1",
    "/static/tile-world/core/character-registry.js?v=character-registry-domain-4",
    "/static/tile-world/core/base-registry.js?v=base-registry-1",
    "/static/tile-world/core/base-bot-system.js?v=base-bot-system-no-complex-controller-1",
    "/static/tile-world/core/world-spawn-service.js?v=world-spawn-service-terminal-route-3",
    "/static/tile-world/core/world-bootstrap.js?v=active-region-streaming-2",
    "/static/tile-world/core/bot-processor.js?v=runtime-measured-updates-1",
    "/static/tile-world/core/bot-brain.js?v=bot-brain-scan-only-reports-2",
    "/static/tile-world/core/bot-manager.js?v=bot-manager-headquarters-spawn-3",
    "/static/tile-world/core/terminal-endpoint.js?v=terminal-endpoint-1",
    "/static/tile-world/core/base-coordination-center.js?v=dual-route-payload-1",
    "/static/tile-world/core/bot-behavior-library.js?v=bot-behavior-library-2",
    "/static/tile-world/core/headquarters-knowledge-map.js?v=headquarters-knowledge-map-1",
    "/static/tile-world/core/headquarters-resource-dispatcher.js?v=blind-routes-from-headquarters-3",
    "/static/tile-world/core/world-territory-scan.js?v=world-territory-scan-cancel-1",
    "/static/tile-world/core/bot-resource-worker.js?v=bot-resource-worker-terminal-route-retry-3",
    "/static/tile-world/core/render-command-queue.js?v=render-command-profiler-breakdown-3",
    "/static/tile-world/core/world-effects-renderer.js?v=world-effects-renderer-1",
    "/static/tile-world/core/world-scene-renderer.js?v=player-camera-follow-restored-1",
    "/static/tile-world/core/world-hud.js?v=world-hud-territory-progress-1",
    "/static/tile-world/core/world-profiler-ui.js?v=world-profiler-ui-1",
    "/static/tile-world/core/world-render-surface-manager.js?v=world-render-surface-manager-1",
    "/static/tile-world/core/world-effects-runtime.js?v=world-effects-runtime-1",
    "/static/tile-world/core/world-movement-intent.js?v=world-movement-intent-1",
    "/static/tile-world/core/world-player-action-coordinator.js?v=player-input-event-consumer-1",
    "/static/tile-world/core/world-resource-query.js?v=world-resource-query-1",
    "/static/tile-world/core/world-tile-resolver.js?v=world-tile-resolver-1",
    "/static/tile-world/core/player-controller.js?v=server-authoritative-movement-1",
    "/static/tile-world/core/terminal-map-composer.js?v=terminal-map-composer-2",
    "/static/tile-world/core/terminal-map-data.js?v=terminal-map-data-unknown-all-zoom-2",
    "/static/tile-world/core/terminal-map-renderer.js?v=terminal-map-renderer-density-unknown-1",
    "/static/tile-world/core/terminal-map-view.js?v=terminal-map-view-cell-inspection-1",
    "/static/tile-world/core/terminal-map-assets.js?v=terminal-map-assets-1",
    "/static/tile-world/core/terminal-map-controller.js?v=terminal-map-controller-cell-inspection-1",
    "/static/tile-world/core/terminal-management.js?v=terminal-management-density-inspector-1",
    "/static/tile-world/core/world-input.js?v=server-movement-intents-1",
    "/static/tile-world/core/world-loop.js?v=runtime-measured-callbacks-1",
    "/static/tile-world/core/tile-scene-preparer.js?v=obstacle-query-breakdown-1",
    "/static/tile-world/core/achievement-client.js?v=achievement-client-mining-event-2",
    "/static/tile-world/core/world-mining-controller.js?v=effect-completion-1",
    "/static/tile-world/core/world-mining-service.js?v=world-mining-actor-skill-progress-4",
    "/static/tile-world/core/world-scan-controller.js?v=scan-domain-events-2",
    "/static/tile-world/core/agent-task-planner.js?v=agent-task-planner-1",
    "/static/tile-world/core/agent-world-map.js?v=bot-single-scan-matrix-1",
    "/static/tile-world/core/agent-pathfinder.js?v=display-coded-scan-map-2",
    "/static/tile-world/core/agent-target-finder.js?v=agent-target-finder-profiler-1",
    "/static/tile-world/core/path-codec.js?v=rle-nesw-1",
    "/static/tile-world/core/agent-movement.js?v=blind-bot-traversed-return-1",
    "/static/tile-world/core/bot-movement-controller.js?v=bot-traversed-return-1",
    "/static/tile-world/core/agent-mining.js?v=break-event-completion-1",
    "/static/tile-world/core/agent-player-context.js?v=agent-player-context-2",
    "/static/tile-world/core/agent-runtime.js?v=agent-runtime-actor-events-1",
    "/static/tile-world/core/world-agent-bridge.js?v=world-agent-bridge-base-authorization-1",
    "/static/tile-world/core/world-performance-monitor.js?v=world-performance-monitor-1",
    "/static/tile-world/core/ground-terrain-manager.js?v=authoritative-world-bounds-1",
    "/static/tile-world/core/tile-renderer.js?v=rock-surface-operation-metrics-2"
  ];

  const trailingScripts = [
    "/static/new-world.js?v=active-region-streaming-4",
    "/static/evolution-choice.js?v=initial-choice-disabled-2",
    "/static/evolution-stage-choice.js?v=playable-titan-1"
  ];

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = false;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Не удалось загрузить игровой модуль: " + src));
      document.head.append(script);
    });
  }

  // Fetch scripts concurrently, but keep their execution strictly ordered.
  // This removes the network waterfall without changing module registration
  // and dependency semantics.
  function preloadScripts(sources) {
    const validSources = [...new Set(sources.filter(src => typeof src === "string" && src))];
    for (const src of validSources) {
      const link = document.createElement("link");
      link.rel = "preload";
      link.as = "script";
      link.href = src;
      link.fetchPriority = "low";
      document.head.append(link);
    }
    return validSources.length;
  }

  async function loadScriptsInOrder(sources, onProgress) {
    // Execute each classic script only after the preceding dependency has
    // finished loading and registered its namespace.
    const validSources = sources.filter(src => typeof src === "string" && src);
    let loadedCount = 0;
    for (const src of validSources) {
      await loadScript(src);
      loadedCount += 1;
      if (typeof onProgress === "function") onProgress(loadedCount, validSources.length, src);
    }
  }

  // Optional preparation waits for speech and player activity to settle.
  let speechActive = false;
  let lastBackgroundBlockAt = performance.now();
  const markBackgroundBusy = () => { lastBackgroundBlockAt = performance.now(); };
  window.addEventListener("knowcraft:assistant-speech-synthesis-requested", () => {
    speechActive = true;
    markBackgroundBusy();
  });
  window.addEventListener("knowcraft:assistant-speech-end", () => {
    speechActive = false;
    markBackgroundBusy();
  });
  window.addEventListener("pointerdown", markBackgroundBusy, { passive: true });
  window.addEventListener("keydown", markBackgroundBusy, { passive: true });
  window.addEventListener("knowcraft:assistant-ready", markBackgroundBusy);

  async function runOptionalWhenIdle(name, work) {
    while (speechActive || document.hidden || performance.now() - lastBackgroundBlockAt < 10000) {
      await new Promise(resolve => window.setTimeout(resolve, 500));
    }
    const phase = loadingTiming.begin(name);
    try {
      const profiler = window.KnowcraftWorldProfiler;
      return await (profiler?.trackAsync
        ? profiler.trackAsync("assistant.optional-preparation", work, { task: String(name).slice(0, 120) })
        : work());
    } catch (error) {
      console.warn("[Knowcraft assistant] Optional preparation failed: " + name, error);
    } finally {
      loadingTiming.end(phase);
    }
  }

  async function initializeAssistantInBackground() {
    try {
      const presentationScripts = [
        "/static/assistant/presentation/assistant-text-animation.js?v=assistant-text-animation-3",
        "/static/assistant/presentation/assistant-character-animation.js?v=assistant-character-animation-2",
        "/static/assistant/presentation/assistant-presentation-controller.js?v=assistant-presentation-controller-3"
      ];
      preloadScripts(presentationScripts);
      await loadScriptsInOrder(presentationScripts);
      window.dispatchEvent(new Event("knowcraft:assistant-presentation-ready"));
      await loadScript("/static/assistant/assistant-module-registry.js?v=assistant-module-registry-117-greeting-time-scope");
      const moduleRegistry = window.KnowcraftAssistantModuleRegistry;
      if (!moduleRegistry?.getLoadPlan) {
        throw new Error("Не загружен реестр модулей Комплекса.");
      }

      const assistantScripts = moduleRegistry.getLoadPlan();
      const preloadedAssistantModules = preloadScripts(assistantScripts);
      const assistantModulePhase = loadingTiming.begin("Загрузка и выполнение модулей Комплекса");
      const assistantModuleLoadTimings = [];
      let loadedModuleCount = 0;
      setLoadingState(82, "Подготовка Комплекса");
      for (const src of assistantScripts) {
        const moduleName = src.split("/").pop().split("?")[0];
        setLoadingState(82 + (loadedModuleCount / Math.max(1, assistantScripts.length)) * 10,
          "Подключение Комплекса · " + moduleName);
        const moduleLoadStartedAt = performance.now();
        await loadScript(src);
        assistantModuleLoadTimings.push({
          module: moduleName,
          durationMs: Number((performance.now() - moduleLoadStartedAt).toFixed(1))
        });
        loadedModuleCount += 1;
        const moduleProgress = 82 + (loadedModuleCount / Math.max(1, assistantScripts.length)) * 10;
        setLoadingState(moduleProgress, "Подключение модулей Комплекса · " + loadedModuleCount + "/" + assistantScripts.length);
        if (loadedModuleCount % 3 === 0 && window.KnowcraftAssistant?.workScheduler) {
          await window.KnowcraftAssistant.workScheduler.yield({ minimumDelay: 12 });
        }
        if (src.includes("/assistant/assistant.js")) {
          const assistant = window.KnowcraftAssistant;
          if (!assistant?.gfRglAdapterReady) {
            throw new Error("Комплекс не запустил загрузку GF/RGL-адаптера.");
          }
          await assistant.gfRglAdapterReady;
          const missingModules = moduleRegistry.validateRuntime(assistant);
          if (missingModules.length) {
            throw new Error("Не загружены обязательные модули Комплекса: " + missingModules.join(", "));
          }

          // The world now exists before assistant listeners are registered.
          // Re-announce the live agent so late-loaded awareness modules can attach.
          const gameAgent = window.KnowcraftGameAgent;
          if (gameAgent) {
            window.dispatchEvent(new CustomEvent("knowcraft:game-agent-ready", {
              detail: {
                actions: gameAgent.getActions?.() || [],
                state: gameAgent.getState?.() || null
              }
            }));
          }
        }
      }
      loadingTiming.end(assistantModulePhase);
      const assistant = window.KnowcraftAssistant;
      const warmupPhase = loadingTiming.begin("Подготовка Комплекса к первому сообщению");
      setLoadingState(93, "Подготовка памяти и языковой модели");
      // These operations used to start lazily during the first user message.
      // Complete their one-time work while the chat input remains disabled.
      const coreDependencyTasks = [
        ["Восстановление памяти диалога", () => assistant.conversationMemory.ready],
        ["Загрузка морфологического словаря", () => assistant.morphologyEngine.loadLexicon()]
      ];
      const coreDependencyResults = await Promise.all(coreDependencyTasks.map(async ([name, run]) => {
        const phase = loadingTiming.begin(name);
        try {
          await run();
          loadingTiming.end(phase);
          return { name, status: "fulfilled" };
        } catch (error) {
          loadingTiming.end(phase);
          throw Object.assign(error, { assistantInitializationStage: name });
        }
      }));
      console.info("[Knowcraft assistant] Core dependencies ready:", coreDependencyResults);

      // Optional work is serialized and starts only after a quiet interval.
      loadingTiming.end(warmupPhase);
      assistant.ready = true;
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-ready", {
        detail: { ready: true }
      }));
      console.info("[Knowcraft assistant] Core dialogue initialization complete.", {
        preloadedAssistantModules,
        loadedAssistantModules: loadedModuleCount,
        slowestModuleLoads: assistantModuleLoadTimings
          .slice().sort((a, b) => b.durationMs - a.durationMs).slice(0, 10)
      });
      console.table(loadingTimingPhases);

      void (async () => {
        await runOptionalWhenIdle("Фоновая подготовка словаря коррекции текста",
          () => assistant.preloadTypoDictionary());
        await runOptionalWhenIdle("Загрузка онтологии мира", () => assistant.loadGameOntology?.());
        await runOptionalWhenIdle("Загрузка семантики отношений", () => assistant.loadRelationSemantics?.());
        await runOptionalWhenIdle("Подготовка семантического поиска", async () => {
          const knowledge = await assistant.knowledgeService?.loadKnowledge?.();
          if (knowledge) await assistant.prepareKnowledgeSearch?.(knowledge, { priority: "background" });
        });
        if (typeof assistant.semanticCore?.analyzeKnowledgeSentence === "function") {
          await runOptionalWhenIdle("Фоновый прогрев семантического конвейера",
            () => assistant.semanticCore.analyzeKnowledgeSentence("копай", { sourceId: "assistant-runtime-warmup" }));
        }
      })();
      return true;
    } catch (error) {
      // Assistant startup must never hold the playable world behind its loader.
      console.error("[Knowcraft assistant] Background initialization failed:", error);
      window.KnowcraftAssistantInitializationError = String(error?.message || error);
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-initialization-error", {
        detail: { message: window.KnowcraftAssistantInitializationError }
      }));
      return false;
    }
  }

  const loadingTimingStartedAt = performance.now();
  const loadingTimingPhases = [];
  let loadingTimingResult = null;
  function getLoadingResourceTimings() {
    return performance.getEntriesByType("resource")
      .filter(entry => entry.name.includes("/static/") && entry.duration > 0)
      .map(entry => ({
        resource: new URL(entry.name).pathname,
        type: entry.initiatorType,
        durationMs: Number(entry.duration.toFixed(1)),
        transferKB: entry.transferSize ? Number((entry.transferSize / 1024).toFixed(1)) : 0
      }))
      .sort((a, b) => b.durationMs - a.durationMs)
      .slice(0, 12);
  }
  const loadingTiming = {
    begin(name) {
      return { name: String(name), startedAt: performance.now() };
    },
    end(token) {
      if (!token || !Number.isFinite(token.startedAt)) return;
      loadingTimingPhases.push({
        stage: token.name,
        durationMs: Number((performance.now() - token.startedAt).toFixed(1))
      });
    },
    getReportText() {
      if (!loadingTimingResult) return "";
      const lines = [
        "Статус: " + loadingTimingResult.status,
        "Полное время: " + loadingTimingResult.totalMs + " ms",
        "",
        "ЭТАПЫ ЗАГРУЗКИ"
      ];
      for (const phase of loadingTimingPhases) {
        lines.push("• " + phase.stage + ": " + phase.durationMs + " ms");
      }
      lines.push("• ИТОГО: " + loadingTimingResult.totalMs + " ms");
      const resources = loadingTimingResult.resources;
      if (resources.length) {
        lines.push("", "САМЫЕ ДОЛГИЕ РЕСУРСЫ");
        for (const item of resources) {
          lines.push("• " + item.resource + ": " + item.durationMs + " ms · " + item.transferKB + " KB · " + item.type);
        }
      }
      lines.push("", "Этапы могут выполняться параллельно; их длительности не суммируются.");
      return lines.join("\n");
    },
    finish(status = "успешно") {
      const totalMs = Number((performance.now() - loadingTimingStartedAt).toFixed(1));
      const resources = getLoadingResourceTimings();
      loadingTimingResult = { status, totalMs, resources };
      console.groupCollapsed("[Knowcraft] Загрузка мира (" + status + "): " + totalMs + " ms");
      console.table([
        ...loadingTimingPhases,
        { stage: "ИТОГО", durationMs: totalMs }
      ]);
      if (resources.length) {
        console.info("Самые долгие загрузки ресурсов:");
        console.table(resources);
      }
      console.info("Этапы могут выполняться параллельно; строки не нужно суммировать. ИТОГО — полное время загрузки.");
      console.info("Отчёт загрузки хранится отдельно и добавляется в кнопку копирования после завершения загрузки.");
      console.groupEnd();
    }
  };
  window.KnowcraftWorldLoadingTiming = loadingTiming;

  const loadingScreen = document.getElementById("game-loading-screen");
  const loadingLabel = document.getElementById("game-loading-label");
  const loadingProgress = document.getElementById("game-loading-progress");
  const loadingBar = document.getElementById("game-loading-bar");

  function setLoadingState(progress, label) {
    const value = Math.max(0, Math.min(100, Number(progress) || 0));
    if (loadingLabel) loadingLabel.textContent = String(label || "Подготовка мира");
    if (loadingProgress) loadingProgress.textContent = Math.round(value) + "%";
    if (loadingBar) loadingBar.style.width = value + "%";
  }

  let gatewayClient = null;
  let gatewayReconnectTimer = null;
  let gatewayReconnectDelayMs = 1000;
  function connectGatewayForAuthenticatedPlayer() {
    if (gatewayClient) {
      return gatewayClient.connect().then(() => gatewayClient.waitForWorldSnapshot());
    }
    if (!window.KnowcraftIdentity?.isAuthenticated?.()) {
      return Promise.reject(new Error("Для загрузки авторитетного мира требуется вход в аккаунт."));
    }
    const api = window.KnowcraftGameRuntime?.WorldNetworkClient;
    if (!api?.create) {
      return Promise.reject(new Error(
        "Gateway client module did not register after the authenticated game modules loaded."
      ));
    }
    gatewayClient = api.create({
      onStateChange: state => {
        document.documentElement.dataset.gatewayConnected = state.connected ? "true" : "false";
        if (state.connected) {
          gatewayReconnectDelayMs = 1000;
          if (gatewayReconnectTimer) window.clearTimeout(gatewayReconnectTimer);
          gatewayReconnectTimer = null;
          return;
        }
        const closeCode = state.detail && typeof state.detail === "object"
          ? state.detail.code : null;
        if (gatewayReconnectTimer || !state.detail || closeCode === null ||
            [4401, 4403, 1008].includes(closeCode) ||
            !window.KnowcraftIdentity?.isAuthenticated?.()) return;
        // A successful session is refreshed by reconnecting through Oathkeeper
        // before the Gateway's bounded connection lifetime expires.
        gatewayReconnectTimer = window.setTimeout(() => {
          gatewayReconnectTimer = null;
          if (gatewayClient && window.KnowcraftIdentity?.isAuthenticated?.()) {
            void gatewayClient.connect().catch(error => {
              console.warn("[Knowcraft Gateway] Reconnect failed:", error.message);
            });
          }
        }, gatewayReconnectDelayMs);
        gatewayReconnectDelayMs = Math.min(30000, gatewayReconnectDelayMs * 2);
      }
    });
    window.KnowcraftGatewayClient = gatewayClient;
    return gatewayClient.connect().then(() => gatewayClient.waitForWorldSnapshot()).catch(error => {
      console.warn("[Knowcraft Gateway] Authoritative World bootstrap is unavailable:", error.message);
      document.documentElement.dataset.gatewayConnected = "false";
      throw error;
    });
  }
  window.addEventListener("knowcraft:identity-ready", () => {
    // Identity may become ready before the deferred game module graph has loaded.
    // The main startup path connects after that graph is registered.
    if (!window.KnowcraftGameRuntime?.WorldNetworkClient?.create) return;
    void connectGatewayForAuthenticatedPlayer()?.catch(() => {});
  });
  window.addEventListener("knowcraft:identity-logout", () => {
    if (gatewayReconnectTimer) window.clearTimeout(gatewayReconnectTimer);
    gatewayReconnectTimer = null;
    gatewayClient?.destroy();
    gatewayClient = null;
    window.KnowcraftGatewayClient = null;
    document.documentElement.dataset.gatewayConnected = "false";
  });

  window.addEventListener("knowcraft:world-loading-progress", event => {
    const detail = event.detail || {};
    const worldProgress = Math.max(0, Math.min(100, Number(detail.progress) || 0));
    // Reserve the final fifth of the bar for the assistant's real startup work.
    setLoadingState(22 + worldProgress * 0.58, detail.label);
  });

  function waitForAuthenticatedIdentity() {
    if (window.KnowcraftIdentity?.isAuthenticated?.()) return Promise.resolve();
    return new Promise(resolve => {
      window.addEventListener("knowcraft:identity-ready", resolve, { once: true });
    });
  }

  async function loadGameStylesheets() {
    const stylesheets = [
      "/static/island.css?v=standalone-game-layout-3",
      "/static/game.css?v=standalone-loader-layout-3",
      "/static/tile-world/ui/terminal-map/terminal-map.css?v=terminal-map-css-1",
      "/static/evolution-choice.css?v=hit-zones-4"
    ];
    await Promise.all(stylesheets.map(href => new Promise((resolve, reject) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.onload = resolve;
      link.onerror = () => reject(new Error("Не удалось загрузить стиль игрового мира: " + href));
      document.head.append(link);
    })));
  }

  async function start() {
    try {
      // Authentication is the hard boundary: no world styles, renderers,
      // textures, bots, or world bootstrap are loaded for an anonymous visitor.
      await waitForAuthenticatedIdentity();
      await loadGameStylesheets();
      if (loadingScreen) loadingScreen.hidden = false;
      if (document.querySelector(".game-bootstrap-host")) {
        document.querySelector(".game-bootstrap-host").hidden = false;
      }

      const modulesPhase = loadingTiming.begin("Игровые модули");
      setLoadingState(4, "Загрузка игровых модулей");
      await loadScriptsInOrder(versionedScripts, (loaded, total, src) => {
        const moduleName = src.split("/").pop().split("?")[0];
        setLoadingState(4 + (loaded / Math.max(1, total)) * 18,
          "Загрузка игрового модуля · " + moduleName);
      });
      loadingTiming.end(modulesPhase);

      const attributesPhase = loadingTiming.begin("Атрибуты робота");
      setLoadingState(22, "Подготовка ресурсов");
      const worldSkills = window.KnowcraftTileWorld?.WorldSkills;
      if (!worldSkills?.ready) throw new Error("Общий каталог навыков не загружен.");
      await Promise.all([window.KnowcraftTileWorld?.RobotAttributes?.ready, worldSkills.ready]);
      loadingTiming.end(attributesPhase);

      const identityPhase = loadingTiming.begin("Получение авторитетного World Snapshot");
      await connectGatewayForAuthenticatedPlayer();
      loadingTiming.end(identityPhase);

      const trailingPhase = loadingTiming.begin("Игровой bootstrap и регистрация мира");
      for (const src of trailingScripts) {
        await loadScript(src);
      }
      loadingTiming.end(trailingPhase);

      if (!window.KnowcraftWorldReady || typeof window.KnowcraftWorldReady.then !== "function") {
        throw new Error("Игровой мир не сообщил о готовности к запуску.");
      }
      const worldPhase = loadingTiming.begin("Ожидание первого кадра после bootstrap");
      await window.KnowcraftWorldReady;
      loadingTiming.end(worldPhase);

      // World readiness is independent from assistant readiness. The first
      // rendered viewport is the only gate for exposing the playable world.
      document.documentElement.dataset.gameReady = "true";
      document.documentElement.dataset.assistantReady = "false";
      window.dispatchEvent(new Event("knowcraft:game-ready"));
      window.KnowcraftWorldProfiler?.reset?.();

      setLoadingState(100, "Мир готов");
      loadingTiming.finish("мир готов; Комплекс продолжает подготовку");
      loadingScreen?.classList.add("is-complete");

      // Keep one initialization in flight. Its own error boundary reports a
      // failure; a slow/hung assistant must never keep the world behind loader.
      const assistantInitializationDelayTimer = window.setTimeout(() => {
        if (document.documentElement.dataset.assistantReady !== "true" &&
            document.documentElement.dataset.assistantUnavailable !== "true") {
          window.dispatchEvent(new Event("knowcraft:assistant-initialization-delayed"));
        }
      }, 30000);
      void initializeAssistantInBackground().then(assistantReady => {
        window.clearTimeout(assistantInitializationDelayTimer);
        document.documentElement.dataset.assistantReady = assistantReady ? "true" : "false";
        if (!assistantReady) {
          document.documentElement.dataset.assistantUnavailable = "true";
          console.warn("[Knowcraft game] World is playable; assistant chat remains unavailable.");
        }
      });
    } catch (error) {
      loadingTiming.finish("ошибка");
      console.error("[Knowcraft game] Startup failed:", error);
      const message = String(error?.message || "Не удалось запустить игру.");
      if (loadingScreen) {
        loadingScreen.classList.add("has-error");
        if (loadingLabel) loadingLabel.textContent = "Не удалось загрузить мир";
        if (loadingProgress) loadingProgress.textContent = "!";
        const description = document.getElementById("game-loading-description");
        if (description) description.textContent = message;
        const retry = document.getElementById("game-loading-retry");
        if (retry) retry.hidden = false;
      } else {
        const notice = document.createElement("div");
        notice.id = "game-load-error";
        notice.setAttribute("role", "alert");
        notice.textContent = message;
        document.body.append(notice);
      }
    }
  }

  start();
})();

/* Remove the obsolete background-work results panel from the DOM. */
(() => {
  const selector = ".knowcraft-assistant-thought-panel";
  const removePanel = () => {
    document.querySelectorAll(selector).forEach(panel => panel.remove());
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", removePanel, { once: true });
  } else {
    removePanel();
  }
  const observer = new MutationObserver(removePanel);
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
