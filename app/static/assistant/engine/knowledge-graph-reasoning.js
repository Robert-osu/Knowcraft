(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createKnowledgeGraphReasoning = function createKnowledgeGraphReasoning({
    loadRelationSemantics,
    reportDegraded
  }) {
      async function retrieveGraphCandidates(question, knowledge) {
        if (typeof fetch !== "function") return null;
        const requestGraph = async query => {
          const response = await fetch("/api/knowledge-graph/query", {
            method: "POST", credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query, limit: 60, depth: 2, include_unverified: false })
          });
          if (!response.ok) throw new Error("Knowledge graph query failed: " + response.status);
          return response.json();
        };
        const mergeGraph = (target, incoming) => {
          const mergeRecords = (primary, secondary) => {
            const records = new Map();
            for (const item of [...(Array.isArray(primary) ? primary : []),
              ...(Array.isArray(secondary) ? secondary : [])]) {
              if (item?.id) records.set(item.id, item);
            }
            return [...records.values()];
          };
          const beforeFacts = (target.facts || []).length;
          const beforeRelations = (target.relations || []).length;
          target.nodes = mergeRecords(target.nodes, incoming.nodes);
          target.facts = mergeRecords(target.facts, incoming.facts);
          target.relations = mergeRecords(target.relations, incoming.relations);
          target.matched_nodes = mergeRecords(target.matched_nodes, incoming.matched_nodes);
          return {
            addedFactIds: (target.facts || []).filter(item =>
              !(incoming._knownFactIds || []).includes(item.id)).map(item => item.id),
            addedFacts: Math.max(0, target.facts.length - beforeFacts),
            addedRelations: Math.max(0, target.relations.length - beforeRelations)
          };
        };
        try {
          const rawQuestion = String(question || "").trim();
          const normalized = rawQuestion.toLocaleLowerCase("ru").replace(/ё/g, "е");
          const identityQuestion = /(?:кто\s+ты|кто\s+такая|кто\s+такой|твоя\s+роль|твоя\s+задача)/u.test(normalized);
          const graph = await requestGraph(identityQuestion ? rawQuestion + " Комплекс" : rawQuestion);
          const research = {
            attempted: false,
            queryCount: 1,
            focusNodeIds: (graph.matched_nodes || []).map(node => node.id).filter(Boolean),
            addedFactCount: 0,
            addedRelationCount: 0,
            steps: [{
              stage: "initial-question",
              query: rawQuestion,
              matchedNodeIds: (graph.matched_nodes || []).map(node => node.id).filter(Boolean),
              discoveredFactIds: (graph.facts || []).map(fact => fact.id).filter(Boolean)
            }]
          };
          const initialNames = [...new Set((graph.matched_nodes || [])
            .map(node => String(node.name || "").trim()).filter(Boolean))].slice(0, 4);
          if (initialNames.length) {
            research.attempted = true;
            const focusedQuery = [
              ...initialNames,
              "подтверждающие и опровергающие свидетельства",
              "источники и происхождение",
              "метод получения и дата"
            ].join(" ");
            try {
              const additional = await requestGraph(focusedQuery);
              research.queryCount += 1;
              const knownFactIds = new Set((graph.facts || []).map(item => item.id));
              const knownRelationIds = new Set((graph.relations || []).map(item => item.id));
              const merged = mergeGraph(graph, additional);
              const addedFactIds = (graph.facts || []).map(item => item.id)
                .filter(id => !knownFactIds.has(id));
              const addedRelationIds = (graph.relations || []).map(item => item.id)
                .filter(id => !knownRelationIds.has(id));
              research.addedFactCount += addedFactIds.length;
              research.addedRelationCount += addedRelationIds.length;
              research.steps.push({
                stage: "evidence-facets",
                query: focusedQuery,
                seedNodeIds: research.focusNodeIds,
                matchedNodeIds: (additional.matched_nodes || []).map(node => node.id).filter(Boolean),
                discoveredFactIds: addedFactIds,
                discoveredRelationIds: addedRelationIds
              });
            } catch (error) {
              console.warn("[Knowcraft assistant] Focused evidence research unavailable:", error);
              research.steps.push({ stage: "evidence-facets", status: "failed" });
            }
          }
    
          // Prioritize research directions from the evidence already present.
          // This is a search heuristic, not a truth or reliability score.
          const evidenceSignals = (graph.facts || []).reduce((signals, fact) => {
            const source = fact.source || {};
            const context = fact.context || {};
            const stance = String(source.stance || source.evidence_stance
              || context.stance || context.evidence_stance || "").toLowerCase();
            if (["refutes", "refute", "against", "contradicts"].includes(stance)) signals.refutations += 1;
            if (["supports", "support", "for", "confirms"].includes(stance)) signals.supports += 1;
            if (String(fact.predicate || "").toLowerCase() === "causes") signals.causalFacts += 1;
            return signals;
          }, { supports: 0, refutations: 0, causalFacts: 0 });
          const researchDirections = [
            {
              stage: "alternative-explanations",
              terms: ["альтернативные объяснения", "возможные опровержения", "контрсвидетельства"],
              priority: (evidenceSignals.refutations === 0 ? 3 : 0)
                + (evidenceSignals.supports > evidenceSignals.refutations ? 1 : 0),
              priorityReason: evidenceSignals.refutations === 0
                ? "no-explicit-refuting-evidence-in-current-result"
                : "compare-alternative-explanations"
            },
            {
              stage: "causal-and-context-check",
              terms: ["причины и условия", "связанные последствия", "контекст и ограничения"],
              priority: evidenceSignals.causalFacts === 0 ? 2 : 0,
              priorityReason: evidenceSignals.causalFacts === 0
                ? "no-explicit-causal-facts-in-current-result"
                : "expand-causal-context"
            }
          ].sort((left, right) => right.priority - left.priority);
          research.directionPriorities = researchDirections.map(item => ({
            stage: item.stage, priority: item.priority, reason: item.priorityReason
          }));
          const exploredNodeIds = new Set(research.focusNodeIds);
          for (const direction of researchDirections) {
            const seeds = (graph.matched_nodes || [])
              .filter(node => node.id && String(node.name || "").trim()
                && !exploredNodeIds.has(node.id))
              .slice(0, 2);
            if (!seeds.length) {
              research.steps.push({
                stage: direction.stage, status: "skipped",
                reason: "no-unexplored-research-seeds", priority: direction.priority
              });
              continue;
            }
            const query = [...new Set(seeds.map(node => String(node.name).trim())
              .concat(direction.terms))].join(" ");
            try {
              const incoming = await requestGraph(query);
              research.queryCount += 1;
              const knownFactIds = new Set((graph.facts || []).map(item => item.id));
              const knownRelationIds = new Set((graph.relations || []).map(item => item.id));
              const knownNodeIds = new Set((graph.matched_nodes || []).map(item => item.id));
              mergeGraph(graph, incoming);
              const discoveredFactIds = (graph.facts || []).map(item => item.id)
                .filter(id => !knownFactIds.has(id));
              const discoveredRelationIds = (graph.relations || []).map(item => item.id)
                .filter(id => !knownRelationIds.has(id));
              const newlyMatchedNodeIds = (incoming.matched_nodes || [])
                .map(node => node.id).filter(id => id && !knownNodeIds.has(id));
              const marginalGain = discoveredFactIds.length
                + discoveredRelationIds.length + newlyMatchedNodeIds.length;
              research.addedFactCount += discoveredFactIds.length;
              research.addedRelationCount += discoveredRelationIds.length;
              for (const node of seeds) exploredNodeIds.add(node.id);
              for (const id of newlyMatchedNodeIds) exploredNodeIds.add(id);
              research.steps.push({
                stage: direction.stage,
                status: "completed",
                priority: direction.priority,
                priorityReason: direction.priorityReason,
                query,
                researchQuestions: seeds.map(node => ({
                  focusNodeId: node.id,
                  focusConcept: String(node.name || ""),
                  question: direction.stage === "alternative-explanations"
                    ? "Какие альтернативные объяснения или контрсвидетельства связаны с этим понятием?"
                    : "Какие причины, условия, последствия и ограничения связаны с этим понятием?",
                  candidateHypothesis: {
                    type: direction.stage,
                    statement: direction.stage === "alternative-explanations"
                      ? "В графе знаний могут существовать альтернативные объяснения или контрсвидетельства."
                      : "В графе знаний могут существовать дополнительные причинные связи или контекстные ограничения.",
                    status: discoveredFactIds.length || discoveredRelationIds.length
                      ? "evidence_retrieved_for_review" : "no_evidence_found_in_accessible_graph",
                    factIds: discoveredFactIds,
                    relationIds: discoveredRelationIds
                  }
                })),
                seedNodeIds: seeds.map(node => node.id),
                matchedNodeIds: (incoming.matched_nodes || []).map(node => node.id).filter(Boolean),
                newlyMatchedNodeIds,
                discoveredFactIds,
                discoveredRelationIds,
                marginalGain
              });
              if (marginalGain === 0) {
                research.stoppedEarly = true;
                research.stopReason = "no-new-facts-relations-or-concepts";
                research.steps.push({
                  stage: "research-stop",
                  status: "stopped",
                  reason: research.stopReason,
                  nextStage: researchDirections[researchDirections.indexOf(direction) + 1]?.stage || null
                });
                break;
              }
            } catch (error) {
              console.warn("[Knowcraft assistant] Iterative evidence research unavailable:", direction.stage, error);
              research.steps.push({ stage: direction.stage, status: "failed", priority: direction.priority });
            }
          }
          research.finalFactIds = (graph.facts || []).map(fact => fact.id).filter(Boolean);
          research.finalRelationIds = (graph.relations || []).map(relation => relation.id).filter(Boolean);
          return {
            graph,
            matchedNodeIds: (graph.matched_nodes || []).map(node => node.id),
            research
          };
        } catch (error) {
          console.warn("[Knowcraft assistant] Knowledge graph retrieval unavailable.", error);
          reportDegraded(error, "knowledge-graph-retrieval");
          return null;
        }
      }
    
      function graphOutgoing(graph, nodeId) {
        return (graph.relations || []).filter(relation =>
          relation.source_node_id === nodeId && relation.status === "verified"
        );
      }
    
      function graphPart(relation, nodes) {
        const node = nodes.get(relation.target_node_id);
        if (!node) return null;
        const metadata = node.metadata || {};
        const source = relation.source || {};
        const type = relation.type || "";
        const partOfSpeech = metadata.part_of_speech
          || (/:(?:modifier):/u.test(type) ? "adjective"
            : /:action_verb$/u.test(type) ? "verb"
              : metadata.lemma ? "noun" : "other");
        return {
          lemma: metadata.lemma || node.name,
          partOfSpeech,
          features: source.features || {},
          agreeWith: source.agree_with
        };
      }
    
      async function realizeGraphPhrase(relations, nodes, prefix) {
        const indexed = suffix => relations
          .filter(relation => relation.type.startsWith(prefix + suffix))
          .map(relation => ({
            relation,
            index: Number(relation.type.match(/:(\d+)$/u)?.[1] || 0)
          }))
          .sort((a, b) => a.index - b.index)
          .map(item => graphPart(item.relation, nodes))
          .filter(Boolean);
        const phraseTerms = indexed(":phrase_term:");
        if (phraseTerms.length) {
          const phrase = await root.morphologyEngine?.realizePhrase?.(phraseTerms);
          return String(phrase || phraseTerms.map(part => part.lemma).join(" "));
        }
        const modifiers = indexed(":modifier:");
        const headRelation = relations.find(relation => relation.type === prefix + ":head");
        const head = headRelation ? graphPart(headRelation, nodes) : null;
        const parts = [...modifiers, ...(head ? [head] : [])];
        if (parts.length) {
          const phrase = await root.morphologyEngine?.realizePhrase?.(parts);
          return String(phrase || parts.map(part => part.lemma).join(" "));
        }
        return "";
      }
    
      async function realizeGraphObject(objectNode, graph) {
        if (!objectNode) return "";
        const nodes = new Map((graph.nodes || []).map(node => [node.id, node]));
        const relations = graphOutgoing(graph, objectNode.id);
        const directPhrase = await realizeGraphPhrase(relations, nodes, "object");
        const purposePrefix = relations
          .map(relation => relation.type.match(/^(object:purpose(?::\d+)?):(?:phrase_term|head|modifier):?/u)?.[1])
          .find(Boolean);
        let purposePhrase = "";
        if (purposePrefix) {
          purposePhrase = await realizeGraphPhrase(relations, nodes, purposePrefix);
        }
        const purposePreposition = relations.find(relation => /:purpose(?::\d+)?:preposition$/u.test(relation.type));
        const purposePrepNode = purposePreposition ? nodes.get(purposePreposition.target_node_id) : null;
        const purposePrefixText = purposePrepNode?.metadata?.lemma || purposePrepNode?.name || "";
        
        const verbRelation = relations.find(relation => /:action_verb$/u.test(relation.type));
        const verb = verbRelation ? graphPart(verbRelation, nodes) : null;
        const containerRelation = relations.find(relation => /:container$/u.test(relation.type));
        const container = containerRelation ? graphPart(containerRelation, nodes) : null;
        const prepositionRelation = relations.find(relation => /:preposition$/u.test(relation.type));
        const preposition = prepositionRelation ? graphPart(prepositionRelation, nodes) : null;
    
        const participantPrefixes = [...new Set(relations
          .map(relation => relation.type.match(/^(object:participant:\d+):(?:head|modifier|phrase_term)/u)?.[1])
          .filter(Boolean))].sort();
        const participantPhrases = [];
        for (const prefix of participantPrefixes) {
          const phrase = await realizeGraphPhrase(relations, nodes, prefix);
          if (phrase) participantPhrases.push(phrase);
        }
    
        if (directPhrase) {
          const phrase = [directPhrase].filter(Boolean);
          if (purposePhrase) phrase.push([purposePrefixText, purposePhrase].filter(Boolean).join(" "));
          return phrase.join(" ");
        }
    
        const components = [];
        if (preposition?.lemma) components.push(preposition.lemma);
        if (container?.lemma) {
          const inflectedContainer = await root.morphologyEngine?.realizePhrase?.([container]);
          components.push(inflectedContainer || container.lemma);
        }
        if (objectNode.name && objectNode.name !== objectNode.id && !verb) components.push(objectNode.name);
        components.push(...participantPhrases);
        if (verb?.lemma) components.push(verb.lemma);
        if (purposePhrase) components.push([purposePrefixText, purposePhrase].filter(Boolean).join(" "));
        return components.join(" ").trim() || String(objectNode.name || "");
      }
    
      function normalizeQuestionText(value) {
        return String(value || "").toLocaleLowerCase("ru").replace(/ё/gu, "е")
          .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/gu, " ").trim();
      }
    
      let questionIntentPrototypesPromise = null;
    
      function dotProduct(left, right) {
        let score = 0;
        for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
          score += left[index] * right[index];
        }
        return score;
      }
    
      async function loadQuestionIntentPrototypes(registry) {
        if (questionIntentPrototypesPromise) return questionIntentPrototypesPromise;
        questionIntentPrototypesPromise = (async () => {
          if (typeof root.embedAssistantTexts !== "function") {
            throw new Error("Локальная модель эмбеддингов недоступна.");
          }
          const intents = (registry?.questionIntents || []).filter(item => Array.isArray(item.examples) && item.examples.length);
          const examples = intents.flatMap(item => item.examples.map(example => ({ intent: item, example })));
          if (!examples.length) return [];
          const vectors = await root.embedAssistantTexts(examples.map(item => item.example), "passage: ");
          return examples.map((item, index) => ({ ...item, vector: vectors[index] }));
        })().catch(error => {
          questionIntentPrototypesPromise = null;
          throw error;
        });
        return questionIntentPrototypesPromise;
      }
    
      async function identifyQuestionIntent(question, registry, dialogueContext = "") {
        const query = normalizeQuestionText(question);
        if (!query) return { intent: null, score: 0, margin: 0, method: "empty-question" };
        try {
          const prototypes = await loadQuestionIntentPrototypes(registry);
          if (prototypes.length) {
            const contextualQuery = dialogueContext
              ? String(question) + " Контекст предыдущего диалога: " + String(dialogueContext)
              : String(question);
            const vectors = await root.embedAssistantTexts([contextualQuery], "query: ");
            const ranked = (registry.questionIntents || []).map(intent => {
              const scores = prototypes.filter(item => item.intent.id === intent.id)
                .map(item => dotProduct(vectors[0], item.vector)).sort((a, b) => b - a);
              return {
                intent,
                score: scores.length ? scores[0] * 0.8 + (scores[1] || 0) * 0.2 : 0
              };
            }).sort((a, b) => b.score - a.score);
            const best = ranked[0];
            const second = ranked[1];
            const margin = best && second ? best.score - second.score : best?.score || 0;
            if (best && best.score >= 0.56 && margin >= 0.025) {
              return { intent: best.intent, score: best.score, margin, method: "e5-question-intent", secondScore: second?.score ?? null };
            }
            var semanticAssessment = {
              intent: null, score: best?.score || 0, margin,
              method: "e5-question-intent-ambiguous",
              candidateIntent: best?.intent?.id || null
            };
          }
        } catch (error) {
          console.warn("[Knowcraft assistant] Semantic question intent unavailable:", error);
          reportDegraded(error, "semantic-question-intent");
        }
    
        // Exact phrase matching is a degraded fallback, not the primary classifier.
        const intents = (registry?.questionIntents || [])
          .map(intent => ({
            intent,
            match: (intent.patterns || [])
              .map(pattern => normalizeQuestionText(pattern))
              .filter(pattern => pattern && query.includes(pattern))
              .sort((a, b) => b.length - a.length)[0] || ""
          }))
          .filter(item => item.match)
          .sort((a, b) => b.match.length - a.match.length);
        return intents.length
          ? { intent: intents[0].intent, score: 1, margin: 1, method: "exact-phrase-fallback" }
          : semanticAssessment || { intent: null, score: 0, margin: 0, method: "no-question-intent" };
      }
    
      function scoreFactForIntent(fact, intent, registry) {
        if (!intent) return 0;
        const definition = registry?.relations?.[fact.predicate] || {};
        const focus = new Set(definition.questionFocus || []);
        const meanings = new Set(intent.preferredMeanings || []);
        const roles = new Set(intent.preferredRoles || []);
        let score = 0;
        if (focus.has(intent.id)) score += 5;
        if (meanings.has(definition.meaning)) score += 4;
        if (roles.has(definition.subjectRole)) score += 2;
        if (roles.has(definition.objectRole)) score += 3;
        return score;
      }
    
      async function selectFactsForQuestion(question, facts, registry, dialogueContext = "") {
        const classification = await identifyQuestionIntent(question, registry, dialogueContext);
        const intent = classification.intent;
        if (!intent) {
          return { ...classification, facts: [], scores: [] };
        }
        const scored = facts.map(fact => ({
          fact,
          score: scoreFactForIntent(fact, intent, registry)
        }));
        const maximum = Math.max(0, ...scored.map(item => item.score));
        if (!maximum) return { ...classification, facts: [], scores: [] };
        const selected = scored.filter(item => item.score >= Math.max(3, maximum - 1));
        return {
          ...classification,
          facts: selected.map(item => item.fact),
          scores: selected.map(item => item.score)
        };
      }
    
      async function realizeRelation(predicate, subjectName, objectValue, firstPerson) {
        let registry = null;
        try {
          registry = await loadRelationSemantics();
        } catch (error) {
          console.warn("[Knowcraft assistant] Relation semantics unavailable:", error);
          reportDegraded(error, "relation-semantics-use");
          return null;
        }
        const definition = registry?.relations?.[predicate];
        const syntax = definition?.syntax;
        if (!syntax || !root.utterancePlanner?.realizeRelation) return null;
    
        const objectText = typeof objectValue === "string"
          ? objectValue
          : String(objectValue?.metadata?.lemma || objectValue?.name || objectValue?.id || "");
        if (!objectText) return null;
    
        const grammar = root.russianGrammar;
        let objectCase = "nominative";
        let subjectCase = "nominative";
        if (syntax.kind === "verb") {
          const verb = await grammar?.getVerb?.(syntax.verbLemma);
          if (!verb || verb.complements.length !== 1) return null;
          objectCase = verb.complements[0].case;
        } else if (syntax.kind === "relational-noun") {
          subjectCase = syntax.subjectCase || "genitive";
        }
        const object = await root.utterancePlanner.realizeConcept({
          name: objectText,
          grammar: objectValue?.grammar || objectValue?.metadata?.grammar
            || (objectValue?.metadata?.lemma ? { lemma: objectValue.metadata.lemma } : {}),
          agreement: objectValue?.agreement || objectValue?.metadata?.agreement || {},
          number: objectValue?.number || objectValue?.metadata?.number
        }, objectCase);
        if (!object) return null;
    
        const subject = await root.utterancePlanner.realizeConcept({
          name: firstPerson ? "Я" : subjectName,
          agreement: { person: firstPerson ? 1 : 3, number: "singular" }
        }, subjectCase);
        if (!subject) return null;
        const text = await root.utterancePlanner.realizeRelation({
          predicate,
          subject,
          object,
          punctuation: "."
        }, { relationSemantics: registry });
        if (!text) return null;
        return {
          text,
          meaning: definition.meaning || "unspecified",
          subjectRole: definition.subjectRole || null,
          objectRole: definition.objectRole || null,
          strategy: "semantic-syntax-generation"
        };
      }
    
      function resolveFactConflicts(facts, registry) {
        const functional = new Set(registry?.functionalPredicates || []);
        const groups = new Map();
        for (const fact of facts) {
          if (!functional.has(fact.predicate)) continue;
          const key = fact.subject?.id + "::" + fact.predicate;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(fact);
        }
        const conflicts = [];
        const blockedIds = new Set();
        for (const [key, items] of groups) {
          const values = new Set(items.map(item => item.object?.id).filter(Boolean));
          if (values.size < 2) continue;
          const [subjectNodeId, predicate] = key.split("::");
          const conflict = {
            subjectNodeId,
            predicate,
            factIds: items.map(item => item.id),
            conflictingObjectNodeIds: [...values]
          };
          conflicts.push(conflict);
          for (const item of items) blockedIds.add(item.id);
        }
        return {
          facts: facts.filter(fact => !blockedIds.has(fact.id)),
          conflicts
        };
      }
    
      function buildConnectedFactPaths(primaryFacts, allFacts, registry, intent) {
        const policy = registry?.composition || {};
        const maxDepth = Math.max(0, Math.min(3, Number(policy.maxDepth ?? 2)));
        const maxSupportingFacts = Math.max(0, Math.min(8, Number(policy.maxSupportingFacts ?? 3)));
        const bySubject = new Map();
        for (const fact of allFacts) {
          if (!fact?.subject?.id || !fact?.object?.id || fact.status !== "verified") continue;
          if (!bySubject.has(fact.subject.id)) bySubject.set(fact.subject.id, []);
          bySubject.get(fact.subject.id).push(fact);
        }
    
        const selected = new Map();
        const paths = [];
        const queue = [];
        for (const fact of primaryFacts) {
          if (!fact?.id) continue;
          selected.set(fact.id, { fact, role: "primary", depth: 0 });
          paths.push({ factIds: [fact.id], depth: 0, role: "primary" });
          queue.push({ nodeId: fact.object.id, parentFact: fact, path: [fact.id], depth: 0 });
        }
    
        const compatibleRoles = (parentFact, candidate) => {
          const parent = registry?.relations?.[parentFact.predicate] || {};
          const next = registry?.relations?.[candidate.predicate] || {};
          const producedRole = parent.objectRole;
          const acceptedRoles = [
            next.subjectRole,
            ...(Array.isArray(next.subjectRoleAliases) ? next.subjectRoleAliases : [])
          ].filter(Boolean);
          if (!producedRole || !acceptedRoles.length) return false;
          if (acceptedRoles.includes("*") && policy.allowUniversalSubjectRole !== false) return true;
          return acceptedRoles.includes(producedRole);
        };
    
        let supportingCount = 0;
        while (queue.length && supportingCount < maxSupportingFacts) {
          const current = queue.shift();
          if (current.depth >= maxDepth) continue;
          const candidates = (bySubject.get(current.nodeId) || [])
            .filter(fact => !selected.has(fact.id) && compatibleRoles(current.parentFact, fact))
            .map(fact => ({
              fact,
              focusMatch: intent && (registry?.relations?.[fact.predicate]?.questionFocus || []).includes(intent.id),
              matchedObject: false
            }))
            .sort((a, b) => Number(b.focusMatch) - Number(a.focusMatch));
          for (const item of candidates) {
            if (supportingCount >= maxSupportingFacts) break;
            const fact = item.fact;
            const path = [...current.path, fact.id];
            selected.set(fact.id, { fact, role: "supporting", depth: current.depth + 1 });
            paths.push({ factIds: path, depth: current.depth + 1, role: "supporting" });
            supportingCount += 1;
            queue.push({
              nodeId: fact.object.id,
              parentFact: fact,
              path,
              depth: current.depth + 1
            });
          }
        }
    
        return {
          facts: [...selected.values()].map(item => item.fact),
          paths,
          roles: Object.fromEntries([...selected.entries()].map(([id, item]) => [id, item.role])),
          supportingFactIds: [...selected.entries()].filter(([, item]) => item.role === "supporting").map(([id]) => id)
        };
      }
    
      function buildGraphFactProofAtom(fact) {
        return {
          type: "atom", fact_id: fact.id, truth: "true",
          reason: "verified-graph-event-proposition",
          evidence: {
            fact_id: fact.id, subject: fact.subject, predicate: fact.predicate,
            object: fact.object, value: fact.value, status: fact.status,
            confidence: fact.confidence, source: fact.source
          }
        };
      }
    
      function buildExplicitCausalAnswer(question, graph, facts, nodes, matched, relationRegistry, context) {
        const normalized = String(question || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
        const causalIntent = (relationRegistry?.questionIntents || []).find(intent =>
          intent.id === "causal" && (intent.patterns || []).some(pattern =>
            normalized.includes(String(pattern).toLocaleLowerCase("ru").replace(/ё/g, "е"))
          )
        );
        if (!causalIntent) return null;
        const relationDefinition = relationRegistry?.relations?.causes;
        if (!relationDefinition || relationDefinition.meaning !== "causal_relation") return null;
    
        const byId = new Map(facts.map(fact => [fact.id, fact]));
        const causalFacts = facts.filter(fact =>
          fact.status === "verified" && fact.predicate === "causes"
          && fact.subject?.id && fact.object?.id
          && nodes.has(fact.subject.id) && nodes.has(fact.object.id)
          && matched.has(fact.object.id)
        );
        for (const causalFact of causalFacts) {
          const causeNode = nodes.get(causalFact.subject.id);
          const effectNode = nodes.get(causalFact.object.id);
          const causeFactId = causeNode?.metadata?.event_proposition_fact_id;
          const effectFactId = effectNode?.metadata?.event_proposition_fact_id;
          if (typeof causeFactId !== "string" || typeof effectFactId !== "string"
            || causeFactId === effectFactId) continue;
          const causeFact = byId.get(causeFactId);
          const effectFact = byId.get(effectFactId);
          const isUsableEventFact = fact => fact?.status === "verified"
            && fact.subject?.id && fact.object?.id
            && nodes.has(fact.subject.id) && nodes.has(fact.object.id)
            && fact.predicate !== "causes"
            && Boolean(relationRegistry?.relations?.[fact.predicate]?.syntax);
          if (!isUsableEventFact(causeFact) || !isUsableEventFact(effectFact)
            || causeFact.subject.id !== causeNode.id
            || effectFact.subject.id !== effectNode.id) continue;
    
          const proofTree = {
            type: "causal", truth: "true",
            reason: "explicit-verified-causal-graph-relation",
            fact_id: causalFact.id,
            fact_evidence: {
              fact_id: causalFact.id, subject: causalFact.subject, predicate: causalFact.predicate,
              object: causalFact.object, value: causalFact.value, status: causalFact.status,
              confidence: causalFact.confidence, source: causalFact.source
            },
            cause: buildGraphFactProofAtom(causeFact),
            effect: buildGraphFactProofAtom(effectFact)
          };
          const usedFacts = [causeFact, effectFact, causalFact];
          const factProvenance = [...new Set(usedFacts.map(fact => fact.id))];
          const assertions = usedFacts.map(fact => ({
            factId: fact.id, predicate: fact.predicate,
            subjectNodeId: fact.subject.id, objectNodeId: fact.object.id,
            role: fact.id === causalFact.id ? "causal-link"
              : fact.id === causeFact.id ? "cause" : "effect"
          }));
          return {
            entry: null,
            knowledgeAnswer: {
              text: "", generated: false,
              generationMethod: "explicit-causal-graph-proof",
              questionType: "causal", knownParts: 2, unknownParts: 0, partial: false,
              factProvenance,
              answerPlan: {
                type: "logical-proof",
                deferredRealization: context.deferRealization === true,
                realizationMode: "explicit-causal-relation",
                assertions, proofTree, causalRelationFactId: causalFact.id
              },
              validation: {
                status: "verified",
                reason: "cause-and-effect-event-propositions-linked-by-explicit-verified-causal-fact",
                checkedAssertions: usedFacts.length
              },
              graphEvidence: {
                causalRelationFactId: causalFact.id,
                causeFactId: causeFact.id,
                effectFactId: effectFact.id,
                matchedNodeIds: [...matched]
              }
            },
            knowledgeEvidence: {
              decision: "answer",
              confidence: Math.min(...usedFacts.map(fact => Number(fact.confidence) || 0)),
              reason: "explicit-causal-relation-and-both-event-propositions-are-verified",
              level: "verified"
            },
            method: "knowledge-graph-explicit-causal-proof",
            graphSelectedFacts: factProvenance
          };
        }
        return null;
      }
    
      function buildHypothesisVerificationPlan(hypotheses) {
        const items = Array.isArray(hypotheses) ? hypotheses : [];
        const unique = values => [...new Set(values.filter(value =>
          typeof value === "string" && value.trim()
        ).map(value => value.trim()))];
        const requirements = unique(items.flatMap(item =>
          Array.isArray(item.verificationRequirements) ? item.verificationRequirements : []
        )).slice(0, 4);
        const suppliedQuestions = unique(items.map(item => item.verificationQuestion || ""));
        let question = suppliedQuestions[0] || "";
        if (!question && requirements.length) {
          question = "Чтобы проверить это объяснение, нужно уточнить: "
            + requirements.slice(0, 2).join("; ") + ". Есть ли такие сведения?";
        }
        if (question && !/[?？]$/u.test(question)) question += "?";
        return {
          missingInformation: requirements,
          followUpQuestions: question ? [question] : [],
          questionBasis: question
            ? (suppliedQuestions.length ? "verified-rule-verification-question" : "explicit-rule-verification-requirements")
            : null
        };
      }
    
      function buildArgumentationMap(answer, retrieval) {
        const graph = retrieval?.graph || {};
        const answerPlan = answer?.answerPlan || {};
        const provenance = new Set((answer?.factProvenance || []).filter(Boolean));
        const facts = (graph.facts || []).filter(fact => fact?.id);
        const factById = new Map(facts.map(fact => [fact.id, fact]));
        const nodes = [];
        const edges = [];
        const nodeIds = new Set();
        const edgeIds = new Set();
        const addNode = node => {
          if (!node?.id || nodeIds.has(node.id) || nodes.length >= 80) return;
          nodeIds.add(node.id);
          nodes.push(node);
        };
        const addEdge = edge => {
          if (!edge?.id || edgeIds.has(edge.id) || edges.length >= 160
            || !nodeIds.has(edge.from) || !nodeIds.has(edge.to)) return;
          edgeIds.add(edge.id);
          edges.push(edge);
        };
        const conceptNodeId = id => "concept:" + id;
        const addConcept = (id, name) => addNode({
          id: conceptNodeId(id), type: "concept", label: String(name || id),
          sourceId: id
        });
        const addFact = fact => {
          if (!fact?.id) return;
          addNode({
            id: "claim:" + fact.id, type: "claim",
            label: [fact.subject?.name || fact.subject?.id, fact.predicate,
              fact.object?.name || fact.object?.id].filter(Boolean).join(" "),
            factId: fact.id, status: fact.status || "unknown",
            selectedForAnswer: provenance.has(fact.id)
          });
          if (fact.subject?.id) {
            addConcept(fact.subject.id, fact.subject.name);
            addEdge({ id: "subject:" + fact.id, from: conceptNodeId(fact.subject.id),
              to: "claim:" + fact.id, type: "subject" });
          }
          if (fact.object?.id) {
            addConcept(fact.object.id, fact.object.name);
            addEdge({ id: "object:" + fact.id, from: "claim:" + fact.id,
              to: conceptNodeId(fact.object.id), type: "object" });
          }
        };
        for (const id of provenance) {
          const fact = factById.get(id);
          addNode({
            id: "claim:" + id, type: "claim",
            label: fact
              ? [fact.subject?.name || fact.subject?.id, fact.predicate,
                fact.object?.name || fact.object?.id].filter(Boolean).join(" ")
              : "Утверждение " + id,
            factId: id, status: fact?.status || "referenced",
            selectedForAnswer: true
          });
        }
        for (const fact of facts) addFact(fact);
        const assertions = Array.isArray(answerPlan.assertions) ? answerPlan.assertions : [];
        for (const assertion of assertions) {
          const claim = nodes.find(item => item.id === "claim:" + assertion.factId);
          if (claim) claim.argumentRole = String(assertion.role || "primary");
        }
        const causalFactId = answerPlan.causalRelationFactId;
        if (causalFactId) {
          const causalId = "claim:" + causalFactId;
          for (const assertion of assertions) {
            if (!["cause", "effect"].includes(assertion.role)) continue;
            const eventId = "claim:" + assertion.factId;
            addEdge({
              id: "causal-proof:" + assertion.factId + ":" + causalFactId,
              from: eventId, to: causalId,
              type: assertion.role === "cause" ? "cause-premise" : "effect-premise"
            });
          }
        }
        const hypotheses = Array.isArray(answerPlan.hypotheses) ? answerPlan.hypotheses : [];
        hypotheses.forEach((hypothesis, index) => {
          const id = "hypothesis:" + (hypothesis.derivedFactId || index);
          addNode({
            id, type: "hypothesis", label: hypothesis.text || "Гипотеза",
            status: "unverified", alternativeGroup: hypothesis.alternativeGroup || null
          });
          for (const premiseId of hypothesis.basisFactIds || []) {
            const premiseNodeId = "claim:" + premiseId;
            if (!nodeIds.has(premiseNodeId)) {
              const premise = factById.get(premiseId);
              if (premise) addFact(premise);
              else addNode({ id: premiseNodeId, type: "claim", label: "Основание " + premiseId,
                factId: premiseId, status: "referenced" });
            }
            addEdge({ id: "premise:" + premiseId + ":" + id,
              from: premiseNodeId, to: id, type: "premise" });
          }
        });
        let proofNodeIndex = 0;
        const addProofStructure = (tree, parentId = null) => {
          if (!tree || typeof tree !== "object") return;
          let currentId = null;
          if (tree.type === "atom" && tree.fact_id) {
            currentId = "claim:" + tree.fact_id;
            if (!nodeIds.has(currentId)) {
              const fact = factById.get(tree.fact_id);
              if (fact) addFact(fact);
              else addNode({ id: currentId, type: "claim", label: "Утверждение " + tree.fact_id,
                factId: tree.fact_id, status: tree.truth || "unknown" });
            }
          } else {
            currentId = "proof:" + (++proofNodeIndex);
            addNode({ id: currentId, type: "logical-operator",
              label: String(tree.type || "proof"), truth: tree.truth || "unknown" });
          }
          if (parentId && currentId) {
            addEdge({ id: "proof-edge:" + currentId + ":" + parentId,
              from: currentId, to: parentId, type: "proof-premise" });
          }
          for (const child of tree.children || []) addProofStructure(child, currentId);
          for (const child of tree.relevant_children || []) {
            if (typeof child === "object") addProofStructure(child, currentId);
          }
        };
        if (answerPlan.proofTree) addProofStructure(answerPlan.proofTree);
        const groupedHypotheses = new Map();
        for (const node of nodes.filter(item => item.type === "hypothesis" && item.alternativeGroup)) {
          if (!groupedHypotheses.has(node.alternativeGroup)) groupedHypotheses.set(node.alternativeGroup, []);
          groupedHypotheses.get(node.alternativeGroup).push(node);
        }
        for (const group of groupedHypotheses.values()) {
          for (let index = 1; index < group.length; index += 1) {
            addEdge({ id: "alternative:" + group[0].id + ":" + group[index].id,
              from: group[0].id, to: group[index].id, type: "alternative" });
          }
        }
        for (const conflict of answerPlan.conflicts || []) {
          const ids = conflict.factIds || [];
          for (let index = 1; index < ids.length; index += 1) {
            addEdge({ id: "conflict:" + ids[0] + ":" + ids[index],
              from: "claim:" + ids[0], to: "claim:" + ids[index], type: "contradiction" });
          }
        }
        for (const relation of graph.relations || []) {
          if (relation.status !== "verified") continue;
          const source = "concept:" + relation.source_node_id;
          const target = "concept:" + relation.target_node_id;
          if (!nodeIds.has(source) || !nodeIds.has(target)) continue;
          const type = /caus/u.test(String(relation.type || "")) ? "causal"
            : /alternative|contradict|oppos/u.test(String(relation.type || "")) ? "alternative"
              : "graph-relation";
          addEdge({ id: "relation:" + relation.id, from: source, to: target,
            type, relationId: relation.id });
        }
        for (const left of facts) {
          for (const right of facts) {
            if (left.id === right.id || (!provenance.has(left.id) && !provenance.has(right.id))) continue;
            if (left.object?.id && left.object.id === right.subject?.id) {
              addEdge({
                id: "entity-path:" + left.id + ":" + right.id,
                from: "claim:" + left.id, to: "claim:" + right.id,
                type: "shared-entity-path",
                viaNodeId: left.object.id
              });
            }
          }
        }
        const selectedIds = [...provenance];
        return {
          schema: "knowcraft.argumentation-map",
          version: 1,
          nodes,
          edges,
          answerFactIds: selectedIds,
          researchHistory: retrieval?.research?.steps || [],
          limits: {
            nodeLimit: 160, edgeLimit: 320,
            note: "Структурная карта связей в доступном графе; ребро не является самостоятельным доказательством."
          }
        };
      }
    
    
      async function researchArgumentationGaps(argumentationMap, gapAnalysis, research, question, answerSnapshot = null, priorHistory = []) {
        const priorGapRevision = [...priorHistory].reverse().find(item =>
          (item.snapshot?.gapAnalysis?.gaps || []).length > 0) || null;
        const priorGapCount = priorGapRevision
          ? priorGapRevision.snapshot.gapAnalysis.gaps.length : 0;
        if (argumentationMap?.schema !== "knowcraft.argumentation-map"
          || !Array.isArray(gapAnalysis?.gaps)
          || (!gapAnalysis.gaps.length && !priorGapCount) || typeof fetch !== "function") {
          return { attempted: false, reason: "no-actionable-argumentation-gaps", steps: [] };
        }
        const previousRevisions = Array.isArray(argumentationMap.revisionHistory) ? argumentationMap.revisionHistory : [];
        const snapshot = {
          revision: Number(argumentationMap.revision || 1),
          answerFactIds: [...(argumentationMap.answerFactIds || [])],
          gapSummary: { count: gapAnalysis.gaps.length, kinds: [...new Set(gapAnalysis.gaps.map(gap => gap.kind))] },
          gapAnalysis,
          priorRevisionNumber: priorHistory.length ? priorHistory[priorHistory.length - 1].revision_number : null,
          conclusion: {
            text: String(answerSnapshot?.text || ""),
            factProvenance: [...(answerSnapshot?.factProvenance || [])],
            answerPlan: answerSnapshot?.answerPlan
              ? JSON.parse(JSON.stringify(answerSnapshot.answerPlan)) : null
          },
          nodes: (argumentationMap.nodes || []).slice(0, 160).map(node => ({ ...node })),
          edges: (argumentationMap.edges || []).slice(0, 320).map(edge => ({ ...edge }))
        };
        const historicalSnapshot = priorGapRevision?.snapshot
          || (priorHistory.length ? priorHistory[priorHistory.length - 1]?.snapshot : null);
        const historicalMap = historicalSnapshot?.argumentationMap || null;
        const nodeById = new Map([
          ...(historicalMap?.nodes || []).map(node => [node.id, node]),
          ...(argumentationMap.nodes || []).map(node => [node.id, node])
        ]);
        const historicalGaps = historicalSnapshot?.gapAnalysis?.gaps || [];
        const mergedGaps = [...new Map([...historicalGaps, ...gapAnalysis.gaps]
          .map(gap => [String(gap.kind) + ":" + String(gap.id || gap.requiredToResolve || ""), gap])).values()];
        const groups = [
          { stage: "proof-premise-recovery",
            kinds: ["answer-claim-missing-from-map","answer-claim-outside-proof-tree","logical-operator-without-premises","hypothesis-insufficient-premises","hypothesis-premise-not-verified","dangling-map-edge"],
            terms: ["проверенные предпосылки","логические основания","источники фактов","правила вывода"] },
          { stage: "causal-chain-recovery",
            kinds: ["causal-chain-incomplete","causal-link-node-missing"],
            terms: ["явная причинная связь","событие причина следствие","подтверждающие источники"] },
          { stage: "claim-verification-recovery",
            kinds: ["answer-claim-not-marked-verified"],
            terms: ["статус проверки факта","подтверждение или опровержение","источники метод дата"] }
        ].map(group => ({ ...group, gaps: mergedGaps.filter(gap => group.kinds.includes(gap.kind)) }))
          .filter(group => group.gaps.length);
        const steps = [], addedFactIds = new Set(), addedRelationIds = new Set();
        const queryGraph = async query => {
          const response = await fetch("/api/knowledge-graph/query", {
            method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query, limit: 40, depth: 2, include_unverified: false })
          });
          if (!response.ok) throw new Error("Targeted argumentation query failed: " + response.status);
          return response.json();
        };
        const mergeUnique = (target, incoming) => {
          const byId = new Map((target || []).filter(item => item?.id).map(item => [item.id, item]));
          for (const item of incoming || []) if (item?.id && !byId.has(item.id)) byId.set(item.id, item);
          return [...byId.values()];
        };
        for (const group of groups.slice(0, 2)) {
          const targetNodes = [...new Set(group.gaps.flatMap(gap => gap.nodeIds || []))]
            .map(id => nodeById.get(id)).filter(Boolean);
          const labels = [...new Set(targetNodes.map(node => String(node.label || "").trim())
            .filter(label => label && !/^Утверждение |^Основание /u.test(label)))].slice(0, 4);
          const missingRequirements = [...new Set(group.gaps.map(gap =>
            String(gap.requiredToResolve || "").trim()).filter(Boolean))].slice(0, 2);
          const query = [...new Set([...(labels.length ? labels : [String(question || "").trim()]),
            ...missingRequirements, ...group.terms])]
            .filter(Boolean).join(" ").slice(0, 950);
          const step = { stage: group.stage, triggeredByGapIds: group.gaps.map(gap => gap.id),
            targetNodeIds: [...new Set(group.gaps.flatMap(gap => gap.nodeIds || []))],
            missingRequirements, query, status: "pending" };
          if (!query.trim()) { step.status = "skipped"; step.reason = "no-grounded-query-terms"; steps.push(step); continue; }
          try {
            const incoming = await queryGraph(query);
            const verifiedFacts = (incoming.facts || []).filter(fact => fact?.id && fact.status === "verified");
            const verifiedGraph = { ...incoming, facts: verifiedFacts,
              relations: (incoming.relations || []).filter(item => item?.id && item.status === "verified") };
            const candidateMap = buildArgumentationMap({ factProvenance: [], answerPlan: {} },
              { graph: verifiedGraph, research: { steps: [] } });
            const beforeNodes = new Set((argumentationMap.nodes || []).map(node => node.id));
            const beforeEdges = new Set((argumentationMap.edges || []).map(edge => edge.id));
            argumentationMap.nodes = mergeUnique(argumentationMap.nodes, candidateMap.nodes).slice(0, 160);
            argumentationMap.edges = mergeUnique(argumentationMap.edges, candidateMap.edges)
              .filter(edge => argumentationMap.nodes.some(node => node.id === edge.from)
                && argumentationMap.nodes.some(node => node.id === edge.to)).slice(0, 320);
            const facts = verifiedFacts.map(fact => fact.id);
            const relations = verifiedGraph.relations.map(relation => relation.id);
            const existingFactNodes = new Set((argumentationMap.nodes || [])
              .filter(node => node.type === "claim").map(node => String(node.id).replace(/^claim:/u, "")));
            const existingRelationEdges = new Set((argumentationMap.edges || [])
              .map(edge => String(edge.id).replace(/^relation:/u, "")));
            const newlyAddedFactIds = facts.filter(id => !existingFactNodes.has(id));
            const newlyAddedRelationIds = relations.filter(id => !existingRelationEdges.has(id));
            facts.forEach(id => addedFactIds.add(id)); relations.forEach(id => addedRelationIds.add(id));
            step.status = "completed"; step.discoveredFactIds = facts; step.discoveredRelationIds = relations;
            step.addedNodeIds = argumentationMap.nodes.filter(node => !beforeNodes.has(node.id)).map(node => node.id);
            step.addedEdgeIds = argumentationMap.edges.filter(edge => !beforeEdges.has(edge.id)).map(edge => edge.id);
            step.newlyAddedFactIds = newlyAddedFactIds;
            step.newlyAddedRelationIds = newlyAddedRelationIds;
            step.marginalGain = newlyAddedFactIds.length + newlyAddedRelationIds.length
              + step.addedNodeIds.length + step.addedEdgeIds.length;
            step.matchedNodeIds = (incoming.matched_nodes || []).map(node => node.id).filter(Boolean);
            step.note = "Добавлены только записи со статусом verified. Это исследовательские кандидаты, не включённые автоматически в provenance ответа.";
          } catch (error) {
            console.warn("[Knowcraft assistant] Gap-directed research failed:", group.stage, error);
            step.status = "failed"; step.reason = String(error?.message || "query-failed");
          }
          steps.push(step);
        }
        argumentationMap.revisionHistory = [...previousRevisions, snapshot].slice(-4);
        const changed = steps.some(step => step.status === "completed" && step.marginalGain > 0);
        argumentationMap.revision = snapshot.revision + (changed ? 1 : 0);
        argumentationMap.researchHistory = [...(argumentationMap.researchHistory || []), ...steps].slice(-12);
        const result = { attempted: true,
          queryCount: steps.filter(step => ["completed","failed"].includes(step.status)).length,
          steps, addedFactIds: [...addedFactIds], addedRelationIds: [...addedRelationIds],
          answerFactIdsUnchanged: true, conclusionsRewritten: false };
        if (research && typeof research === "object") {
          research.gapDirected = result; research.steps = [...(research.steps || []), ...steps];
          research.finalFactIds = [...new Set([...(research.finalFactIds || []), ...addedFactIds])];
          research.finalRelationIds = [...new Set([...(research.finalRelationIds || []), ...addedRelationIds])];
        }
        return result;
      }
    
      async function buildGraphCandidateAnswer(question, retrieval, context = {}) {
        const graph = retrieval?.graph;
        if (!graph?.facts?.length) return null;
        const nodes = new Map((graph.nodes || []).map(node => [node.id, node]));
        const matched = new Set(retrieval.matchedNodeIds || []);
        const facts = graph.facts.filter(fact =>
          fact.status === "verified" && fact.subject?.id && fact.object?.id
          && nodes.has(fact.subject.id) && nodes.has(fact.object.id)
        );
        if (!facts.length) return null;
    
        const groups = new Map();
        for (const fact of facts) {
          if (!groups.has(fact.subject.id)) groups.set(fact.subject.id, []);
          groups.get(fact.subject.id).push(fact);
        }
        const ranked = [...groups.entries()].map(([subjectId, items]) => ({
          subject: nodes.get(subjectId) || items[0].subject,
          facts: items,
          score: (matched.has(subjectId) ? 4 : 0)
            + items.reduce((score, item) => score + (matched.has(item.object.id) ? 1 : 0), 0)
        })).sort((a, b) => b.score - a.score || b.facts.length - a.facts.length);
        const selectedGroup = ranked[0];
        if (!selectedGroup) return null;
    
        let relationRegistry = null;
        try {
          relationRegistry = await loadRelationSemantics();
        } catch (error) {
          console.warn("[Knowcraft assistant] Relation semantics unavailable:", error);
        }
        const causalAnswer = buildExplicitCausalAnswer(
          context.questionText || question, graph, facts, nodes, matched, relationRegistry, context
        );
        if (causalAnswer) return causalAnswer;
    
        const questionSelection = await selectFactsForQuestion(
          context.questionText || question,
          selectedGroup.facts,
          relationRegistry,
          context.dialogueContext || ""
        );
        const selectedFacts = questionSelection.facts;
        const questionIntent = questionSelection.intent;
        if (context.questionText && questionSelection.method) {
          context.onQuestionIntent?.({
            intent: questionIntent?.id || null,
            score: questionSelection.score,
            margin: questionSelection.margin,
            method: questionSelection.method,
            selectedFactIds: questionSelection.facts.map(fact => fact.id)
          });
        }
        const groundedHypotheses = (retrieval.hypotheses || []).filter(item =>
          (matched.has(item.subjectNodeId) || matched.has(item.objectNodeId))
          && item.proposition?.kind === "relation-proposition"
          && item.proposition.factId === item.derivedFactId
          && item.proposition.predicate === item.predicate
          && item.proposition.subject?.id === item.subjectNodeId
          && item.proposition.object?.id === item.objectNodeId
          && typeof item.proposition.subject?.name === "string" && item.proposition.subject.name.trim()
          && typeof item.proposition.object?.name === "string" && item.proposition.object.name.trim()
          && Array.isArray(item.basisFactIds) && item.basisFactIds.length > 0
          && item.basisFactIds.every(id => facts.some(fact => fact.id === id)
            || graph.facts.some(fact => fact.id === id && fact.status === "verified")
            || (id === item.ruleFactId && item.ruleFactVerified === true))
          && (!item.ruleFactId || (item.ruleFactVerified === true
            && item.basisFactIds.includes(item.ruleFactId)))
          && (!item.derivedFactId || !graph.facts.some(fact =>
            fact.id === item.derivedFactId && fact.status === "verified"))
        );
        if (!selectedFacts.length) {
          if (groundedHypotheses.length) {
            const groups = new Map();
            for (const item of groundedHypotheses) {
              const key = String(item.subjectNodeId) + ":" + String(item.predicate);
              if (!groups.has(key)) groups.set(key, []);
              groups.get(key).push(item);
            }
            const candidates = [...groups.values()].sort((left, right) => right.length - left.length)[0] || [];
            const selectedHypotheses = candidates.slice(0, 3);
            const competingAlternatives = selectedHypotheses.length > 1
              && new Set(selectedHypotheses.map(item => item.objectNodeId)).size > 1;
            const basisFactIds = [...new Set(selectedHypotheses.flatMap(item => item.basisFactIds))];
            const verificationPlan = buildHypothesisVerificationPlan(selectedHypotheses);
            return {
              entry: null,
              knowledgeAnswer: {
                text: "",
                generated: true,
                generationMethod: "deferred-gf-rgl-grounded-hypothesis",
                questionType: questionIntent?.id || "hypothesis",
                knownParts: basisFactIds.length,
                unknownParts: 1,
                partial: true,
                epistemicStatus: "hypothesis",
                answerPlan: {
                  type: "grounded-hypotheses",
                  hypotheses: selectedHypotheses.map(item => ({
                    inferenceType: item.inferenceType,
                    subjectNodeId: item.subjectNodeId || null,
                    predicate: item.predicate || null,
                    objectNodeId: item.objectNodeId || null,
                    proposition: item.proposition || null,
                    basisFactIds: item.basisFactIds,
                    ruleFactId: item.ruleFactId || null,
                    ruleFactVerified: item.ruleFactVerified === true,
                    ruleFactSource: item.ruleFactSource || null,
                    limitations: item.limitations,
                    mechanism: item.mechanism || null,
                    scope: item.scope || null,
                    conditions: item.conditions || [],
                    exceptions: item.exceptions || [],
                    verificationQuestion: item.verificationQuestion || null,
                    verificationRequirements: item.verificationRequirements || [],
                    derivedFactId: item.derivedFactId || null,
                    derivationId: item.derivationId || null,
                    verificationPromptId: item.verificationPromptId || null,
                    alternativeGroup: competingAlternatives
                      ? String(item.subjectNodeId) + ":" + String(item.predicate) : null
                  })),
                  assertions: [],
                  verification: verificationPlan,
                  deferredRealization: true
                },
                factProvenance: basisFactIds,
                validation: {
                  status: "verified",
                  reason: "hypothesis-bases-are-current-verified-premises-and-rule-facts",
                  checkedAssertions: basisFactIds.length
                }
              },
              knowledgeEvidence: {
                decision: "unknown",
                confidence: null,
                reason: "verified-rule-supports-unverified-hypothesis",
                level: "hypothesis"
              },
              method: "knowledge-graph-grounded-hypothesis",
              graphSelectedFacts: basisFactIds
            };
          }
          // Preserve directly relevant verified facts even when the graph cannot
          // answer the full question intent. This is a partial answer, not a guess.
          const directlyMatchedFacts = facts
            .filter(fact => matched.has(fact.subject.id) || matched.has(fact.object.id))
            .sort((left, right) => {
              const score = fact => (matched.has(fact.subject.id) ? 4 : 0)
                + (matched.has(fact.object.id) ? 2 : 0);
              return score(right) - score(left);
            })
            .slice(0, 3);
          const partialClauses = [];
          const partialFacts = [];
          for (const fact of directlyMatchedFacts) {
            const objectText = await realizeGraphObject(fact.object, graph);
            if (!objectText) continue;
            const subjectNode = nodes.get(fact.subject.id) || fact.subject;
            const realized = await realizeRelation(
              String(fact.predicate || ""),
              subjectNode.name || "Сущность",
              objectText,
              subjectNode.id === "semantic:assistant" || subjectNode.metadata?.perspective === "first_person"
            );
            if (!realized?.text) continue;
            partialClauses.push(realized.text);
            partialFacts.push(fact);
          }
          if (!partialFacts.length) return null;
          const partialFactIds = [...new Set(partialFacts.map(fact => fact.id))];
          return {
            entry: null,
            knowledgeAnswer: {
              text: partialClauses.join(" "),
              generated: true,
              generationMethod: "graph-grounded-partial-answer",
              questionType: questionIntent?.id || "partial-knowledge",
              knownParts: partialFacts.length,
              unknownParts: 1,
              partial: true,
              epistemicStatus: "supported",
              answerPlan: {
                type: "partial-graph-assertions",
                assertions: partialFacts.map(fact => ({
                  factId: fact.id,
                  predicate: fact.predicate,
                  subjectNodeId: fact.subject.id,
                  objectNodeId: fact.object.id,
                  epistemicStatus: "verified",
                  role: "known-context"
                })),
                unresolvedQuestionIntent: questionIntent?.id || null,
                deferredRealization: false
              },
              factProvenance: partialFactIds,
              validation: {
                status: "verified",
                reason: "partial-answer-contains-only-directly-matched-verified-graph-facts",
                checkedAssertions: partialFactIds.length
              }
            },
            knowledgeEvidence: {
              decision: "unknown",
              confidence: null,
              reason: "partial-known-facts-without-complete-question-answer",
              level: "partial"
            },
            method: "knowledge-graph-grounded-partial-answer",
            graphSelectedFacts: partialFactIds
          };
        }
    
        const conflictResolution = resolveFactConflicts(facts, relationRegistry);
        const selectedSubjects = new Set(selectedFacts.map(fact => fact.subject?.id).filter(Boolean));
        const selectedPredicates = new Set(selectedFacts.map(fact => fact.predicate));
        const focusedPredicates = new Set(Object.entries(relationRegistry?.relations || {})
          .filter(([, definition]) => (definition.questionFocus || []).includes(questionIntent?.id))
          .map(([predicate]) => predicate));
        const relevantConflicts = conflictResolution.conflicts.filter(conflict =>
          selectedSubjects.has(conflict.subjectNodeId)
          && (selectedPredicates.has(conflict.predicate) || focusedPredicates.has(conflict.predicate))
        );
        if (relevantConflicts.length) {
          const typedConflicts = relevantConflicts.map((conflict, index) => {
            const conflictFacts = conflict.factIds
              .map(factId => facts.find(fact => fact.id === factId))
              .filter(Boolean);
            const subject = conflictFacts[0]?.subject || null;
            const claims = conflictFacts.map(fact => ({
              factId: fact.id,
              source: fact.source || fact.provenance || null,
              sourceEntryId: fact.sourceEntryId || fact.source_entry_id || fact.source?.entryId || null,
              proposition: {
                kind: "relation-proposition",
                predicate: fact.predicate,
                subject: {
                  id: fact.subject?.id,
                  name: fact.subject?.id === "semantic:assistant"
                    || fact.subject?.metadata?.perspective === "first_person"
                    ? "Я" : fact.subject?.name || "Сущность",
                  grammar: fact.subject?.grammar || fact.subject?.metadata?.grammar || {},
                  agreement: fact.subject?.id === "semantic:assistant"
                    || fact.subject?.metadata?.perspective === "first_person"
                    ? { person: 1, number: "singular" }
                    : fact.subject?.agreement || fact.subject?.metadata?.agreement || {},
                  number: fact.subject?.number || fact.subject?.metadata?.number
                },
                object: {
                  id: fact.object?.id,
                  name: fact.object?.name || fact.object?.metadata?.lemma || "",
                  grammar: fact.object?.grammar || fact.object?.metadata?.grammar || {},
                  agreement: fact.object?.agreement || fact.object?.metadata?.agreement || {},
                  number: fact.object?.number || fact.object?.metadata?.number
                },
                polarity: fact.polarity || "positive",
                factId: fact.id
              }
            }));
            return {
              ...conflict,
              id: "conflict-" + index,
              subject,
              values: conflictFacts.map(fact => fact.object?.name || fact.object?.metadata?.lemma || fact.object?.id),
              claims
            };
          });
          return {
            entry: null,
            knowledgeAnswer: {
              text: "",
              generated: true,
              generationMethod: "deferred-gf-rgl-conflict-realization",
              questionType: questionIntent?.id || "conflicting-evidence",
              knownParts: 0,
              unknownParts: 1,
              partial: true,
              epistemicStatus: "conflicting",
              answerPlan: {
                type: "conflicting-evidence",
                conflicts: typedConflicts,
                deferredRealization: true
              },
              factProvenance: typedConflicts.flatMap(conflict => conflict.factIds),
              validation: { status: "conflicted", reason: "multiple-current-values-for-functional-relation" }
            },
            knowledgeEvidence: {
              decision: "unknown",
              confidence: 0,
              reason: "conflicting-verified-graph-facts",
              level: "low"
            },
            method: "knowledge-graph-conflict"
          };
        }
    
        const composition = buildConnectedFactPaths(
          selectedFacts,
          conflictResolution.facts,
          relationRegistry,
          questionIntent
        );
        const answerFacts = composition.facts;
        const clauses = [];
        const used = [];
        const assertionRoles = {};
        if (context.deferRealization === true) {
          for (const fact of answerFacts) {
            if (!fact?.id || fact.status !== "verified") continue;
            used.push(fact);
            assertionRoles[fact.id] = composition.roles[fact.id] || "primary";
          }
        } else {
          for (const fact of answerFacts) {
            const objectText = await realizeGraphObject(fact.object, graph);
            if (!objectText) continue;
            const subjectNode = nodes.get(fact.subject.id) || fact.subject;
            const subjectName = subjectNode.name || "Сущность";
            const firstPerson = subjectNode.id === "semantic:assistant"
              || subjectNode.metadata?.perspective === "first_person";
            const predicate = String(fact.predicate || "");
            const realized = await realizeRelation(predicate, subjectName, objectText, firstPerson);
            if (!realized?.text) continue;
            clauses.push(realized.text);
            used.push(fact);
            assertionRoles[fact.id] = composition.roles[fact.id] || "primary";
          }
        }
        if ((!context.deferRealization && !clauses.length) || !used.length) return null;
    
        const uniqueFacts = [...new Map(used.map(fact => [fact.id, fact])).values()];
        const proofTree = {
          type: "and",
          truth: "true",
          reason: "all-selected-source-facts-are-verified",
          relevant_children: uniqueFacts.map((_, index) => index),
          children: uniqueFacts.map(fact => ({
            type: "atom",
            fact_id: fact.id,
            truth: "true",
            reason: "verified-graph-fact",
            evidence: {
              fact_id: fact.id,
              subject: fact.subject,
              predicate: fact.predicate,
              object: fact.object,
              value: fact.value,
              status: fact.status,
              confidence: fact.confidence,
              source: fact.source
            }
          }))
        };
        const logicalComposition = context.deferRealization === true
          ? null
          : await root.responseRealizer?.realizeLogicalProof(
            proofTree,
            realizeLogicAtom,
            { mode: "fact-composition" }
          );
        const hypothesisGroups = new Map();
        for (const item of groundedHypotheses) {
          const key = String(item.subjectNodeId) + ":" + String(item.predicate);
          if (!hypothesisGroups.has(key)) hypothesisGroups.set(key, []);
          hypothesisGroups.get(key).push(item);
        }
        const selectedHypothesisGroup = [...hypothesisGroups.values()]
          .sort((left, right) => right.length - left.length)[0] || [];
        const distinctConclusions = new Set(selectedHypothesisGroup.map(item => item.objectNodeId));
        const selectedHypotheses = selectedHypothesisGroup.slice(0, 3);
        const hypothesisBasisIds = [...new Set(selectedHypotheses.flatMap(item => item.basisFactIds))];
        const verifiedAnswerText = logicalComposition?.text || clauses.join(" ");
        const competingAlternatives = selectedHypotheses.length > 1 && distinctConclusions.size > 1;
        const verificationPlan = buildHypothesisVerificationPlan(selectedHypotheses);
        const hypothesisText = selectedHypotheses.length
          ? (competingAlternatives
            ? "Есть несколько альтернативных гипотез; имеющихся оснований недостаточно, чтобы выбрать одну: "
            : "Возможное объяснение, которое пока не подтверждено отдельно: ")
            + selectedHypotheses.map(item => {
              const details = [
                item.mechanism ? "Механизм по правилу: " + item.mechanism : "",
                item.scope ? "Область применимости: " + item.scope : "",
                item.conditions.length ? "Условия: " + item.conditions.join("; ") : "",
                item.exceptions.length ? "Исключения: " + item.exceptions.join("; ") : ""
              ].filter(Boolean);
              return item.text + (details.length ? " " + details.join(". ") + "." : "");
            }).join(" ")
            + (verificationPlan.followUpQuestions.length
              ? (verificationPlan.missingInformation.length
              ? " Для проверки нужно уточнить: " + verificationPlan.missingInformation.join("; ") + ". "
              : " Для проверки этой гипотезы ответь, пожалуйста: ")
              + verificationPlan.followUpQuestions[0]
              : "")
          : "";
        const answerText = [verifiedAnswerText, hypothesisText].filter(Boolean).join(" ");
        const answerProvenance = [...new Set([
          ...(logicalComposition?.factProvenance || uniqueFacts.map(fact => fact.id)),
          ...hypothesisBasisIds
        ])];
        return {
          entry: null,
          knowledgeAnswer: {
            ...(logicalComposition || {}),
            text: answerText,
            generated: true,
            generationMethod: logicalComposition
              ? "graph-facts-to-logical-and-realization"
              : "graph-compositional-fact-realization",
            questionType: questionIntent?.id || "graph-composition",
            knownParts: uniqueFacts.length,
            unknownParts: selectedHypotheses.length ? 1 : 0,
            partial: selectedHypotheses.length > 0,
            epistemicStatus: selectedHypotheses.length ? "hypothesis" : "verified",
            answerPlan: {
              ...(logicalComposition?.answerPlan || {}),
              type: "logical-proof",
              hypotheses: selectedHypotheses.map(item => ({
                text: item.text,
                inferenceType: item.inferenceType,
                basisFactIds: item.basisFactIds,
                limitations: item.limitations,
                mechanism: item.mechanism || null,
                scope: item.scope || null,
                conditions: item.conditions || [],
                exceptions: item.exceptions || [],
                verificationQuestion: item.verificationQuestion || null,
                verificationRequirements: item.verificationRequirements || [],
                derivedFactId: item.derivedFactId || null,
                derivationId: item.derivationId || null,
                verificationPromptId: item.verificationPromptId || null,
                alternativeGroup: competingAlternatives
                  ? String(item.subjectNodeId) + ":" + String(item.predicate) : null
              })),
              verification: verificationPlan,
              deferredRealization: context.deferRealization === true,
              realizationMode: "fact-composition",
              assertions: uniqueFacts.map(fact => ({
                factId: fact.id,
                predicate: fact.predicate,
                subjectNodeId: fact.subject.id,
                objectNodeId: fact.object.id,
                role: assertionRoles[fact.id] || "primary"
              })),
              proofTree,
              paths: composition.paths
            },
            factProvenance: answerProvenance,
            validation: {
              status: "verified",
              reason: selectedHypotheses.length
                ? "verified-facts-with-separately-labeled-rule-grounded-hypotheses"
                : "logical-conjunction-grounded-in-current-verified-graph-facts",
              checkedAssertions: uniqueFacts.length
            },
            graphEvidence: {
              subjectNodeId: selectedHypotheses[0]?.subjectNodeId
                || selectedFacts[0]?.subject?.id
                || null,
              questionIntent: questionIntent?.id || null,
              primaryFactIds: selectedFacts.map(fact => fact.id),
              supportingFactIds: composition.supportingFactIds,
              matchedNodeIds: retrieval.matchedNodeIds || []
            }
          },
          knowledgeEvidence: {
            // Reliability score is an optional confidence estimate, not a gate for
            // using a logically true proof grounded in verified graph facts.
            decision: context.deferRealization === true
              ? (proofTree.truth === "true" && uniqueFacts.length ? "answer" : "unknown")
              : (logicalComposition?.answerPlan?.truth === "true"
                && logicalComposition?.validation?.status === "proof-tree-grounded" ? "answer" : "unknown"),
            confidence: logicalComposition?.reliability?.score ?? null,
            reason: questionIntent
              ? "verified-graph-proof-realized-for-question-intent"
              : "verified-graph-proof-realized",
            level: logicalComposition?.reliability?.reliability_label || "unknown"
          },
          method: "knowledge-graph-compositional-generation",
          graphSelectedFacts: uniqueFacts.map(fact => fact.id)
        };
      }
    
    return Object.freeze({
      retrieveGraphCandidates,
      graphOutgoing,
      graphPart,
      realizeGraphPhrase,
      realizeGraphObject,
      normalizeQuestionText,
      dotProduct,
      loadQuestionIntentPrototypes,
      identifyQuestionIntent,
      scoreFactForIntent,
      selectFactsForQuestion,
      realizeRelation,
      resolveFactConflicts,
      buildConnectedFactPaths,
      buildGraphFactProofAtom,
      buildExplicitCausalAnswer,
      buildHypothesisVerificationPlan,
      buildArgumentationMap,
      researchArgumentationGaps,
      buildGraphCandidateAnswer
    });
  };
})();
