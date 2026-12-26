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
    reportDegraded,
    clearFactReliabilityCache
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
    
      const answerValidation = root.KnowledgeAnswerValidation?.create({knowledgeSchema:root.knowledgeSchema});
      if (!answerValidation) throw new Error("Knowledge answer validation module is unavailable.");
      const { validateGeneratedAnswer } = answerValidation;
      const answerSearch = root.KnowledgeAnswerSearch?.create({
        services: {
          parseQuestionLogic,countLogicAtoms,resolveQuestionLogic,collectProofFactIds,
          retrieveFormulaCandidates,realizeLogicAtom,applyVerifiedRulesToRetrievedFacts,
          buildFactAnswer,buildTopicSuggestions,buildConceptComparison,validateGeneratedAnswer,
          buildGraphCandidateAnswer,retrieveGraphCandidates,buildArgumentationMap,assessKnowledgeEvidence,reportDegraded,loadRelationSemantics,
          getEntryReadModel: (knowledge, entry) => root.knowledgeSchema?.getEntryReadModel(
            knowledge?.registry || root.knowledgeSchema?.buildRegistry(knowledge, knowledge?.ontology), entry
          )
        },
        fetcher: (...args) => fetch(...args),
        clearFactReliabilityCache,
        getFactRealizer: () => root.factRealizer,
        getResponseRealizer: () => root.responseRealizer,
        getSearchKnowledgeSemantically: () => root.searchKnowledgeSemantically,
        getSearchKnowledge: () => root.searchKnowledge
      });
      if (!answerSearch) throw new Error("Knowledge answer search module is unavailable.");
      const { findCountQuestionEntries,searchDialogueClaims,findAnswer } = answerSearch;
      const answerRealization = root.KnowledgeAnswerRealization?.create({
        services:{validateGeneratedAnswer,buildFactAnswer,buildTopicSuggestions,buildConceptComparison,findAnswer,assessKnowledgeEvidence,loadRelationSemantics,reportDegraded},
        realizeLogicAtom,
        getUtterancePlanner:()=>root.utterancePlanner,
        getResponseRealizer:()=>root.responseRealizer,
        getFactRealizer:()=>root.factRealizer
      });
      if (!answerRealization) throw new Error("Knowledge answer realization module is unavailable.");
      const { realizePlannedAnswer, isAuthorizedRealizedUtterance } = answerRealization;
    return Object.freeze({
      buildFactAnswer,
      buildTopicSuggestions,
      evaluateLogic,
      buildConceptComparison,
      validateGeneratedAnswer,
      findCountQuestionEntries,
      searchDialogueClaims,
      findAnswer,
      realizePlannedAnswer,
      isAuthorizedRealizedUtterance
    });
  };
})();
