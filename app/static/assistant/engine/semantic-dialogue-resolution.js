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

    // Grammar owns NP structure and agreement. The task contract only
    // constrains the resulting case and preposition; it does not parse words.
    async function buildNounCandidates(tokens, expected, sharedPreposition = null) {
      const parser = window.KnowcraftAssistant?.syntaxParser;
      if (typeof parser?.parseNominalFragment !== "function") return [];
      const phrases = await parser.parseNominalFragment(tokens, { sharedPreposition });
      const allowed = expected?.prepositions || expected?.allowedPrepositions;
      return phrases.filter(item =>
        (!expected?.grammaticalCase || item.grammaticalCase === expected.grammaticalCase)
        && (!Array.isArray(allowed) || !allowed.length || allowed.includes(item.phrase.preposition))
      );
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
        ? null : (conversationMemory?.resolveFollowUp?.(text, context) || null);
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
        // Lists are accepted only for explicitly plural slots. Each member
        // must resolve independently; never pick one member from a list.
        const groups = [];
        let invalidList = false;
        if (expected && !explicitValue) {
          const words = (Array.isArray(tokens) ? tokens : [])
            .filter(t => t?.surface && !/^[\p{P}\p{S}]+$/u.test(t.surface));
          let group = [];
          for (const token of words) {
            const conjunction = (token.candidates || []).some(c => c.partOfSpeech === "conjunction")
              && /^(?:и|или)$/iu.test(token.surface);
            if (conjunction) {
              if (!expected.multiple || token.surface.toLocaleLowerCase("ru") !== "и" || !group.length) {
                groups.length = 0; group = []; invalidList = true; break;
              }
              groups.push(group); group = [];
            } else group.push(token);
          }
          if (group.length) groups.push(group);
          else if (groups.length) invalidList = true;
          if (invalidList) groups.length = 0;
        }
        const checkedGroups = [];
        let sharedPreposition = null;
        for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
          const group = groups[groupIndex];
          const candidates = await buildNounCandidates(group, expected, sharedPreposition);
          const checked = await resolveArgumentConstraint(pendingTask, expected, candidates);
          checkedGroups.push(checked);
          if (groupIndex === 0) {
            const prepositions = [...new Set(checked
              .filter(item => ["compatible", "not-constrained"].includes(item.compatibility.status))
              .map(item => item.phrase?.preposition).filter(Boolean))];
            if (prepositions.length === 1) sharedPreposition = prepositions[0];
          }
        }
        const checkedCandidates = checkedGroups.flat();
        const selectedGroups = checkedGroups.map(items => {
          const compatible = items.filter(item =>
            ["compatible", "not-constrained"].includes(item.compatibility.status));
          // Morphological variants with the same lemma and concept are one
          // semantic candidate, not multiple independent answers.
          const distinct = new Map();
          for (const item of compatible) {
            // A shared lemma does not make different grammatical readings
            // equivalent: modifiers, number and prepositions can change the
            // argument. Collapse only identical grammar-owned structures.
            const key = JSON.stringify([
              item.candidate.lemma,
              item.compatibility.conceptId || null,
              item.grammaticalCase || null,
              item.phrase?.preposition || null,
              item.phrase?.tree || null
            ]);
            if (!distinct.has(key)) distinct.set(key, item);
          }
          return distinct.size === 1 ? [...distinct.values()][0] : null;
        });
        let suppliedArgument = explicitValue;
        let coordinatedPhrase = null;
        if (!suppliedArgument && expected?.multiple && selectedGroups.length > 1
          && selectedGroups.every(Boolean)) {
          const grammar = window.KnowcraftAssistant?.russianGrammar;
          const members = selectedGroups.map(item => item.phrase?.tree).filter(Boolean);
          const coordinatedNP = members.length === selectedGroups.length
            ? grammar?.mkConjNP?.(members, "и") : null;
          if (coordinatedNP) {
            const preposition = selectedGroups[0].phrase?.preposition || null;
            const ppPrep = preposition ? grammar.mkPrep?.(preposition, coordinatedNP.grammaticalCase) : null;
            const ppTree = preposition ? (ppPrep && grammar.mkPP?.(ppPrep, coordinatedNP)) : null;
            if (!preposition || ppTree) {
              coordinatedPhrase = {
                category: preposition ? "PP" : "NP",
                conjunction: "и",
                preposition,
                tree: coordinatedNP,
                ppTree,
                members: selectedGroups.map(item => item.phrase),
                sourceSpan: groups[0][0]?.span && groups[groups.length - 1].at(-1)?.span
                  ? { start: groups[0][0].span.start, end: groups[groups.length - 1].at(-1).span.end }
                  : null
              };
            }
          }
        }
        if (!suppliedArgument && selectedGroups.length && selectedGroups.every(Boolean)
          && (selectedGroups.length === 1 || !expected?.multiple || coordinatedPhrase)) {
          const values = selectedGroups.map(({ token, candidate, compatibility, phrase }) => ({
            value: {
              lemma: candidate.lemma,
              surface: phrase?.sourceSpan
                ? String(text || "").slice(phrase.sourceSpan.start, phrase.sourceSpan.end)
                : token.surface,
              partOfSpeech: "noun",
              phrase: phrase || null
            },
            sourceSpan: phrase?.sourceSpan || (token.span ? { ...token.span } : null),
            semanticCompatibility: compatibility
          }));
          const single = values[0];
          suppliedArgument = {
            role: expected.role,
            value: expected.multiple ? values.map(item => item.value) : single.value,
            grammaticalCase: expected.grammaticalCase || null,
            sourceSpan: expected.multiple ? null : single.sourceSpan,
            semanticCompatibility: expected.multiple
              ? { status: "compatible", members: values.map(item => item.semanticCompatibility) }
              : single.semanticCompatibility,
            ...(coordinatedPhrase ? { phrase: coordinatedPhrase } : {}),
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
