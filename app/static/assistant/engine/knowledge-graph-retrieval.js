/*
 * Получение и расширение результата внутреннего knowledge graph.
 * Итеративный retrieval работает только через существующий локальный endpoint,
 * фиксирует query stages и marginal evidence gain, не объявляя гипотезы фактами.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createKnowledgeGraphRetrieval({fetcher,reportDegraded,reportWarning=()=>{}}={}) {
    if(typeof fetcher!=="function"||typeof reportDegraded!=="function"||typeof reportWarning!=="function") {
      throw new Error("Knowledge graph retrieval dependencies are incomplete.");
    }

          async function retrieveGraphCandidates(question, knowledge, timingContext = {}) {
            if (typeof fetch !== "function") return null;
            const stageNow = () => typeof timingContext.monotonicNow === "function"
              ? timingContext.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
            const recordStage = (name, startedAt) => {
              if (typeof timingContext.recordStageTiming === "function") timingContext.recordStageTiming(name, startedAt);
            };
            const requestGraph = async (query, timingName = "graphQuery") => {
              const queryStartedAt = stageNow();
              try {
              const requestStartedAt = stageNow();
              const response = await fetcher("/api/knowledge-graph/query", {
                method: "POST", credentials: "same-origin",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ query, limit: 60, depth: 2, include_unverified: true })
              });
              recordStage(timingName + "HttpRequest", requestStartedAt);
              if (!response.ok) throw new Error("Knowledge graph query failed: " + response.status);
              const responseParseStartedAt = stageNow();
              const graph = await response.json();
              recordStage(timingName + "ResponseParse", responseParseStartedAt);
              // Scalar facts have no object_node_id in SQLite. Give them a typed,
              // request-local literal node so the same graph answer pipeline can
              // select, realize and preserve their provenance without persisting
              // duplicate nodes in the database.
              graph.nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
              for (const fact of Array.isArray(graph.facts) ? graph.facts : []) {
                if (fact.object || fact.value === null || fact.value === undefined) continue;
                const value = fact.value;
                let label = "";
                const metadata = { literal_value: true };
                if (typeof value === "number" && Number.isFinite(value)) {
                  label = String(value);
                  metadata.numeric_value = value;
                } else if (typeof value === "string" || typeof value === "boolean") {
                  label = String(value);
                } else if (value && typeof value === "object"
                  && typeof value.value === "number" && Number.isFinite(value.value)) {
                  metadata.numeric_value = value.value;
                  metadata.unit = String(value.unit || value.unit_label || "");
                  metadata.unit_lemma = String(value.unit_lemma || value.unit || "");
                  label = [value.value, metadata.unit].filter(Boolean).join(" ");
                }
                if (!label) continue;
                const literal = {
                  id: "graph-literal:" + String(fact.id),
                  type: "literal",
                  name: label,
                  metadata
                };
                graph.nodes.push(literal);
                fact.object = literal;
              }
              return graph;
              } finally {
                recordStage(timingName, queryStartedAt);
              }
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
              const graph = await requestGraph(
                identityQuestion ? rawQuestion + " Комплекс" : rawQuestion,
                "initialGraphQuery"
              );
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
              const directIdentityFacts = (graph.facts || []).filter(fact =>
                fact?.status !== "retired"
                && fact.subject?.id === "semantic:assistant"
                && fact.predicate === "is_a"
                && fact.id
              );
              const hasSufficientIdentityFact = identityQuestion
                && directIdentityFacts.length === 1
                && !(graph.facts || []).some(fact =>
                  fact?.subject?.id === "semantic:assistant"
                  && fact.predicate === "is_a"
                  && fact.status !== "retired"
                  && fact.id !== directIdentityFacts[0].id
                );
              if (initialNames.length && !hasSufficientIdentityFact) {
                research.attempted = true;
                const focusedQuery = [
                  ...initialNames,
                  "подтверждающие и опровергающие свидетельства",
                  "источники и происхождение",
                  "метод получения и дата"
                ].join(" ");
                try {
                  const additional = await requestGraph(focusedQuery, "evidenceFacetQuery");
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
                  reportWarning("[Knowcraft assistant] Focused evidence research unavailable:", error);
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
              const iterativeResearchStartedAt = stageNow();
              let iterativeQueryIndex = 0;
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
                  const incoming = await requestGraph(query, "iterativeResearchQuery" + (++iterativeQueryIndex));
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
                  reportWarning("[Knowcraft assistant] Iterative evidence research unavailable:", direction.stage, error);
                  research.steps.push({ stage: direction.stage, status: "failed", priority: direction.priority });
                }
              }
              recordStage("iterativeEvidenceResearch", iterativeResearchStartedAt);
              research.finalFactIds = (graph.facts || []).map(fact => fact.id).filter(Boolean);
              research.finalRelationIds = (graph.relations || []).map(relation => relation.id).filter(Boolean);
              return {
                graph,
                matchedNodeIds: (graph.matched_nodes || []).map(node => node.id),
                research
              };
            } catch (error) {
              reportWarning("[Knowcraft assistant] Knowledge graph retrieval unavailable.", error);
              reportDegraded(error, "knowledge-graph-retrieval");
              return null;
            }
          }

    return Object.freeze({retrieveGraphCandidates});
  }
  root.KnowledgeGraphRetrieval=Object.freeze({create:createKnowledgeGraphRetrieval});
})();
