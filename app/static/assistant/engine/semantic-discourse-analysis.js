/*
 * Контекстный анализ дискурса и построение intent.
 * Классифицирует речевые акты, вопросы, директивы и маркеры связи с диалогом;
 * формирует intent-контракт, но не исполняет команды.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSemanticDiscourseAnalysis({
    conversationMemory, detectStandaloneStopDirective, buildImperativeObjectUtterance,
    detectStandaloneGameDirective, detectTransitiveGameDirective, detectAgentDirective,
    detectCoordinatedDirective, buildIntentContract
  } = {}) {
    if (!conversationMemory || typeof detectStandaloneStopDirective !== "function"
      || typeof buildImperativeObjectUtterance !== "function"
      || typeof detectStandaloneGameDirective !== "function"
      || typeof detectTransitiveGameDirective !== "function"
      || typeof detectAgentDirective !== "function"
      || typeof detectCoordinatedDirective !== "function" || typeof buildIntentContract !== "function") {
      throw new Error("Semantic discourse analysis dependencies are incomplete.");
    }
    async function analyze({tokens,text,bestParses,parsedStructure,causalClaim,dialogueContext=null,isolatedKnowledgeAnalysis=false}={}) {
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
          const coordinatedDirective = stopDirective ? null : await detectCoordinatedDirective(bestParses, tokens, text);
          const transitiveGameDirective = stopDirective || coordinatedDirective
            ? null : await detectTransitiveGameDirective(tokens, imperativeSyntax);
          const standaloneGameDirective = stopDirective || coordinatedDirective
            ? null : await detectStandaloneGameDirective(tokens);
          // An explicit direct object must never degrade into an unqualified
          // agent action (which may select a default/nearest resource).
          const hasExplicitDirectObject = imperativeSyntax?.status === "built"
            && imperativeSyntax.scope === "transitive-imperative-with-direct-object"
            && imperativeSyntax.object?.partOfSpeech === "noun";
          const agentDirective = stopDirective || coordinatedDirective
            || hasExplicitDirectObject ? null : await detectAgentDirective(bestParses, tokens);
          const gameDirective = stopDirective ? null : coordinatedDirective
            ? { action: "execute_action_sequence", status: coordinatedDirective.status }
            : standaloneGameDirective || transitiveGameDirective || agentDirective;
      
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
          const parserMarksPolarQuestion = bestParses.some(parse =>
            parse.tree?.category === "QS"
            && (parse.roles || []).some(role => ["polar-question", "implicit-subject"].includes(role.role))
          );
          // A wh-word inside an embedded declarative clause ("я знаю, что...")
          // does not turn the whole corrected utterance into a question.
          const hasPrepositionalWhPrefix = tokens.length > 1
            && (tokens[0]?.candidates || []).some(preposition => preposition.partOfSpeech === "preposition"
              && (tokens[1]?.candidates || []).some(pronoun => {
                if (pronoun.partOfSpeech !== "pronoun"
                  || !["кто", "что"].includes(String(pronoun.lemma || "").toLocaleLowerCase("ru").replace(/ё/g, "е"))) return false;
                const prepCases = Array.isArray(preposition.features?.cases) ? preposition.features.cases
                  : preposition.features?.case ? [preposition.features.case] : [];
                const pronounCases = Array.isArray(pronoun.features?.cases) ? pronoun.features.cases
                  : pronoun.features?.case ? [pronoun.features.case] : [];
                return prepCases.some(grammaticalCase => pronounCases.includes(grammaticalCase));
              }));
          const leadingInterrogative = tokens.find(token =>
            isInterrogativeToken(token)
            && (token.index === 0
              || (token.index === 1 && ["а", "и"].includes(tokens[0]?.normalized))
              || (token.index === 1 && hasPrepositionalWhPrefix))
          );
          const interrogativeToken = parserMarksWhQuestion
            ? tokens.find(isInterrogativeToken) || leadingInterrogative
            : leadingInterrogative;
          const isQuestion = Boolean(questionMarked || parserMarksWhQuestion || parserMarksPolarQuestion || leadingInterrogative);
          const questionWord = interrogativeToken
            ? String(interrogativeToken.surface || interrogativeToken.candidates[0]?.lemma || "")
                .toLocaleLowerCase("ru").replace(/ё/g, "е")
            : null;
      
          // Discourse markers describe the relation to the previous turn, not an
          // executable command. Require actual dialogue context for elliptical replies.
          const context = isolatedKnowledgeAnalysis ? {} : dialogueContext && typeof dialogueContext === "object"
            ? dialogueContext : await (
              conversationMemory?.getContextAsync?.(text)
              || Promise.resolve(conversationMemory?.getContext?.() || {})
            );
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
              "и еще", "а потом", "и потом", "это так", "все верно",
              "да верно", "да точно", "да именно", "не так", "не подтверждаю"].includes(opening));
          const correctedTextKey = String(text || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
          const explicitCorrection = /^(?:(?:нет|не так)[, ]+)?(?:я имел в виду|я имела в виду|я хотел сказать|я хотела сказать|точнее|вернее|поправка)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
          const explicitTopicChange = /^(?:давай сменим тему|сменим тему|перейдем к|перейдём к|другая тема)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
          const topicReturn = isolatedKnowledgeAnalysis ? null : (conversationMemory?.resolveTopicReturn?.(text) || null);
          if (topicReturn && !isolatedKnowledgeAnalysis) Object.assign(context, await (
            conversationMemory?.getContextAsync?.(text)
            || Promise.resolve(conversationMemory?.getContext?.() || {})
          ));
          const explicitTopicReturn = Boolean(topicReturn);
          const explicitContinuation = /^(?:продолжай|продолжи|расскажи дальше|что дальше|дальше)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
          const explicitObjection = /^(?:нет|неверно|неправильно|не так|это не так)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
          const contextualMarker = standaloneMarker || explicitCorrection || explicitTopicChange
            || explicitTopicReturn || explicitContinuation || explicitObjection;
          const markerAct = previousAssistant && contextualMarker && !isQuestion
            && !stopDirective && !gameDirective && !imperativeSyntax
            ? (explicitCorrection || ["точнее", "вернее", "поправка"].includes(first) ? "Correction"
              : explicitTopicChange || explicitTopicReturn || ["кстати", "между прочим"].includes(opening)
                || ["сменим тему", "другая тема"].includes(opening) ? "TopicChange"
              : explicitContinuation || (["а", "и"].includes(first) && ["дальше", "еще", "потом"].includes(words[1]))
                || ["дальше", "продолжай", "продолжи", "еще"].includes(first) ? "Continuation"
              : ["да", "верно", "точно", "именно", "согласен", "согласна", "согласны",
                  "подтверждаю"].includes(first) || opening === "это так" || opening === "все верно"
                ? "Agreement"
              : ["нет", "неверно", "неправильно", "неправда", "ошибка"].includes(first)
                  || opening === "не подтверждаю" || explicitObjection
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
                source: stopDirective ? "licensed-standalone-stop-directive" : coordinatedDirective ? "coordinated-imperative-action-sequence" : gameDirective ? "licensed-standalone-game-imperative" : "imperative-transitive-construction"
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
                    source: questionWord ? "interrogative-lexeme" : questionMarked ? "question-punctuation" : "syntactic-polar-question",
                    questionWord
                  }
                : parsedStructure.status === "built"
                  ? { speechAct: "Statement", status: "resolved", source: "sentence-parser" }
                  : { speechAct: null, status: "not-resolved", reason: "Sentence-level context is required." };
          const requestQuestion = isQuestion && /^(?:пожалуйста[, ]+)?(?:не\s+)?(?:можешь|можете|мог\s+бы|могла\s+бы|могли\s+бы|не\s+мог\s+бы|не\s+могли\s+бы)(?=$|\s|[,!?;:.])/u.test(correctedTextKey);
          const offerStatement = /^(?:я\s+)?(?:могу|готов|готова|готовы)(?=$|\s|[,!?;:.])/u.test(correctedTextKey)
            && tokens.some(token => token.candidates.some(candidate =>
              candidate.partOfSpeech === "verb"
              && (Array.isArray(candidate.features?.variants) && candidate.features.variants.length
                ? candidate.features.variants : [candidate.features || {}])
                .some(features => features.form === "infinitive")));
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
              : previousAssistant && markerAct ? (previousAssistant.id || previousAssistant.timestamp || null) : null;
          discourse.requiresResponse = ["Question", "Directive"].includes(discourse.speechAct)
            || requestQuestion || Boolean(markerAct);
          discourse.evidence = discourseEvidence;
          discourse.target = ["Question", "Directive"].includes(discourse.speechAct) || requestQuestion
            ? "assistant" : "dialogue";
          const baseIntent = coordinatedDirective || await buildIntentContract(tokens, imperativeSyntax, discourse, gameDirective, stopDirective);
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
      return {
        imperativeSyntax, standaloneSpeechAct, markerAct, discourse, context,
        previousAssistant, latestTurn, pendingPrompt, pendingPromptResponse, topicReturn, intent
      };
    }
    return Object.freeze({ analyze });
  }
  root.SemanticDiscourseAnalysis = Object.freeze({ create: createSemanticDiscourseAnalysis });
})();
