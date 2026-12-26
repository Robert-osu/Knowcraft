/*
 * Контекстное разрешение ссылок и заполнение ожидаемых аргументов задач.
 * Ответ на уточнение связывается только с активным prompt и исходной задачей.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function createSemanticDialogueResolution({ conversationMemory, resolveArgumentConstraint } = {}) {
    if (!conversationMemory || typeof conversationMemory.resolveFollowUp !== "function"
      || typeof resolveArgumentConstraint !== "function") {
      throw new Error("Semantic dialogue resolution dependencies are incomplete.");
    }

    function cleanReply(value) {
      return String(value || "").trim()
        .replace(/^[«"']+|[»"']+$/gu, "")
        .replace(/[.!?？！…]+$/u, "")
        .replace(/\s+/gu, " ")
        .slice(0, 160);
    }

    function buildExplicitSlotValue(text, pendingTask, expected) {
      const value = cleanReply(text);
      if (!value) return null;
      const action = pendingTask.action || pendingTask.intent?.action;

      // Coordinate destinations are accepted only as an explicit pair of integers.
      // No relative coordinates or inferred locations are manufactured here.
      if (expected.role === "destination" && action === "move_to") {
        const match = value.match(/^(?:координаты\s+)?(-?\d+)\s+(-?\d+)$/iu);
        if (!match) return null;
        const x = Number(match[1]), y = Number(match[2]);
        if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return null;
        return {
          role: expected.role, value: { x, y }, grammaticalCase: null,
          sourceSpan: null,
          semanticCompatibility: { status: "not-constrained", method: "explicit-coordinate-pair" },
          provenance: { origin: "conversation", speaker: "user", turnId: null, status: "user-provided" }
        };
      }

      // These are name slots, not lexical concepts: preserve the complete corrected
      // phrase and let the destination/save operation validate whether it exists.
      if ((expected.role === "name" && action === "save_location")
        || (expected.role === "location" && action === "go_to_location")) {
        return {
          role: expected.role, value, grammaticalCase: null, sourceSpan: null,
          semanticCompatibility: { status: "not-constrained", method: "explicit-named-slot" },
          provenance: { origin: "conversation", speaker: "user", turnId: null, status: "user-provided" }
        };
      }
      return null;
    }

    // Build a single nominal phrase, retaining the head and its modifiers.
    // Coordinated heads are not silently reduced to one value.
    function buildNounCandidates(tokens, expected) {
      const words = (Array.isArray(tokens) ? tokens : [])
        .filter(token => token?.surface && !/^[\\p{P}\\p{S}]+$/u.test(token.surface));
      if (!words.length) return [];
      const candidates = token => Array.isArray(token.candidates) ? token.candidates : [];
      const heads = words.filter(token => candidates(token).some(c => c.partOfSpeech === "noun"));
      if (heads.length !== 1) return [];
      const head = heads[0];
      const headIndex = words.indexOf(head);
      const prefix = words.slice(0, headIndex);
      const suffix = words.slice(headIndex + 1);
      // Only a single leading preposition is supported; a second phrase or
      // conjunction requires clarification rather than a guessed attachment.
      if (suffix.length) return [];
      let preposition = null;
      for (let i = 0; i < prefix.length; i++) {
        const token = prefix[i];
        const parts = candidates(token).map(c => c.partOfSpeech);
        if (i === 0 && parts.includes("preposition")) {
          preposition = token.surface.toLocaleLowerCase("ru");
        } else if (!parts.some(p => ["adjective", "numeral", "particle"].includes(p))) {
          return [];
        }
      }
      const allowedPrepositions = expected?.prepositions || expected?.allowedPrepositions;
      if (Array.isArray(allowedPrepositions) && allowedPrepositions.length
        && (!preposition || !allowedPrepositions.includes(preposition))) return [];
      return candidates(head)
        .filter(candidate => candidate.partOfSpeech === "noun"
          && (!expected?.grammaticalCase
            || (candidate.features?.cases || []).includes(expected.grammaticalCase)))
        .map(candidate => ({
          token: head, candidate,
          phrase: {
            preposition,
            modifiers: prefix.filter(token => token.surface.toLocaleLowerCase("ru") !== preposition)
              .map(token => ({ surface: token.surface, span: token.span ? { ...token.span } : null })),
            sourceSpan: words[0].span && head.span
              ? { start: words[0].span.start, end: head.span.end } : null
          }
        }));
    }

    function applyArgumentToExecution(intent, suppliedArgument) {
      const role = suppliedArgument.role;
      const action = intent.action;
      const rawValue = suppliedArgument.value;
      let args = { ...(intent.execution?.args || {}) };
      if (action === "move_to" && role === "destination"
        && rawValue && typeof rawValue === "object"
        && Number.isSafeInteger(rawValue.x) && Number.isSafeInteger(rawValue.y)) {
        args = { x: rawValue.x, y: rawValue.y };
      } else if (action === "go_to_location" && role === "location" && typeof rawValue === "string") {
        args = { ...args, name: rawValue };
      } else if (action === "save_location" && role === "name" && typeof rawValue === "string") {
        args = { ...args, name: rawValue };
      } else {
        return intent.execution || null;
      }
      return { ...(intent.execution || {}), action: intent.execution?.action || action, args };
    }

    async function resolve({ text, intent, context, pendingPromptResponse, pendingPrompt, tokens, discourse, options = {} } = {}) {
      const followUp = options.isolatedKnowledgeAnalysis
        ? null : (conversationMemory?.resolveFollowUp?.(text) || null);
      const reference = followUp?.resolvedReference || null;
      const unresolvedReferences = followUp?.unresolvedReferences || [];
      let contextualIntent = reference && intent.action === "retrieve_knowledge"
        ? {
            ...intent,
            id: "knowledge-query:contextual",
            arguments: [
              ...(Array.isArray(intent.arguments) ? intent.arguments : []),
              {
                role: "about", value: reference.entity,
                resolution: { method: reference.source || "dialogue-memory", sourceTurn: reference.sourceTurn || null }
              }
            ],
            context: { ...(intent.context || {}), referenceResolved: true, topic: followUp?.topic || context.topic || null }
          }
        : unresolvedReferences.length && intent.action === "retrieve_knowledge"
          ? { ...intent, context: { ...(intent.context || {}), referenceResolved: false, unresolvedReferences } }
          : intent;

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
        const explicitValue = expected ? buildExplicitSlotValue(text, pendingTask, expected) : null;
        const nounCandidates = expected && !explicitValue ? buildNounCandidates(tokens, expected) : [];
        const checkedCandidates = expected && !explicitValue
          ? await resolveArgumentConstraint(pendingTask, expected, nounCandidates) : [];
        const compatibleCandidates = checkedCandidates.filter(item =>
          ["compatible", "not-constrained"].includes(item.compatibility.status));
        const hasConstraint = checkedCandidates.some(item => item.compatibility.status !== "not-constrained");
        const selected = compatibleCandidates.length === 1
          && (hasConstraint || nounCandidates.length === 1) ? compatibleCandidates[0] : null;
        let suppliedArgument = explicitValue;

        if (selected) {
          const { token, candidate, compatibility, phrase } = selected;
          suppliedArgument = {
            role: expected.role,
            value: {
              lemma: candidate.lemma,
              surface: cleanReply(text) || token.surface,
              partOfSpeech: "noun"
            },
            grammaticalCase: expected.grammaticalCase || null,
            sourceSpan: phrase?.sourceSpan || (token.span ? { ...token.span } : null),
            semanticCompatibility: compatibility,
            provenance: { origin: "conversation", speaker: "user", turnId: options.turnId || null, status: "user-provided" }
          };
        }

        if (suppliedArgument) {
          suppliedArgument.provenance = {
            ...(suppliedArgument.provenance || {}),
            turnId: options.turnId || suppliedArgument.provenance?.turnId || null
          };
          const taskArguments = [
            ...(pendingTask.arguments || []).filter(item => item.role !== expected.role),
            suppliedArgument
          ];
          const requiredArguments = (pendingTask.requiredArguments || []).map(item => ({ ...item }));
          const suppliedRoles = new Set(taskArguments.map(item => item.role));
          const missingArguments = requiredArguments.filter(item =>
            item.required !== false && !suppliedRoles.has(item.role));
          const baseIntent = pendingTask.intent || intent;
          const updatedIntent = {
            ...baseIntent,
            arguments: taskArguments,
            requiredArguments,
            missingArguments,
            execution: applyArgumentToExecution(baseIntent, suppliedArgument) || baseIntent.execution || null,
            status: missingArguments.length ? "incomplete" : "resolved"
          };
          contextualIntent = updatedIntent;
          discourse.speechAct = "Directive";
          discourse.function = "command";
          discourse.target = "assistant";
          discourse.requiresResponse = true;
          discourse.contextRelation = "answer-to-pending-question";
          discourse.linkedTurn = pendingPrompt.turnTimestamp;
          taskResolution = {
            id: pendingTask.id,
            status: missingArguments.length ? "incomplete" : "ready",
            filledArgument: suppliedArgument,
            arguments: taskArguments,
            requiredArguments,
            missingArguments,
            sourceTurn: pendingTask.sourceTurn || null,
            compatibility: suppliedArgument.semanticCompatibility || { status: "not-constrained" }
          };
          conversationMemory.setPendingTask?.({
            ...pendingTask,
            intent: updatedIntent,
            arguments: taskArguments,
            requiredArguments,
            missingArguments,
            status: missingArguments.length ? "awaiting-argument" : "ready",
            promptTurn: null,
            promptArgumentRole: missingArguments[0]?.role || null
          });
        } else {
          const statuses = checkedCandidates.map(item => item.compatibility);
          const priority = ["ambiguous", "incompatible", "unresolved"];
          const compatibilityStatus = priority.find(status => statuses.some(item => item.status === status)) || "unresolved";
          const compatibility = {
            status: compatibilityStatus,
            candidates: statuses,
            expectedRole: expected?.role || null,
            action: pendingTask.action || pendingTask.intent?.action || null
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
            id: pendingTask.id,
            status: compatibilityStatus,
            arguments: retainedIntent.arguments,
            requiredArguments: retainedIntent.requiredArguments,
            missingArguments: retainedIntent.missingArguments,
            sourceTurn: pendingTask.sourceTurn || null,
            compatibility
          };
        }
      }

      return { contextualIntent, reference, unresolvedReferences, pendingTask, taskResolution };
    }

    function commitPromptResponse({ pendingPromptResponse, pendingPrompt, latestTurn, discourse }) {
      if (pendingPromptResponse) {
        conversationMemory.resolvePendingPrompt?.({
          promptTimestamp: pendingPrompt.turnTimestamp,
          responseTurn: latestTurn?.timestamp,
          relation: discourse.contextRelation
        });
      }
    }

    return Object.freeze({ resolve, commitPromptResponse });
  }

  root.SemanticDialogueResolution = Object.freeze({ create: createSemanticDialogueResolution });
})();
