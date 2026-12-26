(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createDiscourseHandler = function createDiscourseHandler({
    root,
    turnController,
    respond,
    updateDiagnostic,
    executeKnowledgeGapResearch
  }) {
    async function handleSemanticDiscourseResponse(analysis, detail = {}) {
      const activeRequestId = detail.requestId ?? turnController.getRequestId();
      if (!turnController.isCurrent(activeRequestId)) return;
      const correctedText = String(analysis?.source?.text || "").trim();
      const dialogueContext = root.conversationMemory?.getContext?.(correctedText) || {};
      let communicativeKnowledge = null;
      if (analysis?.discourse?.speechAct === "Greeting") {
        try {
          communicativeKnowledge = await root.knowledgeService?.loadKnowledge?.() || null;
        } catch (error) {
          console.warn("[Knowcraft communicative response] Knowledge grounding unavailable:", error);
        }
      }
      const plannedResponse = await root.communicativeContentPlanner?.planResponse?.(
        analysis, dialogueContext, communicativeKnowledge, "discourse"
      );
      const plan = plannedResponse?.communicativePlan || null;
      let responseContract = plannedResponse?.responseContract || null;
      let realized = plan && responseContract
        ? await root.utterancePlanner?.realizeResponseContract?.(responseContract)
        : null;
      if (realized?.responseContract) responseContract = realized.responseContract;
      let dialogueFallback = null;
      if (!realized?.text && analysis?.discourse?.speechAct === "Question") {
        dialogueFallback = await root.conversationalResponseGenerator?.generateKnowledgeGap?.(
          analysis, dialogueContext, null, communicativeKnowledge
        ) || null;
        if (dialogueFallback?.argumentation?.researchPlan?.length
          && root.knowledgeService?.executeAlternativeResearchPlan) {
          try {
            await executeKnowledgeGapResearch(dialogueFallback);
            if (!turnController.isCurrent(activeRequestId)) return;
          } catch (error) {
            console.warn("[Knowcraft dialogue] Alternative research unavailable:", error);
            dialogueFallback.researchExecution = { attempted: false, error: String(error?.message || error) };
          }
        }

      }
      if (!turnController.isCurrent(activeRequestId)) return;
      updateDiagnostic({
        stage: realized ? "communicative-response-generated" : "communicative-generation-gap",
        correctedText,
        semanticSpeechAct: analysis?.discourse?.speechAct || null,
        semanticIntent: analysis?.intent || null,
        communicativePlan: plan,
        communicativeResponseContract: responseContract,
        dialogueResolution: plan?.context?.dialogue || realized?.dialogueResolution || null,
        answerGenerationMethod: realized?.generationMethod || null,
        answer: realized?.text || null,
        responseDecision: realized ? "generated" : "unsupported-communicative-construction",
        knowledgeGapStrategy: dialogueFallback?.strategy || null,
        knowledgeGapFocus: dialogueFallback?.focus || [],
        knowledgeGapSourceEntryIds: dialogueFallback?.sourceEntryIds || [],
        knowledgeGapSourceFactIds: dialogueFallback?.sourceFactIds || [],
        knowledgeGapRelationLinks: dialogueFallback?.relationLinks || [],
        knowledgeGapRelationAnalysis: dialogueFallback?.relationAnalysis || null,
        knowledgeGapArgumentation: dialogueFallback?.argumentation || null,
        knowledgeGapThesisAssessment: dialogueFallback?.argumentation?.thesis || null,
        knowledgeGapAlternativeExplanations: dialogueFallback?.argumentation?.alternativeExplanations || [],
        knowledgeGapResearchPlan: dialogueFallback?.argumentation?.researchPlan || [],
        knowledgeGapResearchExecution: dialogueFallback?.researchExecution || null,
        knowledgeGapSourceReviews: dialogueFallback?.researchExecution?.sourceReviews || [],
        knowledgeGapRetrievedPolarityContradictions: dialogueFallback?.researchExecution?.retrievedPolarityContradictions || [],
        knowledgeGapSourceLineageGraph: dialogueFallback?.researchExecution?.sourceLineageGraph || null
      });
      if (realized?.text) {
        if (responseContract) responseContract = root.communicativeResponsePlan.recordDelivery(responseContract, "delivered");
        respond(realized.text, {
          act: plan?.responseAct || null,
          topic: plan?.context?.topic || null,
          socialRuleId: plan?.socialInference?.ruleId || null,
          socialStepId: plan?.socialInference?.stepId || null,
          communicativeResponseContract: responseContract
        });
        return;
      }
    }

    return Object.freeze({ handleSemanticDiscourseResponse });
  };
})();
