(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createConversationTurnRuntime = function createConversationTurnRuntime({
    root: assistant,
    window: browserWindow,
    turnController,
    respond,
    updateDiagnostic,
    diagnosticReporter,
    intentDispatcher,
    discourseHandler,
    knowledgeResponseHandler,
    verificationDialogue,
    monotonicNow,
    recordStageTiming,
    recordStageDuration,
    recordDiagnosticTurn,
    diagnostics,
    handlerInstanceId
  }) {
    const window = browserWindow;
    const root = assistant;
    const diagnosticTimings = diagnostics.diagnosticTimings;

      function reportUnknownLexicalTokens(analysis) {
        const lexical = analysis?.lexical || {};
        const tokens = Array.isArray(lexical.tokens) ? lexical.tokens : [];
        const unknownWords = [...new Set(tokens
          .filter(token => token.unknown)
          .map(token => String(token.surface || "").trim())
          .filter(Boolean))];
        if (!unknownWords.length) return;
        console.warn("[Knowcraft] Слова отсутствуют в лексиконе:", {
          text: String(analysis?.source?.text || ""),
          words: unknownWords
        });
      }

      window.addEventListener("knowcraft:assistant-semantic-analysis", event => {
        Promise.resolve(window.KnowcraftWorldProfiler?.trackAsync
          ? window.KnowcraftWorldProfiler.trackAsync("assistant.semantic-turn", () => processSemanticAnalysis(event), {
            requestId: event.detail?.requestId ?? null
          })
          : processSemanticAnalysis(event))
          .catch(error => {
            console.error("[Knowcraft assistant] Semantic analysis handler failed:", error);
            const detail = event.detail || {};
            if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
              respond("Не удалось завершить обработку сообщения: " + String(error?.message || error));
            }
          })
          .finally(() => {
            window.dispatchEvent(new CustomEvent("knowcraft:assistant-turn-complete", {
              detail: { requestId: event.detail?.requestId ?? null }
            }));
          });
      });
    
      async function processSemanticAnalysis(event) {
        const detail = event.detail || {};
        if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
        const analysis = detail.analysis;
        if (!analysis || analysis.schema !== "knowcraft.semantic-analysis") return;
        updateDiagnostic({
          semanticCoreTimingsMs: detail.semanticCoreTimingsMs || analysis.stageTimingsMs || null,
          stage: analysis.intent ? "intent-resolved" : "intent-unresolved",
          semanticAnalysis: analysis,
          resolvedIntent: analysis.intent?.id || null
        });
        reportUnknownLexicalTokens(analysis);
        // Learn only from the corrected canonical utterance and its semantic context.
        // The style learner stores abstract features, never copies full user messages.
        root.speechStyleLearning?.observe?.(analysis);

        // Persist the complete semantic trace for every corrected user utterance.
        // Questions, directives, incomplete parses and unresolved fragments are retained too.
        if (typeof root.dialogueKnowledge?.submitSemanticRecord === "function") {
          // Persist the complete corrected turn without blocking semantic routing.
          const semanticRecordRequestId = detail.requestId ?? null;
          updateDiagnostic({ dialogueSemanticStorage: { status: "pending" } });
          void Promise.resolve()
            .then(() => root.dialogueKnowledge.submitSemanticRecord(analysis.message, analysis, semanticRecordRequestId))
            .then(semanticRecord => {
              if (semanticRecordRequestId != null && !turnController.isCurrent(semanticRecordRequestId)) return;
              updateDiagnostic({
                dialogueSemanticStorage: {
                  status: semanticRecord?.stored ? "stored" : "skipped",
                  turnId: semanticRecord?.turnId || null,
                  reason: semanticRecord?.reason || null
                }
              });
            })
            .catch(error => {
              console.error("[Knowcraft dialogue memory] Semantic record persistence failed:", error);
              root.reportDiagnosticWarning?.(error, { stage: "dialogue-semantic-record-storage" });
              if (semanticRecordRequestId == null || turnController.isCurrent(semanticRecordRequestId)) {
                updateDiagnostic({ dialogueSemanticStorage: { status: "failed", error: String(error?.message || error) } });
              }
            });
        }

        // Direct assistant-directed instructions are stored as behavior rules.
        // Executable game/action directives and unresolved parses remain outside this store.
        if (typeof root.dialogueKnowledge?.submitBehaviorRule === "function") {
          try {
            const behaviorRule = await root.dialogueKnowledge.submitBehaviorRule(analysis, detail.requestId);
            if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
            if (behaviorRule?.stored) {
              updateDiagnostic({
                dialogueBehaviorRuleStorage: {
                  status: behaviorRule.duplicate ? "already-stored" : "stored",
                  ruleId: behaviorRule.rule?.id || null,
                  sourceTurnId: behaviorRule.rule?.provenance?.turn_id || null
                }
              });
            }
          } catch (error) {
            console.warn("[Knowcraft dialogue behavior rules] Rule persistence failed:", error);
            root.reportDiagnosticWarning?.(error, { stage: "dialogue-behavior-rule-storage" });
            updateDiagnostic({
              dialogueBehaviorRuleStorage: {
                status: "failed",
                error: String(error?.message || error)
              }
            });
          }
        }

        // Extracted propositions are a separate layer: only valid candidates enter
        // the graph claim inbox, while the full utterance above is always retained.
        const assertionActs = (analysis.message?.dialogue?.acts || [])
          .filter(act => act?.type === "assertion" && act.proposition?.complete);
        if (!analysis.causalClaim && assertionActs.length
          && typeof root.dialogueKnowledge?.submitSemanticClaims === "function") {
          try {
            const storedClaims = await root.dialogueKnowledge.submitSemanticClaims(analysis.message);
            if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
            updateDiagnostic({
              dialogueKnowledgeStorage: {
                status: storedClaims?.submitted
                  ? (storedClaims.queue?.state || "queued") : "not-submitted",
                submitted: storedClaims?.submitted || 0,
                extracted: storedClaims?.extracted ?? assertionActs.length,
                eligible: storedClaims?.eligible ?? 0,
                reason: storedClaims?.reason || null,
                submissionId: storedClaims?.submissionId || null,
                evidenceSubmitted: storedClaims?.evidence?.submitted || 0
              }
            });
          } catch (error) {
            console.warn("[Knowcraft dialogue knowledge] Claim persistence failed:", error);
            root.reportDiagnosticWarning?.(error, { stage: "dialogue-claim-storage" });
            updateDiagnostic({
              dialogueKnowledgeStorage: {
                status: "failed",
                error: String(error?.message || error)
              }
            });
          }
        }

        if (!analysis.causalClaim && analysis.discourse?.speechAct === "Statement"
          && !analysis.message?.meaning?.claims?.length) {
          updateDiagnostic({
            dialogueKnowledgeStorage: {
              status: "not-extracted",
              extracted: 0,
              eligible: 0,
              reason: "semantic-message-builder-produced-no-claim"
            }
          });
        }

        // Resolve pending dialogue prompts before ordinary semantic routing.
        // The semantic source is the corrected canonical user utterance.
        const correctedReply = analysis.source?.text || "";
        if (await verificationDialogue.handlePendingVerificationReply(correctedReply, analysis.dialogueIntent)) return;
        if (await knowledgeResponseHandler.handlePendingUnverifiedReply(analysis.dialogueIntent, detail)) return;
        updateDiagnostic({
          stage: "semantic-analysis-complete",
          semanticAnalysis: analysis,
          answer: null
        });
    
        if (analysis.dialogueIntent?.type === "conversation_summary_request") {
          const summary = root.conversationMemory?.getSummary?.() || null;
          const essence = String(summary?.essence || "").trim();
          const answer = essence
            ? "Кратко о нашем разговоре: " + essence
            : "В сохранённой истории пока недостаточно содержательных сообщений, чтобы составить пересказ.";
          updateDiagnostic({
            stage: "conversation-summary-generated",
            dialogueIntent: analysis.dialogueIntent,
            conversationSummary: summary,
            answer
          });
          respond(answer, { topic: summary?.topic || null });
          return;
        }

        // Clarify grounded alternatives before knowledge retrieval or execution.
        // A coverage gap alone is not ambiguity; only explicit competing readings
        // or a recognized unresolved dialogue reference require clarification.
        const unresolvedMeaning = analysis.message?.meaning?.unresolved || [];
        const ambiguousReference = unresolvedMeaning.find(item => item.type === "dialogue-reference");
        const competingRoles = unresolvedMeaning.find(item => item.type === "competing-core-role-assignments");
        if (!analysis.causalClaim && (ambiguousReference || competingRoles)) {
          const candidates = Array.isArray(ambiguousReference?.candidates)
            ? ambiguousReference.candidates.filter(value => typeof value === "string" && value.trim()) : [];
          const question = ambiguousReference
            ? candidates.length > 1
              ? "Уточни, пожалуйста, о чём именно ты говоришь: " + candidates.join(" или ") + "?"
              : "Уточни, пожалуйста, на что ты ссылаешься."
            : "Уточни, пожалуйста, кто выполняет действие и на что оно направлено.";
          let clarificationContract = root.communicativeResponsePlan?.create?.({
            plan: {
              schema: "knowcraft.communicative-content-plan",
              version: 1,
              communicativeGoal: "resolve-semantic-ambiguity",
              responseAct: "request-clarification",
              sourceSpeechAct: analysis.message?.interpretation?.speechAct || "Question",
              content: {
                kind: "clarification-request",
                unresolved: unresolvedMeaning,
                ambiguityType: ambiguousReference ? "dialogue-reference" : "competing-core-role-assignments"
              },
              grounding: { status: "dialogue-context", factIds: [], provenance: [] },
              contextPolicy: {
                mayPresentAsFact: false,
                requiresUserAttribution: false,
                requiresUncertaintyFraming: true
              }
            },
            analysis,
            context: await (root.conversationMemory?.getContextAsync?.(
              analysis.source?.text,
              analysis.message?.source?.provenance?.turnId || analysis.message?.id || detail.requestId || analysis.requestId || null
            ) || Promise.resolve(root.conversationMemory?.getContext?.(analysis.source?.text)) || Promise.resolve({})),
            route: "clarification"
          }) || null;
          if (clarificationContract) {
            clarificationContract = root.communicativeResponsePlan.recordOutcome(
              clarificationContract, { decision: "clarification_required", reason: "semantic-ambiguity" }
            );
            clarificationContract = root.communicativeResponsePlan.recordDelivery(
              clarificationContract, "delivered"
            );
          }
          if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
            respond(question, {
              act: "question",
              topic: analysis.message?.context?.topic || null,
              communicativeResponseContract: clarificationContract
            });
          }
          // respond() records the completed turn as "answered". Restore the
          // semantic decision stage afterwards so diagnostics retain the reason
          // this turn was routed to clarification rather than knowledge retrieval.
          updateDiagnostic({ stage: "semantic-clarification", clarification: {
            reason: ambiguousReference ? "unresolved-dialogue-reference" : "competing-core-roles",
            alternatives: unresolvedMeaning
          } });
          return;
        }
    
        if (analysis.causalClaim) {
          try {
            const storedClaim = await root.knowledgeService.recordExplicitCausalClaim(
              analysis.causalClaim,
              {
                turnId: detail.requestId,
                correctedText: analysis.source?.text || ""
              }
            );
            if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
            updateDiagnostic({
              stage: "causal-claim-recorded",
              causalClaimStorage: {
                status: storedClaim?.status || "unknown",
                verification: storedClaim?.verification || "unknown",
                causeEvent: storedClaim?.cause_event?.name || analysis.causalClaim.causeEvent,
                effectEvent: storedClaim?.effect_event?.name || analysis.causalClaim.effectEvent,
                factIds: [
                  storedClaim?.cause_event?.fact_id,
                  storedClaim?.effect_event?.fact_id,
                  storedClaim?.causal_fact_id
                ].filter(Boolean)
              }
            });
            respond("Сохранила причинное утверждение в графе знаний. Оно пока неподтверждённое: я зафиксировала формулировку и связь, но не считаю причинность установленным фактом.");
          } catch (error) {
            console.error("[Knowcraft causal claim storage]", error);
            root.reportDiagnosticWarning?.(error, { stage: "causal-claim-storage" });
            updateDiagnostic({
              stage: "causal-claim-storage-error",
              causalClaimStorage: { status: "failed", error: String(error?.message || error) }
            });
            if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
              respond("Я распознала причинное утверждение, но не смогла сохранить его в граф знаний.");
            }
          }
          return;
        }
    
        const actionOutcomes = analysis.message?.outcomes?.actions || [];
        const speechAct = analysis.discourse?.speechAct || null;
        console.info("[Knowcraft action-trace] semantic-analysis", { requestId: detail.requestId ?? null, correctedText: analysis.source?.text || null, speechAct, intent: analysis.intent ? { id: analysis.intent.id || null, action: analysis.intent.action || null, status: analysis.intent.status || null, predicate: analysis.intent.predicate || null } : null, actionOutcomes: actionOutcomes.map(item => ({ id: item.id || null, action: item.intent?.action || null, status: item.status || null })), shouldUseDiscourseResponse: analysis.intent?.action === "generate_communicative_response" || (!actionOutcomes.length && Boolean(speechAct) && !["Question", "Directive"].includes(speechAct)) });
        updateDiagnostic({ actionDebugTrace: { semantic: { speechAct, intent: analysis.intent?.action || null, status: analysis.intent?.status || null, predicate: analysis.intent?.predicate || null, actionCount: actionOutcomes.length } } });
        const shouldUseDiscourseResponse = analysis.intent?.action === "generate_communicative_response"
          || (!actionOutcomes.length && Boolean(speechAct)
            && !["Question", "Directive"].includes(speechAct));
        if (shouldUseDiscourseResponse) {
          try {
            await discourseHandler.handleSemanticDiscourseResponse(analysis, detail);
          } catch (error) {
            console.error("[Knowcraft communicative response]", error);
            const failure = root.reportDiagnosticFailure?.(error, {
              stage: "communicative-response-generation"
            }) || diagnosticReporter.describeProcessingFailure(error);
            updateDiagnostic({
              stage: "communicative-response-error",
              error: failure.technicalDetails
            });
            if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
              respond(failure.summary + " " + failure.userInstruction + " Код: " + failure.code + ".");
            }
          }
          return;
        }
    
        if (!actionOutcomes.length && speechAct === "Question") {
          try {
            await knowledgeResponseHandler.handleSemanticKnowledgeQuestion(analysis, detail);
          } catch (error) {
            console.error("[Knowcraft knowledge response pipeline]", error);
            const failure = root.reportDiagnosticFailure?.(error, {
              stage: diagnostics.latestDiagnostic.stage || "knowledge-response-pipeline"
            }) || diagnosticReporter.describeProcessingFailure(error);
            updateDiagnostic({
              stage: "knowledge-response-error",
              failedAtStage: failure.stage,
              error: failure.technicalDetails
            });
            if (detail.requestId == null || turnController.isCurrent(detail.requestId)) {
              respond(failure.summary + " " + failure.userInstruction + " Код: " + failure.code + ".");
            }
          }
          return;
        }
    
        if (!analysis.intent) {
          respond("Семантическое ядро не сформировало контракт намерения.");
          updateDiagnostic({ stage: "intent-dispatch-error", intentDispatch: { route: "invalid" } });
          return;
        }
    
        try {
          const actionIntent = analysis.intent.action === "execute_action_sequence"
            ? analysis.intent : actionOutcomes[0]?.intent || analysis.intent;
          console.info("[Knowcraft action-trace] dispatch-start", { requestId: detail.requestId ?? null, semanticIntent: { id: analysis.intent.id || null, action: analysis.intent.action || null, status: analysis.intent.status || null }, selectedActionIntent: { id: actionIntent.id || null, action: actionIntent.action || null, status: actionIntent.status || null, execution: actionIntent.execution || null }, outcomeCount: actionOutcomes.length });
          updateDiagnostic({ actionDebugTrace: { dispatchStart: { action: actionIntent.action || actionIntent.id || null } } });
          const managedActions = new Set(["mine", "move_to", "go_to_location", "save_location", "stop_current_action", "execute_action_sequence"]);
          let goalPlanId = null;
          let goalPlanReady = false;
          if (managedActions.has(actionIntent.action) && actionIntent.status !== "unresolved") {
            const dialogueContext = root.conversationMemory?.getContext?.() || {};
            const sourceTurn = analysis.taskResolution?.sourceTurn
              || [...(dialogueContext.recent || [])].reverse().find(turn => turn.role === "user")?.timestamp
              || detail.requestId || null;
            goalPlanId = analysis.taskResolution?.id
              || String(actionIntent.id || "directive") + ":" + String(sourceTurn || "unknown");
            try {
              const plan = await root.conversationMemory?.beginGoalPlan?.({
                id: goalPlanId,
                goal: analysis.source?.text || actionIntent.predicate?.lemma || "Выполнить игровое действие.",
                intent: actionIntent,
                sourceTurn,
                requiresArguments: actionIntent.status === "incomplete"
                  || Boolean(actionIntent.missingArguments?.length),
                provenance: { corrected_text: analysis.source?.text || "", request_id: detail.requestId ?? null }
              });
              goalPlanReady = Boolean(plan && plan.id === goalPlanId);
              if (goalPlanReady) {
                try {
                  if (analysis.taskResolution?.status === "ready") {
                    await root.conversationMemory.updateGoalPlanStep("resolve-arguments", "completed", {
                      source_turn: analysis.taskResolution.sourceTurn || null
                    });
                  } else if (actionIntent.status === "incomplete" || actionIntent.missingArguments?.length) {
                    await root.conversationMemory.updateGoalPlanStep("resolve-arguments", "awaiting", {
                      missing_arguments: actionIntent.missingArguments || []
                    });
                  }
                } catch (error) {
                  console.warn("[Knowcraft goal plan] Goal plan exists but its argument-step update failed:", error);
                }
              }
            } catch (error) {
              goalPlanReady = false;
              console.warn("[Knowcraft goal plan] Could not initialize the goal plan; continuing with the validated action:", error);
            }
          }
          const dispatch = await intentDispatcher.dispatch(actionIntent, {
            requestId: detail.requestId ?? turnController.getRequestId(),
            isCurrentRequest: value => turnController.isCurrent(value),
            analysis,
            semanticMessage: analysis.message || null,
            compoundPart: Boolean(detail.compoundPart),
            goalPlanId: goalPlanReady ? goalPlanId : null
          });
          console.info("[Knowcraft action-trace] dispatch-result", { requestId: detail.requestId ?? null, route: dispatch?.route || null, action: dispatch?.action || actionIntent.action || null, handled: dispatch?.handled ?? null, reason: dispatch?.reason || null, result: dispatch?.result || null });
          updateDiagnostic({ actionDebugTrace: { dispatch: { route: dispatch?.route || null, action: dispatch?.action || actionIntent.action || null, handled: dispatch?.handled ?? null, reason: dispatch?.reason || null } } });
          if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
          if (goalPlanReady
            && (dispatch.route === "unsupported" || dispatch.route === "unresolved"
              || dispatch.result?.accepted === false || dispatch.result?.cancelled === false
              || (dispatch.route === "sequence" && dispatch.completed !== true))) {
            await root.conversationMemory?.finishGoalPlan?.("failed", {
              action: actionIntent.action,
              reason: dispatch.reason || dispatch.result?.reason || dispatch.route
            });
          }
          if (analysis.taskResolution?.status === "ready") root.conversationMemory?.clearPendingTask?.(analysis.taskResolution.id);
          updateDiagnostic({
            stage: "intent-dispatched",
            intent: analysis.intent,
            intentDispatch: {
              route: dispatch.route,
              action: dispatch.action || analysis.intent.action || null,
              handled: dispatch.handled,
              reason: dispatch.reason || null
            }
          });
        } catch (error) {
          console.error("[Knowcraft intent dispatcher] Dispatch failed:", error);
          updateDiagnostic({
            stage: "intent-dispatch-error",
            intentDispatchError: String(error?.message || error)
          });
          respond("Не удалось передать намерение обработчику. Подробности записаны в консоль.");
        }
      }

      window.addEventListener("knowcraft:assistant-semantic-analysis-error", event => {
      const detail = event.detail || {};
      if (detail.requestId != null && !turnController.isCurrent(detail.requestId)) return;
      const message = String(detail.message || "неизвестная ошибка");
      updateDiagnostic({
        stage: "semantic-analysis-error",
        semanticAnalysisError: message
      });
      respond("Не удалось выполнить текущий этап семантического анализа: " + message);
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-turn-complete", {
        detail: { requestId: detail.requestId ?? null }
      }));
    });

    async function handleSingleQuestion(event) {
        const receivedText = String(event.detail?.text ?? "").trim();
        if (!receivedText) return;
        const originalText = String(event.detail?.originalText ?? receivedText).trim();
    
        const receivedAt = new Date().toISOString();
        // Start timing at handler entry, before waiting for memory or other dependencies.
        diagnostics.diagnosticStartedAt = monotonicNow();
        root.resetEmbeddingDiagnostics?.();
        for (const key of Object.keys(diagnosticTimings)) delete diagnosticTimings[key];
        if (Number.isFinite(event.detail?.uiToHandlerMs)) {
          recordStageDuration("uiToHandler", event.detail.uiToHandlerMs);
        }
        if (Number.isFinite(event.detail?.preSemanticPreparationMs)) {
          recordStageDuration("preSemanticPreparation", event.detail.preSemanticPreparationMs);
        }
        if (Number.isFinite(event.detail?.preSemanticCorrectionMs)) {
          recordStageDuration("preSemanticCorrection", event.detail.preSemanticCorrectionMs);
        }
        diagnostics.latestDiagnostic = {
          receivedAt: new Date().toISOString(),
          question: originalText,
          originalText,
          stage: "received",
          correctedText: null,
          corrections: [],
          intent: null,
          searchQuestion: null,
          answer: null,
          handlerInstanceId,
          handlerInvocation: ++diagnostics.handlerInvocation,
          requestId: null,
          earlyGreetingChecked: false,
          earlyGreetingMatched: false,
        };
        const currentRequest = Number.isInteger(event.detail?.requestId)
          ? event.detail.requestId
          : turnController.beginRequest();
        updateDiagnostic({ requestId: currentRequest, stage: "received" });

        const memoryReadyStartedAt = monotonicNow();
        await root.conversationMemory?.ready;
        recordStageDuration("conversationMemoryReady", monotonicNow() - memoryReadyStartedAt);
        if (!turnController.isCurrent(currentRequest)) return;
    
        // Correction creates the sole canonical input for every downstream stage.
        const correctionStartedAt = monotonicNow();
        if (typeof root.correctAssistantText !== "function") {
          throw new Error("Модуль коррекции текста недоступен.");
        }
        const correction = event.detail?.correctedInput
          || await root.correctAssistantText(receivedText);
        if (!event.detail?.correctedInput) recordStageTiming("textCorrection", correctionStartedAt);
        if (!turnController.isCurrent(currentRequest)) return;
        if (!correction || typeof correction.text !== "string") {
          throw new TypeError("Корректор не вернул канонический исправленный текст.");
        }
        const understoodQuestion = correction.text.trim();
        if (!understoodQuestion) return;
    
        // Dialogue memory also stores only the corrected canonical user turn.
        // This keeps context retrieval aligned with the same source used by semantics.
        root.conversationMemory?.addTurn("user", understoodQuestion);
        recordDiagnosticTurn("user", understoodQuestion);
    
        // The corrected utterance is the only handoff to the rebuilt pipeline.
        // SemanticCore analyzes it and emits knowcraft:assistant-semantic-analysis;
        // the listener below routes questions through knowledge retrieval and
        // response planning. Keep this return to prevent a parallel legacy route.
        updateDiagnostic({
          stage: "corrected",
          question: originalText,
          originalText,
          correctedText: understoodQuestion,
          corrections: correction.corrections || [],
          handoff: "knowcraft:assistant-corrected-message"
        });
        const semanticHandoffStartedAt = monotonicNow();
        const analysisCompleted = new Promise(resolve => {
          const onComplete = completionEvent => {
            if (completionEvent.detail?.requestId !== currentRequest) return;
            window.removeEventListener("knowcraft:assistant-turn-complete", onComplete);
            recordStageDuration("semanticEventRoundTrip", monotonicNow() - semanticHandoffStartedAt);
            resolve();
          };
          window.addEventListener("knowcraft:assistant-turn-complete", onComplete);
        });
        updateDiagnostic({ stage: "semantic-core", semanticInput: understoodQuestion });
        window.dispatchEvent(new CustomEvent("knowcraft:assistant-corrected-message", {
          detail: {
            text: understoodQuestion,
            corrections: correction.corrections || [],
            requestId: currentRequest,
            receivedAt,
            compoundPart: Boolean(event.detail?.compoundPart)
          }
        }));
        // Keep compound-question collectors alive until the semantic route has
        // finished producing its response for this corrected part.
        await analysisCompleted;
        return;
      }

      async function handleQuestion(event) {
        const handlerEnteredAt = monotonicNow();
        const receivedText = String(event.detail?.text || "").trim();
        if (!receivedText) return;

        // A new user turn takes priority over any assistant speech already in
        // progress (especially the startup greeting). Stop both playback and
        // an in-flight synthesis request before doing correction or analysis.
        window.KnowcraftTTS?.stop?.();

        const originalText = String(event.detail?.originalText ?? receivedText).trim();
        window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", { detail: { thinking: true } }));
        const currentRequest = Number.isInteger(event.detail?.requestId)
          ? event.detail.requestId
          : turnController.beginRequest();

        // Correct the complete utterance before splitting it. Compound parsing
        // must never inspect the raw user text or create a parallel input route.
        if (typeof root.correctAssistantText !== "function") {
          throw new Error("Модуль коррекции текста недоступен.");
        }
        const correctionStartedAt = monotonicNow();
        const correction = await root.correctAssistantText(receivedText);
        const preSemanticCorrectionMs = monotonicNow() - correctionStartedAt;
        const uiToHandlerMs = Number.isFinite(event.detail?.submittedAt)
          ? handlerEnteredAt - event.detail.submittedAt : null;
        const preSemanticPreparationMs = Number.isFinite(event.detail?.submittedAt)
          ? monotonicNow() - event.detail.submittedAt : null;
        recordStageTiming("textCorrection", correctionStartedAt);
        if (!turnController.isCurrent(currentRequest)) return;
        if (!correction || typeof correction.text !== "string") {
          throw new TypeError("Корректор не вернул канонический исправленный текст.");
        }
        const correctedText = correction.text.trim();
        if (!correctedText) return;
        const parts = root.splitCompoundQuestions?.(correctedText) || [correctedText];
        if (parts.length < 2) {
          return handleSingleQuestion({
            detail: {
              ...event.detail,
              text: receivedText,
              originalText,
              requestId: currentRequest,
              correctedInput: { text: correctedText, corrections: correction.corrections || [] },
              uiToHandlerMs,
              preSemanticPreparationMs,
              preSemanticCorrectionMs
            }
          });
        }

        await root.conversationMemory?.ready;
        diagnostics.latestDiagnostic = {
          receivedAt: new Date().toISOString(),
          question: originalText,
          originalText,
          correctedText,
          corrections: correction.corrections || [],
          stage: "compound-question",
          compoundParts: parts
        };
        const remainingCorrections = [...(correction.corrections || [])];
        const answers = [];

        for (let index = 0; index < parts.length; index += 1) {
          if (!turnController.isCurrent(currentRequest)) return;
          const collector = { requestId: currentRequest, answers: [] };
          turnController.setResponseCollector(collector);
          try {
            const partTokenCounts = new Map();
            for (const token of parts[index].toLocaleLowerCase("ru").match(/[\p{L}\p{N}-]+/gu) || []) {
              partTokenCounts.set(token, (partTokenCounts.get(token) || 0) + 1);
            }
            const partCorrections = [];
            for (let correctionIndex = remainingCorrections.length - 1; correctionIndex >= 0; correctionIndex -= 1) {
              const change = remainingCorrections[correctionIndex];
              const correctedWord = String(change?.to || "").toLocaleLowerCase("ru");
              const occurrences = partTokenCounts.get(correctedWord) || 0;
              if (correctedWord && occurrences > 0) {
                partCorrections.unshift(change);
                remainingCorrections.splice(correctionIndex, 1);
                partTokenCounts.set(correctedWord, occurrences - 1);
              }
            }
            await handleSingleQuestion({
              detail: {
                text: parts[index],
                originalText,
                compoundPart: true,
                requestId: currentRequest,
                correctedInput: { text: parts[index], corrections: partCorrections }
              }
            });
          } finally {
            turnController.clearResponseCollector(collector);
          }
          const answer = collector.answers.filter(Boolean).join(" ");
          answers.push(answer || "Не удалось получить ответ на этот вопрос.");
        }

        if (!turnController.isCurrent(currentRequest)) return;
        const combined = answers.map((answer, index) => (index + 1) + ". " + answer).join("\n\n");
        respond(combined);
      }

      window.addEventListener("knowcraft:assistant-query", event => {
        handleQuestion(event)
          .catch(error => {
            console.error("[Knowcraft assistant] Unhandled dialogue error:", error);
            const failure = root.reportDiagnosticFailure?.(error, { stage: "dialogue-dispatch" })
              || diagnosticReporter.describeProcessingFailure(error, { stage: "dialogue-dispatch" });
            respond(failure.summary + " " + failure.userInstruction + " Код: " + failure.code + ".");
          })
          .finally(() => {
            // The thinking indicator belongs to the whole incoming turn, not to
            // individual response branches. Always release it, including silent
            // learning turns, compound-question collectors and early returns.
            window.dispatchEvent(new CustomEvent("knowcraft:assistant-thinking", {
              detail: { thinking: false }
            }));
          });
      });

    return { processSemanticAnalysis, handleQuestion };
  };
})();
