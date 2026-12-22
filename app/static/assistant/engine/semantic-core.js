// Sentence parsing is a required stage of the corrected-text semantic pipeline.
// Coverage gaps remain explicit; they must not bypass the parser or become guessed meaning.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VERSION = 44;

  const semanticLexicalConstruction = root.SemanticLexicalConstruction?.create({
    russianGrammar: root.russianGrammar,
    gfRglAdapter: root.gfRglAdapter,
    morphologyEngine: root.morphologyEngine
  });
  if (!semanticLexicalConstruction) throw new Error("Semantic lexical construction module is unavailable.");
  const { buildLexicalNode, buildImperativeObjectUtterance } = semanticLexicalConstruction;

  const semanticIntentResolver = root.SemanticIntentResolver?.create({
    morphologyEngine: root.morphologyEngine,
    fetcher: (...args) => fetch(...args),
    reportWarning: (...args) => console.warn(...args)
  });
  if (!semanticIntentResolver) throw new Error("Semantic intent resolver module is unavailable.");
  const {
    loadGameConcepts, resolveArgumentConstraint, detectAgentDirective,
    detectStandaloneStopDirective, detectStandaloneGameDirective, buildIntentContract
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
      adapterVersion: root.gfRglAdapter.version,
      coverageLoaded: Boolean(root.gfRglCoverage)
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
    detectAgentDirective,
    buildIntentContract
  });
  if (!semanticDiscourseAnalysis) throw new Error("Semantic discourse analysis module is unavailable.");

  const semanticParseResolution = root.SemanticParseResolution?.create({
    morphologyEngine: root.morphologyEngine
  });
  if (!semanticParseResolution) throw new Error("Semantic parse resolution module is unavailable.");
  const {
    normalizeCoreRoleAssignment, coreRoleSignature, resolveContextualParseAlternatives
  } = semanticParseResolution;
  const semanticSyntaxIntegration = root.SemanticSyntaxIntegration?.create({
    morphologyEngine: root.morphologyEngine,
    resolveContextualParseAlternatives,
    normalizeCoreRoleAssignment
  });
  if (!semanticSyntaxIntegration) throw new Error("Semantic syntax integration module is unavailable.");

  async function analyze(correctedText, options = {}) {
    const text = String(correctedText ?? "");
    if (!text.trim()) throw new TypeError("SemanticCore requires corrected text.");

    await root.gfRglAdapterReady;
    if (!root.morphologyEngine || !root.russianGrammar || !root.gfRglAdapter
      || typeof root.syntaxParser?.parse !== "function") {
      throw new Error("SemanticCore requires morphologyEngine, russianGrammar, gfRglAdapter and syntaxParser.");
    }

    await root.morphologyEngine.loadLexicon();
    const lexicalAnalysis = await root.morphologyEngine.analyzeSentence(text, { parse: true });
    const tokens = [];

    for (const token of lexicalAnalysis.tokens) {
      const candidates = [];
      for (const reading of token.readings) {
        const lexical = await root.morphologyEngine.getLexicalEntry(reading.lemma, reading.partOfSpeech);
        const grammarNode = buildLexicalNode(reading, lexical);
        candidates.push({
          lemma: reading.lemma,
          partOfSpeech: reading.partOfSpeech,
          lexicalCategory: lexical?.category || null,
          locationAttachment: lexical?.locationAttachment ? {
            acceptsPrepositions: [...(lexical.locationAttachment.acceptsPrepositions || [])]
          } : null,
          features: { ...reading.features },
          communicative: lexical?.communicative ? { ...lexical.communicative } : null,
          gf: grammarNode
            ? { category: grammarNode.gfCategory, value: grammarNode.value }
            : null,
          gfStatus: grammarNode ? "constructed" : "lexical-only"
        });
      }
      tokens.push({
        index: token.index,
        surface: token.surface,
        normalized: token.normalized,
        span: { start: token.start, end: token.end },
        unknown: token.unknown,
        ambiguous: token.ambiguous,
        candidates
      });
    }

    const semanticSyntax = await semanticSyntaxIntegration.resolve(
      lexicalAnalysis, tokens, text, root.conversationMemory?.getContext?.() || {}
    );
    const {
      parsedSyntax, parses, bestParses, contextualParseResolution, syntaxRoles,
      normalizedSemanticRoles, resolution, semanticAmbiguities, parsedStructure
    } = semanticSyntax;
    const causalClaim = await detectExplicitCausalClaim(tokens, text);
    const discourseAnalysis = await semanticDiscourseAnalysis.analyze({
      tokens, text, bestParses, parsedStructure, causalClaim
    });
    const {
      imperativeSyntax, standaloneSpeechAct, markerAct, discourse, context,
      previousAssistant, latestTurn, pendingPrompt, pendingPromptResponse, topicReturn, intent
    } = discourseAnalysis;
    const dialogueResolution = await semanticDialogueResolution.resolve({
      text, intent, context, pendingPromptResponse, pendingPrompt, tokens, discourse, options
    });
    const {
      contextualIntent, reference, unresolvedReferences, pendingTask, taskResolution
    } = dialogueResolution;
    const semanticMessageBuild = semanticMessageBuilder.build({
      causalClaim, imperativeSyntax, parsedStructure, parsedSyntax, bestParses, syntaxRoles,
      normalizedSemanticRoles, parses, contextualParseResolution, discourse, contextualIntent,
      semanticAmbiguities, unresolvedReferences, reference, context, previousAssistant,
      pendingPrompt, pendingPromptResponse, pendingTask, taskResolution, topicReturn, markerAct,
      standaloneSpeechAct, options, text
    });
    const { relatedTurns, syntaxResult, semanticMessage } = semanticMessageBuild;
    if (pendingPromptResponse) {
      root.conversationMemory?.resolvePendingPrompt?.({
        promptTimestamp: pendingPrompt.turnTimestamp,
        responseTurn: latestTurn?.timestamp,
        relation: discourse.contextRelation
      });
    }

    const result = {
      schema: "knowcraft.semantic-analysis",
      version: VERSION,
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
