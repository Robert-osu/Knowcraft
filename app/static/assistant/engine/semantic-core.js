(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VERSION = 4;

  function buildLexicalNode(reading, lexical) {
    const grammar = root.russianGrammar;
    const adapter = root.gfRglAdapter;
    if (!grammar || !adapter || !lexical) return null;

    switch (reading.partOfSpeech) {
      case "noun": {
        const head = grammar.mkN(reading.lemma, lexical);
        const phrase = head && adapter.construct("UseN", head);
        return phrase?.ok ? { gfCategory: "CN", value: phrase.value } : null;
      }
      case "adjective": {
        const adjective = grammar.mkA(reading.lemma);
        const phrase = adjective && adapter.construct("PositA", adjective);
        return phrase?.ok ? { gfCategory: "AP", value: phrase.value } : null;
      }
      case "verb": {
        const verb = grammar.mkV(reading.lemma, {
          aspect: lexical.aspect || "unknown",
          reflexive: Boolean(lexical.reflexive)
        });
        const phrase = verb && adapter.construct("UseV", verb);
        return phrase?.ok ? { gfCategory: "VP", value: phrase.value } : null;
      }
      case "pronoun": {
        const pronoun = grammar.mkPron(reading.lemma);
        const phrase = pronoun && adapter.construct("UsePron", pronoun);
        return phrase?.ok ? { gfCategory: "NP", value: phrase.value } : null;
      }
      case "interjection": {
        const interjection = grammar.mkInterj(reading.lemma);
        const utterance = interjection && adapter.construct("UttInterj", interjection);
        return utterance?.ok ? { gfCategory: "Utt", value: utterance.value } : null;
      }
      case "adverb": {
        const adverb = grammar.mkAdv(reading.lemma);
        return adverb ? { gfCategory: "Adv", value: adverb } : null;
      }
      default:
        return null;
    }
  }

  async function buildImperativeObjectUtterance(tokens) {
    if (tokens.length !== 2) return null;
    const verbToken = tokens[0], objectToken = tokens[1];
    const verbReading = verbToken.candidates.find(candidate =>
      candidate.partOfSpeech === "verb" && candidate.features?.form === "imperative");
    if (!verbReading) return null;
    const lexicalVerb = await root.morphologyEngine.getLexicalEntry(verbReading.lemma, "verb");
    const valency = lexicalVerb?.valency;
    if (valency?.category !== "V2" || !Array.isArray(valency.complements)
      || valency.complements.length !== 1) return null;
    const objectReading = objectToken.candidates.find(candidate =>
      candidate.partOfSpeech === "noun"
      && candidate.gf?.category === "CN"
      && (candidate.features?.cases || []).includes(valency.complements[0].case));
    if (!objectReading) return null;

    const grammar = root.russianGrammar, adapter = root.gfRglAdapter;
    const verb = grammar.mkV(verbReading.lemma, {
      aspect: lexicalVerb.aspect || lexicalVerb.paradigm?.verb?.aspect || "unknown",
      reflexive: Boolean(lexicalVerb.reflexive)
    });
    const transitiveVerb = verb && grammar.mkV2(verb, valency.complements[0]);
    const object = grammar.mkNP(objectReading.gf.value, {
      grammaticalCase: valency.complements[0].case
    });
    const phrase = transitiveVerb && object
      ? grammar.mkVP(transitiveVerb, [object], { features: { mood: "imperative" } })
      : null;
    const imperative = phrase && grammar.mkImpVP(phrase, { number: "singular" });
    const utterance = imperative
      ? adapter.construct("UttImpSg", "positive", imperative)
      : null;
    if (!utterance?.ok) return null;
    return {
      status: "built",
      scope: "transitive-imperative-with-direct-object",
      construction: "imperative.transitive.direct-object",
      category: "Utt",
      value: utterance.value,
      predicate: { lemma: verbReading.lemma, partOfSpeech: "verb", mood: "imperative" },
      object: {
        lemma: objectReading.lemma,
        surface: objectToken.surface,
        partOfSpeech: objectReading.partOfSpeech,
        grammaticalCase: valency.complements[0].case,
        span: { ...objectToken.span }
      },
      arguments: [{
        role: valency.complements[0].role || "object",
        value: {
          lemma: objectReading.lemma,
          surface: objectToken.surface,
          partOfSpeech: objectReading.partOfSpeech
        },
        grammaticalCase: valency.complements[0].case,
        sourceSpan: { ...objectToken.span }
      }],
      requiredArguments: [{
        role: valency.complements[0].role || "object",
        grammaticalCase: valency.complements[0].case,
        required: true
      }]
    };
  }

  let gameConceptsPromise = null;

  async function loadGameConcepts() {
    if (!gameConceptsPromise) {
      gameConceptsPromise = fetch("/static/assistant/knowledge/game-concepts.json?v=semantic-frames-1", {
        credentials: "same-origin",
        cache: "force-cache"
      }).then(async response => {
        if (!response.ok) throw new Error("Не удалось загрузить семантические концепции игрового мира.");
        const data = await response.json();
        return Array.isArray(data.concepts) ? data.concepts : [];
      }).catch(error => {
        gameConceptsPromise = null;
        throw error;
      });
    }
    return gameConceptsPromise;
  }

  function semanticFrameMatches(lexicalFrames, conceptFrame) {
    if (!Array.isArray(lexicalFrames) || !conceptFrame) return false;
    return lexicalFrames.some(frame => {
      const eventMatch = (conceptFrame.eventTypes || []).includes(frame.eventType);
      const patientMatch = (conceptFrame.patientTypes || []).includes(frame.patientType);
      return eventMatch && patientMatch;
    });
  }

  async function resolveGameAction(candidate, token, concepts) {
    const lexical = await root.morphologyEngine.getLexicalEntry(candidate.lemma, "verb");
    const semanticMatches = concepts.filter(concept =>
      concept.type === "action"
      && typeof concept.command_action === "string"
      && semanticFrameMatches(lexical?.semanticFrames, concept.semanticFrame));
    const distinctActions = [...new Set(semanticMatches.map(concept => concept.command_action))];

    if (distinctActions.length > 1) {
      return { ambiguous: true, lemma: candidate.lemma, actions: distinctActions };
    }
    if (distinctActions.length === 1) {
      const concept = semanticMatches.find(item => item.command_action === distinctActions[0]);
      const resourceTypes = (concept.resource_types || []).filter(type => type === "crystal" || type === "rock");
      if (!resourceTypes.length || resourceTypes.length !== (concept.resource_types || []).length) return null;
      return {
        lemma: candidate.lemma,
        surface: token.surface,
        sourceSpan: { ...token.span },
        action: concept.command_action,
        target: "nearest",
        resourceTypes,
        resolution: {
          method: "semantic-frame",
          conceptId: concept.id,
          lexicalFrames: lexical.semanticFrames,
          conceptFrame: concept.semanticFrame
        }
      };
    }

    // Do not bypass a defined semantic frame when it failed to resolve or conflicted.
    if (Array.isArray(lexical?.semanticFrames) && lexical.semanticFrames.length) return null;

    // Legacy lexical bindings remain a compatibility path during migration.
    const gameAction = lexical?.gameAction;
    if (!gameAction || typeof gameAction.action !== "string"
      || !Array.isArray(gameAction.resourceTypes) || !gameAction.resourceTypes.length) return null;
    const resourceTypes = gameAction.resourceTypes.filter(type => type === "crystal" || type === "rock");
    if (resourceTypes.length !== gameAction.resourceTypes.length) return null;
    return {
      lemma: candidate.lemma,
      surface: token.surface,
      sourceSpan: { ...token.span },
      action: gameAction.action,
      target: gameAction.target || "nearest",
      resourceTypes,
      resolution: { method: "explicit-lexical-binding", lemma: candidate.lemma }
    };
  }

  function detectStandaloneStopDirective(tokens) {
    if (tokens.length !== 1 || tokens[0].unknown || tokens[0].ambiguous) return null;
    const token = tokens[0];
    const matches = token.candidates.filter(candidate =>
      candidate.communicative?.responseActs?.includes("stop-current-action"));
    if (matches.length !== 1) return null;
    const candidate = matches[0];
    return {
      lemma: candidate.lemma,
      surface: token.surface,
      sourceSpan: { ...token.span },
      action: "stop_current_action",
      resolution: {
        method: "explicit-lexical-communicative-act",
        responseAct: "stop-current-action",
        lemma: candidate.lemma
      }
    };
  }

  async function detectStandaloneGameDirective(tokens) {
    if (tokens.length !== 1 || tokens[0].unknown) return null;
    const token = tokens[0];
    const candidates = token.candidates.filter(candidate =>
      candidate.partOfSpeech === "verb" && candidate.features?.form === "imperative");
    if (!candidates.length) return null;
    let concepts = [];
    try {
      concepts = await loadGameConcepts();
    } catch (error) {
      console.warn("[Knowcraft semantic core] Game concepts unavailable; using only explicit lexical bindings:", error);
    }
    const resolved = [];
    for (const candidate of candidates) {
      const match = await resolveGameAction(candidate, token, concepts);
      if (match?.ambiguous) return null;
      if (match) resolved.push(match);
    }
    const actions = [...new Set(resolved.map(item => item.action))];
    if (actions.length !== 1) return null;
    const matches = resolved.filter(item => item.action === actions[0]);
    if (matches.length !== 1) return null;
    return matches[0];
  }

  async function buildIntentContract(tokens, syntax, discourse, gameDirective, stopDirective) {
    const unknownTokens = tokens.filter(token => token.unknown);
    const ambiguousTokens = tokens.filter(token => token.ambiguous);
    const reasons = [];
    if (unknownTokens.length) reasons.push("unknown-lexical-items");
    if (ambiguousTokens.length) reasons.push("ambiguous-lexical-items");

    if (discourse?.speechAct === "Greeting" && discourse.status === "resolved") {
      return {
        schema: "knowcraft.intent",
        version: 1,
        id: "discourse-response:greeting",
        status: "resolved",
        action: "generate_communicative_response",
        predicate: { lemma: "greeting", partOfSpeech: "discourse-act" },
        arguments: [],
        requiredArguments: [],
        missingArguments: [],
        grammar: {
          status: "partial",
          category: "Utt",
          construction: "standalone.interjection"
        },
        certainty: {
          level: ambiguousTokens.length || unknownTokens.length ? "medium" : "high",
          reasons
        }
      };
    }

    if (discourse?.speechAct === "Question" && discourse.status === "resolved") {
      const questionWord = discourse.questionWord || null;
      return {
        schema: "knowcraft.intent",
        version: 1,
        id: "knowledge-query",
        status: "resolved",
        action: "retrieve_knowledge",
        predicate: {
          lemma: questionWord,
          partOfSpeech: "interrogative"
        },
        arguments: [],
        requiredArguments: [],
        missingArguments: [],
        grammar: {
          status: "partial",
          category: "Question",
          construction: discourse.source || "interrogative-message"
        },
        certainty: {
          level: unknownTokens.length ? "low" : ambiguousTokens.length ? "medium" : "high",
          reasons
        }
      };
    }

    if (stopDirective) {
      return {
        schema: "knowcraft.intent",
        version: 1,
        id: "directive:stop-current-action",
        status: "resolved",
        action: "stop_current_action",
        predicate: {
          lemma: stopDirective.lemma,
          partOfSpeech: "interjection",
          mood: "directive",
          surface: stopDirective.surface,
          sourceSpan: { ...stopDirective.sourceSpan }
        },
        arguments: [],
        requiredArguments: [],
        missingArguments: [],
        execution: { action: "stop_current_action", args: {} },
        grammar: {
          status: "partial",
          category: "Utt",
          construction: "lexically-licensed-standalone-control-directive"
        },
        semanticResolution: stopDirective.resolution,
        certainty: { level: "high", reasons: ["explicit-lexical-stop-act"] }
      };
    }

    if (gameDirective) {
      return {
        schema: "knowcraft.intent",
        version: 1,
        id: "directive:" + gameDirective.lemma,
        status: "resolved",
        action: gameDirective.action,
        predicate: {
          lemma: gameDirective.lemma,
          partOfSpeech: "verb",
          mood: "imperative",
          surface: gameDirective.surface,
          sourceSpan: { ...gameDirective.sourceSpan }
        },
        arguments: [{ role: "target", value: gameDirective.target }],
        requiredArguments: [],
        missingArguments: [],
        execution: {
          action: gameDirective.action,
          args: { types: [...gameDirective.resourceTypes] }
        },
        grammar: {
          status: "partial",
          category: null,
          construction: gameDirective.resolution?.method === "semantic-frame" ? "semantic-frame-licensed-game-imperative" : "licensed-standalone-game-imperative"
        },
        semanticResolution: gameDirective.resolution || null,
        certainty: {
          level: "high",
          reasons: [gameDirective.resolution?.method === "semantic-frame" ? "semantic-frame-match" : "explicit-lexical-game-action"]
        }
      };
    }

    if (!syntax) {
      const imperativeCandidates = tokens.flatMap(token => token.candidates
        .filter(candidate => candidate.partOfSpeech === "verb" && candidate.features?.form === "imperative")
        .map(candidate => ({ token, candidate })));
      if (imperativeCandidates.length === 1) {
        const { token, candidate } = imperativeCandidates[0];
        const lexicalVerb = await root.morphologyEngine.getLexicalEntry(candidate.lemma, "verb");
        const complements = Array.isArray(lexicalVerb?.valency?.complements)
          ? lexicalVerb.valency.complements
          : [];
        if (lexicalVerb?.valency?.category && complements.length) {
          const requiredArguments = complements.map((item, index) => ({
            role: item.role || (index === 0 ? "object" : "argument-" + (index + 1)),
            grammaticalCase: item.case || null,
            required: true
          }));
          return {
            schema: "knowcraft.intent",
            version: 1,
            id: "directive:" + candidate.lemma,
            status: "incomplete",
            action: candidate.lemma,
            predicate: {
              lemma: candidate.lemma,
              partOfSpeech: "verb",
              mood: "imperative",
              surface: token.surface,
              sourceSpan: { ...token.span }
            },
            arguments: [],
            requiredArguments,
            missingArguments: requiredArguments.map(item => ({ ...item })),
            grammar: {
              status: "partial",
              category: null,
              construction: "imperative.awaiting-complements"
            },
            certainty: {
              level: unknownTokens.length ? "low" : ambiguousTokens.length ? "medium" : "high",
              reasons: [...reasons, "required-arguments-missing"]
            }
          };
        }
      }
    }

    if (syntax?.status === "built" && syntax.predicate?.lemma) {
      const requiredArguments = Array.isArray(syntax.requiredArguments)
        ? syntax.requiredArguments.map(item => ({ ...item }))
        : [];
      const argumentsList = Array.isArray(syntax.arguments)
        ? syntax.arguments.map(item => ({ ...item }))
        : [];
      const suppliedRoles = new Set(argumentsList.map(item => item.role));
      const missingArguments = requiredArguments.filter(item => item.required !== false
        && !suppliedRoles.has(item.role));
      return {
        schema: "knowcraft.intent",
        version: 1,
        id: "directive:" + syntax.predicate.lemma,
        status: missingArguments.length ? "incomplete" : "resolved",
        action: syntax.predicate.lemma,
        predicate: { ...syntax.predicate },
        arguments: argumentsList,
        requiredArguments,
        missingArguments,
        grammar: {
          status: "built",
          category: syntax.category || null,
          construction: syntax.construction || syntax.scope || null
        },
        certainty: {
          level: unknownTokens.length ? "low" : ambiguousTokens.length ? "medium" : "high",
          reasons
        }
      };
    }

    if (!reasons.length) reasons.push("no-supported-intent-construction");
    return {
      schema: "knowcraft.intent",
      version: 1,
      id: "knowledge-query",
      status: "resolved",
      action: "retrieve_knowledge",
      predicate: { lemma: null, partOfSpeech: "discourse" },
      arguments: [],
      requiredArguments: [],
      missingArguments: [],
      grammar: { status: "not-built", category: null, construction: "ordinary-utterance" },
      certainty: { level: unknownTokens.length ? "low" : ambiguousTokens.length ? "medium" : "high", reasons }
    };
  }

  function detectExplicitCausalClaim(tokens, text) {
    const source = String(text || "");
    const normalized = source.toLocaleLowerCase("ru").replace(/ё/g, "е");
    if (!source.trim() || /[?？]/u.test(source) || /(?:^|\s)(?:не|ни)(?:\s|$)/u.test(normalized)
      || /[,;:]/u.test(source)) return null;

    const eventMarkers = tokens.filter(token => token.candidates.some(candidate =>
      candidate.partOfSpeech === "noun" && candidate.lemma === "событие"
    ));
    if (eventMarkers.length !== 2 || eventMarkers[0].index !== 0) return null;

    const hasCase = (token, grammaticalCase) => token.candidates.some(candidate =>
      candidate.partOfSpeech === "noun"
      && candidate.lemma === "событие"
      && ((candidate.features?.cases || []).includes(grammaticalCase)
        || candidate.features?.case === grammaticalCase)
    );
    const finiteVerbCandidates = tokens.flatMap(token => token.candidates
      .filter(candidate => candidate.partOfSpeech === "verb"
        && ["present", "past", "future"].includes(candidate.features?.tense)
        && candidate.features?.form !== "imperative")
      .map(candidate => ({ token, candidate })));
    if (finiteVerbCandidates.length !== 1) return null;

    const { token: predicateToken, candidate: predicate } = finiteVerbCandidates[0];
    const eventMarker = eventMarkers[0], secondEventMarker = eventMarkers[1];
    const normalizedSurface = token => String(token.normalized || token.surface || "")
      .toLocaleLowerCase("ru").replace(/ё/g, "е");
    const phraseHasUnsupportedSyntax = items => items.some(item =>
      item.candidates.some(candidate =>
        candidate.partOfSpeech === "verb"
          || candidate.partOfSpeech === "conjunction"
          || candidate.partOfSpeech === "pronoun"
            && ["я", "ты", "он", "она", "оно", "мы", "вы", "они"].includes(candidate.lemma)
      ) || /^[,;:!?？]$/u.test(item.surface)
    );
    const cleanPhrase = (startToken, endToken) => {
      const items = tokens.filter(item => item.index > startToken.index
        && (endToken ? item.index < endToken.index : true));
      return items.length && !phraseHasUnsupportedSyntax(items) ? items : null;
    };
    const buildClaim = ({ construction, causeStart, causeEnd, effectStart, effectEnd }) => {
      const canonicalizeEventLabel = value => value
        .replace(/^[сС]обыти(?:е|я|ю)(?=\s|$)/u, "Событие");
      const causeEvent = canonicalizeEventLabel(source.slice(causeStart.span.start, causeEnd.span.start).trim()
        .replace(/[.!…]+\s*$/u, ""));
      const effectEvent = canonicalizeEventLabel(source.slice(effectStart.span.start, effectEnd).trim()
        .replace(/[.!…]+\s*$/u, ""));
      if (causeEvent.length < 4 || effectEvent.length < 4
        || causeEvent.length > 300 || effectEvent.length > 300) return null;
      return {
        predicate: "causes",
        construction,
        causeEvent,
        effectEvent,
        sourceText: source,
        verification: "unverified",
        predicateLemma: predicate.lemma,
        sourceSpans: {
          cause: { start: causeStart.span.start, end: causeEnd.span.start },
          predicate: { ...predicateToken.span },
          effect: { start: effectStart.span.start, end: effectEnd }
        }
      };
    };

    // "Событие X привело к событию Y": nominative cause + dative effect.
    if (predicate.lemma === "привести"
      && predicate.features?.tense === "past"
      && eventMarker.index < predicateToken.index
      && predicateToken.index < secondEventMarker.index
      && hasCase(eventMarker, "nominative")
      && hasCase(secondEventMarker, "dative")) {
      const prep = tokens.find(token => token.index === secondEventMarker.index - 1);
      const causePhrase = cleanPhrase(eventMarker, predicateToken);
      const effectPhrase = cleanPhrase(secondEventMarker, null);
      if (normalizedSurface(prep || {}) === "к" && causePhrase && effectPhrase) {
        return buildClaim({
          construction: "explicit-event-event-resultative-k-dative",
          causeStart: eventMarker,
          causeEnd: predicateToken,
          effectStart: secondEventMarker,
          effectEnd: source.length
        });
      }
    }

    // "Событие Y произошло из-за события X": nominative effect + genitive cause.
    if (predicate.lemma === "произойти"
      && predicate.features?.tense === "past"
      && eventMarker.index < predicateToken.index
      && predicateToken.index < secondEventMarker.index
      && hasCase(eventMarker, "nominative")
      && hasCase(secondEventMarker, "genitive")) {
      const causalPreposition = tokens.find(token => token.index === secondEventMarker.index - 1);
      const causePhrase = cleanPhrase(causalPreposition || secondEventMarker, null);
      const effectPhrase = cleanPhrase(eventMarker, predicateToken);
      if (normalizedSurface(causalPreposition || {}) === "из-за"
        && causePhrase && effectPhrase) {
        return buildClaim({
          construction: "explicit-event-event-cause-preposition-genitive",
          causeStart: secondEventMarker,
          causeEnd: { span: { start: source.length, end: source.length } },
          effectStart: eventMarker,
          effectEnd: predicateToken.span.start
        });
      }
    }

    // The original active causative pattern remains supported.
    const activeCausative = ["вызывать", "вызвать"].includes(predicate.lemma)
      && ["present", "past", "future"].includes(predicate.features?.tense)
      && eventMarker.index < predicateToken.index
      && predicateToken.index < secondEventMarker.index
      && hasCase(eventMarker, "nominative")
      && hasCase(secondEventMarker, "accusative");
    if (!activeCausative) return null;
    const causePhrase = cleanPhrase(eventMarker, predicateToken);
    const effectPhrase = cleanPhrase(secondEventMarker, null);
    if (!causePhrase || !effectPhrase) return null;
    return buildClaim({
      construction: "explicit-event-event-active-causative",
      causeStart: eventMarker,
      causeEnd: predicateToken,
      effectStart: secondEventMarker,
      effectEnd: source.length
    });
  }

  async function analyze(correctedText, options = {}) {
    const text = String(correctedText ?? "");
    if (!text.trim()) throw new TypeError("SemanticCore requires corrected text.");

    await root.gfRglAdapterReady;
    if (!root.morphologyEngine || !root.russianGrammar || !root.gfRglAdapter) {
      throw new Error("SemanticCore grammar dependencies are unavailable.");
    }

    await root.morphologyEngine.loadLexicon();
    const lexicalAnalysis = await root.morphologyEngine.analyzeSentence(text, { parse: false });
    const tokens = [];

    for (const token of lexicalAnalysis.tokens) {
      const candidates = [];
      for (const reading of token.readings) {
        const lexical = await root.morphologyEngine.getLexicalEntry(reading.lemma, reading.partOfSpeech);
        const grammarNode = buildLexicalNode(reading, lexical);
        candidates.push({
          lemma: reading.lemma,
          partOfSpeech: reading.partOfSpeech,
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

    const causalClaim = detectExplicitCausalClaim(tokens, text);
    const stopDirective = detectStandaloneStopDirective(tokens);
    const isStandaloneGreeting = !stopDirective && tokens.length === 1
      && tokens[0].candidates.some(candidate => candidate.partOfSpeech === "interjection");
    const imperativeSyntax = await buildImperativeObjectUtterance(tokens);
    const gameDirective = stopDirective ? null : await detectStandaloneGameDirective(tokens);

    const interrogativeWords = new Set([
      "кто", "что", "где", "куда", "откуда", "когда", "почему", "зачем",
      "как", "сколько", "какой", "какая", "какое", "какие", "чей", "чья", "чье", "чьи"
    ]);
    const interrogativeToken = tokens.find(token => {
      const surface = String(token.surface || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
      return interrogativeWords.has(surface)
        || token.candidates.some(candidate => interrogativeWords.has(
          String(candidate.lemma || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
        ));
    });
    const questionMarked = /[?？]\s*$/.test(text);
    const isQuestion = Boolean(interrogativeToken || questionMarked);
    const questionWord = interrogativeToken
      ? String(interrogativeToken.surface || interrogativeToken.candidates[0]?.lemma || "")
          .toLocaleLowerCase("ru").replace(/ё/g, "е")
      : null;

    const discourse = causalClaim
      ? { speechAct: "Statement", status: "resolved", source: "explicit-event-event-causative-construction" }
      : stopDirective || imperativeSyntax || gameDirective
      ? {
          speechAct: "Directive",
          status: "resolved",
          source: stopDirective ? "licensed-standalone-stop-directive" : gameDirective ? "licensed-standalone-game-imperative" : "imperative-transitive-construction"
        }
      : isStandaloneGreeting
        ? { speechAct: "Greeting", status: "resolved", source: "single-token-interjection", responseAct: "reciprocal-greeting" }
        : isQuestion
          ? {
              speechAct: "Question",
              status: "resolved",
              source: questionWord ? "interrogative-lexeme" : "question-punctuation",
              questionWord
            }
          : { speechAct: null, status: "not-resolved", reason: "Sentence-level context is required." };
    const baseIntent = await buildIntentContract(tokens, imperativeSyntax, discourse, gameDirective, stopDirective);
    const intent = causalClaim ? {
      ...baseIntent,
      id: "knowledge-claim:causal",
      status: "resolved",
      action: "record_knowledge_claim",
      predicate: { lemma: "causes", partOfSpeech: "semantic-relation" },
      arguments: [
        { role: "cause_event", value: causalClaim.causeEvent, sourceSpan: causalClaim.sourceSpans.cause },
        { role: "effect_event", value: causalClaim.effectEvent, sourceSpan: causalClaim.sourceSpans.effect }
      ],
      requiredArguments: [
        { role: "cause_event", required: true },
        { role: "effect_event", required: true }
      ],
      missingArguments: [],
      grammar: {
        status: "built",
        category: "S",
        construction: causalClaim.construction
      }
    } : baseIntent;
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
      interpretation: {
        intent: causalClaim ? "record_knowledge_claim" : intent.action || null,
        speechAct: discourse.speechAct || null,
        mode: intent.execution ? "action" : discourse.speechAct ? "conversation" : "unknown",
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
      } : {},
      outcomes: {
        actions: intent.execution ? [{
          id: intent.id,
          intent,
          execution: intent.execution,
          status: "planned"
        }] : [],
        communication: discourse.speechAct === "Directive"
          ? { act: "acknowledge-command", status: "planned" }
          : { act: null, status: "none" }
      }
    }) : null;

    const result = {
      schema: "knowcraft.semantic-analysis",
      version: VERSION,
      source: { text, origin: "corrected-message" },
      message: semanticMessage,
      grammar: {
        source: root.gfRglAdapter.source,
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
      syntax: causalClaim ? {
        status: "built",
        scope: "explicit-causal-assertion",
        construction: causalClaim.construction,
        category: "S",
        predicate: {
          lemma: causalClaim.predicateLemma,
          partOfSpeech: "verb",
          relation: "causes",
          mood: "indicative"
        },
        arguments: [
          { role: "cause_event", value: causalClaim.causeEvent, sourceSpan: causalClaim.sourceSpans.cause },
          { role: "effect_event", value: causalClaim.effectEvent, sourceSpan: causalClaim.sourceSpans.effect }
        ],
        requiredArguments: [
          { role: "cause_event", required: true },
          { role: "effect_event", required: true }
        ]
      } : imperativeSyntax || {
        status: "not-built",
        reason: "No compatible sentence-level construction was found in the current grammar coverage."
      },
      discourse,
      intent,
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
