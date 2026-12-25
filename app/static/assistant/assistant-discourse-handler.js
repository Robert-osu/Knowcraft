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
            await executeKnowledgeGapResearch(dialogueFallback);
            if (!turnController.isCurrent(activeRequestId)) return;
          } catch (error) {
            console.warn("[Knowcraft dialogue] Alternative research unavailable:", error);
            dialogueFallback.researchExecution = { attempted: false, error: String(error?.message || error) };
          }
        }

      }
      if (!turnController.isCurrent(activeRequestId)) return;
      if (!realized?.text) {
        const isQuestion = analysis?.discourse?.speechAct === "Question";
        const proposition = isQuestion ? {
          kind: "verbal-proposition",
          subject: { name: "я", grammaticalCase: "nominative",
            agreement: { person: 1, number: "singular" } },
          verb: { lemma: "иметь" },
          complements: [{ value: { name: "достаточные сведения" } }],
          features: { tense: "present", mood: "indicative", polarity: "negative" },
          punctuation: "."
        } : {
          kind: "verbal-proposition",
          subject: { name: "я", grammaticalCase: "nominative",
            agreement: { person: 1, number: "singular" } },
          verb: { lemma: "учитывать" },
          complements: [{ value: { name: "сообщение" } }],
          features: { tense: "present", mood: "indicative", polarity: "positive" },
          punctuation: "."
        };
        const fallbackPlan = {
          schema: "knowcraft.communicative-content-plan", version: 1,
          communicativeGoal: isQuestion ? "explain-knowledge-gap" : "acknowledge-dialogue-contribution",
          responseAct: isQuestion ? "answer" : "acknowledge",
          sourceSpeechAct: analysis?.discourse?.speechAct || null,
          context: { topic: dialogueContext.topic || null, dialogue: plan?.context?.dialogue || null },
          content: { kind: "typed-dialogue-fallback", proposition, source: "corrected-dialogue-message" },
          grounding: { status: "dialogue-attributed", factIds: [], provenance: [] },
          contextPolicy: { mayPresentAsFact: false, requiresUncertaintyFraming: true }
        };
        try {
          realized = await root.utterancePlanner?.realizeCommunicativePlan?.(fallbackPlan) || null;
        } catch (error) {
          console.warn("[Knowcraft communicative response] Typed fallback realization failed:", error);
        }
        if (!realized?.text) {
          realized = {
            text: isQuestion
              ? "Я пока не располагаю достаточными сведениями, чтобы ответить на этот вопрос."
              : "Я получила твоё сообщение и учитываю его в контексте разговора.",
            generationMethod: "minimal-dialogue-fallback"
          };
        }
      }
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
        respond(realized.text, {
          act: plan?.responseAct || null,
          topic: plan?.context?.topic || null,
          socialRuleId: plan?.socialInference?.ruleId || null,
          socialStepId: plan?.socialInference?.stepId || null
        });
        return;
      }
      // No canned substitute when the language planner cannot realize the act.
    }

    return Object.freeze({ handleSemanticDiscourseResponse });
  };
})();
