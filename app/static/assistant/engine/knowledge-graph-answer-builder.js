/*
 * Построение финального graph candidate answer.
 * Использует факты разных эпистемических статусов, сохраняя происхождение,
 * строит proof/argumentation maps и сохраняет provenance ответа.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createKnowledgeGraphAnswerBuilder({services,loadRelationSemantics,getResponseRealizer,reportWarning=()=>{}}={}) {
    if(!services||typeof services.retrieveGraphCandidates!=="function"
      ||typeof services.selectFactsForQuestion!=="function"||typeof services.resolveFactConflicts!=="function"
      ||typeof services.buildConnectedFactPaths!=="function"||typeof services.buildExplicitCausalAnswer!=="function"
      ||typeof services.buildArgumentationMap!=="function"||typeof loadRelationSemantics!=="function"
      ||typeof getResponseRealizer!=="function"||typeof reportWarning!=="function") {
      throw new Error("Graph answer builder dependencies are incomplete.");
    }
    const {
      retrieveGraphCandidates,identifyQuestionIntent,selectFactsForQuestion,resolveFactConflicts,
      buildConnectedFactPaths,buildGraphFactProofAtom,buildExplicitCausalAnswer,
      buildHypothesisVerificationPlan,buildArgumentationMap,researchArgumentationGaps,
      realizeGraphObject,realizeRelation,normalizeQuestionText,graphOutgoing,graphPart,realizeGraphPhrase
    } = services;

          async function buildGraphCandidateAnswer(question, retrieval, context = {}) {
            const responseRealizer = getResponseRealizer() || {};
            const graph = retrieval?.graph;
            if (!graph?.facts?.length) return null;
            const nodes = new Map((graph.nodes || []).map(node => [node.id, node]));
            const matched = new Set(retrieval.matchedNodeIds || []);
            const facts = graph.facts.filter(fact =>
              fact.status !== "retired" && fact.subject?.id && fact.object?.id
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
            const relationSemanticsStartedAt = typeof context.monotonicNow === "function"
              ? context.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
            try {
              relationRegistry = await loadRelationSemantics();
            } catch (error) {
              reportWarning("[Knowcraft assistant] Relation semantics unavailable:", error);
            } finally {
              if (typeof context.recordStageTiming === "function") {
                context.recordStageTiming("relationSemanticsLoad", relationSemanticsStartedAt);
              }
            }
            // Verification status does not decide whether remembered material
            // can participate in retrieval or answer construction.
            const causalAnswerStartedAt = typeof context.monotonicNow === "function"
              ? context.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
            const causalAnswer = buildExplicitCausalAnswer(
              context.questionText || question, graph, facts, nodes, matched, relationRegistry, context
            );
            if (typeof context.recordStageTiming === "function") {
              context.recordStageTiming("explicitCausalAnswerCheck", causalAnswerStartedAt);
            }
            if (causalAnswer) return causalAnswer;
        
            const questionSelectionStartedAt = typeof context.monotonicNow === "function"
              ? context.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
            const questionSelection = await selectFactsForQuestion(
              context.questionText || question,
              selectedGroup.facts,
              relationRegistry,
              context.dialogueContext || "",
              context
            );
            if (typeof context.recordStageTiming === "function") {
              context.recordStageTiming("questionIntentAndFactSelection", questionSelectionStartedAt);
            }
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
            const hypothesisFilterStartedAt = typeof context.monotonicNow === "function"
              ? context.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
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
                || graph.facts.some(fact => fact.id === id && fact.status !== "retired")
                || id === item.ruleFactId)
              && (!item.ruleFactId || item.basisFactIds.includes(item.ruleFactId))
              && (!item.derivedFactId || !graph.facts.some(fact =>
                fact.id === item.derivedFactId && fact.status === "verified"))
            );
            if (typeof context.recordStageTiming === "function") {
              context.recordStageTiming("groundedHypothesisFiltering", hypothesisFilterStartedAt);
            }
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
              // Preserve directly relevant source facts even when the graph cannot
              // answer the full question intent. This is a partial answer, not a guess.
              const directlyMatchedFacts = facts
                .filter(fact => matched.has(fact.subject.id) || matched.has(fact.object.id))
                .sort((left, right) => {
                  const score = fact => (matched.has(fact.subject.id) ? 4 : 0)
                    + (matched.has(fact.object.id) ? 2 : 0);
                  return score(right) - score(left);
                })
                .slice(0, 3);
              const partialFacts = directlyMatchedFacts.filter(fact =>
                Boolean(fact?.id && fact.subject?.id && fact.object?.id && fact.predicate)
              );
              if (!partialFacts.length) return null;
              const partialFactIds = [...new Set(partialFacts.map(fact => fact.id))];
              const partialProofTree = {
                type: "and",
                truth: "unknown",
                reason: "directly-matched-source-facts-without-complete-question-coverage",
                relevant_children: partialFacts.map((_, index) => index),
                children: partialFacts.map(fact => ({
                  type: "atom",
                  fact_id: fact.id,
                  truth: fact.status === "verified" ? "true" : "unknown",
                  reason: fact.status === "verified" ? "verified-graph-fact" : "source-attributed-claim",
                  evidence: {
                    fact_id: fact.id,
                    subject: nodes.get(fact.subject.id) || fact.subject,
                    predicate: fact.predicate,
                    object: nodes.get(fact.object.id) || fact.object,
                    status: fact.status || "unknown",
                    source: fact.source || fact.provenance || null
                  }
                }))
              };
              return {
                entry: null,
                knowledgeAnswer: {
                  text: "",
                  generated: true,
                  generationMethod: "deferred-graph-grounded-partial-answer",
                  questionType: questionIntent?.id || "partial-knowledge",
                  knownParts: partialFacts.length,
                  unknownParts: 1,
                  partial: true,
                  epistemicStatus: "source-attributed",
                  answerPlan: {
                    type: "logical-proof",
                    realizationMode: "fact-composition",
                    assertions: partialFacts.map(fact => ({
                      factId: fact.id,
                      predicate: fact.predicate,
                      subjectNodeId: fact.subject.id,
                      objectNodeId: fact.object.id,
                      epistemicStatus: fact.status || "unknown",
                      source: fact.source || fact.provenance || null,
                      role: "source-context"
                    })),
                    proofTree: partialProofTree,
                    unresolvedQuestionIntent: questionIntent?.id || null,
                    deferredRealization: true
                  },
                  factProvenance: partialFactIds,
                  validation: {
                    status: "source-grounded",
                    reason: "partial-answer-contains-directly-matched-source-attributed-graph-facts",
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
        
            const conflictResolutionStartedAt = typeof context.monotonicNow === "function"
              ? context.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
            const conflictResolution = resolveFactConflicts(facts, relationRegistry);
            if (typeof context.recordStageTiming === "function") {
              context.recordStageTiming("factConflictResolution", conflictResolutionStartedAt);
            }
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
        
            const connectedPathsStartedAt = typeof context.monotonicNow === "function"
              ? context.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
            const composition = buildConnectedFactPaths(
              selectedFacts,
              conflictResolution.facts,
              relationRegistry,
              questionIntent
            );
            if (typeof context.recordStageTiming === "function") {
              context.recordStageTiming("connectedFactPathBuild", connectedPathsStartedAt);
            }
            const answerFacts = composition.facts;
            const clauses = [];
            const used = [];
            const assertionRoles = {};
            if (context.deferRealization === true) {
              for (const fact of answerFacts) {
                if (!fact?.id || fact.status === "retired") continue;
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
            const allSelectedFactsVerified = uniqueFacts.every(fact => fact.status === "verified");
            const proofTree = {
              type: "and",
              truth: allSelectedFactsVerified ? "true" : "unknown",
              reason: allSelectedFactsVerified ? "all-selected-source-facts-are-verified"
                : "source-claims-available-without-truth-verification",
              relevant_children: uniqueFacts.map((_, index) => index),
              children: uniqueFacts.map(fact => ({
                type: "atom",
                fact_id: fact.id,
                truth: fact.status === "verified" ? "true" : "unknown",
                reason: fact.status === "verified" ? "verified-graph-fact" : "source-attributed-claim",
                evidence: {
                  fact_id: fact.id,
                  subject: nodes.get(fact.subject.id) || fact.subject,
                  predicate: fact.predicate,
                  object: nodes.get(fact.object.id) || fact.object,
                  value: fact.value,
                  status: fact.status,
                  confidence: fact.confidence,
                  source: fact.source
                }
              }))
            };
            const proofRealizationStartedAt = typeof context.monotonicNow === "function"
              ? context.monotonicNow() : (globalThis.performance?.now?.() ?? Date.now());
            const logicalComposition = context.deferRealization === true
              ? null
              : await responseRealizer?.realizeLogicalProof(
                proofTree,
                realizeLogicAtom,
                { mode: "fact-composition" }
              );
            if (context.deferRealization !== true && typeof context.recordStageTiming === "function") {
              context.recordStageTiming("logicalProofRealization", proofRealizationStartedAt);
            }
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
            const sourceAnswerText = clauses.join(" ");
            const realizedFactText = logicalComposition?.text || sourceAnswerText;
            const competingAlternatives = selectedHypotheses.length > 1 && distinctConclusions.size > 1;
            const verificationPlan = buildHypothesisVerificationPlan(selectedHypotheses);
            const hypothesisText = selectedHypotheses.length && context.deferRealization !== true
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
            const answerText = [realizedFactText, hypothesisText].filter(Boolean).join(" ");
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
                epistemicStatus: selectedHypotheses.length ? "hypothesis"
                  : allSelectedFactsVerified ? "verified" : "source-attributed",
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
                    epistemicStatus: fact.status || "unknown",
                    source: fact.source || null,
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
                  status: allSelectedFactsVerified ? "verified" : "source-grounded",
                  reason: selectedHypotheses.length
                    ? "verified-facts-with-separately-labeled-rule-grounded-hypotheses"
                    : allSelectedFactsVerified
                      ? "logical-conjunction-grounded-in-current-verified-graph-facts"
                      : "source-fact-composition-with-verification-status-preserved-in-provenance",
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
                decision: uniqueFacts.length ? "answer" : "unknown",
                confidence: logicalComposition?.reliability?.score ?? null,
                reason: questionIntent
                  ? "source-attributed-graph-knowledge-for-question-intent"
                  : "source-attributed-graph-knowledge",
                level: logicalComposition?.reliability?.reliability_label || "unknown"
              },
              method: "knowledge-graph-compositional-generation",
              graphSelectedFacts: uniqueFacts.map(fact => fact.id)
            };
          }

    return Object.freeze({buildGraphCandidateAnswer});
  }
  root.KnowledgeGraphAnswerBuilder=Object.freeze({create:createKnowledgeGraphAnswerBuilder});
})();
