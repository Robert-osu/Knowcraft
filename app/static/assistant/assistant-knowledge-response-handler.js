(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createKnowledgeResponseHandler = function createKnowledgeResponseHandler({
    root,
    window,
    turnController,
    respond,
    updateDiagnostic,
    monotonicNow,
    recordStageTiming,
    recordStageDuration,
    buildArgumentationThreadId,
    rememberAnswer,
    verificationDialogue
  }) {
    let pendingUnverifiedAnswer = null;

    function buildThoughtProcessClaims(communicativePlan) {
      const content = communicativePlan?.content || {};
      const allowedFactIds = new Set([
        ...(communicativePlan?.grounding?.factIds || []),
        ...(communicativePlan?.grounding?.provenance || [])
      ].filter(value => typeof value === "string" && value));
      const sourceByFact = new Map((content.claims || [])
        .filter(item => item?.factId)
        .map(item => [item.factId, item]));
      const seen = new Set();
      const claims = [];
      for (const proposition of content.propositions || []) {
        if (proposition?.kind !== "relation-proposition"
          || !proposition.factId || !allowedFactIds.has(proposition.factId)
          || seen.has(proposition.factId)) continue;
        const subject = String(proposition.subject?.name || "").trim();
        const predicate = String(proposition.predicate || "").trim();
        const object = String(proposition.object?.name || "").trim();
        if (!subject || !predicate || !object) continue;
        const sourceRecord = sourceByFact.get(proposition.factId) || {};
        const rawSource = sourceRecord.source || proposition.source || null;
        const channel = rawSource?.channel || sourceRecord.sourceChannel || null;
        const source = ["pre-entered-knowledge", "dialogue", "game-observation"].includes(channel)
          ? { channel, id: rawSource?.id || sourceRecord.sourceId || proposition.factId }
          : null;
        claims.push({
          sentence_index: claims.length,
          fact_id: proposition.factId,
          subject, predicate, object,
          epistemic_status: sourceRecord.epistemicStatus || proposition.epistemicStatus || "unknown",
          ...(source ? { source } : {})
        });
        seen.add(proposition.factId);
      }
      return claims;
    }

    async function enrichWithThoughtProcess(communicativePlan, result) {
      const processor = root.thoughtProcess;
      if (typeof processor?.processAsync !== "function" || !communicativePlan?.content) return null;
      const claims = buildThoughtProcessClaims(communicativePlan);
      if (!claims.length) return null;
      const sourceFactIds = claims.map(item => item.fact_id);
      const sourceChannels = [...new Set(claims.map(item => item.source?.channel).filter(Boolean))];
      try {
        const processed = await processor.processAsync({
          claims,
          provenance: {
            kind: "question-answer-reasoning",
            source_fact_ids: sourceFactIds,
            source_channels: sourceChannels
          }
        });
        const reasoning = {
          schema: "knowcraft.answer-reasoning.v1",
          status: "completed",
          source_fact_ids: sourceFactIds,
          source_channels: sourceChannels,
          methods_applied: processed.methods_applied || [],
          candidates_count: processed.candidates_count || 0,
          retained_count: processed.retained_count || 0,
          records: processed.records || [],
          epistemic_policy: "analysis-only; generated associations, hypotheses and questions are not verified facts",
          surface_use: "not-realized-as-answer"
        };
        communicativePlan.content.reasoningProcess = reasoning;
        if (result?.knowledgeAnswer) result.knowledgeAnswer.reasoningProcess = reasoning;
        if (result?.knowledgeAnswer?.argumentationMap?.schema === "knowcraft.argumentation-map") {
          result.knowledgeAnswer.argumentationMap.reasoningProcess = reasoning;
        }
        return reasoning;
      } catch (error) {
        console.warn("[Knowcraft thought process] Answer reasoning enrichment unavailable:", error);
        return {
          schema: "knowcraft.answer-reasoning.v1",
          status: "unavailable",
          source_fact_ids: sourceFactIds,
          error: String(error?.message || error)
        };
      }
    }

    async function handlePendingUnverifiedReply(dialogueIntent, detail = {}) {
      if (!pendingUnverifiedAnswer) return false;
      const consent = dialogueIntent?.unverifiedDisclosureConsent;
      const yes = consent === "approve";
      const no = consent === "decline";
      if (!yes && !no) {
        pendingUnverifiedAnswer = null;
        return false;
      }
      const pending = pendingUnverifiedAnswer;
      pendingUnverifiedAnswer = null;
      const requestId = detail.requestId ?? turnController.getRequestId();
      const isCurrent = () => turnController.isCurrent(requestId);
      if (yes) {
        let answer = pending.answer || "";
        if (pending.deferredResult) {
          const realized = await root.knowledgeService?.realizePlannedAnswer?.(
            pending.deferredResult, pending.question, pending.knowledge
          );
          if (!isCurrent()) return true;
          answer = String(realized?.text || "").trim();
          if (!answer) {
            updateDiagnostic({
              stage: "knowledge-gap",
              knowledgeDecision: "unverified-disclosure-realization-failed",
              knowledgeEvidenceReason: "dialogue-claim-provenance-or-realization-invalid"
            });
            updateDiagnostic({
              responseDecision: "no-realization",
              responseDecisionReason: "unverified-dialogue-claim-could-not-be-safely-reconstructed"
            });
            return true;
          }
        }
        if (!answer) {
          updateDiagnostic({
            responseDecision: "no-realization",
            responseDecisionReason: "stored-dialogue-claim-could-not-be-reconstructed"
          });
          return true;
        }
        updateDiagnostic({
          stage: "answered",
          knowledgeDecision: "unverified-user-approved",
          knowledgeEvidenceReason: "user-consented-to-unverified-disclosure",
          pendingUnverifiedEntryId: pending.entryId,
          answer,
          responseEpistemicStatus: "unverified"
        });
        respond(answer, { topic: pending.topic });
        return true;
      }
      updateDiagnostic({
        stage: "unverified-disclosure-declined",
        knowledgeDecision: "unverified-declined",
        knowledgeEvidenceReason: "user-declined-unverified-disclosure",
        pendingUnverifiedEntryId: pending.entryId,
        responseDecision: "no-realization"
      });
      return true;
    }


    async function executeKnowledgeGapResearch(gap) {
      const execution = await root.knowledgeService.executeAlternativeResearchPlan(
        gap.argumentation
      );
      gap.researchExecution = execution;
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
      gap.researchSummary = {
        queryCount: execution.queryCount || 0,
        explicitEvidenceLinkCount: explicitLinks,
        explicitContradictionCount: explicitContradictions,
        sourceConflictCount: sourceConflicts,
        methodGapCount: methodGaps,
        distinctDeclaredOriginCount: distinctOrigins,
        documentedDependencyPairCount: documentedDependencyPairs
      };
      return gap;
    }

    async function handleSemanticKnowledgeQuestion(analysis, detail = {}) {
      const correctedText = String(analysis?.source?.text || "").trim();
      if (!correctedText) throw new TypeError("Knowledge retrieval requires corrected semantic input.");
      const activeRequestId = detail.requestId ?? turnController.getRequestId();
      const isCurrent = () => turnController.isCurrent(activeRequestId);
      const stageStartedAt = monotonicNow();

      updateDiagnostic({
        stage: "knowledge-base-loading",
        correctedText,
        semanticSpeechAct: analysis.discourse?.speechAct || null,
        semanticIntent: analysis.intent || null,
        answer: null
      });

      const baseKnowledge = await root.knowledgeService.loadKnowledge();
      recordStageTiming("knowledgeBaseLoad", stageStartedAt);
      if (!isCurrent()) return;

      let knowledge = baseKnowledge;
      let skills = [];
      try {
        const skillsStartedAt = monotonicNow();
        skills = await root.knowledgeService.loadPlayerSkills();
        recordStageTiming("playerSkillsLoad", skillsStartedAt);
        if (!isCurrent()) return;
        knowledge = root.knowledgeService.addSkillKnowledge(baseKnowledge, skills);
      } catch (error) {
        console.warn("[Knowcraft assistant] Dynamic skill knowledge is unavailable:", error);
        root.reportDiagnosticWarning?.(error, { stage: "playerSkillsLoad" });
      }

      const currentTurnId = analysis?.message?.source?.provenance?.turnId
        || analysis?.message?.id || detail.requestId || analysis?.requestId || null;
      const dialogueContextStartedAt = monotonicNow();
      const dialogueContext = await (root.conversationMemory?.getContextAsync?.(correctedText, currentTurnId)
        || Promise.resolve(root.conversationMemory?.getContext?.(correctedText)) || Promise.resolve({}));
      recordStageTiming("dialogueContextLoad", dialogueContextStartedAt);
      const resolvedAbout = (analysis?.intent?.arguments || []).find(item =>
        item?.role === "about" && typeof item.value === "string" && item.value.trim()
      )?.value
        || analysis?.semanticRoles?.find(item =>
          item?.role === "topic" && typeof item.lemma === "string" && item.lemma.trim()
        )?.lemma
        || "";
      const semanticDialogueHistory = Array.isArray(dialogueContext.semanticHistory)
        ? dialogueContext.semanticHistory.slice(0, 24) : [];
      const semanticDialogueSummary = semanticDialogueHistory.map(item => {
        const details = [
          item.text,
          item.entities?.length ? "сущности: " + item.entities.map(entity => entity.name).join(", ") : "",
          item.semanticRoles?.length ? "роли: " + item.semanticRoles.map(role => role.role + "=" + role.lemma).join(", ") : "",
          item.relations?.length ? "связи: " + item.relations.map(relation =>
            [relation.subject, relation.predicate, relation.object].filter(Boolean).join(" ")
          ).join("; ") : ""
        ].filter(Boolean);
        return details.join("; ");
      }).filter(Boolean).join(" | ");
      const retrievalDialogueContext = [
        dialogueContext.topic,
        semanticDialogueSummary ? "Предыдущий семантический контекст диалога: " + semanticDialogueSummary : "",
        resolvedAbout ? "Объект текущего вопроса: " + resolvedAbout : ""
      ].filter(Boolean).join(". ");
      const argumentationThreadId = buildArgumentationThreadId(dialogueContext.topic || resolvedAbout || correctedText);
      let priorArgumentationHistory = [];
      const argumentationHistoryStartedAt = monotonicNow();
      try {
        priorArgumentationHistory = await root.knowledgeService.loadArgumentationHistory(argumentationThreadId, 12);
      } catch (error) {
        console.warn("[Knowcraft assistant] Persistent argumentation history unavailable:", error);
      } finally {
        recordStageTiming("argumentationHistoryLoad", argumentationHistoryStartedAt);
      }
      if (!isCurrent()) return;
      const liveWorldRequested = analysis.dialogueIntent?.liveViewCountQuestion === true;
      const liveWorldSnapshot = liveWorldRequested
        ? window.KnowcraftGameAgent?.getVisibleResources?.() || null
        : null;
      updateDiagnostic({
        stage: "knowledge-retrieval",
        searchQuestion: correctedText,
        semanticAnalysisUsed: true,
        knowledgeContextUsed: Boolean(dialogueContext?.topic || dialogueContext?.recent?.length
          || dialogueContext?.semanticHistory?.length || resolvedAbout),
        retrievalSource: "knowledge-service"
      });

      const searchStartedAt = monotonicNow();
      const result = await root.knowledgeService.findAnswer(correctedText, knowledge, {
        liveWorldRequested,
        liveWorldSnapshot,
        intent: analysis.intent?.id || "knowledge-query",
        questionText: correctedText,
        dialogueContext: retrievalDialogueContext,
        semanticAnalysis: analysis,
        deferRealization: true,
        monotonicNow,
        recordStageTiming,
        recordStageDuration
      });
      recordStageTiming("knowledgeSearchTotal", searchStartedAt);
      if (!isCurrent()) return;
      updateDiagnostic({
        stage: "knowledge-result-ready",
        knowledgeResultMethod: result?.method || null,
        knowledgeAnswerAvailable: Boolean(result?.knowledgeAnswer)
      });
      if (result?.knowledgeAnswer) {
        result.knowledgeAnswer.argumentationThreadId = argumentationThreadId;
        result.knowledgeAnswer.argumentationHistory = priorArgumentationHistory;
      }

      const answerFactIds = result?.knowledgeAnswer?.factProvenance || [];
      if (answerFactIds.length && root.knowledgeService?.assessAnswerEvidenceQuality) {
        const evidenceQualityStartedAt = monotonicNow();
        result.knowledgeAnswer.evidenceQuality = await root.knowledgeService
          .assessAnswerEvidenceQuality(answerFactIds);
        recordStageTiming("answerEvidenceQualityAssessment", evidenceQualityStartedAt);
        if (!isCurrent()) return;
      }
      if (result?.knowledgeAnswer?.evidenceQuality) {
        const quality = result.knowledgeAnswer.evidenceQuality;
        quality.research = result.knowledgeAnswer.research || null;
        const map = result.knowledgeAnswer.argumentationMap;
        if (map?.schema === "knowcraft.argumentation-map") {
          quality.argumentationMap = map;
          const nodes = Array.isArray(map.nodes) ? map.nodes : (map.nodes = []);
          const edges = Array.isArray(map.edges) ? map.edges : (map.edges = []);
          const knownNodes = new Set(nodes.map(item => item.id));
          const knownEdges = new Set(edges.map(item => item.id));
          const explicitStances = {
            support: "support", supports: "support", for: "support", confirms: "support",
            refute: "refutation", refutes: "refutation", against: "refutation",
            contradicts: "refutation"
          };
          for (const record of quality.evidenceRecords || []) {
            const evidenceId = "evidence:" + record.id;
            const claimId = "claim:" + record.factId;
            if (!knownNodes.has(evidenceId) && nodes.length < 160) {
              nodes.push({
                id: evidenceId, type: "evidence",
                label: "Свидетельство " + record.id,
                status: record.assessmentStatus || "unknown",
                stance: explicitStances[String(record.stance || "").toLowerCase()] || "unknown",
                independenceGroup: record.independenceGroup || null,
                qualityProfile: record.profile || null
              });
              knownNodes.add(evidenceId);
            }
            if (knownNodes.has(claimId)) {
              const stance = explicitStances[String(record.stance || "").toLowerCase()] || "context";
              const edgeId = "evidence-link:" + record.id;
              if (!knownEdges.has(edgeId) && edges.length < 320) {
                edges.push({ id: edgeId, from: evidenceId, to: claimId, type: stance });
                knownEdges.add(edgeId);
              }
            }
          }
          map.evidenceRecordCount = (quality.evidenceRecords || []).length;
          map.evidenceCoverage = {
            accepted: quality.acceptedCount || 0,
            pending: quality.pendingCount || 0,
            rejected: quality.rejectedCount || 0
          };
        }
      }

      const argumentationMap = result?.knowledgeAnswer?.argumentationMap;
      if (argumentationMap?.schema === "knowcraft.argumentation-map"
        && root.responsePlanner?.analyzeArgumentationMap) {
        const gapAnalysisStartedAt = monotonicNow();
        const initialGapAnalysis = root.responsePlanner.analyzeArgumentationMap(argumentationMap);
        argumentationMap.gapAnalysis = initialGapAnalysis;
        recordStageTiming("initialArgumentationGapAnalysis", gapAnalysisStartedAt);
        if (initialGapAnalysis?.gaps?.length && root.knowledgeService?.researchArgumentationGaps) {
          const gapResearchStartedAt = monotonicNow();
          const gapResearch = await root.knowledgeService.researchArgumentationGaps(
            argumentationMap, initialGapAnalysis,
            result.knowledgeAnswer.research || (result.knowledgeAnswer.research = { steps: [] }),
            correctedText, result.knowledgeAnswer, priorArgumentationHistory
          );
          recordStageTiming("argumentationGapResearch", gapResearchStartedAt);
          if (!isCurrent()) return;
          const discoveredFactIds = gapResearch?.addedFactIds || [];
          if (discoveredFactIds.length && root.knowledgeService?.assessAnswerEvidenceQuality) {
            try {
              const candidateEvidenceStartedAt = monotonicNow();
              const candidateEvidence = await root.knowledgeService.assessAnswerEvidenceQuality(discoveredFactIds);
              recordStageTiming("gapCandidateEvidenceAssessment", candidateEvidenceStartedAt);
              if (!isCurrent()) return;
              if (candidateEvidence) {
                gapResearch.evidenceAssessment = {
                  factIds: candidateEvidence.factIds, acceptedCount: candidateEvidence.acceptedCount,
                  pendingCount: candidateEvidence.pendingCount, rejectedCount: candidateEvidence.rejectedCount,
                  comparisons: candidateEvidence.comparisons, weaknesses: candidateEvidence.weaknesses,
                  missingInformation: candidateEvidence.missingInformation,
                  note: "Оценка относится к исследовательским кандидатам; она не добавляет их в provenance исходного ответа."
                };
                const nodes = argumentationMap.nodes || (argumentationMap.nodes = []);
                const edges = argumentationMap.edges || (argumentationMap.edges = []);
                const nodeIds = new Set(nodes.map(node => node.id)), edgeIds = new Set(edges.map(edge => edge.id));
                const stances = { support:"support", supports:"support", for:"support", confirms:"support",
                  refute:"refutation", refutes:"refutation", against:"refutation", contradicts:"refutation" };
                for (const record of candidateEvidence.evidenceRecords || []) {
                  const evidenceId = "evidence:" + record.id, claimId = "claim:" + record.factId;
                  if (!nodeIds.has(evidenceId) && nodes.length < 160) {
                    nodes.push({ id:evidenceId, type:"evidence", label:"Свидетельство " + record.id,
                      status:record.assessmentStatus || "unknown",
                      stance:stances[String(record.stance || "").toLowerCase()] || "unknown",
                      independenceGroup:record.independenceGroup || null,
                      qualityProfile:record.profile || null, researchCandidate:true });
                    nodeIds.add(evidenceId);
                  }
                  const edgeId = "evidence-link:" + record.id;
                  if (nodeIds.has(claimId) && nodeIds.has(evidenceId) && !edgeIds.has(edgeId) && edges.length < 320) {
                    edges.push({ id:edgeId, from:evidenceId, to:claimId,
                      type:stances[String(record.stance || "").toLowerCase()] || "context" });
                    edgeIds.add(edgeId);
                  }
                }
              }
            } catch (error) {
              console.warn("[Knowcraft assistant] Gap-candidate evidence assessment unavailable:", error);
              gapResearch.evidenceAssessmentError = String(error?.message || "assessment-failed");
            }
          }
          argumentationMap.gapDirectedResearch = gapResearch;
        }
        argumentationMap.gapAnalysis = root.responsePlanner.analyzeArgumentationMap(argumentationMap);
      }

      const responseContractPlanningStartedAt = monotonicNow();
      const plannedResponse = await root.communicativeContentPlanner?.planKnowledgeResponseContract?.(
        analysis, dialogueContext, result
      );
      recordStageTiming("knowledgeResponseContractPlanning", responseContractPlanningStartedAt);
      const communicativePlan = plannedResponse?.communicativePlan || null;
      const thoughtProcessStartedAt = monotonicNow();
      const reasoningProcess = await enrichWithThoughtProcess(communicativePlan, result);
      recordStageTiming("thoughtProcess", thoughtProcessStartedAt);
      if (!isCurrent()) return;
      let responseContract = plannedResponse?.responseContract || null;
      const responsePlan = root.responsePlanner?.plan(result, {
        communicativePlan,
        responseContract
      }) || {
        decision: "knowledge_gap",
        reason: "response-planner-unavailable",
        epistemicStatus: "unknown"
      };

      if (responsePlan.decision === "realize") {
        updateDiagnostic({
          stage: "surface-realization",
          responseDecision: "realize",
          responseDecisionReason: responsePlan.reason
        });
        const realizationStartedAt = monotonicNow();
        const realizedAnswer = await root.knowledgeService.realizePlannedAnswer(
          result, correctedText, knowledge, communicativePlan,
          { monotonicNow, recordStageTiming }
        );
        recordStageTiming("postPlanRealization", realizationStartedAt);
        if (!isCurrent()) return;
        if (realizedAnswer?.text && String(realizedAnswer.text).trim()) {
          realizedAnswer.evidenceQuality = result.knowledgeAnswer?.evidenceQuality || null;
          realizedAnswer.argumentationMap = result.knowledgeAnswer?.argumentationMap || null;
          realizedAnswer.research = result.knowledgeAnswer?.research || null;
          result.knowledgeAnswer = realizedAnswer;
          const realizedResponsePlan = root.responsePlanner?.plan?.(result, {
            communicativePlan
          });
          if (realizedResponsePlan?.decision === "answer") {
            Object.assign(responsePlan, realizedResponsePlan);
            responsePlan.reason = realizedAnswer.epistemicStatus === "unverified"
              ? "unverified-structured-content-realized"
              : "structured-content-realized";
          } else {
            responsePlan.decision = "knowledge_gap";
            responsePlan.answerText = "";
            responsePlan.realizationFailed = true;
            responsePlan.reason = "realized-content-failed-epistemic-replanning";
          }
        } else {
          responsePlan.decision = "knowledge_gap";
          responsePlan.answerText = "";
          responsePlan.realizationFailed = true;
          responsePlan.reason = "planned-content-could-not-be-realized";
        }
      }

      if (responseContract) {
        responseContract = root.communicativeResponsePlan.recordOutcome(responseContract, {
          decision: responsePlan.decision,
          reason: responsePlan.reason,
          epistemicAssessment: responsePlan.epistemicAssessment
        });
        // The knowledge service has already realized and validated this text.
        // A decision alone is not a realization receipt.
        if (responsePlan.decision === "answer" && String(responsePlan.answerText || "").trim()) {
          responseContract = root.communicativeResponsePlan.recordRealization(responseContract, {
            text: responsePlan.answerText
          });
        }
      }

      const answer = result?.knowledgeAnswer || {};
      if (argumentationThreadId && root.knowledgeService?.saveArgumentationRevision) {
        try {
          const snapshot = {
            responseDecision: responsePlan.decision,
            responseDecisionReason: responsePlan.reason,
            answerText: String(responsePlan.answerText || answer.text || ""),
            answerFactIds: [...(answer.factProvenance || [])],
            answerPlan: answer.answerPlan || null,
            reasoningProcess: answer.reasoningProcess || reasoningProcess || null,
            epistemicStatus: responsePlan.epistemicStatus || answer.epistemicStatus || "unknown",
            gapAnalysis: answer.argumentationMap?.gapAnalysis || null,
            argumentationMap: answer.argumentationMap || null,
            research: answer.research || null
          };
          const revisionSaveStartedAt = monotonicNow();
          const persistedRevision = await root.knowledgeService.saveArgumentationRevision(
            argumentationThreadId, correctedText, snapshot
          );
          recordStageTiming("argumentationRevisionSave", revisionSaveStartedAt);
          if (!isCurrent()) return;
          answer.argumentationPersistence = {
            status: "saved", threadId: argumentationThreadId,
            revisionNumber: persistedRevision.revision_number,
            recordedAt: persistedRevision.recorded_at,
            loadedPreviousRevisions: priorArgumentationHistory.length
          };
        } catch (error) {
          console.warn("[Knowcraft assistant] Persistent argumentation save failed:", error);
          answer.argumentationPersistence = {
            status: "failed", threadId: argumentationThreadId,
            error: String(error?.message || error)
          };
        }
      }
      updateDiagnostic({
        stage: "response-planned",
        searchMethod: result?.method || null,
        matchedEntryId: result?.entry?.id || null,
        matchedTopic: result?.entry?.topic || null,
        knowledgeDecision: result?.knowledgeEvidence?.decision || "unknown",
        knowledgeEvidenceReason: result?.knowledgeEvidence?.reason || "no-evidence",
        knowledgeConfidence: result?.knowledgeEvidence?.confidence ?? null,
        communicativePlan,
        communicativeResponseContract: responseContract,
        reasoningProcess: reasoningProcess || answer.reasoningProcess || null,
        responseDecision: responsePlan.decision,
        responseDecisionReason: responsePlan.reason,
        responseEpistemicStatus: responsePlan.epistemicStatus,
        epistemicAssessment: responsePlan.epistemicAssessment || null,
        answerGenerationMethod: answer.generationMethod || result?.method || null,
        answerQuestionType: answer.questionType || null,
        factProvenance: answer.factProvenance || [],
        answerPlanType: answer.answerPlan?.type || null,
        answerAssertions: (Array.isArray(answer.answerPlan?.assertions)
          ? answer.answerPlan.assertions : []).map(assertion => ({
            factId: assertion.factId || null,
            epistemicStatus: assertion.epistemicStatus || assertion.status || "unknown",
            predicate: assertion.predicate || null,
            subjectNodeId: assertion.subjectNodeId || null,
            objectNodeId: assertion.objectNodeId || null,
            source: assertion.source ? {
              type: assertion.source.type || null,
              channel: assertion.source.channel || null,
              id: assertion.source.id || assertion.source.entryId || assertion.source.entry_id || null
            } : null
          })),
        answerGraphEvidence: answer.graphEvidence || null,
        answerEntryVerificationStatus: result?.entry?.verification?.status || null,
        answerSource: result?.method || (result?.entry ? "knowledge-entry" : "knowledge-retrieval"),
        answerValidation: answer.validation || null,
        knownParts: answer.knownParts ?? 0,
        unknownParts: answer.unknownParts ?? 0,
        partialKnowledgeAnswer: Boolean(answer.partial),
        evidenceQuality: answer.evidenceQuality || null,
        researchHistory: answer.research?.steps || [],
        researchFactIds: answer.research?.finalFactIds || [],
        researchRelationIds: answer.research?.finalRelationIds || [],
        argumentationMap: answer.argumentationMap || null,
        argumentationGaps: answer.argumentationMap?.gapAnalysis || null,
        argumentationPaths: answer.argumentationMap?.gapAnalysis?.recoveredPaths || [],
        argumentationPersistence: answer.argumentationPersistence || null,
        priorArgumentationRevisions: priorArgumentationHistory.map(item => ({
          revisionNumber: item.revision_number, question: item.question, recordedAt: item.recorded_at
        }))
      });

      if (responsePlan.decision === "request_unverified_consent") {
        const topic = responsePlan.topic || result?.entry?.topic || "Knowcraft";
        pendingUnverifiedAnswer = {
          entryId: result?.entry?.id || result?.dialogueClaim?.id || null,
          topic,
          answer: responsePlan.answerText,
          deferredResult: responsePlan.deferredRealization ? result : null,
          question: correctedText,
          knowledge: responsePlan.deferredRealization ? knowledge : null
        };
        const isDialogueClaim = responsePlan.deferredRealization
          && result?.dialogueClaim?.id;
        const subject = topic === "gameplay" ? "игровых механик Knowcraft"
          : resolvedAbout ? "об объекте «" + resolvedAbout + "»" : "темы «" + topic + "»";
        const prompt = isDialogueClaim
          ? "В истории разговоров найдено утверждение, которое пока не подтверждено независимо. Рассказать его, сохранив указание на источник и неопределённость?"
          : "Я нашла сведения по теме " + subject
            + ", но они пока не подтверждены независимой проверкой. "
            + "Хочешь, я расскажу, что удалось найти, с явной пометкой о неопределённости?";
        updateDiagnostic({
          stage: "awaiting-confirmation",
          knowledgeDecision: "awaiting-user-confirmation",
          pendingUnverifiedEntryId: result?.entry?.id || null,
          answer: prompt,
          communicativeResponseContract: responseContract
        });
        if (responseContract) responseContract = root.communicativeResponsePlan.recordDelivery(responseContract, "suppressed");
        respond(prompt, { act: "question", topic, communicativeResponseContract: responseContract });
        return;
      }

      if (responsePlan.realizationFailed === true) {
        pendingUnverifiedAnswer = null;
        if (responseContract) {
          responseContract = root.communicativeResponsePlan.recordDelivery(responseContract, "suppressed");
        }
        updateDiagnostic({
          stage: "knowledge-answer-realization-failed",
          responseDecision: "no-realization",
          responseDecisionReason: responsePlan.reason,
          answerSourceEntryId: result?.entry?.id || result?.knowledgeAnswer?.answerPlan?.sourceEntryId || null,
          answerFactIds: result?.knowledgeAnswer?.factProvenance || []
        });
      }

      if (responsePlan.decision !== "answer" || !String(responsePlan.answerText || "").trim()) {
        pendingUnverifiedAnswer = null;
        updateDiagnostic({
          stage: "knowledge-gap",
          responseDecision: "knowledge_gap",
          answer: null
        });
        const knowledgeGapGenerationStartedAt = monotonicNow();
        const conversationalGap = await root.conversationalResponseGenerator?.generateKnowledgeGap?.(
          analysis, dialogueContext, result, knowledge
        ) || null;
        recordStageTiming("knowledgeGapResponseGeneration", knowledgeGapGenerationStartedAt);
        if (conversationalGap?.argumentation?.researchPlan?.length
          && root.knowledgeService?.executeAlternativeResearchPlan) {
          try {
            const gapExecutionStartedAt = monotonicNow();
            await executeKnowledgeGapResearch(conversationalGap);
            recordStageTiming("knowledgeGapResearchExecution", gapExecutionStartedAt);
            if (!isCurrent()) return;
          } catch (error) {
            console.warn("[Knowcraft knowledge gap] Alternative research unavailable:", error);
            conversationalGap.researchExecution = { attempted: false, error: String(error?.message || error) };
          }
        }
        if (!isCurrent()) return;
        if (responseContract) responseContract = root.communicativeResponsePlan.recordDelivery(responseContract, "suppressed");
        const clarificationPlan = root.communicativeContentPlanner?.planKnowledgeGapClarification?.(
          analysis, dialogueContext, conversationalGap
        ) || null;
        let clarificationContract = clarificationPlan?.responseContract || null;
        let clarificationRealization = null;
        if (clarificationContract && root.utterancePlanner?.realizeResponseContract) {
          try {
            const clarificationStartedAt = monotonicNow();
            clarificationRealization = await root.utterancePlanner.realizeResponseContract(clarificationContract);
            recordStageTiming("knowledgeGapClarificationRealization", clarificationStartedAt);
            if (!isCurrent()) return;
            clarificationContract = clarificationRealization?.responseContract || clarificationContract;
          } catch (error) {
            clarificationRealization = {
              text: "",
              diagnostics: ["clarification-realization-error:" + String(error?.message || error)]
            };
          }
        }
        const clarificationText = String(clarificationRealization?.text || "").trim();
        if (clarificationText) {
          clarificationContract = root.communicativeResponsePlan.recordDelivery(
            clarificationContract, "delivered"
          );
          updateDiagnostic({
            stage: "knowledge-gap-clarification-delivered",
            responseDecision: "clarification_required",
            responseDecisionReason: responsePlan.reason,
            knowledgeGapStrategy: conversationalGap?.strategy || null,
            knowledgeGapFocus: conversationalGap?.focus || [],
            knowledgeGapResponseGeneration: {
              status: "realized-and-delivered",
              method: clarificationRealization.generationMethod || null,
              validation: clarificationRealization.validation || null
            },
            communicativeResponseContract: clarificationContract
          });
          respond(clarificationText, {
            act: "question",
            topic: dialogueContext.topic || result?.entry?.topic || null,
            communicativeResponseContract: clarificationContract
          });
          return;
        }
        if (clarificationContract) {
          clarificationContract = root.communicativeResponsePlan.recordDelivery(
            clarificationContract, "suppressed"
          );
        }
        updateDiagnostic({
          stage: "knowledge-gap",
          responseDecision: "knowledge_gap",
          responseDecisionReason: responsePlan.reason,
          answerSource: null,
          knowledgeGapStrategy: conversationalGap?.strategy || null,
          knowledgeGapResearchSummary: conversationalGap?.researchSummary || null,
          knowledgeGapFocus: conversationalGap?.focus || [],
          knowledgeGapSourceEntryIds: conversationalGap?.sourceEntryIds || [],
          knowledgeGapSourceFactIds: conversationalGap?.sourceFactIds || [],
          knowledgeGapRelationLinks: conversationalGap?.relationLinks || [],
          knowledgeGapRelationAnalysis: conversationalGap?.relationAnalysis || null,
          knowledgeGapArgumentation: conversationalGap?.argumentation || null,
          knowledgeGapThesisAssessment: conversationalGap?.argumentation?.thesis || null,
          knowledgeGapAlternativeExplanations: conversationalGap?.argumentation?.alternativeExplanations || [],
          knowledgeGapResearchPlan: conversationalGap?.argumentation?.researchPlan || [],
          knowledgeGapResearchExecution: conversationalGap?.researchExecution || null,
          knowledgeGapSourceReviews: conversationalGap?.researchExecution?.sourceReviews || [],
          knowledgeGapRetrievedPolarityContradictions: conversationalGap?.researchExecution?.retrievedPolarityContradictions || [],
          knowledgeGapSourceLineageGraph: conversationalGap?.researchExecution?.sourceLineageGraph || null,
          knowledgeGapResponseGeneration: { status: "not-realized", reason: "no-grounded-answer-and-clarification-not-realizable", clarificationDiagnostics: clarificationRealization?.diagnostics || [], clarificationContract: clarificationContract || null },
          communicativeResponseContract: responseContract
        });
        return;
      }

      pendingUnverifiedAnswer = null;
      rememberAnswer(result, (knowledge.entries || [])
        .filter(entry => String(entry.id || "").startsWith("skill-"))
        .map(entry => ({
          name: String(entry.keywords?.[0] || entry.entity?.name || entry.id.replace(/^skill-/, ""))
        })));
      updateDiagnostic({
        stage: "answer-generated",
        answer: responsePlan.answerText,
        answerSource: result?.method || (result?.entry ? "knowledge-entry" : "knowledge-retrieval"),
        answerProvenance: responsePlan.provenance || answer.factProvenance || [],
        responseDecision: responsePlan.decision,
        responseDecisionReason: responsePlan.reason,
        responseEpistemicStatus: responsePlan.epistemicStatus || answer.epistemicStatus || "unknown",
        answerGenerationMethod: answer.generationMethod || result?.method || null,
        answerQuestionType: answer.questionType || null,
        answerPlanType: answer.answerPlan?.type || null,
        communicativeResponseContract: responseContract
      });
      if (responseContract) responseContract = root.communicativeResponsePlan.recordDelivery(responseContract, "delivered");
      respond(responsePlan.answerText, { communicativeResponseContract: responseContract });
      const verificationPromptStartedAt = monotonicNow();
      await verificationDialogue.offerNextVerificationPrompt(result);
      recordStageTiming("nextVerificationPrompt", verificationPromptStartedAt);
    }

    return Object.freeze({
      handleSemanticKnowledgeQuestion,
      handlePendingUnverifiedReply,
      executeKnowledgeGapResearch
    });
  };
})();
