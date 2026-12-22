(() => { "use strict"; const root=window.KnowcraftAssistant=window.KnowcraftAssistant||{}; function createResponseEpistemicAnalysis({uniqueIds}={}) { if(typeof uniqueIds!=="function")throw new Error("Epistemic analysis requires uniqueIds.");
      function assessEpistemicContent(answer, communicativePlan) {
        const plan = answer.answerPlan || {};
        const provenance = uniqueIds(answer.factProvenance);
        const assertions = Array.isArray(plan.assertions) ? plan.assertions : [];
        const hypotheses = Array.isArray(plan.hypotheses) ? plan.hypotheses : [];
        const conflicts = Array.isArray(plan.conflicts) ? plan.conflicts : [];
        const knownParts = Number.isFinite(answer.knownParts) ? answer.knownParts : 0;
        const unknownParts = Number.isFinite(answer.unknownParts) ? answer.unknownParts : 0;
        const statuses = assertions.map(item => {
          if (!item.factId || !provenance.includes(item.factId)) return "unknown";
          return item.epistemicStatus || item.status
            || (answer.validation?.status === "verified" ? "verified" : "unknown");
        });
        const validConflicts = conflicts.filter(item => {
          const factIds = uniqueIds(item.factIds || [item.leftFactId, item.rightFactId]);
          return factIds.length > 0 && factIds.every(id => provenance.includes(id));
        });
        const supported = statuses.some(status => status === "supported");
        const attributed = statuses.some(status => status === "attributed");
        const conflicting = statuses.some(status => status === "conflicting") || validConflicts.length > 0;
        const verified = statuses.some(status => status === "verified");
        const validHypotheses = hypotheses.filter(item => {
          const basis = uniqueIds(item.basisFactIds);
          return typeof item.inferenceType === "string" && item.inferenceType.trim()
            && item.proposition?.kind === "relation-proposition"
            && item.proposition.factId === item.derivedFactId
            && item.proposition.predicate === item.predicate
            && item.proposition.subject?.id === item.subjectNodeId
            && item.proposition.object?.id === item.objectNodeId
            && typeof item.proposition.subject?.name === "string" && item.proposition.subject.name.trim()
            && typeof item.proposition.object?.name === "string" && item.proposition.object.name.trim()
            && basis.length > 0 && basis.every(id => provenance.includes(id))
            && (!item.ruleFactId || (item.ruleFactVerified === true
              && item.ruleFactSource?.channel === "preloaded-knowledge"
              && item.ruleFactSource?.id === item.ruleFactId
              && provenance.includes(item.ruleFactId)
              && basis.includes(item.ruleFactId)))
            && (!item.derivedFactId || !provenance.includes(item.derivedFactId));
        });
        const hasPartialGrounding = Boolean(answer.partial === true && knownParts > 0
          && provenance.length > 0 && answer.text);
        const hasAttributedGrounding = Boolean((attributed || answer.epistemicStatus === "attributed")
          && provenance.length > 0 && answer.text);
        const hasConflictGrounding = Boolean(validConflicts.length > 0
          && provenance.length > 0
          && (answer.text || answer.answerPlan?.deferredRealization === true));
        const hasHypothesisGrounding = Boolean(validHypotheses.length
          && (answer.text || answer.answerPlan?.deferredRealization === true)
          && validHypotheses.every(item => item.basisFactIds.every(id => provenance.includes(id))));
        const hasRuntimeObservation = Boolean(answer.validation?.status === "runtime-grounded"
          && provenance.length > 0 && answer.text);
        const hasDerivedGrounding = Boolean(answer.validation?.status === "derived"
          && answer.epistemicStatus === "derived" && provenance.length > 0 && answer.text);
        const status = conflicting ? "conflicting"
          : hasHypothesisGrounding ? "hypothesis"
            : attributed ? "attributed" : supported ? "supported"
              : verified ? "verified" : hasRuntimeObservation ? "observed"
                : hasDerivedGrounding ? "derived" : "unknown";
        return {
          status,
          provenance,
          knownParts,
          unknownParts,
          hasPartialGrounding,
          hasAttributedGrounding,
          hasConflictGrounding,
          validHypothesisCount: validHypotheses.length,
          validConflictCount: validConflicts.length,
          mayAnswerWithUncertainty: hasPartialGrounding || hasAttributedGrounding
            || hasConflictGrounding || hasHypothesisGrounding || hasRuntimeObservation
            || hasDerivedGrounding
            || ((supported || answer.epistemicStatus === "supported")
              && provenance.length > 0 && Boolean(answer.text)),
          requiresUncertaintyFraming: (status !== "verified" && status !== "observed"
            && status !== "derived") || unknownParts > 0
            || hasPartialGrounding || hasAttributedGrounding || hasConflictGrounding
            || hasHypothesisGrounding
        };
      }
    
      function describeEvidenceQuality(summary) {
        if (!summary || !summary.acceptedCount) return "";
        const parts = [];
        const directnessLabels = {
          direct: "непосредственное наблюдение или измерение",
          firsthand_report: "свидетельства из первых рук",
          secondhand_report: "пересказ из вторых рук",
          inference: "выводы, а не непосредственные наблюдения",
          hearsay: "непроверенные пересказы"
        };
        const sourceTypeLabels = {
          expert_assessment: "экспертная оценка",
          expert_report: "экспертное заключение",
          scientific_publication: "научная публикация",
          official_document: "официальный документ",
          primary_document: "первичный документ",
          news_report: "сообщение СМИ",
          unverified_hypothesis: "неподтверждённое предположение",
          hypothesis: "гипотеза, не являющаяся установленным фактом"
        };
        const sourceTypeDescriptions = Object.entries(summary.sourceTypes || {})
          .filter(([key, count]) => sourceTypeLabels[key] && count > 0)
          .map(([key, count]) => count + ": " + sourceTypeLabels[key]);
        if (sourceTypeDescriptions.length) {
          parts.push("по заявленному типу источника: " + sourceTypeDescriptions.join(", "));
        }
        const directness = Object.entries(summary.directness || {})
          .filter(([key, count]) => directnessLabels[key] && count > 0)
          .map(([key, count]) => count + ": " + directnessLabels[key]);
        if (directness.length) parts.push("по типу свидетельств: " + directness.join(", "));
        if (summary.methodSpecified > 0) {
          parts.push("метод получения описан у " + summary.methodSpecified
            + " из " + summary.acceptedCount);
        }
        if (summary.methodUnknown > 0) {
          parts.push("метод получения не указан у " + summary.methodUnknown
            + " из " + summary.acceptedCount);
        }
        if (summary.sourceContextKnown > 0) {
          parts.push("часть сведений об источниках раскрыта (" + summary.sourceContextKnown + ")");
        }
        if (summary.pendingCount > 0) {
          parts.push(summary.pendingCount + " дополнительных свидетельств ещё не прошли проверку");
        }
        if (summary.incompleteProfileCount > 0) {
          parts.push("у " + summary.incompleteProfileCount
            + " подтверждённых записей профиль происхождения заполнен не полностью");
        }
        return parts.length
          ? " Характер оснований: " + parts.join("; ") + ". Эти характеристики описывают источники и методы, но сами по себе не подтверждают истинность."
          : "";
      }
    
      function buildEvidenceFollowUp(evidenceQuality) {
        const kinds = new Set((evidenceQuality?.missingInformation || []).map(item => item.kind));
        if (kinds.has("collection_method_not_documented")) {
          return "Как именно были получены или проверены эти данные?";
        }
        if (kinds.has("directness_not_documented")) {
          return "Это было непосредственное наблюдение или сведения получены от другого источника?";
        }
        if (kinds.has("source_traceability_incomplete")) {
          return "Можно ли указать первичный источник или документ, по которому это можно проверить?";
        }
        if (kinds.has("pending_evidence_requires_review")) {
          return "Есть ли дополнительные сведения, которые помогут проверить ожидающие рассмотрения свидетельства?";
        }
        if (kinds.has("no_accepted_counterevidence_found")) {
          return "Известны ли контрсвидетельства или источники, которые могли бы опровергнуть это утверждение?";
        }
        return "";
      }
return Object.freeze({assessEpistemicContent,describeEvidenceQuality,buildEvidenceFollowUp}); } root.ResponseEpistemicAnalysis=Object.freeze({create:createResponseEpistemicAnalysis}); })();