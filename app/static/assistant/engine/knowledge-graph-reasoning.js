(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createKnowledgeGraphReasoning = function createKnowledgeGraphReasoning({
    loadRelationSemantics,
    reportDegraded
  }) {
      const graphRetrieval = root.KnowledgeGraphRetrieval?.create({
        fetcher: (...args) => fetch(...args),
        reportDegraded,
        reportWarning: (...args) => console.warn(...args)
      });
      if (!graphRetrieval) throw new Error("Knowledge graph retrieval module is unavailable.");
      const { retrieveGraphCandidates } = graphRetrieval;
      const graphEvidence = root.KnowledgeGraphEvidence?.create({
        morphologyEngine:root.morphologyEngine,utterancePlanner:root.utterancePlanner,
        russianGrammar:root.russianGrammar,loadRelationSemantics,reportDegraded,
        reportWarning:(...args)=>console.warn(...args)
      });
      if (!graphEvidence) throw new Error("Knowledge graph evidence module is unavailable.");
      const {graphOutgoing,graphPart,realizeGraphPhrase,realizeGraphObject,realizeRelation,resolveFactConflicts,buildConnectedFactPaths,buildGraphFactProofAtom,buildExplicitCausalAnswer}=graphEvidence;
      const graphQuestionIntent = root.KnowledgeGraphQuestionIntent?.create({
        embedAssistantTexts: (...args) => root.embedAssistantTexts?.(...args),
        reportDegraded,
        reportWarning: (...args) => console.warn(...args)
      });
      if (!graphQuestionIntent) throw new Error("Knowledge graph question intent module is unavailable.");
      const {
        normalizeQuestionText,dotProduct,loadQuestionIntentPrototypes,identifyQuestionIntent,scoreFactForIntent,selectFactsForQuestion
      } = graphQuestionIntent;
      const graphArgumentation = root.KnowledgeGraphArgumentation?.create({
        fetcher: (...args) => fetch(...args),
        reportWarning: (...args) => console.warn(...args)
      });
      if (!graphArgumentation) throw new Error("Knowledge graph argumentation module is unavailable.");
      const {buildHypothesisVerificationPlan,buildArgumentationMap,researchArgumentationGaps}=graphArgumentation;
      const graphAnswerBuilder = root.KnowledgeGraphAnswerBuilder?.create({
        services:{retrieveGraphCandidates,identifyQuestionIntent,selectFactsForQuestion,resolveFactConflicts,
          buildConnectedFactPaths,buildGraphFactProofAtom,buildExplicitCausalAnswer,buildHypothesisVerificationPlan,
          buildArgumentationMap,researchArgumentationGaps,realizeGraphObject,realizeRelation,
          normalizeQuestionText,graphOutgoing,graphPart,realizeGraphPhrase},
        loadRelationSemantics,getResponseRealizer:()=>root.responseRealizer,
        reportWarning:(...args)=>console.warn(...args)
      });
      if (!graphAnswerBuilder) throw new Error("Knowledge graph answer builder module is unavailable.");
      const { buildGraphCandidateAnswer } = graphAnswerBuilder;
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
