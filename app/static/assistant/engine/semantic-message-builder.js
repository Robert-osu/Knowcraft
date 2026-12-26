/*
 * Сборка SemanticMessage и итогового синтаксического представления.
 * Преобразует уже рассчитанные lexical/syntax/discourse/intent данные
 * в стабильный payload; не анализирует текст и не выбирает значения.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSemanticMessageBuilder({semanticMessageFactory,grammarMetadata,syntaxParserVersion}={}) {
    if (!grammarMetadata || typeof grammarMetadata.source !== "string"
      || typeof grammarMetadata.adapterVersion !== "string") throw new Error("Semantic message builder metadata is incomplete.");
    function build(input={}) {
      const {
        causalClaim,imperativeSyntax,parsedStructure,parsedSyntax,bestParses,syntaxRoles,
        normalizedSemanticRoles,parses,contextualParseResolution,discourse,contextualIntent,
        semanticAmbiguities,unresolvedReferences,reference,context,previousAssistant,
        pendingPrompt,pendingPromptResponse,pendingTask,taskResolution,topicReturn,markerAct,
        standaloneSpeechAct,options={},text
      } = input;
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
          const semanticMessage = semanticMessageFactory?.create ? semanticMessageFactory.create({
            id: options.turnId || null,
            source: {
              text,
              corrections: Array.isArray(options.corrections) ? options.corrections : [],
              provenance: {
                origin: options.provenance?.origin || "conversation",
                speaker: options.provenance?.speaker || "user",
                turnId: options.provenance?.turnId || options.turnId || null,
                recordedAt: options.provenance?.recordedAt || options.receivedAt || null
              }
            },
            grammar: {
              source: grammarMetadata.source,
              runtime: "native-knowcraft",
              adapterVersion: grammarMetadata.adapterVersion,
              coverageLoaded: typeof grammarMetadata.coverageLoaded === "function"
                ? Boolean(grammarMetadata.coverageLoaded()) : Boolean(grammarMetadata.coverageLoaded)
            },
            syntax: {
              status: syntaxResult.status === "built" ? "built"
                : ["parsed", "partial", "unparsed"].includes(parsedSyntax?.status) ? parsedSyntax.status : "unsupported",
              parser: { name: "KnowcraftSyntaxParser", version: parsedSyntax?.version ?? syntaxParserVersion ?? null,
                source: "corrected-text-lexical-lattice" },
              scope: syntaxResult.scope || "sentence-parser",
              category: syntaxResult.category || null,
              construction: syntaxResult.construction || null,
              tree: syntaxResult.tree || bestParses[0]?.tree || null,
              parses: Array.isArray(syntaxResult.parses) ? syntaxResult.parses : bestParses,
              roles: Array.isArray(syntaxResult.roles) ? syntaxResult.roles : syntaxRoles,
              semanticRoles: Array.isArray(syntaxResult.semanticRoles) ? syntaxResult.semanticRoles : normalizedSemanticRoles,
              unconsumedTokenIndexes: syntaxResult.diagnostic?.selectedUnconsumedTokenIndexes
                || [...new Set(parses.flatMap(parse => parse.unconsumedTokenIndexes || []))],
              diagnostics: Array.isArray(syntaxResult.diagnostics) ? syntaxResult.diagnostics : parsedSyntax?.diagnostics || [],
              resolution: syntaxResult.parseResolution || contextualParseResolution,
              details: {
                diagnostic: syntaxResult.diagnostic || null,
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
            meaning: {
              entities: causalClaim ? [
                { name: causalClaim.causeEvent, type: "event", role: "cause_event", sourceSpan: causalClaim.sourceSpans.cause },
                { name: causalClaim.effectEvent, type: "event", role: "effect_event", sourceSpan: causalClaim.sourceSpans.effect }
              ] : normalizedSemanticRoles.filter(role => role.lemma).map(role => ({
                name: role.lemma,
                type: role.role === "predicate" ? "event-predicate" : "entity",
                role: role.role,
                sourceSpan: role.sourceSpan
              })),
              relations: causalClaim ? [{
                predicate: "causes", subject: causalClaim.causeEvent, object: causalClaim.effectEvent,
                polarity: "positive", status: "semantic-candidate", construction: causalClaim.construction
              }] : (() => {
                const subjects = normalizedSemanticRoles.filter(role => role.role === "subject" && role.lemma);
                const predicates = normalizedSemanticRoles.filter(role => role.role === "predicate" && role.lemma);
                const objects = normalizedSemanticRoles.filter(role => role.role === "object" && role.lemma);
                if (subjects.length !== 1 || predicates.length !== 1 || objects.length !== 1) return [];
                return [{
                  predicate: predicates[0].lemma, subject: subjects[0].lemma, object: objects[0].lemma,
                  status: "semantic-candidate", evidence: "normalized-syntax-roles"
                }];
              })(),
              // Dialogue propositions are not stored as knowledge assertions here.
              // The dialogue act below retains attribution and epistemic status.
              claims: [],
              unresolved: [
                ...semanticAmbiguities,
                ...unresolvedReferences.map(item => ({ type: "dialogue-reference", ...item }))
              ]
            },
            dialogue: {
              acts: [(() => {
                const speechAct = discourse.speechAct || "Undetermined";
                const normalizedAct = String(speechAct).toLocaleLowerCase("en");
                const type = causalClaim ? "assertion"
                  : normalizedAct === "statement" ? "assertion"
                  : normalizedAct === "question" ? "question"
                  : normalizedAct === "directive" ? "command"
                  : normalizedAct === "hypothesis" || normalizedAct === "assumption" ? "assumption"
                  : normalizedAct === "conditional" ? "conditional"
                  : normalizedAct === "exclamation" ? "exclamation" : "undetermined";
                const subjects = normalizedSemanticRoles.filter(role => role.role === "subject" && role.lemma);
                const predicates = normalizedSemanticRoles.filter(role => role.role === "predicate" && role.lemma);
                const objects = normalizedSemanticRoles.filter(role => role.role === "object" && role.lemma);
                const completeRelation = !causalClaim && type === "assertion"
                  && subjects.length === 1 && predicates.length === 1 && objects.length === 1
                  && !semanticAmbiguities.length && !unresolvedReferences.length;
                const proposition = causalClaim ? {
                  predicate: "causes", subject: causalClaim.causeEvent, object: causalClaim.effectEvent,
                  polarity: "positive", complete: true, status: "candidate"
                } : completeRelation ? {
                  subject: subjects[0].lemma, subjectConceptId: subjects[0].conceptId || subjects[0].concept_id || null,
                  predicate: predicates[0].lemma, object: objects[0].lemma,
                  objectConceptId: objects[0].conceptId || objects[0].concept_id || null,
                  polarity: discourse.polarity === "negative" ? "negative" : "positive",
                  complete: true, status: "candidate"
                } : null;
                return {
                  id: "dialogue-act:" + String(options.turnId || "current"),
                  type, speechAct, function: discourse.function || "undetermined",
                  directness: discourse.directness || "unspecified",
                  polarity: discourse.polarity || "neutral",
                  text: String(text || ""),
                  proposition,
                  semanticRoles: normalizedSemanticRoles,
                  references: reference ? [reference] : [],
                  unresolved: [...semanticAmbiguities, ...unresolvedReferences],
                  epistemicStatus: ["assertion", "assumption"].includes(type) ? "unverified" : "not-applicable",
                  provenance: {
                    origin: options.provenance?.origin || "conversation",
                    speaker: options.provenance?.speaker || "user",
                    turnId: options.provenance?.turnId || options.turnId || null,
                    recordedAt: options.provenance?.recordedAt || options.receivedAt || null
                  }
                };
              })()]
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
              actions: contextualIntent.action === "execute_action_sequence"
                ? (contextualIntent.execution?.args?.steps || []).map(step => ({
                    id: step.id, intent: step, execution: step.execution, status: "planned"
                  }))
                : contextualIntent.execution ? [{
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
      return {relatedTurns,syntaxResult,semanticMessage};
    }
    return Object.freeze({build});
  }
  root.SemanticMessageBuilder = Object.freeze({create:createSemanticMessageBuilder});
})();
