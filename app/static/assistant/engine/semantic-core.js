// Sentence parsing is a required stage of the corrected-text semantic pipeline.
// Coverage gaps remain explicit; they must not bypass the parser or become guessed meaning.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VERSION = 41;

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


  const semanticDiscourseAnalysis = root.SemanticDiscourseAnalysis?.create({
    conversationMemory: root.conversationMemory,
    detectStandaloneStopDirective,
    buildImperativeObjectUtterance,
    detectStandaloneGameDirective,
    detectAgentDirective,
    buildIntentContract
  });
  if (!semanticDiscourseAnalysis) throw new Error("Semantic discourse analysis module is unavailable.");

  const semanticSyntaxIntegration = root.SemanticSyntaxIntegration?.create({
    morphologyEngine: root.morphologyEngine,
    resolveContextualParseAlternatives,
    normalizeCoreRoleAssignment
  });
  if (!semanticSyntaxIntegration) throw new Error("Semantic syntax integration module is unavailable.");

  const semanticParseResolution = root.SemanticParseResolution?.create({
    morphologyEngine: root.morphologyEngine
  });
  if (!semanticParseResolution) throw new Error("Semantic parse resolution module is unavailable.");
  const {
    normalizeCoreRoleAssignment, coreRoleSignature, resolveContextualParseAlternatives
  } = semanticParseResolution;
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
      previousAssistant, pendingPrompt, pendingPromptResponse, topicReturn, intent
    } = discourseAnalysis;
    // Resolve only references supported by recorded dialogue; never turn a
    // contextual guess into a game command or a verified fact.
    const followUp = root.conversationMemory?.resolveFollowUp?.(text) || null;
    const reference = followUp?.resolvedReference || null;
    const unresolvedReferences = followUp?.unresolvedReferences || [];
    // A contextual ellipsis becomes an explicit semantic argument only when
    // dialogue memory returned one traceable referent. Ambiguous references
    // remain unresolved and are never silently selected.
    let contextualIntent = reference && intent.action === "retrieve_knowledge"
      ? {
          ...intent,
          id: "knowledge-query:contextual",
          arguments: [
            ...(Array.isArray(intent.arguments) ? intent.arguments : []),
            {
              role: "about",
              value: reference.entity,
              resolution: {
                method: reference.source || "dialogue-memory",
                sourceTurn: reference.sourceTurn || null
              }
            }
          ],
          context: {
            ...(intent.context || {}),
            referenceResolved: true,
            topic: followUp?.topic || context.topic || null
          }
        }
      : unresolvedReferences.length && intent.action === "retrieve_knowledge"
        ? {
            ...intent,
            context: {
              ...(intent.context || {}),
              referenceResolved: false,
              unresolvedReferences
            }
          }
        : intent;

    // Resolve one prompted slot against the original task, including action selectional constraints.
    const pendingTask = context.pendingTask || null;
    let taskResolution = null;
    const taskPromptMatches = Boolean(pendingPromptResponse && pendingTask
      && pendingTask.status === "awaiting-argument"
      && pendingTask.promptTurn === pendingPrompt?.turnTimestamp
      && pendingPrompt?.taskId === pendingTask.id
      && pendingTask.promptArgumentRole === pendingPrompt.expectedArgumentRole);
    if (taskPromptMatches) {
      const expected = (pendingTask.missingArguments || []).find(item =>
        item.role === pendingTask.promptArgumentRole) || null;
      const nounCandidates = expected && tokens.length === 1 ? tokens.flatMap(token =>
        (token.candidates || [])
          .filter(candidate => candidate.partOfSpeech === "noun"
            && (!expected.grammaticalCase || (candidate.features?.cases || []).includes(expected.grammaticalCase)))
          .map(candidate => ({ token, candidate }))) : [];
      const checkedCandidates = expected
        ? await resolveArgumentConstraint(pendingTask, expected, nounCandidates) : [];
      const compatibleCandidates = checkedCandidates.filter(item =>
        ["compatible", "not-constrained"].includes(item.compatibility.status));
      const hasConstraint = checkedCandidates.some(item => item.compatibility.status !== "not-constrained");
      const selected = compatibleCandidates.length === 1
        && (hasConstraint || nounCandidates.length === 1) ? compatibleCandidates[0] : null;

      if (selected) {
        const { token, candidate, compatibility } = selected;
        const suppliedArgument = {
          role: expected.role,
          value: { lemma: candidate.lemma, surface: token.surface, partOfSpeech: "noun" },
          grammaticalCase: expected.grammaticalCase || null,
          sourceSpan: { ...token.span },
          semanticCompatibility: compatibility,
          provenance: { origin: "conversation", speaker: "user", turnId: options.turnId || null, status: "user-provided" }
        };
        const taskArguments = [...(pendingTask.arguments || []).filter(item => item.role !== expected.role), suppliedArgument];
        const requiredArguments = (pendingTask.requiredArguments || []).map(item => ({ ...item }));
        const suppliedRoles = new Set(taskArguments.map(item => item.role));
        const missingArguments = requiredArguments.filter(item => item.required !== false && !suppliedRoles.has(item.role));
        const updatedIntent = {
          ...pendingTask.intent, arguments: taskArguments, requiredArguments,
          missingArguments, status: missingArguments.length ? "incomplete" : "resolved"
        };
        contextualIntent = updatedIntent;
        discourse.speechAct = "Directive";
        discourse.function = "command";
        discourse.target = "assistant";
        discourse.requiresResponse = true;
        discourse.contextRelation = "answer-to-pending-question";
        discourse.linkedTurn = pendingPrompt.turnTimestamp;
        taskResolution = {
          id: pendingTask.id, status: missingArguments.length ? "incomplete" : "ready",
          filledArgument: suppliedArgument, arguments: taskArguments, requiredArguments,
          missingArguments, sourceTurn: pendingTask.sourceTurn || null, compatibility
        };
        root.conversationMemory?.setPendingTask?.({
          ...pendingTask, intent: updatedIntent, arguments: taskArguments, requiredArguments, missingArguments,
          status: missingArguments.length ? "awaiting-argument" : "ready",
          promptTurn: null, promptArgumentRole: missingArguments[0]?.role || null
        });
      } else {
        const statuses = checkedCandidates.map(item => item.compatibility);
        const priority = ["ambiguous", "incompatible", "unresolved"];
        const compatibilityStatus = priority.find(status => statuses.some(item => item.status === status)) || "unresolved";
        const compatibility = {
          status: compatibilityStatus, candidates: statuses,
          expectedRole: expected?.role || null, action: pendingTask.action || pendingTask.intent?.action || null
        };
        const retainedIntent = {
          ...pendingTask.intent,
          arguments: Array.isArray(pendingTask.arguments) ? pendingTask.arguments : [],
          requiredArguments: Array.isArray(pendingTask.requiredArguments) ? pendingTask.requiredArguments : [],
          missingArguments: Array.isArray(pendingTask.missingArguments) ? pendingTask.missingArguments : [],
          status: "incomplete"
        };
        contextualIntent = retainedIntent;
        discourse.speechAct = "Directive";
        discourse.function = "command";
        discourse.target = "assistant";
        discourse.requiresResponse = true;
        discourse.contextRelation = "answer-to-pending-question";
        discourse.linkedTurn = pendingPrompt.turnTimestamp;
        taskResolution = {
          id: pendingTask.id, status: compatibilityStatus,
          arguments: retainedIntent.arguments, requiredArguments: retainedIntent.requiredArguments,
          missingArguments: retainedIntent.missingArguments, sourceTurn: pendingTask.sourceTurn || null,
          compatibility
        };
      }
    }

    const relatedTurns = previousAssistant ? [{
      role: "assistant", timestamp: previousAssistant.timestamp || null,
      topic: previousAssistant.topic || context.topic || null
    }] : [];
    const syntaxResult = causalClaim ? {
      status: "built",
      scope: "explicit-causal-assertion",
      construction: causalClaim.construction,
      category: "S",
      predicate: { lemma: causalClaim.predicateLemma, partOfSpeech: "verb", relation: "causes", mood: "indicative" },
      arguments: [
        { role: "cause_event", value: causalClaim.causeEvent, sourceSpan: causalClaim.sourceSpans.cause },
        { role: "effect_event", value: causalClaim.effectEvent, sourceSpan: causalClaim.sourceSpans.effect }
      ],
      requiredArguments: [
        { role: "cause_event", required: true },
        { role: "effect_event", required: true }
      ]
    } : imperativeSyntax || parsedStructure;
    const semanticMessage = root.semanticMessage?.create ? root.semanticMessage.create({
      id: options.turnId || null,
      source: {
        text,
        corrections: Array.isArray(options.corrections) ? options.corrections : [],
        provenance: {
          origin: "conversation",
          speaker: "user",
          turnId: options.turnId || null,
          recordedAt: options.receivedAt || null
        }
      },
      grammar: {
        source: root.gfRglAdapter.source,
        runtime: "native-knowcraft",
        adapterVersion: root.gfRglAdapter.version,
        coverageLoaded: Boolean(root.gfRglCoverage)
      },
      syntax: {
        status: syntaxResult.status === "built" ? "built"
          : ["parsed", "partial", "unparsed"].includes(parsedSyntax?.status) ? parsedSyntax.status : "unsupported",
        parser: { name: "KnowcraftSyntaxParser", version: parsedSyntax?.version ?? root.syntaxParser?.version ?? null,
          source: "corrected-text-lexical-lattice" },
        scope: syntaxResult.scope || "sentence-parser",
        category: syntaxResult.category || null,
        construction: syntaxResult.construction || null,
        tree: syntaxResult.tree || bestParses[0]?.tree || null,
        parses: Array.isArray(syntaxResult.parses) ? syntaxResult.parses : bestParses,
        roles: Array.isArray(syntaxResult.roles) ? syntaxResult.roles : syntaxRoles,
        semanticRoles: Array.isArray(syntaxResult.semanticRoles) ? syntaxResult.semanticRoles : normalizedSemanticRoles,
        unconsumedTokenIndexes: [...new Set(parses.flatMap(parse => parse.unconsumedTokenIndexes || []))],
        diagnostics: Array.isArray(syntaxResult.diagnostics) ? syntaxResult.diagnostics : parsedSyntax?.diagnostics || [],
        resolution: syntaxResult.parseResolution || contextualParseResolution,
        details: {
          reason: syntaxResult.reason || null,
          predicate: syntaxResult.predicate || null,
          arguments: Array.isArray(syntaxResult.arguments) ? syntaxResult.arguments : [],
          requiredArguments: Array.isArray(syntaxResult.requiredArguments) ? syntaxResult.requiredArguments : []
        }
      },
      interpretation: {
        intent: causalClaim ? "record_knowledge_claim" : contextualIntent.action || null,
        speechAct: discourse.speechAct || null,
        function: discourse.function || "undetermined",
        directness: discourse.directness || "unspecified",
        polarity: discourse.polarity || "neutral",
        responseExpected: Boolean(discourse.requiresResponse),
        evidence: discourse.evidence || [],
        mode: contextualIntent.execution ? "action" : discourse.speechAct ? "conversation" : "unknown",
        method: "semantic-core"
      },
      meaning: causalClaim ? {
        entities: [
          { name: causalClaim.causeEvent, type: "event", role: "cause_event", sourceSpan: causalClaim.sourceSpans.cause },
          { name: causalClaim.effectEvent, type: "event", role: "effect_event", sourceSpan: causalClaim.sourceSpans.effect }
        ],
        relations: [{
          predicate: "causes",
          subject: causalClaim.causeEvent,
          object: causalClaim.effectEvent,
          polarity: "positive",
          status: "unverified",
          construction: causalClaim.construction
        }],
        claims: [{
          type: "causal",
          predicate: "causes",
          causeEvent: causalClaim.causeEvent,
          effectEvent: causalClaim.effectEvent,
          status: "unverified",
          provenance: {
            origin: "conversation",
            speaker: "user",
            turnId: options.turnId || null,
            correctedText: text
          }
        }]
      } : {
        entities: normalizedSemanticRoles.filter(role => role.lemma).map(role => ({
          name: role.lemma,
          type: role.role === "predicate" ? "event-predicate" : "entity",
          role: role.role,
          sourceSpan: role.sourceSpan
        })),
        relations: normalizedSemanticRoles.length === 3
          ? [{
              predicate: normalizedSemanticRoles.find(role => role.role === "predicate")?.lemma || null,
              subject: normalizedSemanticRoles.find(role => role.role === "subject")?.lemma || null,
              object: normalizedSemanticRoles.find(role => role.role === "object")?.lemma || null,
              status: "semantic-candidate",
              evidence: "normalized-syntax-roles"
            }]
          : [],
        unresolved: [
          ...semanticAmbiguities,
          ...unresolvedReferences.map(item => ({ type: "dialogue-reference", ...item }))
        ]
      },
      context: {
        topic: context.topic || null,
        relatedTurns,
        discourse: {
          relation: discourse.contextRelation || "none",
          linkedTurn: discourse.linkedTurn || null,
          previousAssistantAct: previousAssistant ? context.lastAssistant?.act || null : null,
          dialogueState: {
            pendingPrompt: pendingPrompt ? {
              id: pendingPrompt.id, type: pendingPrompt.type,
              expectedResponse: pendingPrompt.expectedResponse,
              turnTimestamp: pendingPrompt.turnTimestamp,
              status: pendingPromptResponse ? "answered-by-current-turn" : pendingPrompt.status,
              taskId: pendingPrompt.taskId || null,
              expectedArgumentRole: pendingPrompt.expectedArgumentRole || null
            } : null,
            pendingTask: taskResolution ? {
              id: taskResolution.id, status: taskResolution.status, arguments: taskResolution.arguments,
              requiredArguments: taskResolution.requiredArguments, missingArguments: taskResolution.missingArguments,
              sourceTurn: taskResolution.sourceTurn,
              compatibility: taskResolution.compatibility || null
            } : pendingTask ? {
              id: pendingTask.id, status: pendingTask.status, arguments: pendingTask.arguments || [],
              requiredArguments: pendingTask.requiredArguments || [], missingArguments: pendingTask.missingArguments || [],
              sourceTurn: pendingTask.sourceTurn || null, promptTurn: pendingTask.promptTurn || null
            } : null,
            topicReturn: topicReturn ? { topic: topicReturn.topic, sourceTurn: topicReturn.sourceTurn } : null
          }
        },
        unresolvedReferences,
        resolution: {
          status: unresolvedReferences.length || semanticAmbiguities.length ? "ambiguous"
            : contextualParseResolution.status === "resolved" || reference ? "resolved"
            : markerAct ? "contextual" : "none",
          strategy: semanticAmbiguities.length ? "competing-syntactic-parses"
            : contextualParseResolution.status === "resolved" ? contextualParseResolution.method
            : reference || unresolvedReferences.length ? "dialogue-memory" : markerAct ? "discourse-marker" : null,
          references: reference ? [reference] : [],
          parse: contextualParseResolution,
          unresolved: [...semanticAmbiguities, ...unresolvedReferences]
        }
      },
      references: reference ? [reference] : [],
      outcomes: {
        actions: contextualIntent.execution ? [{
          id: contextualIntent.id,
          intent: contextualIntent,
          execution: contextualIntent.execution,
          status: "planned"
        }] : [],
        communication: {
          act: discourse.speechAct === "Directive" ? "acknowledge-command"
            : standaloneSpeechAct ? discourse.responseAct || "respond-to-" + standaloneSpeechAct.toLowerCase()
            : markerAct ? "respond-to-" + markerAct.toLowerCase()
            : discourse.speechAct === "Statement" ? "acknowledge-statement"
            : discourse.speechAct === "Question" ? "answer-question" : null,
          function: discourse.function || "undetermined",
          target: discourse.target || "dialogue",
          responseExpected: Boolean(discourse.requiresResponse),
          contextRelation: discourse.contextRelation || "none",
          status: discourse.requiresResponse || standaloneSpeechAct || markerAct ? "planned" : "none"
        }
      }
    }) : null;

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
