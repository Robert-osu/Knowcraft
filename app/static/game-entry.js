(() => {
  "use strict";

  const versionedScripts = [
    "/static/tile-world/core/tile-definition.js?v=tile-core-1",
    "/static/tile-world/core/texture-loader.js?v=tile-core-1",
    "/static/tile-world/core/tile-registry.js?v=tile-core-1",
    "/static/tile-world/core/tile-map.js?v=tile-map-revision-2",
    "/static/tile-world/core/tile-navigation.js?v=tile-navigation-1",
    "/static/tile-world/core/tile-variation-generator.js?v=tile-variation-1",
    "/static/tile-world/core/tile-distribution.js?v=tile-distribution-1",
    "/static/tile-world/core/robot-attributes.js?v=robot-attributes-3",
    "/static/tile-world/core/world-durability.js?v=world-durability-2",
    "/static/tile-world/core/mining-effects-renderer.js?v=mining-effects-renderer-3",
    "/static/tile-world/core/mining-action.js?v=mining-action-5",
    "/static/tile-world/core/bitmap-cache.js?v=bitmap-cache-1",
    "/static/tile-world/core/ground-chunk-cache.js?v=ground-chunk-cache-1",
    "/static/tile-world/core/ground-layer-renderer.js?v=ground-layer-renderer-1",
    "/static/tile-world/core/obstacle-layer-renderer.js?v=obstacle-layer-renderer-1",
    "/static/tile-world/core/rock-surface-renderer.js?v=rock-surface-renderer-1",
    "/static/tile-world/core/shadow-renderer.js?v=shadow-renderer-1",
    "/static/tile-world/core/drawable-renderer.js?v=drawable-renderer-1",
    "/static/tile-world/core/world-viewport-renderer.js?v=world-viewport-renderer-1",
    "/static/tile-world/core/world-viewport-lifecycle.js?v=world-viewport-lifecycle-117",
    "/static/tile-world/core/world-effects-renderer.js?v=world-effects-renderer-1",
    "/static/tile-world/core/world-scene-renderer.js?v=world-scene-renderer-6",
    "/static/tile-world/core/world-hud.js?v=world-hud-8",
    "/static/tile-world/core/player-controller.js?v=player-controller-2",
    "/static/tile-world/core/world-input.js?v=world-input-5",
    "/static/tile-world/core/world-loop.js?v=world-loop-1",
    "/static/tile-world/core/tile-scene-preparer.js?v=tile-scene-preparer-1",
    "/static/tile-world/core/game-events.js?v=game-events-1",
    "/static/tile-world/core/achievement-client.js?v=achievement-client-1",
    "/static/tile-world/core/world-mining-controller.js?v=world-mining-controller-4",
    "/static/tile-world/core/world-scan-controller.js?v=world-scan-controller-1",
    "/static/tile-world/core/agent-task-planner.js?v=agent-task-planner-1",
    "/static/tile-world/core/agent-world-map.js?v=agent-world-map-1",
    "/static/tile-world/core/agent-pathfinder.js?v=agent-pathfinder-1",
    "/static/tile-world/core/agent-target-finder.js?v=agent-target-finder-1",
    "/static/tile-world/core/agent-movement.js?v=agent-movement-4",
    "/static/tile-world/core/agent-mining.js?v=active-timeout-1",
    "/static/tile-world/core/agent-player-context.js?v=agent-player-context-2",
    "/static/tile-world/core/agent-runtime.js?v=agent-runtime-2",
    "/static/tile-world/core/world-agent-bridge.js?v=world-agent-bridge-10",
    "/static/tile-world/core/world-performance-monitor.js?v=world-performance-monitor-1",
    "/static/tile-world/core/ground-terrain-manager.js?v=ground-terrain-manager-1",
    "/static/tile-world/core/tile-renderer.js?v=tile-renderer-2"
  ];

  versionedScripts.push("/static/assistant/engine/compound-query.js?v=compound-query-6");
  versionedScripts.push("/static/assistant/engine/morphology-engine.js?v=lexicon-92");
  versionedScripts.push("/static/assistant/engine/russian-grammar.js?v=causal-valency-2");
  versionedScripts.push("/static/assistant/engine/syntax-generator.js?v=syntax-generator-49");
  versionedScripts.push("/static/assistant/engine/utterance-planner.js?v=dialogue-context-1");
  versionedScripts.push("/static/assistant/engine/communicative-content-planner.js?v=dialogue-context-1");
  versionedScripts.push("/static/assistant/engine/typo-correction.js?v=typo-correction-41");
  versionedScripts.push("/static/assistant/engine/ontology-loader.js?v=ontology-loader-1");
  versionedScripts.push("/static/assistant/engine/knowledge-schema.js?v=knowledge-schema-6");
  versionedScripts.push("/static/assistant/engine/semantic-message.js?v=semantic-message-2");
  versionedScripts.push("/static/assistant/engine/logic-language.js?v=logic-language-2");
  versionedScripts.push("/static/assistant/engine/confidence.js?v=assistant-engine-2");
  versionedScripts.push("/static/assistant/engine/keyword-search.js?v=assistant-engine-4");
  versionedScripts.push("/static/assistant/engine/semantic-search.js?v=semantic-search-13");
  versionedScripts.push("/static/assistant/engine/syntax-parser.js?v=active-sentence-parser-5");
  versionedScripts.push("/static/assistant/engine/semantic-core.js?v=semantic-pipeline-35");
  versionedScripts.push("/static/assistant/engine/intent-dispatcher.js?v=compound-actions-1");
  versionedScripts.push("/static/assistant/engine/fact-inference.js?v=fact-inference-1");
  versionedScripts.push("/static/assistant/engine/logic-engine.js?v=logic-engine-1");
  versionedScripts.push("/static/assistant/engine/fact-realizer.js?v=concept-comparison-removed-1");
  versionedScripts.push("/static/assistant/engine/conversational-response-generator.js?v=semantic-integration-3");
  versionedScripts.push("/static/assistant/engine/response-realizer.js?v=response-realizer-1");
  versionedScripts.push("/static/assistant/engine/knowledge-service.js?v=source-lineage-graph-3");
  versionedScripts.push("/static/assistant/engine/response-planner.js?v=epistemic-separation-2");
  versionedScripts.push("/static/assistant/engine/dialogue-knowledge.js?v=dialogue-knowledge-2");
  versionedScripts.push("/static/assistant/engine/conversation-memory.js?v=conversation-memory-task-frame-1");
  versionedScripts.push("/static/assistant/engine/command-executor.js?v=action-state-1");
  versionedScripts.push("/static/assistant/engine/google-tts.js?v=local-baya-tts-2");
  versionedScripts.push("/static/assistant/assistant-diagnostics.js?v=diagnostics-1");
  versionedScripts.push("/static/assistant/assistant-action-bindings.js?v=action-bindings-1");
  versionedScripts.push("/static/assistant/assistant-turn-controller.js?v=turn-controller-1");
  versionedScripts.push("/static/assistant/assistant-verification-dialogue.js?v=verification-dialogue-1");
  versionedScripts.push("/static/assistant/assistant-intent-bindings.js?v=intent-bindings-1");
  versionedScripts.push("/static/assistant/assistant-discourse-handler.js?v=discourse-handler-1");
  versionedScripts.push("/static/assistant/assistant-knowledge-response-handler.js?v=knowledge-response-1");
  versionedScripts.push("/static/assistant/assistant-conversation-turn-runtime.js?v=conversation-turn-runtime-3");
  versionedScripts.push("/static/assistant/assistant-session-coordinator.js?v=assistant-session-coordinator-1");
  versionedScripts.push("/static/assistant/assistant.js?v=assistant-session-coordinator-1");
  versionedScripts.push("/static/new-world.js?v=mining-modal-continuity-1");
  versionedScripts.push("/static/evolution-choice.js?v=initial-choice-disabled-2");
  versionedScripts.push("/static/evolution-stage-choice.js?v=playable-titan-1");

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

  async function start() {
    try {
      for (const src of versionedScripts) {
        await loadScript(src);
        if (src.includes("/robot-attributes.js")) {
          await window.KnowcraftTileWorld.RobotAttributes.ready;
        }
        if (src.includes("/assistant/assistant.js")) {
          const assistant = window.KnowcraftAssistant;
          if (!assistant?.gfRglAdapterReady) {
            throw new Error("Комплекс не запустил загрузку GF/RGL-адаптера.");
          }
          await assistant.gfRglAdapterReady;
          const requiredModules = [
            "semanticMessage", "knowledgeService", "semanticCore", "intentDispatcher",
            "responsePlanner", "factRealizer", "responseRealizer", "conversationalResponseGenerator",
            "utterancePlanner", "syntaxGenerator", "russianGrammar", "createDiagnosticReporter", "createTurnController", "createActionBindings", "createDiscourseHandler", "createKnowledgeResponseHandler",
            "createConversationTurnRuntime", "createAssistantSessionCoordinator",
            "morphologyEngine", "syntaxParser", "gfRglAdapter", "commandExecutor"
          ];
          const missingModules = requiredModules.filter(name => !assistant[name]);
          if (typeof assistant.syntaxParser?.parse !== "function") missingModules.push("syntaxParser.parse");
          if (missingModules.length) {
            throw new Error("Не загружены обязательные модули Комплекса: " + missingModules.join(", "));
          }
        }
      }
      document.documentElement.dataset.gameReady = "true";
      window.dispatchEvent(new Event("knowcraft:game-ready"));
    } catch (error) {
      console.error("[Knowcraft game] Startup failed:", error);
      const notice = document.createElement("div");
      notice.id = "game-load-error";
      notice.setAttribute("role", "alert");
      notice.textContent = error.message || "Не удалось запустить игру.";
      document.body.append(notice);
    }
  }

  start();
})();