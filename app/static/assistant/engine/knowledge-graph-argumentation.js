/*
 * Argumentation maps, hypothesis verification and gap-directed research.
 * Distinguishes verified graph evidence from unverified hypotheses and
 * never rewrites the answer provenance from newly discovered candidates.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createKnowledgeGraphArgumentation({fetcher,reportWarning=()=>{}}={}) {
    if(typeof fetcher!=="function"||typeof reportWarning!=="function") throw new Error("Graph argumentation dependencies are incomplete.");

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

    return Object.freeze({buildHypothesisVerificationPlan,buildArgumentationMap,researchArgumentationGaps});
  }
  root.KnowledgeGraphArgumentation=Object.freeze({create:createKnowledgeGraphArgumentation});
})();
