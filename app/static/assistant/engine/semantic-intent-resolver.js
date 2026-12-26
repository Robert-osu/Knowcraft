/*
 * Семантическое разрешение игровых действий и построение intent-контрактов.
 * Сопоставляет лексические действия с заранее заданными игровыми концепциями,
 * проверяет типизированные аргументы и формирует декларативный intent.
 * Не выполняет действия и не создаёт самостоятельные источники знаний.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSemanticIntentResolver({
    morphologyEngine, fetcher, reportWarning = () => {}
  } = {}) {
    if (!morphologyEngine || typeof morphologyEngine.getLexicalEntry !== "function"
      || typeof fetcher !== "function" || typeof reportWarning !== "function") {
      throw new Error("Semantic intent resolver dependencies are incomplete.");
    }

      let gameConceptsPromise = null;
    
      async function loadGameConcepts() {
        if (!gameConceptsPromise) {
          gameConceptsPromise = fetcher("/static/assistant/knowledge/game-concepts.json?v=agent-actions-2", {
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
    
      function candidatesWithFeature(candidates, key, value) {
        return (candidates || []).flatMap(candidate => {
          const variants = candidate?.features?.variants;
          const bundles = Array.isArray(variants) && variants.length
            ? variants : [candidate?.features || {}];
          return bundles.filter(features => features[key] === value).map((features,index) => ({
            ...candidate,
            id: String(candidate.id || "candidate") + ":feature:" + key + ":" + index,
            features: { ...features }
          }));
        });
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
          ? await morphologyEngine.getLexicalEntry(predicateLemma, "verb") : null;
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
        const lexical = await morphologyEngine.getLexicalEntry(candidate.lemma, "verb");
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
    
    
      async function detectTransitiveGameDirective(tokens, syntax) {
        if (!Array.isArray(tokens) || !tokens.length
          || syntax?.status !== "built"
          || syntax.scope !== "transitive-imperative-with-direct-object"
          || syntax.predicate?.mood !== "imperative"
          || syntax.object?.partOfSpeech !== "noun"
          || !syntax.object?.span) return null;

        const verbMatches = tokens.flatMap(token => candidatesWithFeature(token.candidates, "form", "imperative")
          .filter(candidate => candidate.partOfSpeech === "verb"
            && normalizeConceptLabel(candidate.lemma) === normalizeConceptLabel(syntax.predicate.lemma))
          .map(candidate => ({ token, candidate })));
        if (verbMatches.length !== 1) return null;

        const objectToken = tokens.find(token =>
          token.span?.start === syntax.object.span.start
          && token.span?.end === syntax.object.span.end);
        if (!objectToken) return null;
        const objectCandidates = (objectToken.candidates || []).filter(candidate =>
          candidate.partOfSpeech === "noun"
          && normalizeConceptLabel(candidate.lemma) === normalizeConceptLabel(syntax.object.lemma));
        if (objectCandidates.length !== 1) return null;

        const concepts = await loadGameConcepts();
        const { token: verbToken, candidate: verbCandidate } = verbMatches[0];
        const gameAction = await resolveGameAction(verbCandidate, verbToken, concepts);
        if (!gameAction || gameAction.action !== "mine") return null;

        const actionConcept = concepts.find(concept =>
          concept.type === "action" && concept.command_action === gameAction.action);
        const constraint = (actionConcept?.argument_constraints || []).find(item =>
          ["object", "target", "patient"].includes(item.role));
        const allowedTargets = new Set(
          constraint?.allowed_concepts || actionConcept?.target_concepts || []
        );
        const objectLabels = new Set([
          normalizeConceptLabel(objectCandidates[0].lemma),
          normalizeConceptLabel(objectToken.surface)
        ].filter(Boolean));
        const matchedTargets = concepts.filter(concept => allowedTargets.has(concept.id)
          && [concept.id, concept.name, ...(concept.aliases || [])]
            .some(label => objectLabels.has(normalizeConceptLabel(label))));
        if (matchedTargets.length !== 1) return null;

        const target = matchedTargets[0];
        const resourceType = target.resource_type;
        if (!["crystal", "rock"].includes(resourceType)) return null;
        return {
          ...gameAction,
          target: target.id,
          resourceTypes: [resourceType],
          arguments: [{
            role: "object",
            value: target.id,
            conceptId: target.id,
            source: "gf-rgl-direct-object-concept",
            sourceSpan: { ...syntax.object.span }
          }],
          requiredArguments: [{ role: "object", required: true }],
          missingArguments: [],
          status: "resolved",
          resolution: {
            method: "gf-rgl-transitive-object",
            verb: gameAction.resolution,
            targetConcept: target.id,
            resourceType,
            syntaxConstruction: syntax.construction
          }
        };
      }

      async function detectAgentDirective(parses, tokens) {
        if (!Array.isArray(parses) || !Array.isArray(tokens) || !tokens.length) return null;
        const candidates = parses.filter(parse => parse?.tree?.category === "Imp"
          && parse.agentDirective && !(parse.unconsumedTokenIndexes || []).length);
        if (!candidates.length) return null;
        const signature = parse => JSON.stringify({
          lemma: parse.verbGroups?.[0]?.lemma,
          action: parse.agentDirective.action,
          arguments: parse.agentDirective.arguments,
          missingArguments: parse.agentDirective.missingArguments
        });
        if (new Set(candidates.map(signature)).size !== 1) return null;
        const parse = candidates[0];
        const first = tokens[parse.verbGroups?.[0]?.tokenIndex ?? 0];
        const imperativeCandidates = candidatesWithFeature(first?.candidates, "form", "imperative")
          .filter(candidate => candidate.partOfSpeech === "verb");
        if (imperativeCandidates.length !== 1
          || imperativeCandidates[0].lemma !== parse.verbGroups?.[0]?.lemma) return null;
        const verb = imperativeCandidates[0];
        const lexical = await morphologyEngine.getLexicalEntry(verb.lemma, "verb");
        if (lexical?.agentAction?.action !== parse.agentDirective.lexicalAction) return null;
        const action = parse.agentDirective.action;
        const concepts = await loadGameConcepts();
        const concept = concepts.find(item => item.type === "action" && item.command_action === action);
        if (!concept) return null;
        const argumentsList = (parse.agentDirective.arguments || []).map(argument => ({
          role: argument.role,
          value: argument.value,
          source: "syntax-grammar-role",
          sourceSpan: {
            start: tokens[argument.tokenStart]?.span?.start ?? null,
            end: tokens[argument.tokenEnd]?.span?.end ?? null
          }
        }));
        const args = {};
        for (const argument of parse.agentDirective.arguments || []) {
          if (argument.role === "destination") {
            const x = Number(argument.value?.x), y = Number(argument.value?.y);
            if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) return null;
            args.x = x;
            args.y = y;
          } else if (argument.role === "location" || argument.role === "name") {
            const name = String(argument.role === "name" || argument.tokenStart !== argument.tokenEnd
              ? argument.value : (argument.lemma || argument.value) || "").trim();
            if (!name) return null;
            args.name = name;
          }
        }
        const requiredArguments = Array.isArray(concept.required_arguments)
          ? concept.required_arguments.map(item => ({ ...item })) : [];
        const suppliedRoles = new Set(argumentsList.map(item => item.role));
        const missingArguments = requiredArguments.filter(item => item.required !== false
          && !suppliedRoles.has(item.role));
        for (const missing of parse.agentDirective.missingArguments || []) {
          if (!missingArguments.some(item => item.role === missing.role)) {
            missingArguments.push({ ...missing, required: true });
          }
        }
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
            method: "syntax-tree-agent-argument-resolution",
            lexicalAction: parse.agentDirective.lexicalAction,
            conceptId: concept.id,
            construction: parse.agentDirective.construction,
            syntaxParseId: parse.id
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
        const candidates = candidatesWithFeature(token.candidates, "form", "imperative")
          .filter(candidate => candidate.partOfSpeech === "verb");
        if (!candidates.length) return null;
        let concepts = [];
        try {
          concepts = await loadGameConcepts();
        } catch (error) {
          reportWarning("[Knowcraft semantic core] Game concepts unavailable; using only explicit lexical bindings:", error);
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
    
      async function detectCoordinatedDirective(parses, tokens, correctedText) {
        const candidates = (Array.isArray(parses) ? parses : [])
          .filter(parse => parse?.tree?.category === "Imp"
            && Array.isArray(parse.verbGroups) && parse.verbGroups.length >= 2
            && !(parse.unconsumedTokenIndexes || []).length);
        if (!candidates.length) return null;
        const signature = parse => JSON.stringify(parse.verbGroups.map(group => ({
          lemma: group.lemma,
          tokenIndex: group.tokenIndex,
          consumedTokenIndexes: group.consumedTokenIndexes
        })));
        const signatures = new Set(candidates.map(signature));
        const parse = candidates[0];
        const groupsAgree = signatures.size === 1;
        const concepts = await loadGameConcepts();
        const steps = [];
        const source = String(correctedText || "");
        for (let part = 0; part < parse.verbGroups.length; part++) {
          const group = parse.verbGroups[part];
          const indexes = [...new Set(group.consumedTokenIndexes || [])]
            .filter(index => Number.isInteger(index) && index >= 0 && index < tokens.length)
            .sort((left, right) => left - right);
          const selectedTokens = indexes.map(index => tokens[index]);
          const first = tokens[group.tokenIndex];
          const imperative = candidatesWithFeature(first?.candidates, "form", "imperative")
            .filter(candidate => candidate.partOfSpeech === "verb"
              && normalizeConceptLabel(candidate.lemma) === normalizeConceptLabel(group.lemma));
          if (!groupsAgree || !first || imperative.length !== 1 || !indexes.includes(group.tokenIndex)) {
            steps.push({
              schema: "knowcraft.intent", version: 1,
              id: "directive:sequence:" + part, status: "unresolved", action: null,
              predicate: { lemma: group.lemma, partOfSpeech: "verb", mood: "imperative",
                sourceSpan: first?.span ? { ...first.span } : null },
              arguments: [], requiredArguments: [], missingArguments: [],
              certainty: { level: "low", reasons: ["coordinated-syntax-alternatives-disagree"] }
            });
            continue;
          }
          const startOffset = Number(first.span?.start);
          const last = selectedTokens[selectedTokens.length - 1];
          const endOffset = Number(last?.span?.end);
          if (!Number.isInteger(startOffset) || !Number.isInteger(endOffset) || endOffset < startOffset) {
            steps.push({
              schema: "knowcraft.intent", version: 1,
              id: "directive:sequence:" + part, status: "unresolved", action: null,
              predicate: { lemma: group.lemma, partOfSpeech: "verb", mood: "imperative" },
              arguments: [], requiredArguments: [], missingArguments: [],
              certainty: { level: "low", reasons: ["invalid-syntax-source-span"] }
            });
            continue;
          }
          const segmentText = source.slice(startOffset, endOffset);
          const localTokens = selectedTokens.map(token => ({
            ...token,
            span: {
              ...token.span,
              start: token.span.start - startOffset,
              end: token.span.end - startOffset
            }
          }));
          let directive = await detectAgentDirective(localTokens, segmentText);
          if (!directive) {
            const gameAction = await resolveGameAction(imperative[0], localTokens[0], concepts);
            if (gameAction?.ambiguous) {
              steps.push({
                schema: "knowcraft.intent", version: 1,
                id: "directive:sequence:" + part, status: "unresolved", action: null,
                predicate: { lemma: group.lemma, partOfSpeech: "verb", mood: "imperative",
                  sourceSpan: { start: startOffset, end: endOffset } },
                arguments: [], requiredArguments: [], missingArguments: [],
                certainty: { level: "low", reasons: ["ambiguous-action-semantic-frame"] }
              });
              continue;
            }
            if (gameAction?.action === "mine") {
              const actionConcept = concepts.find(item => item.type === "action" && item.command_action === "mine");
              const allowedTargets = new Set(actionConcept?.target_concepts || []);
              const semanticTokens = localTokens.filter(token =>
                !/^[.!?？！…,:;]+$/u.test(String(token.surface || "")));
              const targetConcepts = concepts.filter(concept => allowedTargets.has(concept.id)
                && semanticTokens.slice(1).some(token => (token.candidates || []).some(candidate =>
                  ["noun", "pronoun"].includes(candidate.partOfSpeech)
                  && [concept.id, concept.name, ...(concept.aliases || [])]
                    .some(label => normalizeConceptLabel(label) === normalizeConceptLabel(candidate.lemma)
                      || normalizeConceptLabel(label) === normalizeConceptLabel(token.surface)))));
              const unmatchedTail = semanticTokens.slice(1).some(token =>
                !targetConcepts.some(concept => (token.candidates || []).some(candidate =>
                  ["noun", "pronoun"].includes(candidate.partOfSpeech)
                  && [concept.id, concept.name, ...(concept.aliases || [])]
                    .some(label => normalizeConceptLabel(label) === normalizeConceptLabel(candidate.lemma)
                      || normalizeConceptLabel(label) === normalizeConceptLabel(token.surface)))));
              if (!unmatchedTail && targetConcepts.length <= 1) {
                const target = targetConcepts[0] || null;
                const resourceTypes = target
                  ? target.id === "crystal-cluster" ? ["crystal"]
                    : target.id === "stone-cliff" ? ["rock"] : []
                  : gameAction.resourceTypes;
                if (resourceTypes.length) directive = {
                  ...gameAction,
                  resourceTypes,
                  target: target?.id || gameAction.target || "nearest",
                  arguments: target ? [{ role: "object", value: target.id,
                    conceptId: target.id, source: "game-concept-alias" }]
                    : [{ role: "target", value: "nearest", source: "default-target" }],
                  requiredArguments: [], missingArguments: [], status: "resolved",
                  resolution: { ...gameAction.resolution, targetConcept: target?.id || null }
                };
              }
            }
          }
          if (!directive) {
            steps.push({
              schema: "knowcraft.intent", version: 1,
              id: "directive:sequence:" + part, status: "unresolved", action: null,
              predicate: { lemma: group.lemma, partOfSpeech: "verb", mood: "imperative",
                sourceSpan: { start: startOffset, end: endOffset } },
              arguments: [], requiredArguments: [], missingArguments: [],
              certainty: { level: "low", reasons: ["imperative-action-semantic-frame-unresolved"] }
            });
            continue;
          }
          const action = directive.action;
          const isMining = action === "mine";
          const args = isMining
            ? { types: [...directive.resourceTypes] }
            : { ...(directive.args || {}) };
          const requiredArguments = [...(directive.requiredArguments || [])];
          const missingArguments = [...(directive.missingArguments || [])];
          steps.push({
            schema: "knowcraft.intent",
            version: 1,
            id: "directive:sequence:" + part + ":" + action,
            status: directive.status || (missingArguments.length ? "incomplete" : "resolved"),
            action,
            predicate: {
              lemma: directive.lemma || group.lemma,
              partOfSpeech: "verb",
              mood: "imperative",
              surface: directive.surface || first.surface,
              sourceSpan: directive.sourceSpan
                ? { start: directive.sourceSpan.start + startOffset, end: directive.sourceSpan.end + startOffset }
                : { start: startOffset, end: endOffset }
            },
            arguments: isMining ? (directive.arguments || [{ role: "target", value: directive.target }])
              : (directive.arguments || []),
            requiredArguments,
            missingArguments,
            execution: { action, args },
            grammar: { status: "built", category: "VP",
              construction: directive.resolution?.construction || "coordinated-imperative-vp" },
            semanticResolution: directive.resolution || null,
            certainty: {
              level: missingArguments.length ? "medium" : "high",
              reasons: [directive.resolution?.method || "semantic-frame-match",
                "predicate-and-complements-from-syntax-parse"]
            }
          });
        }
        const unresolved = steps.some(step => step.status === "unresolved" || !step.action);
        const incomplete = steps.some(step => step.status === "incomplete" || step.missingArguments.length);
        const status = unresolved ? "unresolved" : incomplete ? "incomplete" : "resolved";
        return {
          schema: "knowcraft.intent",
          version: 1,
          id: "directive:sequence:" + steps.map(step => step.id).join("|"),
          status,
          action: "execute_action_sequence",
          predicate: {
            lemma: "coordinate",
            partOfSpeech: "verb",
            mood: "imperative",
            sourceSpan: { start: tokens[0]?.span?.start ?? 0,
              end: tokens[tokens.length - 1]?.span?.end ?? source.length }
          },
          arguments: steps.map((step, index) => ({
            role: "action-" + (index + 1), value: step.id, action: step.action
          })),
          requiredArguments: [{ role: "steps", required: true }],
          missingArguments: incomplete || unresolved ? [{ role: "steps", required: true,
            reason: unresolved ? "unresolved-action-in-sequence" : "incomplete-action-in-sequence" }] : [],
          execution: { action: "execute_action_sequence", args: { steps } },
          steps,
          grammar: {
            status: "built",
            category: "Imp",
            construction: "coordinated-imperative-vp",
            parseId: parse.id,
            connector: "и"
          },
          certainty: {
            level: status === "resolved" ? "high" : "medium",
            reasons: ["each-predicate-resolved-from-complete-syntax-parse",
              "all-actions-retained-in-source-order"]
          }
        };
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
            arguments: gameDirective.arguments?.length
              ? gameDirective.arguments
              : isMining
                ? [{ role: "target", value: gameDirective.target }]
                : [],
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
          const imperativeCandidates = tokens.flatMap(token => candidatesWithFeature(token.candidates, "form", "imperative")
            .filter(candidate => candidate.partOfSpeech === "verb")
            .map(candidate => ({ token, candidate })));
          if (imperativeCandidates.length === 1) {
            const { token, candidate } = imperativeCandidates[0];
            const lexicalVerb = await morphologyEngine.getLexicalEntry(candidate.lemma, "verb");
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

    return Object.freeze({
      loadGameConcepts, resolveArgumentConstraint, detectAgentDirective,
      detectStandaloneStopDirective, detectStandaloneGameDirective, detectTransitiveGameDirective, detectCoordinatedDirective, buildIntentContract
    });
  }
  root.SemanticIntentResolver = Object.freeze({ create: createSemanticIntentResolver });
})();
