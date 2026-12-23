/*
 * Контекстное разрешение ссылок и заполнение ожидаемых аргументов задач.
 * Использует только разрешённые ссылки диалога и typed selectional constraints;
 * неоднозначные ссылки/аргументы остаются неразрешёнными.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSemanticDialogueResolution({conversationMemory,resolveArgumentConstraint}={}) {
    if (!conversationMemory || typeof conversationMemory.resolveFollowUp !== "function"
      || typeof resolveArgumentConstraint !== "function") {
      throw new Error("Semantic dialogue resolution dependencies are incomplete.");
    }
    async function resolve({text,intent,context,pendingPromptResponse,pendingPrompt,tokens,discourse,options={}}={}) {
          // Resolve only references supported by recorded dialogue; never turn a
          // contextual guess into a game command or a verified fact.
          const followUp = options.isolatedKnowledgeAnalysis
            ? null : (conversationMemory?.resolveFollowUp?.(text) || null);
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
          const pendingTask = options.isolatedKnowledgeAnalysis ? null : (context.pendingTask || null);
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
              conversationMemory?.setPendingTask?.({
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
      return {contextualIntent,reference,unresolvedReferences,pendingTask,taskResolution};
    }
    // Commit only after the semantic message has been built successfully.
    function commitPromptResponse({pendingPromptResponse,pendingPrompt,latestTurn,discourse}) {
      if (pendingPromptResponse) {
        conversationMemory.resolvePendingPrompt?.({
          promptTimestamp: pendingPrompt.turnTimestamp,
          responseTurn: latestTurn?.timestamp,
          relation: discourse.contextRelation
        });
      }
    }
    return Object.freeze({resolve,commitPromptResponse});
  }
  root.SemanticDialogueResolution = Object.freeze({create:createSemanticDialogueResolution});
})();
