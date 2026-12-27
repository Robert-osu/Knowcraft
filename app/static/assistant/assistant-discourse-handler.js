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
      const speechAct = analysis?.discourse?.speechAct || null;
      const intent = analysis?.intent || null;
      const dialogueContext = root.conversationMemory?.getContext?.(correctedText) || {};
      const trace = {};
      const recordTrace = (stage, details = {}) => {
        trace[stage] = details;
        console.info("[Knowcraft communicative-trace] " + stage, {
          requestId: activeRequestId,
          ...details
        });
        updateDiagnostic({ communicativeDebugTrace: { [stage]: details } });
      };
      const syntax = analysis?.message?.syntax || analysis?.syntax || {};
      root.__lastCommunicativePlannerTrace = null;
      recordTrace("start", {
        correctedText,
        speechAct,
        intentAction: intent?.action || null,
        intentStatus: intent?.status || null,
        predicate: intent?.predicate || null,
        syntax: {
          status: syntax.status || null,
          reason: syntax.reason || null,
          category: syntax.category || null,
          construction: syntax.construction || null,
          parseCount: syntax.parses?.length || 0,
          semanticRoleCount: syntax.semanticRoles?.length || 0,
          diagnostics: (syntax.diagnostics || []).slice(0, 5)
        },
        context: {
          recentTurnCount: dialogueContext.recent?.length || 0,
          hasLastAssistant: Boolean(dialogueContext.lastAssistant),
          topic: dialogueContext.topic || null,
          hasPendingPrompt: Boolean(dialogueContext.pendingPrompt)
        }
      });

      let communicativeKnowledge = null;
      if (speechAct === "Greeting") {
        recordTrace("knowledge-load-start", { reason: "greeting-grounding" });
        try {
          communicativeKnowledge = await root.knowledgeService?.loadKnowledge?.() || null;
          recordTrace("knowledge-load-result", {
            available: Boolean(communicativeKnowledge),
            factCount: communicativeKnowledge?.registry?.facts?.length || 0
          });
        } catch (error) {
          console.warn("[Knowcraft communicative response] Knowledge grounding unavailable:", error);
          recordTrace("knowledge-load-result", {
            available: false,
            error: String(error?.message || error)
          });
        }
      }

      recordTrace("plan-start", {
        plannerAvailable: typeof root.communicativeContentPlanner?.planResponse === "function"
      });
      const plannedResponse = await root.communicativeContentPlanner?.planResponse?.(
        analysis, dialogueContext, communicativeKnowledge, "discourse"
      );
      const plan = plannedResponse?.communicativePlan || null;
      let responseContract = plannedResponse?.responseContract || null;
      const plannerTrace = root.__lastCommunicativePlannerTrace || null;
      const contractValidation = responseContract
        ? root.communicativeResponsePlan?.validate?.(responseContract) || null
        : null;
      recordTrace("plan-result", {
        planAvailable: Boolean(plan),
        plannerReason: plannerTrace?.reason || (plan ? "plan-created" : "planner-returned-no-plan"),
        plannerResult: plannerTrace?.result || null,
        plannerSteps: plannerTrace?.steps || [],
        goal: plan?.communicativeGoal || null,
        responseAct: plan?.responseAct || null,
        contentKind: plan?.content?.kind || null,
        contentKeys: plan?.content && typeof plan.content === "object" ? Object.keys(plan.content) : [],
        socialInference: plan?.socialInference ? {
          status: plan.socialInference.status || null,
          responseAct: plan.socialInference.responseAct || null,
          ruleId: plan.socialInference.ruleId || null
        } : null,
        socialSituationStatus: plan?.socialSituation?.status || null,
        contractAvailable: Boolean(responseContract),
        contractDecision: responseContract?.decision?.status || null,
        contractReason: responseContract?.decision?.reason || null,
        contractValidation: contractValidation ? {
          valid: contractValidation.valid,
          errors: contractValidation.errors || []
        } : null
      });

      let realized = null;
      if (plan && responseContract) {
        recordTrace("realization-start", {
          realizationAvailable: typeof root.utterancePlanner?.realizeResponseContract === "function",
          semanticContentKind: responseContract.content?.semantic?.content?.kind
            || responseContract.content?.semantic?.kind || null,
          contractDecision: responseContract.decision?.status || null
        });
        realized = await root.utterancePlanner?.realizeResponseContract?.(responseContract) || null;
        if (realized?.responseContract) responseContract = realized.responseContract;
        recordTrace("realization-result", {
          text: realized?.text || null,
          generationMethod: realized?.generationMethod || null,
          unsupported: realized?.unsupported === true,
          diagnostics: realized?.diagnostics || [],
          validation: realized?.validation || null,
          realizationStatus: responseContract?.realization?.status || null,
          realizationDiagnostics: responseContract?.realization?.diagnostics || []
        });
      } else {
        recordTrace("realization-skipped", {
          reason: !plan ? "no-communicative-plan" : "response-contract-unavailable",
          contractDecision: responseContract?.decision?.status || null
        });
      }

      let dialogueFallback = null;
      if (!realized?.text && speechAct === "Question") {
        recordTrace("fallback-start", {
          generatorAvailable: typeof root.conversationalResponseGenerator?.generateKnowledgeGap === "function",
          reason: "question-without-realized-discourse-response"
        });
        dialogueFallback = await root.conversationalResponseGenerator?.generateKnowledgeGap?.(
          analysis, dialogueContext, null, communicativeKnowledge
        ) || null;
        recordTrace("fallback-result", {
          available: Boolean(dialogueFallback),
          strategy: dialogueFallback?.strategy || null,
          focus: dialogueFallback?.focus || [],
          researchPlanCount: dialogueFallback?.argumentation?.researchPlan?.length || 0,
          sourceEntryCount: dialogueFallback?.sourceEntryIds?.length || 0,
          sourceFactCount: dialogueFallback?.sourceFactIds?.length || 0
        });
        if (dialogueFallback?.argumentation?.researchPlan?.length
          && root.knowledgeService?.executeAlternativeResearchPlan) {
          try {
            recordTrace("fallback-research-start", {
              researchPlanCount: dialogueFallback.argumentation.researchPlan.length
            });
            await executeKnowledgeGapResearch(dialogueFallback);
            if (!turnController.isCurrent(activeRequestId)) return;
            recordTrace("fallback-research-result", {
              attempted: dialogueFallback.researchExecution?.attempted !== false,
              sourceReviewCount: dialogueFallback.researchExecution?.sourceReviews?.length || 0
            });
          } catch (error) {
            console.warn("[Knowcraft dialogue] Alternative research unavailable:", error);
            dialogueFallback.researchExecution = {
              attempted: false,
              error: String(error?.message || error)
            };
            recordTrace("fallback-research-result", {
              attempted: false,
              error: String(error?.message || error)
            });
          }
        }
      }

      if (!turnController.isCurrent(activeRequestId)) return;
      const responseDecision = realized?.text ? "generated" : "unsupported-communicative-construction";
      const responseDecisionReason = realized?.text
        ? "typed-communicative-plan-realized"
        : plannerTrace?.reason || (plan ? "communicative-plan-not-realized" : "no-communicative-plan");
      recordTrace("final", {
        decision: responseDecision,
        reason: responseDecisionReason,
        answer: realized?.text || null,
        generationMethod: realized?.generationMethod || null,
        fallbackStrategy: dialogueFallback?.strategy || null
      });
      updateDiagnostic({
        stage: realized?.text ? "communicative-response-generated" : "communicative-generation-gap",
        correctedText,
        semanticSpeechAct: speechAct,
        semanticIntent: intent,
        communicativePlan: plan,
        communicativeResponseContract: responseContract,
        dialogueResolution: plan?.context?.dialogue || realized?.dialogueResolution || null,
        answerGenerationMethod: realized?.generationMethod || null,
        answer: realized?.text || null,
        responseDecision,
        responseDecisionReason,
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
