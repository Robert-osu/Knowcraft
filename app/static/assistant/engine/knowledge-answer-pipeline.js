(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createKnowledgeAnswerPipeline = function createKnowledgeAnswerPipeline({
    assessKnowledgeEvidence,
    parseQuestionLogic,
    countLogicAtoms,
    resolveQuestionLogic,
    collectProofFactIds,
    retrieveFormulaCandidates,
    realizeLogicAtom,
    applyVerifiedRulesToRetrievedFacts,
    buildArgumentationMap,
    retrieveGraphCandidates,
    buildGraphCandidateAnswer,
    loadRelationSemantics,
    reportDegraded
  }) {
      async function buildFactAnswer(question, entry, knowledge) {
        return await root.factRealizer?.buildFactAnswer(question, entry, knowledge) || null;
      }
    
      function buildTopicSuggestions(knowledge, limit = 5) {
        const labels = {
          project: "идее и назначении Knowcraft",
          "assistant-role": "роли Комплекса",
          gameplay: "игровом мире и его механиках",
          mining: "добыче ресурсов",
          controls: "управлении роботом",
          scan: "сканировании территории",
          "world-concepts": "объектах игрового мира",
          player: "твоём игровом персонаже"
        };
        const seen = new Set();
        const topics = [];
        for (const entry of knowledge?.entries || []) {
          if (entry?.verification?.status !== "verified") continue;
          const topic = String(entry.topic || "").trim();
          if (!topic || seen.has(topic)) continue;
          const question = (entry.questions || []).find(value => String(value || "").trim());
          const label = labels[topic];
          if (!label || !question) continue;
          seen.add(topic);
          topics.push({ topic, label, question: String(question).trim(), sourceEntryId: entry.id });
        }
        const selected = topics.slice(0, Math.max(1, Math.min(8, Number(limit) || 5)));
        if (!selected.length) {
          return { text: "Пока в моей базе нет тем с подтверждёнными сведениями.", topics: [], source: "verified-knowledge-index" };
        }
        const lines = selected.map(item => "• " + item.label + " — например: «" + item.question + "».");
        return {
          text: "Я могу предложить темы, по которым у меня есть проверенные сведения:\n" +
            lines.join("\n") +
            "\nМожем начать с любой из них или выбрать другую тему.",
          topics: selected,
          source: "verified-knowledge-index"
        };
      }
    
      function evaluateLogic(facts, rules) {
        const records = Array.isArray(facts) ? facts
          : root.knowledgeSchema?.toLogicFacts(facts?.registry || facts) || [];
        return root.logicEngine?.evaluate(records, rules) || {
          facts: [], conclusions: [], conflicts: [], appliedRules: [], rejectedRules: [], complete: false
        };
      }
    
      function buildConceptComparison(question, knowledge) {
        const q = String(question || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
        if (!/(чем|разниц|отлич|сравн|общее|похож)/.test(q)) return null;
        const registry = knowledge?.registry || root.knowledgeSchema?.buildRegistry(knowledge, knowledge?.ontology);
        const matches = [];
        for (const concept of registry?.concepts || []) {
          if (concept.type !== "entity") continue;
          const aliases = [concept.name, ...(concept.aliases || [])]
            .filter(value => String(value || "").trim().length >= 3)
            .sort((x, y) => String(y).length - String(x).length);
          const alias = aliases.find(value => q.includes(String(value).toLocaleLowerCase("ru").replace(/ё/g, "е")));
          if (alias && !matches.some(item => item.id === concept.id)) matches.push({ id: concept.id, name: concept.name, alias: alias.length });
        }
        matches.sort((x, y) => y.alias - x.alias);
        if (matches.length !== 2) return null;
        const comparison = root.knowledgeSchema?.compareEntities(registry, matches[0].id, matches[1].id);
        if (!comparison?.found) return null;
        const supported = new Set(["properties.minable", "properties.passable", "properties.occupiesCell"]);
        const factFor = (entityId, key, value) => (registry.facts || []).find(fact =>
          fact.entityId === entityId && fact.key === key && fact.verification?.status === "verified"
          && JSON.stringify(fact.value) === JSON.stringify(value));
        const shared = [];
        for (const item of comparison.shared) {
          if (!supported.has(item.key)) continue;
          const left = factFor(matches[0].id, item.key, item.value), right = factFor(matches[1].id, item.key, item.value);
          if (left && right) shared.push({ key: item.key, value: item.value, factIds: [left.id, right.id] });
        }
        const different = [];
        for (const item of comparison.different) {
          if (!supported.has(item.key)) continue;
          const left = factFor(matches[0].id, item.key, item.left), right = factFor(matches[1].id, item.key, item.right);
          if (left && right) different.push({ key: item.key, leftValue: item.left, rightValue: item.right, factIds: [left.id, right.id] });
        }
        const factProvenance = [...new Set([...shared, ...different].flatMap(item => item.factIds))];
        if (!factProvenance.length) return null;
        return {
          text: "", generated: true, knownParts: shared.length + different.length,
          unknownParts: comparison.unknown.length ? 1 : 0, partial: comparison.unknown.length > 0,
          questionType: "concept-comparison", factProvenance,
          answerPlan: {
            type: "concept-comparison", deferredRealization: true,
            entities: { left: { id: matches[0].id, name: matches[0].name }, right: { id: matches[1].id, name: matches[1].name } },
            shared, different,
            unknown: comparison.unknown.map(item => ({ key: item.key, knownFor: item.knownFor || null })),
            factProvenance
          },
          validation: { status: "verified", reason: "comparison-plan-bound-to-paired-verified-facts", checkedAssertions: factProvenance.length }
        };
      }
    
      function validateGeneratedAnswer(answer, knowledge, entry = null) {
        if (!answer?.generated) return { valid: true, reason: "not-generated" };
        const validation = answer.validation;
        if (validation?.status !== "verified" || !(validation.checkedAssertions > 0)) {
          return { valid: false, reason: "missing-validation-evidence" };
        }
        if (answer.questionType === "knowledge-parts") {
          if (answer.sourceEntryId !== entry?.id) {
            return { valid: false, reason: "knowledge-parts-source-entry-mismatch" };
          }
          if (answer.generationMethod === "verified-source-knowledge-parts") {
            const sourceParts = answer.answerPlan?.sourceParts || [];
            const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
            const sourceEntries = new Map((knowledge?.entries || []).map(item => [item.id, item]));
            const expected = sourceParts.map(part => {
              const source = sourceEntries.get(part.sourceEntryId);
              const item = source?.knowledgeParts?.[part.partIndex];
              return source?.verification?.status === "verified" && item?.status === "known"
                && String(item.text || "").trim() === part.text
                ? part.sourceEntryId + ":knowledgeParts:" + part.partIndex : null;
            });
            if (!expected.length || expected.some(id => !id)
              || provenance.length !== expected.length
              || expected.some((id, index) => provenance[index] !== id)
              || validation.checkedAssertions !== expected.length) {
              return { valid: false, reason: "verified-source-knowledge-parts-provenance-invalid" };
            }
            return { valid: true, reason: "verified-source-knowledge-parts" };
          }
          if (entry?.verification?.status !== "verified") {
            return { valid: false, reason: "knowledge-parts-source-not-verified" };
          }
          const expected = (entry.knowledgeParts || [])
            .map((part, index) => ({ part, index }))
            .filter(item => item.part?.status === "known" && String(item.part.text || "").trim())
            .map(item => entry.id + ":knowledgeParts:" + item.index);
          const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
          if (!expected.length || provenance.length !== expected.length ||
              expected.some((id, index) => provenance[index] !== id) ||
              validation.checkedAssertions !== expected.length) {
            return { valid: false, reason: "knowledge-parts-provenance-invalid" };
          }
          return { valid: true, reason: "knowledge-parts-verified" };
        }
        if (answer.questionType === "concept-comparison") {
          const registry = knowledge?.registry || root.knowledgeSchema?.buildRegistry(knowledge, knowledge?.ontology);
          const plan = answer.answerPlan || {}, entities = plan.entities || {};
          if (plan.type !== "concept-comparison" || !entities.left?.id || !entities.right?.id || entities.left.id === entities.right.id)
            return { valid: false, reason: "comparison-entity-plan-invalid" };
          const facts = new Map((registry?.facts || []).filter(fact => fact.verification?.status === "verified").map(fact => [fact.id, fact]));
          const assertions = [...(plan.shared || []).map(item => ({ ...item, leftValue: item.value, rightValue: item.value })), ...(plan.different || [])];
          const expected = [];
          for (const item of assertions) {
            if (!item.key || !Array.isArray(item.factIds) || item.factIds.length !== 2)
              return { valid: false, reason: "comparison-assertion-shape-invalid" };
            const left = facts.get(item.factIds[0]), right = facts.get(item.factIds[1]);
            if (!left || !right || left.entityId !== entities.left.id || right.entityId !== entities.right.id
              || left.key !== item.key || right.key !== item.key
              || JSON.stringify(left.value) !== JSON.stringify(item.leftValue)
              || JSON.stringify(right.value) !== JSON.stringify(item.rightValue))
              return { valid: false, reason: "comparison-fact-pair-mismatch" };
            expected.push(left.id, right.id);
          }
          const unique = [...new Set(expected)], provenance = answer.factProvenance || [], planIds = plan.factProvenance || [];
          if (!unique.length || provenance.length !== unique.length || planIds.length !== unique.length
            || unique.some(id => !provenance.includes(id) || !planIds.includes(id))
            || validation.checkedAssertions !== unique.length)
            return { valid: false, reason: "comparison-provenance-invalid" };
          return { valid: true, reason: "comparison-paired-facts-verified", checkedAssertions: unique.length };
        }
        if (!entry || answer.sourceEntryId !== entry.id) {
          return { valid: false, reason: "source-entry-mismatch" };
        }
        if (answer.generationMethod === "verified-entry-name-realization") {
          const assertion = answer.answerPlan?.assertions?.[0];
          const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
          if (entry.verification?.status !== "verified"
            || !entry.facts?.name
            || assertion?.factKey !== "facts.name"
            || assertion?.value !== entry.facts.name
            || provenance.length !== 1
            || provenance[0] !== entry.id + ":facts:name"
            || validation.checkedAssertions !== 1) {
            return { valid: false, reason: "verified-entry-name-provenance-invalid" };
          }
          return { valid: true, reason: "verified-entry-name" };
        }
        if (answer.generationMethod === "atomic-fact-realization") {
          const sourceFacts = new Map((entry.atomicFacts || []).map(fact => [entry.id + ":atomicFacts:" + fact.id, fact]));
          const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
          const assertions = answer.answerPlan?.assertions || [];
          if (!provenance.length || provenance.length !== assertions.length ||
              provenance.length !== validation.checkedAssertions ||
              provenance.some((id, index) => {
                const fact = sourceFacts.get(id);
                return !fact || fact.object !== assertions[index]?.value ||
                  fact.predicate !== assertions[index]?.predicate;
              })) {
            return { valid: false, reason: "atomic-fact-provenance-invalid" };
          }
          return { valid: true, reason: "atomic-facts-verified" };
        }
        const assertionCount = answer.answerPlan?.assertions?.length || 0;
        const provenanceCount = Array.isArray(answer.factProvenance) ? answer.factProvenance.length : 0;
        if (assertionCount && assertionCount !== validation.checkedAssertions) {
          return { valid: false, reason: "assertion-count-mismatch" };
        }
        if (!assertionCount && !provenanceCount) {
          return { valid: false, reason: "empty-provenance" };
        }
        return { valid: true, reason: "generated-answer-verified" };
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
        const response = await fetch("/api/assistant/dialogue-recall/search", {
          method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: String(question || "").slice(0, 420), limit })
        });
        if (!response.ok) throw new Error("Dialogue claim search failed: " + response.status);
        const result = await response.json();
        return Array.isArray(result.claims) ? result.claims : [];
      }
    
      async function findAnswer(question, knowledge, context = {}) {
        factReliabilityCache.clear();
        const parsedQuestionLogic = parseQuestionLogic(question);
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
            const logicalAnswer = await root.responseRealizer?.realizeLogicalProof(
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
              const proofAnswer = await root.responseRealizer?.realizeLogicalProof(questionProof, realizeLogicAtom);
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
          ? await root.factRealizer?.buildLiveWorldAnswer(question, context.liveWorldSnapshot)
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
        let result = null;
        if (typeof root.searchKnowledgeSemantically === "function") {
          try {
            result = await root.searchKnowledgeSemantically(question, knowledge);
          } catch (error) {
            console.warn("[Knowcraft assistant] Semantic search unavailable.", error);
          reportDegraded(error, "semantic-search");
          }
        }
        if (!result) {
          const lexical = root.searchKnowledge(question, knowledge);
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
              const framedText = deferred ? "" : (root.factRealizer?.frameEpistemicClaim?.(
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
          const sourcedAnswer = await root.factRealizer?.buildKnowledgePartsAnswer?.(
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
    
      async function realizePlannedAnswer(result, question, knowledge, communicativePlan = null) {
        const answer = result?.knowledgeAnswer || {};
        const plan = answer.answerPlan || {};
        if (plan.deferredRealization !== true) return null;
    
        if (plan.type === "conflicting-evidence") {
          const conflicts = Array.isArray(plan.conflicts) ? plan.conflicts : [];
          const thoughtConflicts = Array.isArray(communicativePlan?.content?.thought?.conflicts)
            ? communicativePlan.content.thought.conflicts : [];
          const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
          if (!conflicts.length || conflicts.length !== thoughtConflicts.length
            || communicativePlan?.grounding?.status !== "conflicted"
            || communicativePlan?.contextPolicy?.mayPresentAsFact !== false
            || communicativePlan?.contextPolicy?.requiresUncertaintyFraming !== true) return null;
          const expectedFactIds = [...new Set(conflicts.flatMap(item =>
            Array.isArray(item.factIds) ? item.factIds : []
          ))];
          const expectedConflictIds = [];
          for (const conflict of conflicts) {
            const claims = Array.isArray(conflict.claims) ? conflict.claims : [];
            const factIds = Array.isArray(conflict.factIds) ? conflict.factIds : [];
            const claimFactIds = claims.map(item => item.factId);
            const objectIds = new Set(claims.map(item => item.proposition?.object?.id));
            if (!conflict.id || !conflict.subjectNodeId || !conflict.predicate
              || claims.length < 2 || factIds.length !== claims.length
              || factIds.some(id => !provenance.includes(id))
              || factIds.some(id => !claimFactIds.includes(id))
              || claimFactIds.some(id => !factIds.includes(id))
              || objectIds.size < 2
              || claims.some(item => item.proposition?.factId !== item.factId
                || item.proposition?.subject?.id !== conflict.subjectNodeId
                || item.proposition?.predicate !== conflict.predicate)) return null;
            const thoughtConflict = thoughtConflicts.find(item => item.id === conflict.id);
            if (!thoughtConflict
              || JSON.stringify(thoughtConflict.factIds) !== JSON.stringify(conflict.factIds)
              || JSON.stringify(thoughtConflict.claims) !== JSON.stringify(conflict.claims)) return null;
            expectedConflictIds.push(conflict.id);
          }
          const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
          const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
          const realizedConflictIds = realized?.validation?.conflictIds || [];
          if (!realized?.text || realized.validation?.status !== "conflicting"
            || realizedFactIds.length !== expectedFactIds.length
            || expectedFactIds.some(id => !realizedFactIds.includes(id))
            || realizedConflictIds.length !== expectedConflictIds.length
            || expectedConflictIds.some(id => !realizedConflictIds.includes(id))) return null;
          return {
            ...realized,
            generated: true,
            generationMethod: "post-plan-gf-rgl-grounded-conflict-realization",
            questionType: answer.questionType || "conflicting-evidence",
            epistemicStatus: "conflicting",
            factProvenance: expectedFactIds,
            answerPlan: { ...plan, deferredRealization: false },
            validation: {
              status: "conflicted",
              reason: "conflicting-verified-claims-realized-without-selecting-a-winner",
              checkedAssertions: expectedFactIds.length
            }
          };
        }
    
        if (plan.type === "grounded-hypotheses") {
          const hypotheses = Array.isArray(plan.hypotheses) ? plan.hypotheses : [];
          const inferences = Array.isArray(communicativePlan?.content?.thought?.inferences)
            ? communicativePlan.content.thought.inferences : [];
          const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
          if (!hypotheses.length || hypotheses.length !== inferences.length
            || communicativePlan?.grounding?.status !== "hypothesis-grounded"
            || communicativePlan?.contextPolicy?.mayPresentAsFact !== false
            || communicativePlan?.contextPolicy?.requiresUncertaintyFraming !== true) return null;
          const expectedFactIds = [...new Set(hypotheses.flatMap(item =>
            Array.isArray(item.basisFactIds) ? item.basisFactIds : []
          ))];
          const expectedInferenceIds = [];
          for (const hypothesis of hypotheses) {
            if (!Array.isArray(hypothesis.basisFactIds) || !hypothesis.basisFactIds.length
              || !hypothesis.basisFactIds.every(id => provenance.includes(id))
              || (hypothesis.ruleFactId && (
                !hypothesis.ruleFactVerified
                || hypothesis.ruleFactSource?.channel !== "preloaded-knowledge"
                || hypothesis.ruleFactSource?.id !== hypothesis.ruleFactId
                || !provenance.includes(hypothesis.ruleFactId)
                || !hypothesis.basisFactIds.includes(hypothesis.ruleFactId)))
              || !hypothesis.derivedFactId
              || provenance.includes(hypothesis.derivedFactId)
              || hypothesis.proposition?.factId !== hypothesis.derivedFactId) return null;
            const inference = inferences.find(item =>
              item.derivedFactId === hypothesis.derivedFactId
              && item.status === "hypothesis"
              && item.proposition?.factId === hypothesis.derivedFactId);
            const hypothesisBasis = [...new Set(hypothesis.basisFactIds)];
            const inferenceBasis = [...new Set(inference?.basisFactIds || [])];
            if (!inference
              || inference.ruleFactId !== (hypothesis.ruleFactId || null)
              || inference.ruleFactVerified !== (hypothesis.ruleFactVerified === true)
              || JSON.stringify(inference.ruleFactSource) !== JSON.stringify(hypothesis.ruleFactSource || null)
              || inferenceBasis.length !== hypothesisBasis.length
              || hypothesisBasis.some(id => !inferenceBasis.includes(id))
              || inference.proposition?.predicate !== hypothesis.proposition.predicate
              || inference.proposition?.subject?.id !== hypothesis.proposition.subject?.id
              || inference.proposition?.object?.id !== hypothesis.proposition.object?.id
              || inference.proposition?.polarity !== hypothesis.proposition.polarity
              || JSON.stringify(inference.proposition) !== JSON.stringify(hypothesis.proposition)) return null;
            expectedInferenceIds.push(inference.id);
          }
          const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
          const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
          const realizedInferenceIds = realized?.validation?.inferenceIds || [];
          const expectedVerificationQuestion = (plan.verification?.followUpQuestions || [])
            .find(item => typeof item === "string" && item.trim()) || null;
          if (!realized?.text || realized.validation?.status !== "hypothesis"
            || realized.validation.verificationQuestion !== expectedVerificationQuestion
            || (expectedVerificationQuestion && !realized.text.includes(expectedVerificationQuestion))
            || realizedFactIds.length !== expectedFactIds.length
            || expectedFactIds.some(id => !realizedFactIds.includes(id))
            || realizedInferenceIds.length !== expectedInferenceIds.length
            || expectedInferenceIds.some(id => !realizedInferenceIds.includes(id))) return null;
          return {
            ...realized,
            generated: true,
            generationMethod: "post-plan-gf-rgl-grounded-hypothesis-realization",
            questionType: answer.questionType || "grounded-hypotheses",
            epistemicStatus: "hypothesis",
            factProvenance: expectedFactIds,
            answerPlan: { ...plan, deferredRealization: false },
            validation: {
              status: "hypothesis",
              reason: "typed-rule-conclusions-realized-with-verified-premises-and-explicit-uncertainty",
              checkedAssertions: expectedFactIds.length,
              verificationQuestion: expectedVerificationQuestion
            }
          };
        }
    
        if (plan.type === "logical-proof") {
          if (communicativePlan?.content?.propositionTree?.kind
            && communicativePlan.content.propositionCoverage?.complete === true
            && communicativePlan.grounding?.status === "verified"
            && communicativePlan.contextPolicy?.mayPresentAsFact === true) {
            const realized = await root.utterancePlanner?.realizePropositionTree?.(
              communicativePlan.content.propositionTree, communicativePlan
            );
            const expectedFactIds = new Set(
              communicativePlan.content.propositionCoverage.expectedFactIds || []
            );
            const realizedFactIds = Array.isArray(realized?.validation?.factIds)
              ? realized.validation.factIds : [];
            if (realized?.text && realizedFactIds.length
              && realizedFactIds.length === expectedFactIds.size
              && realizedFactIds.every(id => expectedFactIds.has(id))) {
              return {
                ...realized,
                generationMethod: "post-plan-gf-rgl-verified-proposition-realization",
                questionType: answer.questionType || "logical-proof",
                factProvenance: [...new Set(realizedFactIds)],
                answerPlan: { ...plan, deferredRealization: false },
                validation: {
                  status: "verified",
                  reason: "typed-propositions-realized-from-verified-proof-facts",
                  checkedAssertions: realizedFactIds.length
                }
              };
            }
          }
          const thought = communicativePlan?.content?.thought;
          const discourse = communicativePlan?.content?.discoursePlan;
          const thoughtParts = Array.isArray(thought?.parts) ? thought.parts : [];
          const discourseSegments = Array.isArray(discourse?.segments) ? discourse.segments : [];
          const expectedThoughtFactIds = [...new Set(thoughtParts.flatMap(part =>
            Array.isArray(part.factIds) ? part.factIds : []
          ))];
          if (thought?.status === "fact-grounded"
            && thoughtParts.length > 0
            && discourseSegments.length === thoughtParts.length
            && expectedThoughtFactIds.length > 0
            && expectedThoughtFactIds.every(id =>
              communicativePlan.grounding?.factIds?.includes(id))
            && communicativePlan.grounding?.status === "verified"
            && communicativePlan.contextPolicy?.mayPresentAsFact === true
            && thoughtParts.every(part => part.epistemicStatus === "verified")) {
            const independentFactPlan = {
              ...communicativePlan,
              content: {
                ...communicativePlan.content,
                propositionTree: null
              }
            };
            const independentRealization = await root.utterancePlanner?.realizeCommunicativePlan?.(
              independentFactPlan
            );
            const realizedFactIds = Array.isArray(independentRealization?.validation?.factIds)
              ? [...new Set(independentRealization.validation.factIds)] : [];
            if (independentRealization?.text
              && realizedFactIds.length === expectedThoughtFactIds.length
              && expectedThoughtFactIds.every(id => realizedFactIds.includes(id))) {
              return {
                ...independentRealization,
                generationMethod: "post-plan-gf-rgl-independent-thought-realization",
                questionType: answer.questionType || "logical-proof",
                factProvenance: expectedThoughtFactIds,
                answerPlan: { ...plan, deferredRealization: false },
                validation: {
                  status: "verified",
                  reason: "independent-verified-facts-realized-without-asserting-unproven-logical-relations",
                  checkedAssertions: expectedThoughtFactIds.length
                }
              };
            }
          }
          const realized = await root.responseRealizer?.realizeLogicalProof(
            plan.proofTree,
            realizeLogicAtom,
            { mode: plan.realizationMode || "logical-explanation" }
          );
          if (!realized?.text) return null;
          const expectedFactIds = new Set(Array.isArray(answer.factProvenance) ? answer.factProvenance : []);
          const realizedFactIds = Array.isArray(realized.factProvenance) ? realized.factProvenance : [];
          if (!realizedFactIds.length || realizedFactIds.some(id => !expectedFactIds.has(id))) return null;
          return {
            ...realized,
            generationMethod: "post-plan-logical-proof-realization",
            answerPlan: { ...realized.answerPlan, ...plan, deferredRealization: false },
            factProvenance: realizedFactIds
          };
        }
    
        if (plan.type === "verified-source-knowledge-parts") {
          const sourceParts = Array.isArray(plan.sourceParts) ? plan.sourceParts : [];
          const expectedFactIds = sourceParts.map(part =>
            part.sourceEntryId + ":knowledgeParts:" + part.partIndex
          );
          const selectedFactIds = [...new Set(communicativePlan?.content?.selectedFactIds || [])];
          const thought = communicativePlan?.content?.thought;
          const parts = Array.isArray(thought?.parts) ? thought.parts : [];
          const partFactIds = [...new Set(parts.flatMap(part =>
            Array.isArray(part.factIds) ? part.factIds : []
          ))];
          if (!sourceParts.length
            || sourceParts.some(part => typeof part.text !== "string" || !part.text.trim())
            || selectedFactIds.length !== expectedFactIds.length
            || expectedFactIds.some(id => !selectedFactIds.includes(id))
            || partFactIds.length !== expectedFactIds.length
            || expectedFactIds.some(id => !partFactIds.includes(id))
            || parts.length !== sourceParts.length
            || parts.some(part => part.epistemicStatus !== "verified"
              || part.proposition?.kind !== "source-text-proposition"
              || !part.proposition.factId
              || !part.factIds?.includes(part.proposition.factId))
            || communicativePlan?.grounding?.status !== "verified"
            || expectedFactIds.some(id => !communicativePlan.grounding?.factIds?.includes(id))
            || communicativePlan?.contextPolicy?.mayPresentAsFact !== true) return null;
          const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
          const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
          const expectedText = sourceParts.map(part => part.text.trim()).join(" ");
          if (!realized?.text
            || realized.validation?.status !== "source-text-preserved"
            || realized.text !== expectedText
            || realizedFactIds.length !== expectedFactIds.length
            || expectedFactIds.some(id => !realizedFactIds.includes(id))) return null;
          const candidateAnswer = {
            ...answer,
            ...realized,
            text: realized.text,
            generated: true,
            generationMethod: answer.generationMethod,
            questionType: "knowledge-parts",
            sourceEntryId: answer.sourceEntryId || result.entry?.id,
            knownParts: sourceParts.length,
            answerPlan: { ...plan, deferredRealization: false },
            factProvenance: expectedFactIds,
            validation: {
              ...(answer.validation || {}),
              status: "verified",
              checkedAssertions: expectedFactIds.length
            }
          };
          const validation = validateGeneratedAnswer(candidateAnswer, knowledge, result.entry);
          if (!validation.valid) return null;
          return {
            ...candidateAnswer,
            generationMethod: "post-plan-source-text-preservation",
            validation: { ...candidateAnswer.validation, ...validation, status: "verified" }
          };
        }
        if (plan.type === "verified-entry") {
          if (result.entry?.verification?.status !== "verified"
            || result.entry.id !== plan.sourceEntryId) return null;
          const selectedFactIds = [...new Set(
            communicativePlan?.content?.selectedFactIds || []
          )];
          if (selectedFactIds.length) {
            const allowedFactIds = new Set([
              ...(result.entry.atomicFacts || []).map(fact =>
                result.entry.id + ":atomicFacts:" + fact.id
              ),
              ...(Object.entries(result.entry.facts?.numericProperties || {}).flatMap(([key, fact]) => [
                result.entry.id + ":numericProperties:" + key,
                result.entry.id + ":numericProperties:" + (fact?.key || key)
              ])),
              ...(Object.keys(result.entry.facts?.derivedProperties || {}).map(key =>
                result.entry.id + ":derivedProperties:" + key
              )),
              ...(Object.keys(result.entry.facts?.derivedProperties || {}).map(key =>
                result.entry.id + ":derived:" + key
              )),
              ...(result.entry.facts?.name ? [result.entry.id + ":facts:name"] : [])
            ]);
            const thought = communicativePlan.content?.thought;
            const parts = Array.isArray(thought?.parts) ? thought.parts : [];
            const expectedPartFactIds = [...new Set(parts.flatMap(part =>
              Array.isArray(part.factIds) ? part.factIds : []
            ))];
            const selection = root.factRealizer?.selectVerifiedEntryPropositions?.(
              question, result.entry
            );
            const expectedPropositions = Array.isArray(selection?.propositions)
              ? selection.propositions : [];
            const actualPropositions = parts.map(part => part.proposition);
            const propositionsMatch = expectedPropositions.length === actualPropositions.length
              && expectedPropositions.every(expected => {
                const actual = actualPropositions.find(item => item?.factId === expected.factId);
                return Boolean(actual) && JSON.stringify(actual) === JSON.stringify(expected);
              });
            const isDerivedMeasurement = selection?.kind === "verified-entry-derived-measurement";
            const expectedGroundingStatus = isDerivedMeasurement ? "derived" : "verified";
            const expectedMayPresentAsFact = !isDerivedMeasurement;
            if (thought?.status !== "fact-grounded"
              || !selection
              || !propositionsMatch
              || selection.factIds.length !== selectedFactIds.length
              || selection.factIds.some(id => !selectedFactIds.includes(id))
              || !parts.length
              || parts.some(part => part.epistemicStatus
                !== (part.proposition?.epistemicStatus || "verified")
                || !part.proposition?.factId
                || !part.factIds?.includes(part.proposition.factId)
                || (part.proposition.epistemicStatus === "inferred"
                  && (!part.proposition.ruleFactId
                    || !Array.isArray(part.proposition.supportFactIds)
                    || !part.proposition.supportFactIds.length
                    || !part.proposition.supportFactIds.every(id => part.factIds.includes(id)))))
              || selectedFactIds.some(id => !allowedFactIds.has(id))
              || expectedPartFactIds.length !== selectedFactIds.length
              || selectedFactIds.some(id => !expectedPartFactIds.includes(id))
              || selectedFactIds.some(id => !communicativePlan.grounding?.factIds?.includes(id))
              || communicativePlan.grounding?.status !== expectedGroundingStatus
              || communicativePlan.contextPolicy?.mayPresentAsFact !== expectedMayPresentAsFact) return null;
            const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
            const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
            if (!realized?.text
              || realized.validation?.status !== "typed-syntax-realized"
              || realizedFactIds.length !== selectedFactIds.length
              || selectedFactIds.some(id => !realizedFactIds.includes(id))) return null;
            return {
              ...realized,
              generated: true,
              generationMethod: "post-plan-gf-rgl-verified-entry-fact-realization",
              questionType: answer.questionType || selection.kind,
              epistemicStatus: isDerivedMeasurement ? "derived" : "verified",
              factProvenance: selectedFactIds,
              answerPlan: { ...plan, deferredRealization: false },
              validation: {
                status: isDerivedMeasurement ? "derived" : "verified",
                reason: isDerivedMeasurement
                  ? "numeric-measurement-derived-from-verified-premises-and-preloaded-rule"
                  : "typed-propositions-realized-from-verified-entry",
                checkedAssertions: selectedFactIds.length
              }
            };
          }
          const realized = await buildFactAnswer(question, result.entry, knowledge);
          if (!realized?.text) return null;
          const validation = validateGeneratedAnswer(realized, knowledge, result.entry);
          if (!validation.valid) return null;
          return {
            ...realized,
            generationMethod: "post-plan-verified-entry-realization",
            validation: { ...realized.validation, ...validation },
            answerPlan: { ...realized.answerPlan, deferredRealization: false }
          };
        }
    
        if (plan.type === "live-world-snapshot") {
          const selection = root.factRealizer?.selectLiveWorldQuantityPropositions?.(
            question, plan.snapshot
          );
          const selectedFactIds = [...new Set(communicativePlan?.content?.selectedFactIds || [])];
          const expectedFactIds = [...new Set(selection?.factIds || [])];
          const thought = communicativePlan?.content?.thought;
          const parts = Array.isArray(thought?.parts) ? thought.parts : [];
          const partFactIds = [...new Set(parts.flatMap(part =>
            Array.isArray(part.factIds) ? part.factIds : []
          ))];
          if (!plan.snapshot?.ready || !selection || !expectedFactIds.length
            || selectedFactIds.length !== expectedFactIds.length
            || expectedFactIds.some(id => !selectedFactIds.includes(id))
            || partFactIds.length !== expectedFactIds.length
            || expectedFactIds.some(id => !partFactIds.includes(id))
            || parts.some(part => part.epistemicStatus !== "observed"
              || part.proposition?.kind !== "quantity-proposition"
              || !part.proposition.factId
              || !part.factIds?.includes(part.proposition.factId))
            || communicativePlan?.grounding?.status !== "runtime-observed"
            || expectedFactIds.some(id => !communicativePlan.grounding?.factIds?.includes(id))
            || communicativePlan?.contextPolicy?.mayPresentAsFact !== true) return null;
          const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
          const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
          if (!realized?.text || realized.validation?.status !== "typed-syntax-realized"
            || realizedFactIds.length !== expectedFactIds.length
            || expectedFactIds.some(id => !realizedFactIds.includes(id))) return null;
          return {
            ...realized,
            generated: true,
            generationMethod: "post-plan-gf-rgl-live-world-quantity-realization",
            questionType: answer.questionType || "live-world-count",
            epistemicStatus: "observed",
            factProvenance: expectedFactIds,
            answerPlan: { ...plan, deferredRealization: false },
            validation: {
              status: "runtime-grounded",
              reason: "live-world-quantities-realized-from-current-game-observation",
              checkedAssertions: expectedFactIds.length,
              snapshotRevision: plan.snapshot.mapRevision ?? null
            }
          };
        }
    
        if (plan.type === "concept-comparison") {
          const validation = validateGeneratedAnswer(answer, knowledge);
          if (!validation.valid) return null;
          const realized = await root.utterancePlanner?.realizeConceptComparison?.(plan);
          if (!realized?.text) return null;
          return { ...realized, generated: true,
            generationMethod: "post-plan-gf-rgl-concept-comparison-realization",
            questionType: "concept-comparison", factProvenance: answer.factProvenance,
            answerPlan: { ...plan, deferredRealization: false },
            validation: { status: "verified", reason: validation.reason, checkedAssertions: validation.checkedAssertions } };
        }
    
        if (plan.type === "dialogue-claim") {
          const claim = result.dialogueClaim;
          const sourceText = String(claim?.source?.text || "").trim();
          if (!claim?.id || claim.id !== plan.sourceRecordId
            || claim.id !== answer.factProvenance?.[0]
            || !sourceText || sourceText !== plan.sourceText
            || (claim.source?.type || "dialogue-user-claim") !== plan.sourceType) return null;
          const text = root.factRealizer?.frameEpistemicClaim?.(
            sourceText,
            { reliability_label: "unknown" },
            claim.source
          );
          if (!text) return null;
          return {
            text,
            generated: true,
            generationMethod: "post-consent-dialogue-claim-framing",
            questionType: "recalled-dialogue-claim",
            unverified: true,
            epistemicStatus: "unverified-dialogue-claim",
            factProvenance: [claim.id],
            answerPlan: { ...plan, deferredRealization: false },
            validation: {
              status: "unverified",
              reason: "attributed-to-dialogue-source-not-independently-verified"
            }
          };
        }
        return null;
      }
    
    
    return Object.freeze({
      buildFactAnswer,
      buildTopicSuggestions,
      evaluateLogic,
      buildConceptComparison,
      validateGeneratedAnswer,
      findCountQuestionEntries,
      searchDialogueClaims,
      findAnswer,
      realizePlannedAnswer
    });
  };
})();
