/*
 * Поиск ответа по knowledge entries, dialogue claims и logical proofs.
 * Сохраняет source selection, graph fallback, reliability cache boundaries
 * и раздельные verification/epistemic statuses.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createKnowledgeAnswerSearch({
    services,fetcher,clearFactReliabilityCache,getFactRealizer,getResponseRealizer,
    getSearchKnowledgeSemantically,getSearchKnowledge
  }={}) {
    if(!services||typeof services.parseQuestionLogic!=="function"
      ||typeof services.countLogicAtoms!=="function"
      ||typeof services.resolveQuestionLogic!=="function"
      ||typeof services.collectProofFactIds!=="function"
      ||typeof services.retrieveFormulaCandidates!=="function"
      ||typeof services.realizeLogicAtom!=="function"
      ||typeof services.applyVerifiedRulesToRetrievedFacts!=="function"
      ||typeof services.buildFactAnswer!=="function"
      ||typeof services.buildTopicSuggestions!=="function"
      ||typeof services.buildConceptComparison!=="function"
      ||typeof services.validateGeneratedAnswer!=="function"
      ||typeof services.retrieveGraphCandidates!=="function"
      ||typeof services.buildGraphCandidateAnswer!=="function"
      ||typeof services.buildArgumentationMap!=="function"
      ||typeof services.assessKnowledgeEvidence!=="function"
      ||typeof services.reportDegraded!=="function"
      ||typeof services.loadRelationSemantics!=="function"
      ||typeof fetcher!=="function"||typeof clearFactReliabilityCache!=="function"
      ||typeof getFactRealizer!=="function"||typeof getResponseRealizer!=="function"
      ||typeof getSearchKnowledgeSemantically!=="function"||typeof getSearchKnowledge!=="function") {
      throw new Error("Knowledge answer search dependencies are incomplete.");
    }
    const {
      parseQuestionLogic,countLogicAtoms,resolveQuestionLogic,collectProofFactIds,
      retrieveFormulaCandidates,realizeLogicAtom,applyVerifiedRulesToRetrievedFacts,
      buildFactAnswer,buildTopicSuggestions,buildConceptComparison,validateGeneratedAnswer,
      buildGraphCandidateAnswer,retrieveGraphCandidates,buildArgumentationMap,
      assessKnowledgeEvidence,reportDegraded,loadRelationSemantics
    } = services;

          function findExactTopicEntry(topicTerms, knowledge) {
            const normalizeTerm = value => String(value || "").toLocaleLowerCase("ru")
              .replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/giu, " ").trim().replace(/\s+/gu, " ");
            const terms = [...new Set((topicTerms || []).map(normalizeTerm).filter(Boolean))];
            if (!terms.length) return null;
            const ranked = [];
            for (const entry of knowledge?.entries || []) {
              const facts = entry?.facts || {};
              const name = normalizeTerm(facts.name || facts.subject || "");
              const forms = [
                ...(Array.isArray(facts.grammar?.forms) ? facts.grammar.forms : []),
                ...(Array.isArray(entry.aliases) ? entry.aliases : [])
              ].map(normalizeTerm).filter(Boolean);
              const keywords = (Array.isArray(entry.keywords) ? entry.keywords : [])
                .map(normalizeTerm).filter(Boolean);
              let rank = 0;
              if (terms.some(term => name === term)) rank = 3;
              else if (terms.some(term => forms.includes(term))) rank = 2;
              else if (terms.some(term => keywords.includes(term))) rank = 1;
              if (rank) ranked.push({ entry, rank });
            }
            ranked.sort((left, right) => right.rank - left.rank);
            if (!ranked.length || (ranked[1] && ranked[1].rank === ranked[0].rank
              && ranked[1].entry.id !== ranked[0].entry.id)) return null;
            return ranked[0].entry;
          }

          function findCountQuestionEntries(question, knowledge) {
            if (!/(?:^|\s)сколько(?:\s|$)/u.test(String(question||"").toLocaleLowerCase("ru"))) return [];
            const words=new Set((String(question||"").toLocaleLowerCase("ru").replace(/ё/g,"е").match(/[а-я]+/gu)||[]));
            const matches=[];
            for(const entry of knowledge?.entries||[]){
              const facts=entry?.facts;
              if(!facts?.name)continue;
              const grammar=facts.grammar||{};
              const forms=[facts.name,...(grammar.forms||[]),...(grammar.pluralForms||[])]
                .map(value=>String(value||"").toLocaleLowerCase("ru").replace(/ё/g,"е"));
              if(forms.some(form=>form&&words.has(form)))matches.push(entry);
            }
            return matches;
          }
        
          async function searchDialogueClaims(question, limit = 5) {
            const response = await fetcher("/api/assistant/dialogue-recall/search", {
              method: "POST", credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ query: String(question || "").slice(0, 420), limit })
            });
            if (!response.ok) throw new Error("Dialogue claim search failed: " + response.status);
            const result = await response.json();
            return Array.isArray(result.claims) ? result.claims : [];
          }
        
          async function findAnswer(question, knowledge, context = {}) {
            const responseRealizer = getResponseRealizer() || {};
            const factRealizer = getFactRealizer() || {};
            const searchKnowledgeSemantically = getSearchKnowledgeSemantically();
            const searchKnowledge = getSearchKnowledge();
            clearFactReliabilityCache();
            const parsedQuestionLogic = parseQuestionLogic(question);
            const semanticTopicTerms = (context.semanticAnalysis?.semanticRoles || [])
              .filter(role => role?.role === "topic" && typeof role.lemma === "string" && role.lemma.trim())
              .map(role => role.lemma.trim());
            const exactSemanticTopicEntry = findExactTopicEntry(semanticTopicTerms, knowledge);
            if (context.deferRealization === true
              && exactSemanticTopicEntry?.verification?.status !== "verified"
              && exactSemanticTopicEntry) {
              return {
                entry: exactSemanticTopicEntry,
                knowledgeAnswer: {
                  text: factRealizer.buildUnverifiedCandidate?.(exactSemanticTopicEntry) || "",
                  generated: false,
                  unverified: true,
                  epistemicStatus: "unverified",
                  questionType: "unverified-semantic-topic",
                  knownParts: 0,
                  unknownParts: 1,
                  partial: false
                },
                knowledgeEvidence: {
                  decision: "unknown",
                  confidence: 0,
                  reason: "exact-semantic-topic-entry-found-awaiting-unverified-consent",
                  level: "unknown"
                },
                method: "exact-semantic-topic"
              };
            }

            let proofTree = context.logicProofTree || null;
            let proofFormula = null;
            if (!proofTree) {
              const formulaCandidates = await retrieveFormulaCandidates(question);
              proofFormula = formulaCandidates.find(item => item?.evaluation?.explanation && Number(item.match_score || 0) >= 0.35) || null;
              proofTree = proofFormula?.evaluation?.explanation || null;
            }
            if (proofTree) {
              if (context.deferRealization === true) {
                const factIds = collectProofFactIds(proofTree);
                const proofTruth = proofFormula?.evaluation?.truth || proofTree.truth || "unknown";
                if (factIds.length && proofTruth !== "unknown") {
                  return {
                    entry: null,
                    knowledgeAnswer: {
                      text: "",
                      generated: false,
                      generationMethod: "deferred-logical-proof-realization",
                      questionType: "logical-explanation",
                      knownParts: factIds.length,
                      unknownParts: proofTree.truth === "unknown" ? 1 : 0,
                      partial: proofTree.truth === "unknown",
                      factProvenance: factIds,
                      answerPlan: {
                        type: "logical-proof",
                        deferredRealization: true,
                        proofTree,
                        formulaId: proofFormula?.id || null,
                        logicalKey: proofFormula?.logical_key || null,
                        formulaTruth: proofFormula?.evaluation?.truth || proofTree.truth || "unknown"
                      }
                    },
                    knowledgeEvidence: {
                      decision: "answer",
                      confidence: null,
                      reason: "logical-proof-preserved-for-content-first-realization",
                      level: "unknown"
                    },
                    method: "logic-proof-content-planning"
                  };
                }
              } else {
                const logicalAnswer = await responseRealizer?.realizeLogicalProof(
                  proofTree,
                  context.realizeLogicAtom || realizeLogicAtom
                );
                if (logicalAnswer && logicalAnswer.answerPlan?.truth !== "unknown") {
                  return {
                    entry: null,
                    knowledgeAnswer: {
                      ...logicalAnswer,
                      answerPlan: {
                        ...logicalAnswer.answerPlan,
                        formulaId: proofFormula?.id || null,
                        logicalKey: proofFormula?.logical_key || null,
                        formulaTruth: proofFormula?.evaluation?.truth || logicalAnswer.answerPlan?.truth
                      }
                    },
                    knowledgeEvidence: {
                      decision: logicalAnswer.reliability?.score == null ? "unknown" : "answer",
                      confidence: logicalAnswer.reliability?.score ?? 0,
                      reason: "logical-proof-realized-from-source-facts-and-evidence-reliability",
                      level: logicalAnswer.reliability?.reliability_label || "unknown"
                    },
                    method: "logic-proof-fact-realization"
                  };
                }
              }
            }
        
            const graphRetrieval = await retrieveGraphCandidates(question, knowledge);
            if (graphRetrieval) {
              await applyVerifiedRulesToRetrievedFacts(graphRetrieval);
            }
            if (parsedQuestionLogic && countLogicAtoms(parsedQuestionLogic) > 1 && graphRetrieval?.graph?.facts?.length) {
              try {
                const relationRegistry = await loadRelationSemantics();
                const nodes = new Map((graphRetrieval.graph.nodes || []).map(node => [node.id, node]));
                const verifiedFacts = graphRetrieval.graph.facts.filter(fact =>
                  fact.status === "verified" && fact.subject?.id && fact.object?.id
                  && nodes.has(fact.subject.id) && nodes.has(fact.object.id)
                );
                const questionProof = await resolveQuestionLogic(parsedQuestionLogic, verifiedFacts, relationRegistry, context);
                const usedFacts = new Set(verifiedFacts.map(fact => fact.id));
                if (context.deferRealization === true) {
                  const provenance = collectProofFactIds(questionProof);
                  const grounded = provenance.length > 0 && provenance.every(id => usedFacts.has(id));
                  if (grounded && questionProof.truth !== "unknown") {
                    return {
                      entry: null,
                      knowledgeAnswer: {
                        text: "",
                        generated: false,
                        generationMethod: "deferred-question-logic-realization",
                        questionType: "logical-explanation",
                        knownParts: provenance.length,
                        unknownParts: questionProof.truth === "unknown" ? 1 : 0,
                        partial: questionProof.truth === "unknown",
                        factProvenance: provenance,
                        answerPlan: {
                          type: "logical-proof", deferredRealization: true,
                          proofTree: questionProof, parsedQuestionLogic
                        },
                        argumentationMap: buildArgumentationMap({
                          factProvenance: provenance,
                          answerPlan: { proofTree: questionProof }
                        }, graphRetrieval)
                      },
                      knowledgeEvidence: {
                        decision: questionProof.truth === "true" || questionProof.truth === "false" ? "answer" : "unknown",
                        confidence: null,
                        reason: "question-connectives-resolved-from-verified-facts-before-realization",
                        level: "unknown"
                      },
                      method: "question-logic-content-planning"
                    };
                  }
                } else {
                  const proofAnswer = await responseRealizer?.realizeLogicalProof(questionProof, realizeLogicAtom);
                  if (proofAnswer && proofAnswer.answerPlan?.truth !== "unknown") {
                    const provenance = proofAnswer.factProvenance || [];
                    const grounded = provenance.length > 0 && provenance.every(id => usedFacts.has(id));
                    if (grounded) {
                      return {
                        entry: null,
                        knowledgeAnswer: {
                          ...proofAnswer,
                          generationMethod: "question-logic-proof-from-verified-graph-facts",
                          answerPlan: { ...proofAnswer.answerPlan, parsedQuestionLogic, proofTree: questionProof },
                          argumentationMap: buildArgumentationMap({
                            ...proofAnswer, answerPlan: { ...proofAnswer.answerPlan, proofTree: questionProof }
                          }, graphRetrieval)
                        },
                        knowledgeEvidence: {
                          decision: proofAnswer.reliability?.score == null ? "unknown" : "answer",
                          confidence: proofAnswer.reliability?.score ?? 0,
                          reason: "question-connectives-resolved-through-verified-facts-and-evidence-reliability",
                          level: proofAnswer.reliability?.reliability_label || "unknown"
                        },
                        method: "question-logic-proof"
                      };
                    }
                  }
                }
              } catch (error) {
                console.warn("[Knowcraft assistant] Question logic resolution unavailable:", error);
              reportDegraded(error, "question-logic-resolution");
              }
            }
            const graphAnswer = await buildGraphCandidateAnswer(question, graphRetrieval, context);
            if (graphAnswer) {
              if (graphAnswer.knowledgeAnswer) {
                graphAnswer.knowledgeAnswer.research = graphRetrieval?.research || null;
                graphAnswer.knowledgeAnswer.argumentationMap = buildArgumentationMap(
                  graphAnswer.knowledgeAnswer, graphRetrieval
                );
              }
              return graphAnswer;
            }
            if (context.liveWorldRequested && context.deferRealization === true) {
              return {
                entry: null,
                knowledgeAnswer: {
                  text: "",
                  generated: false,
                  generationMethod: "deferred-live-world-realization",
                  questionType: "live-world-count",
                  knownParts: 0,
                  unknownParts: 0,
                  partial: false,
                  factProvenance: ["KnowcraftGameAgent.getVisibleResources"],
                  answerPlan: {
                    type: "live-world-snapshot",
                    deferredRealization: true,
                    snapshot: context.liveWorldSnapshot || null
                  }
                },
                knowledgeEvidence: {
                  decision: context.liveWorldSnapshot?.ready ? "answer" : "unknown",
                  confidence: context.liveWorldSnapshot?.ready ? 1 : 0,
                  reason: context.liveWorldSnapshot?.ready ? "live-runtime-snapshot-preserved-for-realization" : "live-runtime-snapshot-unavailable",
                  level: context.liveWorldSnapshot?.ready ? "high" : "low"
                },
                method: "live-world-content-planning"
              };
            }
            const liveAnswer = context.liveWorldRequested
              ? await factRealizer?.buildLiveWorldAnswer(question, context.liveWorldSnapshot)
              : null;
            if (liveAnswer) {
              return {
                entry: null,
                knowledgeAnswer: liveAnswer,
                knowledgeEvidence: { decision: "answer", confidence: 1, reason: "live-runtime-fact", level: "high" },
                method: "fact-realizer-live-world"
              };
            }
            const countEntries=findCountQuestionEntries(question,knowledge);
            if(countEntries.length>1){
              return {
                entry:null,
                knowledgeAnswer:{
                  text:"Ты спрашиваешь о количестве сразу нескольких объектов. Уточни, какой именно объект нужно посчитать.",
                  knownParts:0,unknownParts:1,partial:false,generated:false,
                  questionType:"entity-count"
                },
                knowledgeEvidence:{decision:"unknown",confidence:0,reason:"ambiguous-count-entities",level:"low"},
                method:"ambiguous-count-question"
              };
            }
            const countEntry=countEntries[0]||null;
            if(countEntry){
              if (context.deferRealization === true && countEntry.verification?.status === "verified") {
                return {
                  entry: countEntry,
                  knowledgeAnswer: {
                    text: "",
                    generated: false,
                    generationMethod: "deferred-verified-entry-realization",
                    questionType: "entity-count",
                    knownParts: 0,
                    unknownParts: 0,
                    partial: false,
                    factProvenance: [countEntry.id],
                    answerPlan: { type: "verified-entry", deferredRealization: true, sourceEntryId: countEntry.id }
                  },
                  knowledgeEvidence: { decision: "answer", confidence: 1, reason: "verified-count-source-preserved-before-realization", level: "high" },
                  method: "direct-count-content-planning"
                };
              }
              const countAnswer=await buildFactAnswer(question,countEntry,knowledge);
              if(countAnswer){
                countAnswer.generationMethod = "fact-realizer-verified-facts";
                const validation=validateGeneratedAnswer(countAnswer,knowledge,countEntry);
                if(validation.valid){
                  return {
                    entry:countEntry,
                    knowledgeAnswer:countAnswer,
                    knowledgeEvidence:{decision:"answer",confidence:1,reason:"verified-entity-count-fact",level:"high"},
                    method:"direct-count-fact"
                  };
                }
              }
              return {
                entry:countEntry,
                knowledgeAnswer:{
                  text:"Я пока не знаю точное количество: в моей базе нет подтверждённого числового факта об этом объекте.",
                  knownParts:0,unknownParts:1,partial:false,generated:false,
                  questionType:"entity-count"
                },
                knowledgeEvidence:{decision:"unknown",confidence:0,reason:"missing-verified-count-fact",level:"low"},
                method:"count-fact-unavailable"
              };
            }
            const comparisonAnswer = buildConceptComparison(question, knowledge);
            if (comparisonAnswer) {
              const validation = validateGeneratedAnswer(comparisonAnswer, knowledge);
              if (!validation.valid) return null;
              return {
                entry: { id: "ontology-comparison", topic: "world-concepts", questions: [String(question || "")],
                  keywords: ["сравнение понятий"], answer: "", verification: { status: "verified" } },
                knowledgeAnswer: { ...comparisonAnswer, generationMethod: "deferred-ontology-comparison" },
                knowledgeEvidence: { decision: "answer", confidence: 0.9,
                  reason: "ontology-comparison-plan-grounded-in-paired-facts", level: "high" },
                method: "ontology-comparison"
              };
            }
            const topicTerms = (context.semanticAnalysis?.semanticRoles || [])
              .filter(role => role?.role === "topic" && typeof role.lemma === "string" && role.lemma.trim())
              .map(role => role.lemma.trim());
            const exactTopicEntry = findExactTopicEntry(topicTerms, knowledge);
            let result = exactTopicEntry ? {
              entry: exactTopicEntry,
              score: 1,
              keywordScore: 1,
              keywordAgreement: true,
              semanticScore: null,
              semanticMargin: null,
              conceptAgreement: true,
              method: "exact-semantic-topic"
            } : null;
            if (!result && typeof searchKnowledgeSemantically === "function") {
              try {
                const semanticSearchQuestion = [...new Set([String(question || "").trim(), ...topicTerms])]
                  .filter(Boolean).join(" ");
                result = await searchKnowledgeSemantically(semanticSearchQuestion, knowledge);
              } catch (error) {
                console.warn("[Knowcraft assistant] Semantic search unavailable.", error);
              reportDegraded(error, "semantic-search");
              }
            }
            if (!result) {
              const lexical = searchKnowledge(question, knowledge);
              // Keyword-only retrieval is accepted only for a near-exact question match.
              if (lexical?.score >= 0.9) {
                result = {
                  entry: lexical.entry,
                  score: lexical.score,
                  keywordScore: lexical.score,
                  keywordAgreement: true,
                  semanticScore: null,
                  semanticMargin: null,
                  conceptAgreement: false,
                  method: "strict-keyword-only"
                };
              }
            }
            if (!result || result.entry?.verification?.status !== "verified") {
              try {
                const claims = await searchDialogueClaims(question, 5);
                const candidate = claims.find(item => Number(item.match_score || 0) >= 0.25
                  && item.status === "unverified"
                  && typeof item.source?.text === "string"
                  && item.source.text.trim());
                if (candidate) {
                  const original = candidate.source.text.trim();
                  const deferred = context.deferRealization === true;
                  const framedText = deferred ? "" : (factRealizer?.frameEpistemicClaim?.(
                    original,
                    { reliability_label: "unknown" },
                    candidate.source
                  ) || ("В одном из прошлых разговоров прозвучало: «" + original
                    + "». Это сохранённое утверждение, но оно пока не подтверждено независимо."));
                  return {
                    entry: null,
                    dialogueClaim: candidate,
                    knowledgeAnswer: {
                      text: framedText,
                      generated: !deferred,
                      unverified: true,
                      epistemicStatus: "unverified-dialogue-claim",
                      questionType: "recalled-dialogue-claim",
                      factProvenance: [candidate.id],
                      answerPlan: {
                        type: "dialogue-claim",
                        deferredRealization: deferred,
                        epistemicStatus: "unverified",
                        sourceText: original,
                        sourceType: candidate.source?.type || "dialogue-user-claim",
                        sourceRecordId: candidate.id,
                        recordedAt: candidate.recorded_at || null
                      }
                    },
                    knowledgeEvidence: {
                      decision: "answer",
                      confidence: 0,
                      reason: "recalled-unverified-dialogue-claim",
                      level: "unknown"
                    },
                    method: "dialogue-claim-recall"
                  };
                }
              } catch (error) {
                console.warn("[Knowcraft assistant] Dialogue claim recall unavailable:", error);
              reportDegraded(error, "dialogue-claim-recall");
              }
            }
            if (!result) return null;
            if (result.entry && result.entry.verification?.status !== "verified") {
              const sourcedAnswer = await factRealizer?.buildKnowledgePartsAnswer?.(
                question, result.entry, knowledge
              );
              if (sourcedAnswer) {
                const validation = validateGeneratedAnswer(sourcedAnswer, knowledge, result.entry);
                if (validation.valid) {
                  return {
                    ...result,
                    knowledgeAnswer: {
                      ...sourcedAnswer,
                      validation: { ...sourcedAnswer.validation, ...validation }
                    },
                    knowledgeEvidence: {
                      decision: "answer",
                      confidence: 0.9,
                      reason: "answer-composed-from-verified-source-entries",
                      level: "high"
                    },
                    method: "verified-source-knowledge-composition"
                  };
                }
              }
            }
            const evidence = assessKnowledgeEvidence(result);
            if (context.deferRealization === true && result.entry.verification?.status === "verified"
              && evidence.decision === "answer") {
              return {
                ...result,
                knowledgeEvidence: evidence,
                knowledgeAnswer: {
                  text: "",
                  generated: false,
                  generationMethod: "deferred-verified-entry-realization",
                  questionType: "verified-knowledge-entry",
                  knownParts: 0,
                  unknownParts: 0,
                  partial: false,
                  factProvenance: [result.entry.id],
                  answerPlan: {
                    type: "verified-entry",
                    deferredRealization: true,
                    sourceEntryId: result.entry.id
                  }
                }
              };
            }
            let answer = result.entry.verification?.status === "verified"
              ? await buildFactAnswer(question, result.entry, knowledge)
              : null;
            if (answer?.generated) answer.generationMethod = "fact-realizer-verified-facts";
            if (!answer || !String(answer.text || "").trim()) {
              answer = {
                text: "",
                knownParts: 0,
                unknownParts: 1,
                partial: false,
                generated: false,
                questionType: "unsupported-realization"
              };
            }
            const answerValidation = validateGeneratedAnswer(answer, knowledge, result.entry);
            if (!answerValidation.valid) {
              answer = {
                text: "",
                knownParts: 0,
                unknownParts: 1,
                partial: false,
                generated: false,
                questionType: "invalid-generated-answer",
                validation: { status: "unverified", reason: answerValidation.reason }
              };
            }
            const finalEvidence = String(answer.text || "").trim()
              ? evidence
              : { ...evidence, decision: "unknown", reason: "no-generated-answer", level: "low" };
            return { ...result, knowledgeEvidence: finalEvidence, knowledgeAnswer: answer };
          }
        

    return Object.freeze({findCountQuestionEntries,searchDialogueClaims,findAnswer});
  }
  root.KnowledgeAnswerSearch=Object.freeze({create:createKnowledgeAnswerSearch});
})();
