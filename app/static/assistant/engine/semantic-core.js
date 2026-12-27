// Sentence parsing is a required stage of the corrected-text semantic pipeline.
// Coverage gaps remain explicit; they must not bypass the parser or become guessed meaning.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VERSION = 54;

  const semanticDialogueIntents = root.SemanticDialogueIntents;
  if (!semanticDialogueIntents || typeof semanticDialogueIntents.resolve !== "function") {
    throw new Error("Semantic dialogue intents module is unavailable.");
  }

  const semanticLexicalConstruction = root.SemanticLexicalConstruction?.create({
    russianGrammar: root.russianGrammar,
    gfRglAdapter: root.gfRglAdapter,
    morphologyEngine: root.morphologyEngine
  });
  if (!semanticLexicalConstruction) throw new Error("Semantic lexical construction module is unavailable.");
  const { buildTokens, buildLexicalNode, buildImperativeObjectUtterance } = semanticLexicalConstruction;

  const semanticIntentResolver = root.SemanticIntentResolver?.create({
    morphologyEngine: root.morphologyEngine,
    fetcher: (...args) => fetch(...args),
    reportWarning: (...args) => console.warn(...args)
  });
  if (!semanticIntentResolver) throw new Error("Semantic intent resolver module is unavailable.");
  const {
    resolveArgumentConstraint, detectAgentDirective,
    detectStandaloneStopDirective, detectStandaloneGameDirective, detectTransitiveGameDirective,
    detectCoordinatedDirective, buildIntentContract
  } = semanticIntentResolver;

  const semanticCausalClaims = root.SemanticCausalClaims?.create({
    morphologyEngine: root.morphologyEngine
  });
  if (!semanticCausalClaims) throw new Error("Semantic causal claims module is unavailable.");
  const { detectExplicitCausalClaim } = semanticCausalClaims;


  const semanticMessageBuilder = root.SemanticMessageBuilder?.create({
    semanticMessageFactory: root.semanticMessage,
    grammarMetadata: {
      source: root.gfRglAdapter.source,
      adapterVersion: String(root.gfRglAdapter.version),
      coverageLoaded: () => Boolean(root.gfRglCoverage)
    },
    syntaxParserVersion: root.syntaxParser?.version ?? null
  });
  if (!semanticMessageBuilder) throw new Error("Semantic message builder module is unavailable.");

  const semanticDialogueResolution = root.SemanticDialogueResolution?.create({
    conversationMemory: root.conversationMemory,
    resolveArgumentConstraint
  });
  if (!semanticDialogueResolution) throw new Error("Semantic dialogue resolution module is unavailable.");

  const semanticDiscourseAnalysis = root.SemanticDiscourseAnalysis?.create({
    conversationMemory: root.conversationMemory,
    detectStandaloneStopDirective,
    buildImperativeObjectUtterance,
    detectStandaloneGameDirective,
    detectTransitiveGameDirective,
    detectAgentDirective,
    detectCoordinatedDirective,
    buildIntentContract
  });
  if (!semanticDiscourseAnalysis) throw new Error("Semantic discourse analysis module is unavailable.");

  const semanticParseResolution = root.SemanticParseResolution?.create({
    morphologyEngine: root.morphologyEngine
  });
  if (!semanticParseResolution) throw new Error("Semantic parse resolution module is unavailable.");
  const {
    normalizeCoreRoleAssignment, resolveContextualParseAlternatives
  } = semanticParseResolution;
  const semanticSyntaxIntegration = root.SemanticSyntaxIntegration?.create({
    morphologyEngine: root.morphologyEngine,
    russianGrammar: root.russianGrammar,
    resolveContextualParseAlternatives,
    normalizeCoreRoleAssignment
  });
  if (!semanticSyntaxIntegration) throw new Error("Semantic syntax integration module is unavailable.");

  async function yieldForRender() {
    await root.workScheduler?.yield?.({ priority: "interactive", minimumDelay: 0 });
  }

  async function analyze(correctedText, options = {}) {
    const text = String(correctedText ?? "");
    if (!text.trim()) throw new TypeError("SemanticCore requires corrected text.");

    if (!root.conversationMemory || !root.conversationMemory.ready) {
      throw new Error("SemanticCore requires initialized conversationMemory.");
    }
    const stageTimingsMs = {};
    const measure = async (name, operation) => {
      const startedAt = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
      try { return await operation(); }
      finally {
        const endedAt = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
        stageTimingsMs[name] = Math.round((endedAt - startedAt) * 100) / 100;
      }
    };
    await measure("dependencyReadiness", () => Promise.all([root.gfRglAdapterReady, root.conversationMemory.ready]));
    if (!root.morphologyEngine || !root.russianGrammar || !root.gfRglAdapter
      || typeof root.syntaxParser?.parse !== "function" || !root.conversationMemory) {
      throw new Error("SemanticCore requires morphologyEngine, russianGrammar, gfRglAdapter, syntaxParser and conversationMemory.");
    }

    await measure("morphologyLexiconLoad", () => root.morphologyEngine.loadLexicon());
    await yieldForRender();
    const lexicalAnalysis = await measure("morphologyAnalysis", () => root.morphologyEngine.analyzeSentence(text, { parse: true }));
    await yieldForRender();
    const tokens = await measure("tokenConstruction", () => buildTokens(lexicalAnalysis));
    await yieldForRender();
    const dialogueContext = await measure("dialogueContextRetrieval", () => options.isolatedKnowledgeAnalysis
      ? Promise.resolve({})
      : (root.conversationMemory?.getContextAsync?.(text)
        || Promise.resolve(root.conversationMemory?.getContext?.() || {})));
    const semanticSyntax = await measure("syntaxIntegration", () => semanticSyntaxIntegration.resolve(
      lexicalAnalysis, tokens, text, dialogueContext
    ));
    await yieldForRender();
    const {
      parsedSyntax, parses, bestParses, contextualParseResolution, syntaxRoles,
      normalizedSemanticRoles, resolution, semanticAmbiguities, parsedStructure
    } = semanticSyntax;
    const causalClaim = await measure("causalClaimDetection", () => detectExplicitCausalClaim(tokens, text));
    await yieldForRender();
    const discourseAnalysis = await measure("discourseAnalysis", () => semanticDiscourseAnalysis.analyze({
      tokens, text, bestParses, parsedStructure, causalClaim, dialogueContext,
      isolatedKnowledgeAnalysis: options.isolatedKnowledgeAnalysis === true
    }));
    await yieldForRender();
    const {
      imperativeSyntax, standaloneSpeechAct, markerAct, discourse, context,
      previousAssistant, latestTurn, pendingPrompt, pendingPromptResponse, topicReturn, intent
    } = discourseAnalysis;
    const dialogueIntent = semanticDialogueIntents.resolve({ text, tokens, discourse });
    const intentForDialogue = dialogueIntent.type === "assistant_capabilities_request"
      ? {
          ...intent,
          id: "dialogue:assistant-capabilities",
          status: "resolved",
          action: "generate_communicative_response",
          predicate: { lemma: "describe", partOfSpeech: "dialogue-act" },
          missingArguments: []
        }
      : intent;
    const dialogueResolution = await measure("dialogueResolution", () => semanticDialogueResolution.resolve({
      text, intent: intentForDialogue,
      context: options.isolatedKnowledgeAnalysis ? {} : context,
      pendingPromptResponse: options.isolatedKnowledgeAnalysis ? null : pendingPromptResponse,
      pendingPrompt: options.isolatedKnowledgeAnalysis ? null : pendingPrompt,
      tokens, discourse, options
    }));
    await yieldForRender();
    const {
      contextualIntent, reference, unresolvedReferences, pendingTask, taskResolution
    } = dialogueResolution;
    const messageBuildStartedAt = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
    const semanticMessageBuild = semanticMessageBuilder.build({
      causalClaim, imperativeSyntax, parsedStructure, parsedSyntax, bestParses, syntaxRoles,
      normalizedSemanticRoles, parses, contextualParseResolution, discourse, contextualIntent,
      semanticAmbiguities, unresolvedReferences, reference, context, previousAssistant,
      pendingPrompt, pendingPromptResponse, pendingTask, taskResolution, topicReturn, markerAct,
      standaloneSpeechAct, options, text
    });
    const messageBuildEndedAt = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
    stageTimingsMs.messageConstruction = Math.round((messageBuildEndedAt - messageBuildStartedAt) * 100) / 100;
    const { relatedTurns, syntaxResult, semanticMessage } = semanticMessageBuild;
    if (!options.isolatedKnowledgeAnalysis) {
      semanticDialogueResolution.commitPromptResponse({
        pendingPromptResponse, pendingPrompt, latestTurn, discourse
      });
    }

    const result = {
      schema: "knowcraft.semantic-analysis",
      version: VERSION,
      stageTimingsMs,
      source: { text, origin: "corrected-message" },
      message: semanticMessage,
      grammar: {
        source: root.gfRglAdapter.source,
        runtime: "native-knowcraft",
        adapterVersion: root.gfRglAdapter.version,
        coverageLoaded: Boolean(root.gfRglCoverage)
      },
      lexical: {
        status: lexicalAnalysis.status,
        tokenCount: tokens.length,
        unknownTokenCount: tokens.filter(token => token.unknown).length,
        ambiguousTokenCount: tokens.filter(token => token.ambiguous).length,
        tokens
      },
      syntax: syntaxResult,
      discourse,
      intent: contextualIntent,
      dialogueIntent,
      taskResolution,
      // Parser coverage and lexical alternatives are diagnostics, not user errors.
      semanticAmbiguities,
      resolution,
      contextResolution: { reference, unresolvedReferences, parse: contextualParseResolution },
      semanticRoles: normalizedSemanticRoles,
      causalClaim
    };

    if (options.includeLattice !== false) result.lexical.lattice = lexicalAnalysis.lattice;
    return result;
  }

  root.semanticCore = Object.freeze({
    schema: "knowcraft.semantic-core",
    version: VERSION,
    analyze,
    analyzeKnowledgeSentence: (text, provenance = {}) => analyze(text, {
      includeLattice: false,
      isolatedKnowledgeAnalysis: true,
      provenance: {
        origin: "pre-entered-knowledge",
        speaker: "book",
        turnId: null,
        recordedAt: new Date().toISOString(),
        ...provenance
      }
    }),
    buildLexicalNode
  });

  window.addEventListener("knowcraft:assistant-corrected-message", async event => {
    const detail = event.detail || {};
    try {
      const analysis = await analyze(detail.text, {
        corrections: detail.corrections,
        turnId: detail.requestId == null ? null : String(detail.requestId),
        receivedAt: detail.receivedAt || null
      });
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-semantic-analysis", {
        detail: {
          requestId: detail.requestId ?? null,
          receivedAt: detail.receivedAt ?? null,
          semanticCoreTimingsMs: analysis.stageTimingsMs,
          compoundPart: Boolean(detail.compoundPart),
          corrections: Array.isArray(detail.corrections) ? detail.corrections : [],
          analysis
        }
      }));
    } catch (error) {
      console.error("[Knowcraft semantic core] Analysis failed:", error);
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-semantic-analysis-error", {
        detail: {
          requestId: detail.requestId ?? null,
          message: String(error?.message || error)
        }
      }));
    }
  });
})();
