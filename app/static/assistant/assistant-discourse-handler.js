(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createDiscourseHandler = function createDiscourseHandler({
    root,
    turnController,
    respond,
    updateDiagnostic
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
      const plan = await root.communicativeContentPlanner?.plan?.(
        analysis, dialogueContext, communicativeKnowledge
      );
      let realized = plan
        ? await root.utterancePlanner?.realizeCommunicativePlan?.(plan)
        : null;
      let dialogueFallback = null;
      if (!realized?.text && analysis?.discourse?.speechAct === "Question") {
        dialogueFallback = await root.conversationalResponseGenerator?.generateKnowledgeGap?.(
          analysis, dialogueContext, null, communicativeKnowledge
        ) || null;
        if (dialogueFallback?.argumentation?.researchPlan?.length
          && root.knowledgeService?.executeAlternativeResearchPlan) {
          try {
            dialogueFallback.researchExecution = await root.knowledgeService.executeAlternativeResearchPlan(
              dialogueFallback.argumentation
            );
            if (!turnController.isCurrent(activeRequestId)) return;
            const execution = dialogueFallback.researchExecution;
            const explicitLinks = (execution.assessments || []).filter(item =>
              item.supportFactIds.length || item.refutationFactIds.length
            ).length;
            const sourceReviews = execution.sourceReviews || [];
            const explicitContradictions = (execution.retrievedPolarityContradictions || []).length;
            const documentedDependencyPairs = (execution.sourceLineageGraph?.comparisons || [])
              .filter(item => item.relationship === "documented-dependency").length;
            const sourceConflicts = sourceReviews.filter(item =>
              item.conflict?.status !== "no-reviewed-cross-stance-conflict-found"
              && item.acceptedEvidenceRecordCount > 0
            ).length;
            const methodGaps = sourceReviews.reduce((sum, item) =>
              sum + Number(item.methodQuality?.missingMethodCount || 0)
                + Number(item.methodQuality?.missingReproducibilityCount || 0), 0);
            const distinctOrigins = sourceReviews.filter(item =>
              item.sourceIndependence?.status === "multiple-declared-origins-independence-unverified"
            ).length;
            dialogueFallback.researchSummary = {
              queryCount: execution.queryCount || 0,
              explicitEvidenceLinkCount: explicitLinks,
              explicitContradictionCount: explicitContradictions,
              sourceConflictCount: sourceConflicts,
              methodGapCount: methodGaps,
              distinctDeclaredOriginCount: distinctOrigins,
              documentedDependencyPairCount: documentedDependencyPairs
            };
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
        respond(realized.text);
        return;
      }
      // No canned substitute when the language planner cannot realize the act.
    }

    return Object.freeze({ handleSemanticDiscourseResponse });
  };
})();
