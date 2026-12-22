// Sentence parsing is a required stage of the corrected-text semantic pipeline.
// Coverage gaps remain explicit; they must not bypass the parser or become guessed meaning.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VERSION = 35;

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
      case "preposition": {
        const grammaticalCase = lexical.paradigm?.preposition?.cases?.[0] || "genitive";
        const preposition = grammar.mkPrep(reading.lemma, grammaticalCase);
        return preposition ? { gfCategory: "Prep", value: preposition } : null;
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
      gameConceptsPromise = fetch("/static/assistant/knowledge/game-concepts.json?v=agent-actions-1", {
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

  function normalizeConceptLabel(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function conceptDescendsFrom(conceptId, ancestorId, byId) {
    let current = byId.get(conceptId) || null;
    const visited = new Set();
    while (current && !visited.has(current.id)) {
      if (current.id === ancestorId) return true;
      visited.add(current.id);
      current = current.parent ? byId.get(current.parent) || null : null;
    }
    return false;
  }

  async function resolveArgumentConstraint(task, expected, candidates) {
    const concepts = await loadGameConcepts();
    const byId = new Map(concepts.map(concept => [concept.id, concept]));
    const predicateLemma = task?.intent?.predicate?.lemma || null;
    const lexical = predicateLemma
      ? await root.morphologyEngine.getLexicalEntry(predicateLemma, "verb") : null;
    const commandAction = lexical?.gameAction?.action
      || task?.intent?.execution?.action || task?.action || null;
    const actionConcept = concepts.find(concept => concept.type === "action"
      && (concept.command_action === commandAction || concept.id === commandAction)) || null;
    const explicit = (actionConcept?.argument_constraints || []).find(item =>
      item.role === expected.role
      || (["object", "target", "patient"].includes(expected.role)
        && ["object", "target", "patient"].includes(item.role)));
    const legacyTargets = ["object", "target", "patient"].includes(expected.role)
      ? actionConcept?.target_concepts : null;
    const allowedConcepts = Array.isArray(explicit?.allowed_concepts)
      ? explicit.allowed_concepts : Array.isArray(legacyTargets) ? legacyTargets : [];
    if (!allowedConcepts.length) {
      return candidates.map(item => ({
        ...item, compatibility: {
          status: "not-constrained", actionConcept: actionConcept?.id || null,
          reason: "no-selectional-constraint-defined"
        }
      }));
    }
    return candidates.map(item => {
      const labels = new Set([
        normalizeConceptLabel(item.candidate.lemma),
        normalizeConceptLabel(item.token.surface)
      ].filter(Boolean));
      const matchedConcepts = concepts.filter(concept => [
        concept.id, concept.name, ...(concept.aliases || [])
      ].some(label => labels.has(normalizeConceptLabel(label))));
      const compatible = matchedConcepts.filter(concept => allowedConcepts.some(allowedId =>
        conceptDescendsFrom(concept.id, allowedId, byId)));
      const compatibleIds = [...new Set(compatible.map(concept => concept.id))];
      const status = compatibleIds.length === 1 ? "compatible"
        : compatibleIds.length > 1 ? "ambiguous"
          : matchedConcepts.length ? "incompatible" : "unresolved";
      return {
        ...item,
        compatibility: {
          status,
          conceptId: compatibleIds.length === 1 ? compatibleIds[0] : null,
          candidateConcepts: matchedConcepts.map(concept => concept.id),
          allowedConcepts: [...allowedConcepts],
          actionConcept: actionConcept?.id || null,
          constraintSource: explicit ? "game-concept.argument_constraints" : "game-concept.target_concepts",
          match: explicit?.match || "concept-or-descendant"
        }
      };
    });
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


  async function detectAgentDirective(tokens, correctedText) {
    if (!Array.isArray(tokens) || !tokens.length) return null;
    const first = tokens[0];
    const imperativeCandidates = first.candidates.filter(candidate =>
      candidate.partOfSpeech === "verb" && candidate.features?.form === "imperative");
    if (imperativeCandidates.length !== 1) return null;

    const verb = imperativeCandidates[0];
    const lexical = await root.morphologyEngine.getLexicalEntry(verb.lemma, "verb");
    const descriptor = lexical?.agentAction;
    if (!descriptor || !["navigate", "save_location"].includes(descriptor.action)) return null;

    const concepts = await loadGameConcepts();
    const normalizeName = value => String(value || "").trim()
      .replace(/[.!?？！…]+$/u, "").replace(/\s+/gu, " ").slice(0, 40);
    const tail = String(correctedText || "").slice(first.span.end).trim()
      .replace(/[.!?？！…]+$/u, "").trim();
    let action = descriptor.action;
    let args = {};
    let argumentsList = [];
    let requiredArguments = [];
    let missingArguments = [];
    let construction = "lexically-licensed-agent-imperative";

    if (descriptor.action === "navigate") {
      const coordinates = tail.match(/^(?:в\s+)?(-?\d+)\s+(-?\d+)$/u);
      if (coordinates) {
        const x = Number(coordinates[1]), y = Number(coordinates[2]);
        if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return null;
        action = "move_to";
        args = { x, y };
        argumentsList = [{ role: "destination", value: { x, y }, source: "corrected-coordinate-phrase" }];
        construction = "imperative.navigation.coordinates";
      } else if (/^домой$/u.test(tail)) {
        action = "go_to_location";
        args = { name: "дом" };
        argumentsList = [{ role: "location", value: "дом", source: "lexical-home-adverb" }];
        construction = "imperative.navigation.saved-home";
      } else {
        const destination = tail.match(/^(?:к|в)\s+(.+)$/u);
        if (destination) {
          const phrase = normalizeName(destination[1]);
          if (!phrase) return null;
          const remainingTokens = tokens.filter(token => token.span.start >= first.span.end);
          const lastToken = remainingTokens[remainingTokens.length - 1];
          const nounCandidates = (lastToken?.candidates || []).filter(candidate => candidate.partOfSpeech === "noun");
          const name = remainingTokens.length === 1 && nounCandidates.length === 1
            ? nounCandidates[0].lemma : phrase;
          action = "go_to_location";
          args = { name };
          argumentsList = [{ role: "location", value: name, source: "corrected-prepositional-phrase" }];
          construction = "imperative.navigation.saved-location";
        } else {
          action = "move_to";
          requiredArguments = [{ role: "destination", required: true }];
          missingArguments = [...requiredArguments];
          construction = "imperative.navigation.awaiting-destination";
        }
      }
    } else if (descriptor.action === "save_location") {
      const named = tail.match(/^(?:(?:это|эту|этот)\s+)?(?:(?:место|точку|позицию)\s+)?(?:как|под\s+именем)\s+(.+)$/u);
      const name = normalizeName(named?.[1]);
      if (name) {
        args = { name };
        argumentsList = [{ role: "name", value: name, source: "corrected-name-phrase" }];
        construction = "imperative.location.save-named";
      } else {
        requiredArguments = [{ role: "name", required: true }];
        missingArguments = [...requiredArguments];
        construction = "imperative.location.save-awaiting-name";
      }
    }

    const concept = concepts.find(item => item.type === "action" && item.command_action === action);
    if (!concept) return null;
    const expected = Array.isArray(concept.required_arguments) ? concept.required_arguments : [];
    if (requiredArguments.length && !expected.some(item => item.role === requiredArguments[0].role)) return null;
    return {
      lemma: verb.lemma,
      surface: first.surface,
      sourceSpan: { ...first.span },
      action,
      args,
      arguments: argumentsList,
      requiredArguments,
      missingArguments,
      status: missingArguments.length ? "incomplete" : "resolved",
      resolution: {
        method: "lexical-agent-action-and-typed-arguments",
        lexicalAction: descriptor.action,
        conceptId: concept.id,
        construction
      }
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
    // An addressed discourse interjection is already licensed by its first
    // lexical item. An unknown proper name after the vocative comma must not
    // lower confidence in the greeting/thanks/farewell speech act.
    const isLexicallyResolvedInterjection = ["Greeting", "Gratitude", "Farewell"]
      .includes(discourse?.speechAct)
      && ["standalone.interjection", "addressed.interjection", "initial.interjection-clause"]
        .includes(discourse?.construction);
    const discourseActTokens = isLexicallyResolvedInterjection
      ? []
      : tokens;
    const unknownTokens = discourseActTokens.filter(token => token.unknown);
    const ambiguousTokens = discourseActTokens.filter(token => token.ambiguous);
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
          construction: discourse.construction || "standalone.interjection"
        },
        certainty: {
          level: ambiguousTokens.length || unknownTokens.length ? "medium" : "high",
          reasons
        }
      };
    }

    if (["Gratitude", "Farewell"].includes(discourse?.speechAct)
      && discourse.status === "resolved") {
      return {
        schema: "knowcraft.intent",
        version: 1,
        id: "discourse-response:" + discourse.speechAct.toLowerCase(),
        status: "resolved",
        action: "generate_communicative_response",
        predicate: { lemma: discourse.speechAct.toLowerCase(), partOfSpeech: "discourse-act" },
        arguments: [],
        requiredArguments: [],
        missingArguments: [],
        grammar: {
          status: "partial",
          category: "Utt",
          construction: discourse.construction || "lexically-licensed-standalone-discourse-act"
        },
        certainty: { level: "high", reasons: ["lexical-communicative-act"] }
      };
    }

    if (discourse?.speechAct === "Statement" && discourse.status === "resolved") {
      return {
        schema: "knowcraft.intent",
        version: 1,
        id: "discourse-response:statement",
        status: "resolved",
        action: "generate_communicative_response",
        predicate: { lemma: "statement", partOfSpeech: "discourse-act" },
        arguments: [],
        requiredArguments: [],
        missingArguments: [],
        grammar: {
          status: "built",
          category: "S",
          construction: "parsed-declarative-statement"
        },
        certainty: { level: "high", reasons: ["parsed-declarative-speech-act"] }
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
      const isMining = gameDirective.action === "mine";
      const requiredArguments = gameDirective.requiredArguments || [];
      const missingArguments = gameDirective.missingArguments || [];
      const executionArgs = isMining
        ? { types: [...gameDirective.resourceTypes] }
        : { ...(gameDirective.args || {}) };
      return {
        schema: "knowcraft.intent",
        version: 1,
        id: isMining ? "directive:" + gameDirective.lemma : "directive:agent-action:" + gameDirective.action,
        status: gameDirective.status || (missingArguments.length ? "incomplete" : "resolved"),
        action: gameDirective.action,
        predicate: {
          lemma: gameDirective.lemma,
          partOfSpeech: "verb",
          mood: "imperative",
          surface: gameDirective.surface,
          sourceSpan: { ...gameDirective.sourceSpan }
        },
        arguments: isMining
          ? [{ role: "target", value: gameDirective.target }]
          : (gameDirective.arguments || []),
        requiredArguments,
        missingArguments,
        execution: {
          action: gameDirective.action,
          args: executionArgs
        },
        grammar: {
          status: "partial",
          category: null,
          construction: gameDirective.resolution?.construction
            || (gameDirective.resolution?.method === "semantic-frame"
              ? "semantic-frame-licensed-game-imperative"
              : "licensed-standalone-game-imperative")
        },
        semanticResolution: gameDirective.resolution || null,
        certainty: {
          level: "high",
          reasons: [gameDirective.resolution?.method === "semantic-frame"
            ? "semantic-frame-match" : "explicit-lexical-game-action"]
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
      grammar: { status: "unsupported", category: null, construction: "ordinary-utterance" },
      certainty: { level: unknownTokens.length ? "low" : ambiguousTokens.length ? "medium" : "high", reasons }
    };
  }

  async function buildLexicalEventPhrase(head, tokens, grammaticalCase, endIndex = tokens.length, sourceText = "") {
    const noun = head?.candidates?.find(candidate => candidate.partOfSpeech === "noun"
      && candidate.lexicalCategory === "event"
      && ((candidate.features?.cases || []).includes(grammaticalCase) || candidate.features?.case === grammaticalCase));
    if (!noun) return null;
    const nounNumber = noun.features?.number || "singular", nounGender = noun.features?.gender || null;
    const modifiers = [], intensifiers = [];
    let cursor = head.index - 1;
    while (cursor >= 0) {
      const token = tokens.find(item => item.index === cursor);
      if (!token) break;
      if (token.unknown || token.candidates.some(candidate => candidate.partOfSpeech === "adverb")) {
        const adverb = token.candidates.find(candidate => candidate.partOfSpeech === "adverb" && candidate.lemma === "очень");
        if (!adverb || !modifiers.length || intensifiers.length) return null;
        intensifiers.unshift({ token, candidate: adverb });
        cursor--;
        continue;
      }
      const candidates = token.candidates.filter(candidate => candidate.partOfSpeech === "adjective");
      if (!candidates.length) break;
      const matching = candidates.filter(candidate => {
        const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
        return cases.includes(grammaticalCase) && (features.number || "singular") === nounNumber
          && (!nounGender || !features.gender || features.gender === nounGender);
      });
      if (matching.length !== 1) return null;
      modifiers.unshift({ token, candidate: matching[0] });
      cursor--;
    }
    const canonicalModifiers = [];
    for (const item of modifiers) {
      const form = await root.morphologyEngine.inflect(item.candidate.lemma, {
        partOfSpeech: "adjective", case: "nominative", number: nounNumber,
        gender: nounGender || "masculine", animate: false
      });
      if (!form) return null;
      canonicalModifiers.push(form);
    }

    let canonical = [...intensifiers.map(item => item.candidate.lemma), ...canonicalModifiers, noun.lemma].join(" ");
    let endOffset = head.span.end;
    const locationAttachments = [];
    const locationTree = [];
    let attachmentCursor = head.index + 1;
    let previousLocationAttachment = null;
    const surface = token => String(token?.surface || token?.normalized || "")
      .toLocaleLowerCase("ru").replace(/ё/g, "е");

    while (attachmentCursor < endIndex) {
      const relativeToken = tokens.find(item => item.index === attachmentCursor);
      const relativePronoun = relativeToken?.candidates?.filter(candidate =>
        candidate.partOfSpeech === "adjective" && candidate.lemma === "который"
        && (candidate.features?.cases || [candidate.features?.case]).includes("nominative"));
      if (relativeToken && relativePronoun?.length) {
        if (!previousLocationAttachment || relativePronoun.length !== 1) return null;
        const antecedent = previousLocationAttachment.location;
        const pronounFeatures = relativePronoun[0].features || {};
        const between = String(sourceText).slice(antecedent.sourceSpan.end, relativeToken.span.start);
        if (!/^\s*,\s*$/u.test(between)
          || (pronounFeatures.number || "singular") !== (antecedent.number || "singular")
          || (antecedent.gender && pronounFeatures.gender && antecedent.gender !== pronounFeatures.gender)) return null;
        const relativeVerbToken = tokens.find(item => item.index === attachmentCursor + 1);
        const relativeVerbs = relativeVerbToken?.candidates?.filter(candidate =>
          candidate.partOfSpeech === "verb"
          && ["находиться", "располагаться", "граничить", "примыкать"].includes(candidate.lemma)
          && ["present", "past"].includes(candidate.features?.tense));
        if (!relativeVerbToken || relativeVerbs?.length !== 1) return null;

        const spatialRelations = [];
        let clauseVerbToken = relativeVerbToken;
        let clauseVerb = relativeVerbs[0];
        let clauseCursor = attachmentCursor + 1;
        let firstPredicate = null;
        while (true) {
          const verbFeatures = clauseVerb.features || {};
          if ((verbFeatures.number || "singular") !== (antecedent.number || "singular")
            || (verbFeatures.tense === "past" && antecedent.gender && verbFeatures.gender
              && antecedent.gender !== verbFeatures.gender)) return null;
          if (!firstPredicate) firstPredicate = {
            lemma: clauseVerb.lemma, surface: clauseVerbToken.surface, sourceSpan: { ...clauseVerbToken.span }
          };

          let relation = null, complementPrep = null, complementCase = null;
          let complementCursor = clauseCursor + 1;
          if (clauseVerb.lemma === "граничить") {
            relation = "boundary"; complementPrep = "с"; complementCase = "instrumental";
          } else if (clauseVerb.lemma === "примыкать") {
            relation = "adjacency"; complementPrep = "к"; complementCase = "dative";
          } else {
            const nearby = tokens.find(item => item.index === complementCursor);
            if (surface(nearby) === "рядом") {
              const nearbyReading = nearby.candidates.filter(candidate =>
                candidate.partOfSpeech === "adverb" && candidate.lemma === "рядом");
              const prep = tokens.find(item => item.index === complementCursor + 1);
              if (nearbyReading.length !== 1 || surface(prep) !== "с") return null;
              relation = "proximity"; complementPrep = "с"; complementCase = "instrumental";
              complementCursor += 2;
            }
          }

          if (!relation) {
            if (spatialRelations.length) return null;
            attachmentCursor = clauseCursor + 1;
            break;
          }

          const prepToken = tokens.find(item => item.index === complementCursor);
          if (surface(prepToken) !== complementPrep) return null;
          let targetCursor = complementCursor + 1;
          const targetModifiers = [];
          while (targetCursor < endIndex) {
            const modifierToken = tokens.find(item => item.index === targetCursor);
            const adjectiveCandidates = modifierToken?.candidates?.filter(candidate => {
              const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
              return candidate.partOfSpeech === "adjective" && cases.includes(complementCase);
            });
            if (!adjectiveCandidates?.length) break;
            if (adjectiveCandidates.length !== 1) return null;
            targetModifiers.push({ token: modifierToken, candidate: adjectiveCandidates[0] });
            targetCursor++;
          }
          const targetHead = tokens.find(item => item.index === targetCursor);
          const targetCandidates = targetHead?.candidates?.filter(candidate => {
            const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
            return candidate.partOfSpeech === "noun" && candidate.lexicalCategory === "location"
              && cases.includes(complementCase);
          });
          if (!targetHead || targetCandidates?.length !== 1) return null;
          const targetNoun = targetCandidates[0], targetFeatures = targetNoun.features || {};
          const targetNumber = targetFeatures.number || "singular", targetGender = targetFeatures.gender || null;
          if (targetModifiers.some(item => {
            const features = item.candidate.features || {};
            return (features.number || "singular") !== targetNumber
              || Boolean(targetGender && features.gender && features.gender !== targetGender);
          })) return null;

          const targetForms = [];
          for (const item of targetModifiers) {
            const form = await root.morphologyEngine.inflect(item.candidate.lemma, {
              partOfSpeech: "adjective", case: complementCase, number: targetNumber,
              gender: targetGender || "masculine", animate: false
            });
            if (!form) return null;
            targetForms.push(form);
          }
          const targetForm = await root.morphologyEngine.inflect(targetNoun.lemma, {
            partOfSpeech: "noun", case: complementCase, number: targetNumber
          });
          if (!targetForm) return null;

          const target = {
            lemma: targetNoun.lemma, surface: targetHead.surface, grammaticalCase: complementCase,
            canonical: [...targetForms, targetForm].join(" "),
            modifiers: targetModifiers.map(item => ({
              lemma: item.candidate.lemma, surface: item.token.surface, sourceSpan: { ...item.token.span }
            })),
            sourceSpan: { start: prepToken.span.start, end: targetHead.span.end }
          };
          const relationRecord = {
            type: relation, predicate: clauseVerb.lemma, predicateSurface: clauseVerbToken.surface,
            predicateSourceSpan: { ...clauseVerbToken.span },
            preposition: complementPrep, grammaticalCase: complementCase, target,
            sourceSpan: { start: clauseVerbToken.span.start, end: targetHead.span.end },
            direction: "antecedent-to-target"
          };
          spatialRelations.push(relationRecord);
          endOffset = targetHead.span.end;
          clauseCursor = targetCursor + 1;

          const conjunction = tokens.find(item => item.index === clauseCursor);
          if (!conjunction || surface(conjunction) !== "и") {
            attachmentCursor = clauseCursor;
            break;
          }
          const nextVerbToken = tokens.find(item => item.index === clauseCursor + 1);
          const nextVerbs = nextVerbToken?.candidates?.filter(candidate =>
            candidate.partOfSpeech === "verb"
            && ["находиться", "располагаться", "граничить", "примыкать"].includes(candidate.lemma)
            && ["present", "past"].includes(candidate.features?.tense));
          if (!nextVerbToken || nextVerbs?.length !== 1) return null;
          clauseVerbToken = nextVerbToken;
          clauseVerb = nextVerbs[0];
          clauseCursor += 1;
        }

        previousLocationAttachment.relativeClause = {
          type: "locative-relative-clause",
          pronoun: { lemma: "который", surface: relativeToken.surface, sourceSpan: { ...relativeToken.span } },
          predicate: firstPredicate,
          predicates: spatialRelations.map(item => ({
            lemma: item.predicate, surface: item.predicateSurface, sourceSpan: item.predicateSourceSpan
          })),
          antecedent: { lemma: antecedent.lemma, sourceSpan: { ...antecedent.sourceSpan } },
          spatialRelations,
          spatialRelation: spatialRelations[0] || null,
          attachmentBasis: "relative-pronoun-and-predicate-agreement-with-explicit-governed-spatial-relations"
        };
        continue;
      }
      const prepToken = tokens.find(item => item.index === attachmentCursor);
      const preposition = surface(prepToken);
      const rule = preposition === "в"
        ? { nounCases: ["locative", "prepositional"], adjectiveCase: "prepositional" }
        : preposition === "возле"
          ? { nounCases: ["genitive"], adjectiveCase: "genitive" }
          : null;
      if (!rule) break;

      let phraseCursor = attachmentCursor + 1;
      const locationModifiers = [];
      while (phraseCursor < tokens.length) {
        const modifierToken = tokens.find(item => item.index === phraseCursor);
        if (!modifierToken || phraseCursor >= endIndex) return null;
        const adjectiveCandidates = modifierToken.candidates.filter(candidate => {
          const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
          return candidate.partOfSpeech === "adjective" && cases.includes(rule.adjectiveCase);
        });
        if (!adjectiveCandidates.length) break;
        if (adjectiveCandidates.length !== 1) return null;
        locationModifiers.push({ token: modifierToken, candidate: adjectiveCandidates[0] });
        phraseCursor++;
      }

      const locationHead = tokens.find(item => item.index === phraseCursor);
      const locationCandidates = locationHead?.candidates?.filter(candidate => {
        const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
        return candidate.partOfSpeech === "noun" && candidate.lexicalCategory === "location"
          && rule.nounCases.some(allowedCase => cases.includes(allowedCase));
      });
      if (!locationHead || !locationCandidates || locationCandidates.length !== 1) return null;
      const locationNoun = locationCandidates[0];
      const locationCases = locationNoun.features?.cases || (locationNoun.features?.case ? [locationNoun.features.case] : []);
      const nounCase = rule.nounCases.find(allowedCase => locationCases.includes(allowedCase));
      const locationNumber = locationNoun.features?.number || "singular";
      const locationGender = locationNoun.features?.gender || null;
      if (locationModifiers.some(item => {
        const features = item.candidate.features || {};
        return (features.number || "singular") !== locationNumber
          || Boolean(locationGender && features.gender && features.gender !== locationGender);
      })) return null;

      const locationForms = [];
      for (const item of locationModifiers) {
        const form = await root.morphologyEngine.inflect(item.candidate.lemma, {
          partOfSpeech: "adjective", case: rule.adjectiveCase, number: locationNumber,
          gender: locationGender || "masculine", animate: false
        });
        if (!form) return null;
        locationForms.push(form);
      }
      const locationForm = await root.morphologyEngine.inflect(locationNoun.lemma, {
        partOfSpeech: "noun", case: nounCase, number: locationNumber
      });
      if (!locationForm) return null;

      canonical += " " + preposition + " " + [...locationForms, locationForm].join(" ");
      endOffset = locationHead.span.end;
      const compatibleParents = locationAttachments.filter(item =>
        item.attachmentCapabilities?.acceptsPrepositions?.includes(preposition));
      if (compatibleParents.length > 1) return null;
      const parentAttachment = compatibleParents[0] || null;
      const attachmentCapabilities = locationNoun.locationAttachment || null;
      const attachment = {
        preposition,
        grammaticalCase: nounCase,
        sourceSpan: { start: prepToken.span.start, end: locationHead.span.end },
        modifiers: locationModifiers.map(item => ({
          lemma: item.candidate.lemma, surface: item.token.surface, sourceSpan: { ...item.token.span }
        })),
        location: {
          lemma: locationNoun.lemma,
          surface: locationHead.surface,
          sourceSpan: { ...locationHead.span },
          number: locationNumber,
          gender: locationGender
        },
        parentLocation: parentAttachment
          ? { lemma: parentAttachment.location.lemma, sourceSpan: { ...parentAttachment.location.sourceSpan } }
          : null,
        attachmentCapabilities,
        children: []
      };
      if (parentAttachment) parentAttachment.children.push(attachment);
      else locationTree.push(attachment);
      locationAttachments.push(attachment);
      previousLocationAttachment = attachment;
      attachmentCursor = phraseCursor + 1;
    }
    if (attachmentCursor !== endIndex) return null;

    return {
      canonical: canonical.charAt(0).toLocaleUpperCase("ru") + canonical.slice(1),
      sourceSpan: { start: intensifiers[0]?.token.span.start ?? modifiers[0]?.token.span.start ?? head.span.start, end: endOffset },
      headLemma: noun.lemma,
      modifiers: modifiers.map(item => ({ lemma: item.candidate.lemma, surface: item.token.surface, sourceSpan: { ...item.token.span } })),
      intensifiers: intensifiers.map(item => ({ lemma: item.candidate.lemma, surface: item.token.surface, sourceSpan: { ...item.token.span } })),
      location: locationAttachments[0] || null,
      locationAttachments,
      locationTree,
      grammaticalCase, number: nounNumber, gender: nounGender
    };
  }

  async function detectExplicitCausalClaim(tokens, text) {
    const source = String(text || ""), normalized = source.toLocaleLowerCase("ru").replace(/ё/g,"е");
    if (!source.trim() || /[?？]/u.test(source) || /(?:^|\s)(?:не|ни)(?:\s|$)/u.test(normalized) || /[,;:]/u.test(source)) return null;
    const verbs=tokens.flatMap(token=>token.candidates.filter(c=>c.partOfSpeech==="verb"&&["present","past","future"].includes(c.features?.tense)&&c.features?.form!=="imperative").map(candidate=>({token,candidate})));
    if(verbs.length!==1)return null;
    const {token:predicateToken,candidate:predicate}=verbs[0];
    const markers=tokens.filter(t=>t.candidates.some(c=>c.partOfSpeech==="noun"&&c.lemma==="событие"));
    const marked=markers.length===2&&markers[0].index===0;
    const heads=marked?markers:tokens.filter(t=>t.candidates.some(c=>c.partOfSpeech==="noun"&&c.lexicalCategory==="event"));
    if(heads.length!==2)return null;
    const hasCase=(t,cas)=>t.candidates.some(c=>c.partOfSpeech==="noun"&&(!marked||c.lemma==="событие")&&((c.features?.cases||[]).includes(cas)||c.features?.case===cas));
    const surface=t=>String(t?.normalized||t?.surface||"").toLocaleLowerCase("ru").replace(/ё/g,"е");
    const clean=items=>items.length&&items.every(t=>!t.unknown&&!t.candidates.some(c=>(c.partOfSpeech==="verb" && c.lemma!=="находиться")||c.partOfSpeech==="conjunction"||(c.partOfSpeech==="pronoun"&&["я","ты","он","она","оно","мы","вы","они"].includes(c.lemma)))&&!/^[,;:!?？]$/u.test(t.surface));
    const claim=(construction,cause,effect,causeStart,causeEnd,effectStart,effectEnd,causePhrase=null,effectPhrase=null)=>{
      const canon=(value,phrase)=> phrase?.canonical || value.trim().replace(/[.!…]+\s*$/u,"").replace(/^[сС]обыти(?:е|я|ю)(?=\s|$)/u,"Событие");
      const causeEvent=canon(source.slice(causeStart,causeEnd),causePhrase),effectEvent=canon(source.slice(effectStart,effectEnd),effectPhrase);
      if(causeEvent.length<2||effectEvent.length<2||causeEvent.length>300||effectEvent.length>300)return null;
      return {predicate:"causes",construction,causeEvent,effectEvent,sourceText:source,verification:"unverified",predicateLemma:predicate.lemma,sourceSpans:{cause:causePhrase?.sourceSpan||{start:causeStart,end:causeEnd},predicate:{...predicateToken.span},effect:effectPhrase?.sourceSpan||{start:effectStart,end:effectEnd}},eventPhrases:{cause:causePhrase,effect:effectPhrase}};
    };
    const [first,second]=heads;
    if(predicate.lemma==="привести"&&predicate.features?.tense==="past"&&first.index<predicateToken.index&&predicateToken.index<second.index
      &&hasCase(first,"nominative")&&hasCase(second,"dative")){
      const prep=tokens.find(t=>t.index===second.index-1);
      if(surface(prep)==="к"&&clean(tokens.filter(t=>t.index>=first.index&&t.index<predicateToken.index))&&clean(tokens.filter(t=>t.index>=second.index))){
        const causePhrase=marked?null:await buildLexicalEventPhrase(first,tokens,"nominative",predicateToken.index,source),effectPhrase=marked?null:await buildLexicalEventPhrase(second,tokens,"dative",tokens.length,source);
        if(marked||(causePhrase&&effectPhrase))return claim(marked?"explicit-event-event-resultative-k-dative":"lexically-typed-event-resultative-k-dative",first,second,first.span.start,predicateToken.span.start,second.span.start,source.length,causePhrase,effectPhrase);
      }
    }
    if(predicate.lemma==="произойти"&&predicate.features?.tense==="past"&&first.index<predicateToken.index&&predicateToken.index<second.index
      &&hasCase(first,"nominative")&&hasCase(second,"genitive")){
      const prep=tokens.find(t=>t.index===second.index-1);
      if(surface(prep)==="из-за"&&clean(tokens.filter(t=>t.index>=second.index))&&clean(tokens.filter(t=>t.index>=first.index&&t.index<predicateToken.index))){
        const effectPhrase=marked?null:await buildLexicalEventPhrase(first,tokens,"nominative",predicateToken.index,source),causePhrase=marked?null:await buildLexicalEventPhrase(second,tokens,"genitive",tokens.length,source);
        if(marked||(causePhrase&&effectPhrase))return claim(marked?"explicit-event-event-cause-preposition-genitive":"lexically-typed-event-cause-preposition-genitive",second,first,second.span.start,source.length,first.span.start,predicateToken.span.start,causePhrase,effectPhrase);
      }
    }
    if(["вызывать","вызвать"].includes(predicate.lemma)&&["present","past","future"].includes(predicate.features?.tense)
      &&first.index<predicateToken.index&&predicateToken.index<second.index&&hasCase(first,"nominative")&&hasCase(second,"accusative")
      &&clean(tokens.filter(t=>t.index>=first.index&&t.index<predicateToken.index))&&clean(tokens.filter(t=>t.index>=second.index))){
      const causePhrase=marked?null:await buildLexicalEventPhrase(first,tokens,"nominative",predicateToken.index,source),effectPhrase=marked?null:await buildLexicalEventPhrase(second,tokens,"accusative",tokens.length,source);
      if(marked||(causePhrase&&effectPhrase))return claim(marked?"explicit-event-event-active-causative":"lexically-typed-event-active-causative",first,second,first.span.start,predicateToken.span.start,second.span.start,source.length,causePhrase,effectPhrase);
    }
    return null;
  }


  function normalizeCoreRoleAssignment(parse, sourceTokens) {
    const roles = [];
    const canonicalRole = role => ({
      "wh-subject": "subject",
      "wh-object": "object",
      "relative-object": "object"
    }[role] || role);
    for (const raw of parse?.roles || []) {
      const role = canonicalRole(raw.role);
      if (!["subject", "predicate", "object"].includes(role)) continue;
      const start = Number(raw.tokenStart), end = Number(raw.tokenEnd);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) continue;
      const indexes = [];
      for (let index = start; index <= end; index++) indexes.push(index);
      const isVerb = role === "predicate";
      const allowed = isVerb ? ["verb"] : ["noun", "pronoun"];
      const searchIndexes = isVerb ? indexes : [...indexes].reverse();
      let head = null, reading = null;
      for (const index of searchIndexes) {
        head = sourceTokens.find(token => Number(token.index) === index) || null;
        const readings = head?.candidates || head?.readings || [];
        const matches = readings.filter(item => allowed.includes(item.partOfSpeech));
        if (!matches.length) continue;
        const exact = raw.lemma
          ? matches.filter(item => String(item.lemma || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
            === String(raw.lemma).toLocaleLowerCase("ru").replace(/ё/g, "е"))
          : matches;
        if (exact.length === 1) { reading = exact[0]; break; }
        if (!raw.lemma && matches.length === 1) { reading = matches[0]; break; }
      }
      const lemma = raw.lemma || reading?.lemma || null;
      roles.push({
        role,
        lemma: lemma ? String(lemma).toLocaleLowerCase("ru").replace(/ё/g, "е") : null,
        tokenStart: start,
        tokenEnd: end,
        grammaticalCase: raw.grammaticalCase || reading?.features?.case || null,
        surface: head?.surface || null,
        sourceSpan: head?.span ? { ...head.span } : null
      });
    }
    const unique = new Map();
    for (const role of roles) {
      const key = role.role + ":" + role.tokenStart + ":" + role.tokenEnd;
      if (!unique.has(key)) unique.set(key, role);
    }
    return [...unique.values()].sort((a, b) =>
      ["subject", "predicate", "object"].indexOf(a.role)
      - ["subject", "predicate", "object"].indexOf(b.role));
  }

  function coreRoleSignature(roles) {
    const byRole = new Map((roles || []).map(role => [role.role, role]));
    if (!["subject", "predicate", "object"].every(role => byRole.get(role)?.lemma)) return null;
    return JSON.stringify(["subject", "predicate", "object"].map(role => ({
      role, lemma: byRole.get(role).lemma
    })));
  }

  async function resolveContextualParseAlternatives(parses, tokens, correctedText, context) {
    if (!Array.isArray(parses) || parses.length < 2) {
      return { parses, status: "not-needed", method: null, alternatives: [], evidence: [] };
    }
    const candidates = parses.map(parse => {
      const roles = normalizeCoreRoleAssignment(parse, tokens);
      return { parse, roles, signature: coreRoleSignature(roles) };
    }).filter(item => item.signature);
    const signatures = [...new Set(candidates.map(item => item.signature))];
    if (signatures.length < 2) {
      return { parses, status: "not-needed", method: null, alternatives: [], evidence: [] };
    }

    const normalizeText = value => String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е").replace(/[^\p{L}\p{N}-]+/gu, " ").trim().replace(/\s+/gu, " ");
    const current = normalizeText(correctedText);
    const recentTurns = [...(context?.recent || [])];
    // The current corrected message is already in memory by the time the
    // semantic event runs. Remove only its newest matching turn; an older
    // identical utterance remains legitimate dialogue evidence.
    for (let index = recentTurns.length - 1; index >= 0; index--) {
      if (normalizeText(recentTurns[index]?.text) === current) {
        recentTurns.splice(index, 1);
        break;
      }
    }
    const recent = recentTurns.filter(turn =>
      typeof turn?.text === "string" && normalizeText(turn.text)
    ).slice(-6);
    const support = new Map(signatures.map(signature => [signature, []]));
    // Only explicitly verified, structured relations may contribute direct
    // fact evidence. Ordinary dialogue-memory summaries are not proof.
    for (const fact of context?.facts || []) {
      const relation = fact?.semanticRelation || fact?.relation
        || (fact?.subject && fact?.predicate && fact?.object ? fact : null);
      const status = relation?.status || fact?.epistemicStatus || fact?.status;
      if (status !== "verified" || !relation?.subject || !relation?.predicate || !relation?.object) continue;
      const signature = JSON.stringify([
        { role: "subject", lemma: normalizeText(relation.subject) },
        { role: "predicate", lemma: normalizeText(relation.predicate) },
        { role: "object", lemma: normalizeText(relation.object) }
      ]);
      if (support.has(signature)) support.get(signature).push({
        role: "verified-memory-fact",
        timestamp: fact.sourceTurn || relation.sourceTurn || null,
        basis: "explicit-verified-subject-predicate-object"
      });
    }
    for (const turn of recent) {
      try {
        const previous = await root.morphologyEngine.analyzeSentence(turn.text, { parse: true });
        const previousParses = Array.isArray(previous?.syntax?.parses) ? previous.syntax.parses : [];
        const full = previousParses.filter(parse => !(parse.unconsumedTokenIndexes || []).length);
        const pool = full.length ? full : previousParses;
        if (!pool.length) continue;
        const score = Math.max(...pool.map(parse => Number(parse.score) || 0));
        const top = pool.filter(parse => (Number(parse.score) || 0) === score);
        const previousSignatures = new Set(top.map(parse =>
          coreRoleSignature(normalizeCoreRoleAssignment(parse, previous.tokens || []))
        ).filter(Boolean));
        for (const signature of previousSignatures) {
          if (support.has(signature)) support.get(signature).push({
            role: turn.role || "dialogue",
            timestamp: turn.timestamp || null,
            basis: "matching-subject-predicate-object"
          });
        }
      } catch (error) {
        // A prior turn that cannot be parsed is not evidence for either reading.
      }
    }

    const ranked = candidates.map(item => ({
      ...item,
      support: support.get(item.signature) || []
    })).sort((a, b) => b.support.length - a.support.length);
    const best = ranked[0], second = ranked[1];
    const alternatives = signatures.map(signature => ({
      signature,
      roles: candidates.find(item => item.signature === signature)?.roles || [],
      supportingTurns: (support.get(signature) || []).length
    }));
    if (best?.support.length && (!second || best.support.length > second.support.length)) {
      return {
        parses: [best.parse],
        status: "resolved",
        method: "matching-prior-dialogue-role-assignment",
        selectedRoles: best.roles,
        selectedSignature: best.signature,
        alternatives,
        topicContext: context?.topic || null,
        evidence: best.support
      };
    }
    return {
      parses,
      status: "unresolved",
      method: "dialogue-evidence-insufficient-or-tied",
      alternatives,
      topicContext: context?.topic || null,
      evidence: []
    };
  }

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

    // The parser consumes the same corrected-text lattice as lexical analysis.
    // Keep alternatives: a lexical reading is not itself a semantic ambiguity.
    const parsedSyntax = lexicalAnalysis.syntax || null;
    const parses = Array.isArray(parsedSyntax?.parses) ? parsedSyntax.parses : [];
    const fullParses = parses.filter(p => !(p.unconsumedTokenIndexes || []).length);
    const ranked = fullParses.length ? fullParses : parses;
    const bestScore = ranked.length ? Math.max(...ranked.map(p => Number(p.score) || 0)) : null;
    let bestParses = ranked.filter(p => (Number(p.score) || 0) === bestScore);
    const dialogueContext = root.conversationMemory?.getContext?.() || {};
    const contextualParseResolution = await resolveContextualParseAlternatives(
      bestParses, tokens, text, dialogueContext
    );
    if (contextualParseResolution.status === "resolved") bestParses = contextualParseResolution.parses;
    const syntaxRoles = bestParses.length ? (bestParses[0].roles || []) : [];
    const normalizedSemanticRoles = bestParses.length === 1
      ? (contextualParseResolution.selectedRoles
        || normalizeCoreRoleAssignment(bestParses[0], tokens))
      : [];
    // Only resolve a token when every best parse agrees on its grammatical role
    // and that role licenses a unique reading. Preserve the original lattice.
    const resolution = [];
    const predicateRoles = bestParses.map(parse =>
      (parse.roles || []).find(role => role.role === "predicate" && role.lemma) || null);
    // A single arbitrarily selected parse must not impose its valency on all
    // other equally ranked interpretations.
    const predicateRole = predicateRoles.length && predicateRoles.every(role =>
      role && role.lemma === predicateRoles[0]?.lemma
      && role.tokenStart === predicateRoles[0]?.tokenStart)
      ? predicateRoles[0] : null;
    const predicateLexical = predicateRole?.lemma
      ? await root.morphologyEngine.getLexicalEntry(predicateRole.lemma, "verb")
      : null;
    const complementCases = [...new Set((predicateLexical?.valency?.complements || [])
      .map(item => item.case).filter(Boolean))];
    for (const token of tokens) {
      const roleSets = bestParses.map(p => (p.roles || []).filter(r =>
        r.tokenStart >= 0 && r.tokenStart <= token.index && r.tokenEnd >= token.index
      ).map(r => r.role).sort().join("|"));
      const role = roleSets.length && roleSets.every(r => r === roleSets[0]) ? roleSets[0] : "";
      const heads = bestParses.map(p => (p.roles || []).find(r =>
        r.role === role && r.tokenStart <= token.index && r.tokenEnd >= token.index && r.lemma
      )).filter(Boolean);
      let candidates = token.candidates.filter(candidate => {
        // A role can span modifiers as well as its head. Only constrain the
        // head when every best parse identifies the same single-token head.
        if (!heads.length || heads.length !== bestParses.length
          || !heads.every(head => head.lemma === heads[0].lemma)) return true;
        const head = heads[0];
        if (head.tokenStart !== head.tokenEnd) return true;
        const sameLemma = String(candidate.lemma || "").toLocaleLowerCase("ru").replace(/ё/g, "е") ===
          String(head.lemma).toLocaleLowerCase("ru").replace(/ё/g, "е");
        if (role === "predicate") return candidate.partOfSpeech === "verb" && sameLemma;
        if (role === "subject") {
          const cases = candidate.features?.cases || (candidate.features?.case ? [candidate.features.case] : []);
          return ["noun", "pronoun"].includes(candidate.partOfSpeech) && sameLemma
            && (!cases.length || cases.includes("nominative"));
        }
        if (["object", "wh-object", "relative-object"].includes(role)) {
          const cases = candidate.features?.cases || (candidate.features?.case ? [candidate.features.case] : []);
          return ["noun", "pronoun"].includes(candidate.partOfSpeech) && sameLemma
            && (!head.grammaticalCase || !cases.length || cases.includes(head.grammaticalCase));
        }
        return true;
      });

      // Use verb valency to resolve noun/pronoun readings in parser-identified
      // complement spans. Never guess when the lexicon does not define a frame
      // or when no candidate satisfies it; modifiers and adverbials stay intact.
      if (["explicit-complement", "complement-or-adverbial"].includes(role)
        && complementCases.length && candidates.length > 1) {
        const nominal = candidates.filter(candidate => ["noun", "pronoun"].includes(candidate.partOfSpeech));
        const compatible = nominal.filter(candidate => {
          const cases = candidate.features?.cases || (candidate.features?.case ? [candidate.features.case] : []);
          return cases.some(grammaticalCase => complementCases.includes(grammaticalCase));
        });
        if (compatible.length) {
          const nonNominal = candidates.filter(candidate => !["noun", "pronoun"].includes(candidate.partOfSpeech));
          candidates = [...nonNominal, ...compatible];
        }
      }
      resolution.push({
        index: token.index,
        role: role || null,
        candidateIndexes: candidates.map(candidate => token.candidates.indexOf(candidate)),
        status: candidates.length === 1 ? "resolved" : candidates.length ? "alternatives" : "unresolved"
      });
    }
    // Equal-scoring parses may disagree about who acts on whom. Keep that
    // distinction separate from mere morphological alternatives.
    const semanticAmbiguities = [];
    if (fullParses.length && bestParses.length > 1) {
      const coreRoles = new Set(["subject", "predicate", "object", "wh-subject", "wh-object"]);
      const signatures = new Map();
      for (const parse of bestParses) {
        const roles = (parse.roles || []).filter(role => coreRoles.has(role.role))
          .map(role => ({ role: role.role, start: role.tokenStart, end: role.tokenEnd,
            lemma: role.lemma || null }))
          .sort((a, b) => a.role.localeCompare(b.role) || a.start - b.start);
        if (!roles.some(role => role.role === "predicate")) continue;
        const signature = JSON.stringify(roles);
        if (!signatures.has(signature)) signatures.set(signature, roles);
      }
      if (signatures.size > 1) semanticAmbiguities.push({
        type: "competing-core-role-assignments",
        status: "unresolved",
        alternatives: [...signatures.values()]
      });
    }
    const parsedStructure = bestParses.length ? {
      status: fullParses.length ? "built" : "partial",
      scope: "sentence-parser", construction: "sentence." + (bestParses[0].tree?.category || "unknown"),
      category: bestParses[0].tree?.category || null,
      parses: bestParses, roles: syntaxRoles, semanticRoles: normalizedSemanticRoles,
      parseResolution: contextualParseResolution, resolution,
      diagnostics: parsedSyntax?.diagnostics || []
    } : { status: "unsupported", scope: "sentence-parser",
      reason: "No supported sentence construction; this is a coverage gap, not proof of misunderstanding.",
      diagnostics: parsedSyntax?.diagnostics || [], resolution };
    const causalClaim = await detectExplicitCausalClaim(tokens, text);
    const stopDirective = detectStandaloneStopDirective(tokens);
    // A communicative interjection can stand alone or address the assistant
    // with a vocative phrase ("Привет, Комплекс!"). The name itself need not
    // be in the lexicon: the comma-delimited position licenses it as address,
    // not as part of the proposition being interpreted.
    const addressedInterjection = tokens.length === 3 && tokens[1].surface === ",";
    const standaloneInterjectionShape = tokens.length === 1 || addressedInterjection;
    const firstInterjection = tokens[0]?.candidates.find(candidate =>
      candidate.partOfSpeech === "interjection");
    const opensWithGratitude = !stopDirective
      && firstInterjection?.communicative?.responseActs?.includes("express-gratitude")
      && (tokens.length === 1 || tokens[1]?.surface === ",");
    // A thanks interjection may introduce a short explanatory clause:
    // "Спасибо, теперь понятнее!". The initial lexical act remains gratitude;
    // the following clause must not make the act disappear.
    const standaloneInterjection = !stopDirective && (standaloneInterjectionShape || opensWithGratitude)
      ? firstInterjection && (firstInterjection.communicative?.responseActs || []).some(act =>
        ["reciprocal-greeting", "express-gratitude", "reciprocal-farewell"].includes(act))
        ? firstInterjection : null
      : null;
    const standaloneConstruction = opensWithGratitude && tokens.length > 1
      ? "initial.interjection-clause"
      : addressedInterjection ? "addressed.interjection" : "standalone.interjection";
    const isStandaloneGreeting = standaloneInterjection?.communicative?.responseActs
      ?.includes("reciprocal-greeting") || false;
    const standaloneCommunicativeAct = standaloneInterjection
      && (standaloneInterjection.communicative?.responseActs || []).some(act =>
        ["express-gratitude", "reciprocal-farewell"].includes(act))
      ? standaloneInterjection : null;
    const standaloneSpeechAct = standaloneCommunicativeAct?.communicative?.responseActs?.includes("express-gratitude")
      ? "Gratitude"
      : standaloneCommunicativeAct?.communicative?.responseActs?.includes("reciprocal-farewell")
        ? "Farewell" : null;
    const imperativeSyntax = await buildImperativeObjectUtterance(tokens);
    const gameDirective = stopDirective ? null : (await detectStandaloneGameDirective(tokens)) || await detectAgentDirective(tokens, text);

    const interrogativeWords = new Set([
      "кто", "что", "где", "куда", "откуда", "когда", "почему", "зачем",
      "как", "сколько", "какой", "какая", "какое", "какие", "чей", "чья", "чье", "чьи"
    ]);
    const isInterrogativeToken = token => {
      const surface = String(token.surface || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
      return interrogativeWords.has(surface)
        || token.candidates.some(candidate => interrogativeWords.has(
          String(candidate.lemma || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
        ));
    };
    const questionMarked = /[?？]\s*$/.test(text);
    const interrogativeRoles = new Set(["wh-subject", "wh-object", "wh-complement", "interrogative-adverb", "wh-prepositional-object"]);
    const parserMarksWhQuestion = bestParses.some(parse =>
      parse.tree?.category === "QS"
      && (parse.roles || []).some(role => interrogativeRoles.has(role.role))
    );
    // A wh-word inside an embedded declarative clause ("я знаю, что...")
    // does not turn the whole corrected utterance into a question.
    const leadingInterrogative = tokens.find(token =>
      isInterrogativeToken(token)
      && (token.index === 0 || (token.index === 1 && ["а", "и"].includes(tokens[0]?.normalized)))
    );
    const interrogativeToken = parserMarksWhQuestion
      ? tokens.find(isInterrogativeToken) || leadingInterrogative
      : leadingInterrogative;
    const isQuestion = Boolean(questionMarked || parserMarksWhQuestion || leadingInterrogative);
    const questionWord = interrogativeToken
      ? String(interrogativeToken.surface || interrogativeToken.candidates[0]?.lemma || "")
          .toLocaleLowerCase("ru").replace(/ё/g, "е")
      : null;

    // Discourse markers describe the relation to the previous turn, not an
    // executable command. Require actual dialogue context for elliptical replies.
    const context = root.conversationMemory?.getContext?.() || {};
    const priorTurns = [...(context.recent || [])];
    const latestTurn = priorTurns[priorTurns.length - 1];
    const normalizeDialogueText = value => String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е").replace(/[^\p{L}\p{N}-]+/gu, " ").trim().replace(/\s+/gu, " ");
    // The current corrected user turn is already stored by the time this
    // event runs. Remove only that final turn before resolving adjacency.
    if (latestTurn?.role === "user"
      && normalizeDialogueText(latestTurn.text) === normalizeDialogueText(text)) priorTurns.pop();
    const previousTurn = priorTurns[priorTurns.length - 1] || null;
    const previousAssistant = previousTurn?.role === "assistant"
      && String(previousTurn.text || "").trim() ? previousTurn : null;
    const words = tokens.map(token => token.normalized);
    const first = words[0] || "";
    const opening = words.slice(0, 2).join(" ");
    // A leading marker is not the whole utterance. Do not discard the
    // substantive remainder of "нет, я думаю..." or "да, где..." as an
    // acknowledgement. Multiword markers are licensed only as complete turns.
    const standaloneMarker = words.length === 1
      || (words.length === 2 && ["то есть", "а именно", "между прочим",
        "сменим тему", "другая тема", "а дальше", "и дальше", "а еще",
        "и еще", "а потом", "и потом"].includes(opening));
    const correctedTextKey = String(text || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
    const explicitCorrection = /^(?:(?:нет|не так)[, ]+)?(?:я имел в виду|я имела в виду|я хотел сказать|я хотела сказать|точнее|вернее|поправка)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
    const explicitTopicChange = /^(?:давай сменим тему|сменим тему|перейдем к|перейдём к|другая тема)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
    const topicReturn = root.conversationMemory?.resolveTopicReturn?.(text) || null;
    if (topicReturn) Object.assign(context, root.conversationMemory?.getContext?.() || {});
    const explicitTopicReturn = Boolean(topicReturn);
    const explicitContinuation = /^(?:продолжай|продолжи|расскажи дальше|что дальше|дальше)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
    const explicitObjection = /^(?:нет|неверно|неправильно|это не так)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
    const contextualMarker = standaloneMarker || explicitCorrection || explicitTopicChange
      || explicitTopicReturn || explicitContinuation || explicitObjection;
    const markerAct = previousAssistant && contextualMarker && !isQuestion
      && !stopDirective && !gameDirective && !imperativeSyntax
      ? (explicitCorrection || ["точнее", "вернее", "поправка"].includes(first) ? "Correction"
        : explicitTopicChange || explicitTopicReturn || ["кстати", "между прочим"].includes(opening)
          || ["сменим тему", "другая тема"].includes(opening) ? "TopicChange"
        : explicitContinuation || (["а", "и"].includes(first) && ["дальше", "еще", "потом"].includes(words[1]))
          || ["дальше", "продолжай", "продолжи", "еще"].includes(first) ? "Continuation"
        : ["да", "верно", "точно", "именно", "согласен", "согласна", "согласны"].includes(first)
          ? "Agreement"
        : ["нет", "неверно", "неправильно"].includes(first) || explicitObjection
          ? "Objection"
        : ["понятно", "хорошо", "ладно", "ок", "окей"].includes(first)
          ? "Acknowledgement"
        : ["то есть", "а именно"].includes(opening) ? "Clarification" : null)
      : null;
    const discourse = causalClaim
      ? { speechAct: "Statement", status: "resolved", source: "explicit-event-event-causative-construction" }
      : stopDirective || imperativeSyntax || gameDirective
      ? {
          speechAct: "Directive",
          status: "resolved",
          source: stopDirective ? "licensed-standalone-stop-directive" : gameDirective ? "licensed-standalone-game-imperative" : "imperative-transitive-construction"
        }
      : markerAct
        ? { speechAct: markerAct, status: "resolved", source: "contextual-discourse-marker",
            previousTurn: previousAssistant.timestamp || null,
            topic: previousAssistant.topic || context.topic || null,
            questionWord: isQuestion ? questionWord : null }
      : isStandaloneGreeting
        ? { speechAct: "Greeting", status: "resolved", source: "lexical-communicative-act",
            responseAct: "reciprocal-greeting", construction: standaloneConstruction }
        : standaloneSpeechAct
          ? { speechAct: standaloneSpeechAct, status: "resolved",
              source: "lexical-communicative-act", construction: standaloneConstruction,
              responseAct: standaloneSpeechAct === "Gratitude" ? "gratitude-response" : "reciprocal-farewell" }
        : isQuestion
          ? {
              speechAct: "Question",
              status: "resolved",
              source: questionWord ? "interrogative-lexeme" : "question-punctuation",
              questionWord
            }
          : parsedStructure.status === "built"
            ? { speechAct: "Statement", status: "resolved", source: "sentence-parser" }
            : { speechAct: null, status: "not-resolved", reason: "Sentence-level context is required." };
    const requestQuestion = isQuestion && /^(?:пожалуйста[, ]+)?(?:не\s+)?(?:можешь|можете|мог\s+бы|могла\s+бы|могли\s+бы|не\s+мог\s+бы|не\s+могли\s+бы)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
    const offerStatement = /^(?:я\s+)?(?:могу|готов|готова|готовы)(?=$|\s|[,!?;:.])/u.test(correctedTextKey)
      && tokens.some(token => token.candidates.some(candidate =>
        candidate.partOfSpeech === "verb" && candidate.features?.form === "infinitive"));
    const opinionStatement = /^(?:я\s+(?:думаю|считаю|полагаю)|мне\s+кажется)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
    const politeRequest = /(?:^|\s)(?:пожалуйста|будьте\s+добры|не\s+мог\s+бы|не\s+могли\s+бы)(?:$|[ ,])/u.test(correctedTextKey);
    const previousQuestion = Boolean(previousAssistant && context.lastAssistant?.act === "question");
    const pendingPrompt = context.pendingPrompt || null;
    const pendingPromptResponse = Boolean(pendingPrompt && previousAssistant
      && pendingPrompt.turnTimestamp === previousAssistant.timestamp
      && !isQuestion && !stopDirective && !gameDirective && !imperativeSyntax
      && !["Greeting", "Gratitude", "Farewell"].includes(discourse.speechAct));
    const discourseFunction = requestQuestion ? "request-information"
      : discourse.speechAct === "Directive" ? (politeRequest ? "request-action" : "command")
      : offerStatement ? "offer"
      : opinionStatement ? "express-opinion"
      : discourse.speechAct === "Question" ? "seek-information"
      : discourse.speechAct === "Agreement" && previousQuestion ? "confirm"
      : discourse.speechAct === "Objection" && previousQuestion ? "deny"
      : discourse.speechAct === "Agreement" ? "agree"
      : discourse.speechAct === "Objection" ? "disagree"
      : discourse.speechAct === "Correction" ? "correct-prior-content"
      : discourse.speechAct === "Clarification" ? "clarify-prior-content"
      : discourse.speechAct === "Continuation" ? "continue-dialogue"
      : discourse.speechAct === "TopicChange" ? "change-topic"
      : discourse.speechAct === "Acknowledgement" ? "acknowledge"
      : discourse.speechAct === "Greeting" ? "open-dialogue"
      : discourse.speechAct === "Gratitude" ? "express-gratitude"
      : discourse.speechAct === "Farewell" ? "close-dialogue"
      : discourse.speechAct === "Statement" ? (offerStatement ? "offer" : opinionStatement ? "express-opinion" : "assert")
      : "undetermined";
    const discourseEvidence = [
      discourse.source || null,
      requestQuestion ? "polite-modal-question-pattern" : null,
      politeRequest ? "politeness-marker" : null,
      offerStatement ? "first-person-ability-or-readiness-plus-infinitive" : null,
      opinionStatement ? "opinion-predicate-pattern" : null,
      markerAct ? "contextual-discourse-marker" : null,
      previousAssistant && markerAct ? "linked-to-previous-assistant-turn" : null,
      pendingPromptResponse ? "adjacent-answer-to-pending-" + pendingPrompt.type : null,
      explicitTopicReturn ? "explicit-return-to-recorded-topic" : null
    ].filter(Boolean);
    discourse.function = discourseFunction;
    discourse.directness = requestQuestion || politeRequest ? "indirect"
      : discourse.speechAct === "Directive" ? "direct" : "unspecified";
    discourse.polarity = discourse.speechAct === "Objection" ? "negative"
      : discourse.speechAct === "Agreement" ? "positive" : "neutral";
    discourse.contextRelation = explicitTopicReturn ? "return-to-prior-topic"
      : pendingPromptResponse ? "answer-to-pending-question"
        : previousAssistant && markerAct ? "response-to-previous-turn"
          : requestQuestion ? "request-directed-to-assistant" : "none";
    discourse.linkedTurn = explicitTopicReturn ? topicReturn.sourceTurn
      : pendingPromptResponse ? pendingPrompt.turnTimestamp
        : previousAssistant && markerAct ? previousAssistant.timestamp || null : null;
    discourse.requiresResponse = ["Question", "Directive"].includes(discourse.speechAct)
      || requestQuestion || Boolean(markerAct);
    discourse.evidence = discourseEvidence;
    discourse.target = ["Question", "Directive"].includes(discourse.speechAct) || requestQuestion
      ? "assistant" : "dialogue";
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
    } : markerAct && discourse.source === "contextual-discourse-marker" ? {
      ...baseIntent, id: "discourse:" + markerAct.toLowerCase(),
      status: "resolved", action: "generate_communicative_response",
      predicate: { lemma: markerAct.toLowerCase(), partOfSpeech: "discourse-act" },
      grammar: { status: parsedStructure.status, category: parsedStructure.category || null,
        construction: "contextual-discourse-marker" },
      context: { previousTurn: discourse.previousTurn, topic: discourse.topic }
    } : {
      ...baseIntent,
      grammar: { ...baseIntent.grammar, status: parsedStructure.status,
        category: parsedStructure.category || null, construction: parsedStructure.construction || null }
    };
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
