/*
 * Graph evidence interpretation and realization.
 * Owns verified relation traversal, graph phrase/object realization,
 * conflict resolution, connected paths, proof atoms and explicit causal answers.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createKnowledgeGraphEvidence({morphologyEngine=null,utterancePlanner=null,russianGrammar=null,loadRelationSemantics,reportDegraded,reportWarning=()=>{}}={}) {
    if(typeof loadRelationSemantics!=="function"||typeof reportDegraded!=="function"||typeof reportWarning!=="function") throw new Error("Knowledge graph evidence dependencies are incomplete.");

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
              const phrase = await morphologyEngine?.realizePhrase?.(phraseTerms);
              return String(phrase || phraseTerms.map(part => part.lemma).join(" "));
            }
            const modifiers = indexed(":modifier:");
            const headRelation = relations.find(relation => relation.type === prefix + ":head");
            const head = headRelation ? graphPart(headRelation, nodes) : null;
            const parts = [...modifiers, ...(head ? [head] : [])];
            if (parts.length) {
              const phrase = await morphologyEngine?.realizePhrase?.(parts);
              return String(phrase || parts.map(part => part.lemma).join(" "));
            }
            return "";
          }
        
          async function realizeGraphObject(objectNode, graph) {
            if (!objectNode) return "";
            const literal = objectNode.metadata?.literal_value === true;
            if (literal) {
              const numeric = objectNode.metadata?.numeric_value;
              const unitLemma = objectNode.metadata?.unit_lemma;
              if (Number.isSafeInteger(numeric) && numeric >= 0 && numeric <= 999 && unitLemma) {
                const counted = await morphologyEngine?.realizeCountedNoun?.(unitLemma, numeric);
                if (counted) return counted;
              }
              return String(objectNode.name || "");
            }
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
              const inflectedContainer = await morphologyEngine?.realizePhrase?.([container]);
              components.push(inflectedContainer || container.lemma);
            }
            if (objectNode.name && objectNode.name !== objectNode.id && !verb) components.push(objectNode.name);
            components.push(...participantPhrases);
            if (verb?.lemma) components.push(verb.lemma);
            if (purposePhrase) components.push([purposePrefixText, purposePhrase].filter(Boolean).join(" "));
            return components.join(" ").trim() || String(objectNode.name || "");
          }
    
          async function realizeRelation(predicate, subjectName, objectValue, firstPerson) {
            let registry = null;
            try {
              registry = await loadRelationSemantics();
            } catch (error) {
              reportWarning("[Knowcraft assistant] Relation semantics unavailable:", error);
              reportDegraded(error, "relation-semantics-use");
              return null;
            }
            const definition = registry?.relations?.[predicate];
            const syntax = definition?.syntax;
            if (!syntax || !utterancePlanner?.realizeRelation) return null;
        
            const objectText = typeof objectValue === "string"
              ? objectValue
              : String(objectValue?.metadata?.lemma || objectValue?.name || objectValue?.id || "");
            if (!objectText) return null;
        
            const grammar = russianGrammar;
            let objectCase = "nominative";
            let subjectCase = "nominative";
            if (syntax.kind === "verb") {
              const verb = await grammar?.getVerb?.(syntax.verbLemma);
              if (!verb || verb.complements.length !== 1) return null;
              objectCase = verb.complements[0].case;
            } else if (syntax.kind === "relational-noun") {
              subjectCase = syntax.subjectCase || "genitive";
            }
            const object = objectValue?.metadata?.literal_value === true
              ? objectText
              : await utterancePlanner.realizeConcept({
                name: objectText,
                grammar: objectValue?.grammar || objectValue?.metadata?.grammar
                  || (objectValue?.metadata?.lemma ? { lemma: objectValue.metadata.lemma } : {}),
                agreement: objectValue?.agreement || objectValue?.metadata?.agreement || {},
                number: objectValue?.number || objectValue?.metadata?.number
              }, objectCase);
            if (!object) return null;
        
            const subject = await utterancePlanner.realizeConcept({
              name: firstPerson ? "Я" : subjectName,
              agreement: { person: firstPerson ? 1 : 3, number: "singular" }
            }, subjectCase);
            if (!subject) return null;
            const text = await utterancePlanner.realizeRelation({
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

    return Object.freeze({graphOutgoing,graphPart,realizeGraphPhrase,realizeGraphObject,realizeRelation,resolveFactConflicts,buildConnectedFactPaths,buildGraphFactProofAtom,buildExplicitCausalAnswer});
  }
  root.KnowledgeGraphEvidence=Object.freeze({create:createKnowledgeGraphEvidence});
})();
