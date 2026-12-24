(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createKnowledgeVerification = function createKnowledgeVerification() {
      async function claimNextVerificationPrompt(relevantFactIds = []) {
        const factIds = [...new Set((Array.isArray(relevantFactIds) ? relevantFactIds : [])
          .filter(value => typeof value === "string" && value))];
        if (!factIds.length) return null;
        const response = await fetch("/api/knowledge-graph/verification/prompts/next", {
          method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ relevant_fact_ids: factIds })
        });
        if (!response.ok) throw new Error("Не удалось получить вопрос для проверки вывода.");
        return (await response.json()).prompt || null;
      }
    
      async function submitVerificationResponse(
        promptId, responseText, stance = "unclear", requirementAssessment = {}, respondentKey = null
      ) {
        const response = await fetch(
          "/api/knowledge-graph/verification/prompts/" + encodeURIComponent(promptId) + "/responses",
          {
            method: "POST", credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              response_text: String(responseText || "").trim(),
              stance,
              requirement_assessment: requirementAssessment && typeof requirementAssessment === "object"
                ? requirementAssessment : {},
              respondent_key: respondentKey
            })
          }
        );
        if (!response.ok) {
          const detail = await response.json().catch(() => ({}));
          throw new Error(detail.detail || "Не удалось сохранить свидетельство.");
        }
        return response.json();
      }
    
      async function skipVerificationPrompt(promptId) {
        const response = await fetch(
          "/api/knowledge-graph/verification/prompts/" + encodeURIComponent(promptId) + "/skip",
          { method: "POST", credentials: "same-origin" }
        );
        if (!response.ok) throw new Error("Не удалось пропустить вопрос проверки.");
        return response.json();
      }
    
      async function loadVerificationEvidenceSummary(factId) {
        const response = await fetch(
          "/api/knowledge-graph/verification/facts/" + encodeURIComponent(factId) + "/evidence-summary",
          { credentials: "same-origin" }
        );
        if (!response.ok) throw new Error("Не удалось загрузить сводку свидетельств проверки.");
        return response.json();
      }
    
      async function assessAnswerEvidenceQuality(factIds) {
        const requestedIds = [...new Set((Array.isArray(factIds) ? factIds : [])
          .filter(value => typeof value === "string" && value.trim()))];
        // Conversation-memory provenance is not a persisted knowledge-graph fact.
        // It must not be sent to /facts/{id}/reliability as if it had graph evidence.
        const nonGraphFactIds = new Set(["assistant-conversation", "assistant-role"]);
        const ids = requestedIds.filter(factId => !nonGraphFactIds.has(factId));
        if (!ids.length) return null;
        const profiles = await Promise.all(ids.map(async factId => {
          try {
            return { factId, ...(await loadFactEvidenceQuality(factId)) };
          } catch (error) {
            console.warn("[Knowcraft assistant] Evidence quality unavailable for fact:", factId, error);
            return { factId, quality: null, records: [] };
          }
        }));
        const records = profiles.flatMap(item => item.records.map(record => ({
          ...record, factId: item.factId
        })));
        const eligible = records.filter(item =>
          item.assessmentStatus === "accepted" || item.assessmentStatus === "pending"
        );
        const accepted = eligible.filter(item => item.assessmentStatus === "accepted");
        const countBy = (items, selector) => items.reduce((result, item) => {
          const value = selector(item);
          if (typeof value === "string" && value && value !== "unknown") {
            result[value] = (result[value] || 0) + 1;
          }
          return result;
        }, {});
        const directness = countBy(accepted, item => item.profile?.directness?.status);
        const sourceTypes = countBy(accepted, item => item.profile?.provenance?.source_type);
        const methodSpecified = accepted.filter(item =>
          item.profile?.method?.status === "specified"
        ).length;
        const methodUnknown = accepted.filter(item =>
          item.profile?.method?.status !== "specified"
        ).length;
        const sourceContextKnown = accepted.filter(item =>
          item.profile?.source_credibility_context
          && Object.entries(item.profile.source_credibility_context)
            .some(([key, value]) => key !== "note" && value !== "unknown")
        ).length;
        const comparisons = profiles.map(item => {
          const assessment = item.assessment || {};
          const support = assessment.support || {};
          const refutation = assessment.refutation || {};
          return {
            factId: item.factId,
            reliabilityLevel: Number.isFinite(Number(assessment.reliability_level))
              ? Number(assessment.reliability_level) : null,
            reliabilityLabel: assessment.reliability_label || null,
            truthState: assessment.truth_state || "unknown",
            support: {
              independentGroups: Number(support.independent_groups || 0),
              assessedStrength: Number(support.weighted_strength || 0)
            },
            refutation: {
              independentGroups: Number(refutation.independent_groups || 0),
              assessedStrength: Number(refutation.weighted_strength || 0)
            },
            balance: Number.isFinite(Number(assessment.balance)) ? Number(assessment.balance) : null,
            freshness: assessment.freshness || "unknown",
            reviewDue: assessment.review_due === true
          };
        });
        const weaknesses = [];
        const missingInformation = [];
        for (const item of profiles) {
          const assessment = item.assessment || {};
          const comparison = comparisons.find(value => value.factId === item.factId);
          if (!comparison || !assessment.counts) {
            weaknesses.push({ factId: item.factId, kind: "assessment_unavailable" });
            continue;
          }
          if (!comparison.support.independentGroups) {
            weaknesses.push({ factId: item.factId, kind: "no_accepted_support" });
          }
          if (!comparison.refutation.independentGroups) {
            missingInformation.push({ factId: item.factId, kind: "no_accepted_counterevidence_found" });
          }
          if (comparison.reviewDue || assessment.freshness === "stale") {
            weaknesses.push({ factId: item.factId, kind: "review_or_freshness_due" });
          }
          if (Number(assessment.counts.pending || 0) > 0) {
            missingInformation.push({ factId: item.factId, kind: "pending_evidence_requires_review" });
          }
          if (Number(assessment.counts.expired || 0) > 0) {
            weaknesses.push({ factId: item.factId, kind: "expired_evidence" });
          }
          if (Number(assessment.counts.not_yet_valid || 0) > 0) {
            weaknesses.push({ factId: item.factId, kind: "evidence_not_yet_valid" });
          }
          const profilesForFact = item.records.filter(record => record.assessmentStatus === "accepted");
          if (profilesForFact.some(record => record.profile?.directness?.status === "unknown")) {
            missingInformation.push({ factId: item.factId, kind: "directness_not_documented" });
          }
          if (profilesForFact.some(record => record.profile?.method?.status !== "specified")) {
            missingInformation.push({ factId: item.factId, kind: "collection_method_not_documented" });
          }
          if (profilesForFact.some(record => record.profile?.provenance?.status !== "traceable")) {
            missingInformation.push({ factId: item.factId, kind: "source_traceability_incomplete" });
          }
        }
        return {
          factIds: ids,
          evidenceRecordCount: records.length,
          acceptedCount: accepted.length,
          pendingCount: eligible.length - accepted.length,
          rejectedCount: records.filter(item => item.assessmentStatus === "rejected").length,
          directness,
          sourceTypes,
          methodSpecified,
          methodUnknown,
          sourceContextKnown,
          incompleteProfileCount: accepted.filter(item =>
            item.profile?.overall !== "profiled_not_validated"
          ).length,
          comparisons,
          weaknesses,
          missingInformation,
          evidenceRecords: records.map(item => ({
            id: item.id, factId: item.factId, kind: item.kind,
            stance: item.stance, assessmentStatus: item.assessmentStatus,
            independenceGroup: item.independenceGroup || null,
            profile: item.profile || null
          })),
          note: "Сравнение основано на действующей оценке свидетельств. Отсутствие найденного опровержения не доказывает отсутствие такового; перечисленные пробелы ограничены доступными записями.",
        };
      }
    
      async function loadFactEvidenceQuality(factId) {
        if (!factId) return null;
        const response = await fetch(
          "/api/knowledge-graph/facts/" + encodeURIComponent(factId) + "/reliability",
          { credentials: "same-origin" }
        );
        if (response.status === 404) {
          const missing = await response.json().catch(() => ({}));
          if (missing.detail === "Факт не найден.") return null;
          throw new Error("Маршрут оценки свидетельств недоступен: " + String(missing.detail || "HTTP 404"));
        }
        if (!response.ok) throw new Error("Не удалось загрузить профили качества свидетельств: HTTP " + response.status);
        const payload = await response.json();
        return {
          quality: payload.evidence_quality || null,
          assessment: payload.assessment || null,
          sourceAssessment: payload.source_assessment || null,
          records: (payload.evidence_records || []).map(item => ({
            id: item.id,
            kind: item.kind || "graph_evidence",
            stance: item.stance,
            assessmentStatus: item.assessment_status,
            independenceGroup: item.independence_group || null,
            source: item.source && typeof item.source === "object" ? item.source : {},
            details: item.details && typeof item.details === "object" ? item.details : {},
            profile: item.quality_profile || null
          }))
        };
      }
    
      async function loadVerificationPrompt(promptId) {
        const response = await fetch(
          "/api/knowledge-graph/verification/prompts/" + encodeURIComponent(promptId),
          { credentials: "same-origin" }
        );
        if (!response.ok) throw new Error("Не удалось загрузить историю проверки.");
        return response.json();
      }
    
      function assessKnowledgeEvidence(result) {
        if (!result?.entry) return { decision: "unknown", confidence: 0, reason: "no-evidence" };
        const status = result.entry.verification?.status;
        if (status === "planned") {
          return { decision: "unknown", confidence: 0, reason: "entry-is-planned-not-verified", level: "low" };
        }
        if (status !== "verified") {
          return { decision: "unknown", confidence: 0, reason: "entry-not-source-verified", level: "low" };
        }
        const lexical = Number(result.keywordScore ?? result.score ?? 0);
        const semantic = Number(result.semanticScore ?? 0);
        const margin = Number(result.semanticMargin ?? 0);
        const lexicalAgreement = Boolean(result.keywordAgreement);
        const conceptAgreement = Boolean(result.conceptAgreement);
        if (lexicalAgreement && lexical >= 0.78) {
          return { decision: "answer", confidence: Math.min(1, 0.82 + (lexical - 0.78) * 0.8), reason: "strong-lexical-evidence", level: "high" };
        }
        if (conceptAgreement && semantic >= 0.72 && margin >= 0.025) {
          return { decision: "answer", confidence: Math.min(0.9, 0.68 + (semantic - 0.72) * 0.7 + Math.min(margin, 0.1)), reason: "semantic-and-concept-agreement", level: "medium" };
        }
        // Some verified knowledge entries (notably the assistant's own role) are
        // grounded by structured source facts but are not yet linked to ontology
        // concepts. Strong semantic retrieval plus lexical agreement is sufficient
        // retrieval evidence; answer validation still checks the actual source facts.
        if (lexicalAgreement && semantic >= 0.85 && margin >= 0.025) {
          return { decision: "answer", confidence: Math.min(0.88, 0.74 + Math.min(semantic - 0.85, 0.1)), reason: "strong-semantic-and-lexical-agreement-without-concept-link", level: "medium" };
        }
        if (lexicalAgreement && lexical >= 0.48 && semantic >= 0.62) {
          return { decision: "answer", confidence: 0.66, reason: "lexical-and-semantic-agreement", level: "medium" };
        }
        return {
          decision: "unknown",
          confidence: Math.max(0, Math.min(0.59, semantic * 0.5 + lexical * 0.2)),
          reason: !lexicalAgreement && !conceptAgreement ? "thematic-similarity-without-grounding" : "insufficient-or-ambiguous-evidence",
          level: "low"
        };
      }
    
    
    return Object.freeze({
      claimNextVerificationPrompt,
      submitVerificationResponse,
      skipVerificationPrompt,
      loadVerificationEvidenceSummary,
      assessAnswerEvidenceQuality,
      loadFactEvidenceQuality,
      loadVerificationPrompt,
      assessKnowledgeEvidence
    });
  };
})();
