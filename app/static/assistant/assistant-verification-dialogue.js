(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createVerificationDialogue = function createVerificationDialogue({
    root,
    turnController,
    respond,
    updateDiagnostic,
    isTrainingModeEnabled
  }) {
    let pendingVerificationPrompt = null;
    let verifiedAnswerTurnCount = 0;
    let lastVerificationPromptTurn = 0;

      function parseVerificationRequirements(prompt) {
        try {
          const metadata = JSON.parse(String(prompt?.rationale || ""));
          return Array.isArray(metadata.requirements)
            ? [...new Set(metadata.requirements.filter(item =>
              typeof item === "string" && item.trim()
            ).map(item => item.trim()))].slice(0, 12)
            : [];
        } catch (_) {
          return [];
        }
      }
    
      function responseNegationNearMatches(responseTokens, matchedPairs, negationTerms) {
        return responseTokens.some((token, index) =>
          negationTerms.has(token)
          && matchedPairs.some(item => Math.abs(index - item.responseIndex) <= 3)
        );
      }
    
      function assessVerificationRequirements(requirements, responseText) {
        const tokenize = value => String(value || "").toLocaleLowerCase("ru")
          .replace(/ё/g, "е").match(/[а-яa-z0-9]+/giu) || [];
        const responseTokens = tokenize(responseText);
        const negationTerms = new Set([
          "не", "нет", "без", "отсутствие", "отсутствия",
          "отсутствует", "отсутствуют", "отсутствовал", "отсутствовала"
        ]);
            const assessment = {};
        for (const requirement of requirements) {
          const requirementTokens = [...new Set(tokenize(requirement)
            .filter(token => token.length >= 3 && !negationTerms.has(token)))];
          const matchedPairs = requirementTokens.flatMap(required => {
            const responseIndex = responseTokens.findIndex(actual =>
              actual === required
              || (Math.min(actual.length, required.length) >= 5
                && (actual.startsWith(required.slice(0, 5))
                  || required.startsWith(actual.slice(0, 5))))
            );
            return responseIndex >= 0 ? [{ required, responseIndex }] : [];
          });
          const matchedTerms = matchedPairs.map(item => item.required);
          const matchRatio = requirementTokens.length ? matchedTerms.length / requirementTokens.length : 0;
          if (!matchedTerms.length || (requirementTokens.length > 1 && matchRatio < 0.5)) {
            assessment[requirement] = { status: "unknown", matched_terms: [] };
            continue;
          }
          const expectedAbsence = tokenize(requirement).some(token => negationTerms.has(token));
          const reportedAbsence = responseNegationNearMatches(responseTokens, matchedPairs, negationTerms);
          assessment[requirement] = {
            status: expectedAbsence === reportedAbsence
              ? "reported_consistent" : "reported_conflict",
            matched_terms: matchedTerms.slice(0, 12)
          };
        }
        return assessment;
      }
    
      function classifyVerificationReply(value) {
        const text = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
        if (!text || text.length > 3000 || /[?？]$/.test(text)) return null;
        if (/^(?:да|верно|точно|именно|подтверждаю|это так|все верно)(?:$|[, .!])/u.test(text)) return "supports";
        if (/^(?:нет|неверно|не так|неправда|не подтверждаю|это не так|ошибка)(?:$|[, .!])/u.test(text)) return "refutes";
        if (/\b(?:по моему опыту|на практике|я видел|я наблюдал|я проверял|я пробовал|кажется|вроде|не уверен|не знаю)\\b/u.test(text)) return "unclear";
        return null;
      }
    
      async function handlePendingVerificationReply(value) {
        if (!pendingVerificationPrompt) return false;
        const text = String(value || "").trim();
        const normalized = text.toLocaleLowerCase("ru").replace(/ё/g, "е")
          .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
        const prompt = pendingVerificationPrompt;
        if (/^(?:пропустить|не хочу отвечать|позже|отмена)$/u.test(normalized)) {
          pendingVerificationPrompt = null;
          try {
            await root.knowledgeService.skipVerificationPrompt(prompt.id);
          } catch (error) {
            console.warn("[Knowcraft assistant] Could not skip verification prompt:", error);
          }
          respond("Хорошо, не буду настаивать.");
          return true;
        }
        const requirements = parseVerificationRequirements(prompt);
        const requirementAssessment = assessVerificationRequirements(requirements, text);
        const hasRequirementMatch = Object.values(requirementAssessment)
          .some(item => item.status !== "unknown");
        const stance = classifyVerificationReply(text) || (hasRequirementMatch ? "unclear" : null);
        if (!stance) {
          // Do not misattribute a new question, command, or unrelated message to the pending check.
          pendingVerificationPrompt = null;
          return false;
        }
        pendingVerificationPrompt = null;
        try {
          const result = await root.knowledgeService.submitVerificationResponse(
            prompt.id, text, stance, requirementAssessment
          );
          const consistent = Object.entries(requirementAssessment)
            .filter(([, item]) => item.status === "reported_consistent").map(([name]) => name);
          const conflicting = Object.entries(requirementAssessment)
            .filter(([, item]) => item.status === "reported_conflict").map(([name]) => name);
          const unknown = Object.entries(requirementAssessment)
            .filter(([, item]) => item.status === "unknown").map(([name]) => name);
          const evidenceSummary = result.evidence_summary || {
            requirements: {}, history: [], evidence_count: 1,
            distinct_declared_source_groups: 1, independence_status: "unverified"
          };
          let evidenceQuality = null;
          try {
            evidenceQuality = await root.knowledgeService.loadFactEvidenceQuality(prompt.target_fact_id);
          } catch (qualityError) {
            console.warn("[Knowcraft assistant] Evidence quality profile unavailable:", qualityError);
          }
          const aggregateRequirements = Object.entries(evidenceSummary.requirements || {});
          const crossSourceConflicts = aggregateRequirements
            .filter(([, item]) => item.status === "cross_source_conflict").map(([name]) => name);
          const singleSourceInconsistencies = aggregateRequirements
            .filter(([, item]) => item.status === "single_source_inconsistency").map(([name]) => name);
          const stanceConflict = ["cross_source_conflict", "single_source_inconsistency"]
            .includes(evidenceSummary.stance_summary?.status)
            ? evidenceSummary.stance_summary.status : null;
          const graphEvidenceConflict = evidenceSummary.graph_evidence_summary?.conflict_status || "none";
          updateDiagnostic({
            humanVerification: {
              promptId: prompt.id,
              evidenceId: result.evidence_id,
              stance,
              evidenceStatus: result.status,
              requirementAssessment,
              aggregateRequirements: evidenceSummary.requirements,
              evidenceCount: evidenceSummary.evidence_count,
              distinctDeclaredSourceGroups: evidenceSummary.distinct_declared_source_groups,
              independenceStatus: evidenceSummary.independence_status,
              crossSourceConflicts,
              singleSourceInconsistencies,
              stanceSummary: evidenceSummary.stance_summary || null,
              stanceConflict,
              graphEvidenceSummary: evidenceSummary.graph_evidence_summary || null,
              graphEvidenceConflict,
              evidenceQuality: evidenceQuality?.quality || null,
              evidenceQualityRecords: evidenceQuality?.records || [],
              history: evidenceSummary.history,
              conclusionPromoted: false
            }
          });
          const summary = [
            consistent.length ? "По ответу пользователя согласуются требования: " + consistent.join("; ") + "." : "",
            conflicting.length ? "Есть возможное расхождение с требованиями: " + conflicting.join("; ") + "." : "",
            unknown.length ? "Остались неуточнёнными: " + unknown.join("; ") + "." : ""
          ].filter(Boolean).join(" ");
          respond("Спасибо. Я сохранила ответ как отдельное неподтверждённое свидетельство. "
            + (summary ? summary + " " : "")
            + (stanceConflict === "cross_source_conflict"
              ? "Между заявленными источниками есть противоположные оценки самого вывода. "
              : "")
            + (stanceConflict === "single_source_inconsistency"
              ? "В ответах одного источника есть противоположные оценки самого вывода. "
              : "")
            + (graphEvidenceConflict.startsWith("reviewed_")
              ? "В графе есть противоречащие свидетельства, прошедшие проверку. "
              : "")
            + (graphEvidenceConflict.startsWith("potential_")
              ? "В графе есть потенциально противоречащие свидетельства, часть из них ещё ожидает проверки. "
              : "")
            + (crossSourceConflicts.length
              ? "Между заявленными источниками расходятся сведения по требованиям: "
                + crossSourceConflicts.join("; ") + ". "
              : "")
            + (singleSourceInconsistencies.length
              ? "В истории одного и того же источника есть несовпадающие ответы по требованиям: "
                + singleSourceInconsistencies.join("; ") + ". "
              : "")
            + (evidenceQuality?.quality
              ? "Профили качества заполнены для "
                + evidenceQuality.quality.profiled_records + " из "
                + evidenceQuality.quality.assessed_records
                + " свидетельств; остальные имеют неполные исходные данные. "
              : "")
            + "История ответов сохранена. Независимость источников пока не установлена; "
            + "качество происхождения, прямоты и метода учитывается отдельно от согласия источников. "
            + "Это сопоставление свидетельств, а не проверка фактов. Статус вывода не изменён.");
        } catch (error) {
          console.warn("[Knowcraft assistant] Could not store human verification evidence:", error);
          respond("Не удалось сохранить свидетельство проверки. Сам вывод остался без изменений.");
        }
        return true;
      }
    
      async function offerNextVerificationPrompt(answerResult) {
        const answer = answerResult?.knowledgeAnswer || {};
        const hypothesisFacts = (answer.answerPlan?.hypotheses || [])
          .map(item => item?.derivedFactId)
          .filter(value => typeof value === "string" && value);
        if ((isTrainingModeEnabled() && !hypothesisFacts.length)
          || turnController.getResponseCollector() || pendingVerificationPrompt) return;
        verifiedAnswerTurnCount += 1;
        // Keep corroboration conversational: at most one prompt per four substantive answers.
        const hasCurrentHypothesisPrompt = hypothesisFacts.length > 0;
        if (!hasCurrentHypothesisPrompt
          && verifiedAnswerTurnCount - lastVerificationPromptTurn < 4) return;
        const relevantFactIds = [...new Set([
          ...(Array.isArray(answer.factProvenance) ? answer.factProvenance : []),
          ...(Array.isArray(answer.answerPlan?.factProvenance) ? answer.answerPlan.factProvenance : []),
          ...(Array.isArray(answer.graphSelectedFacts) ? answer.graphSelectedFacts : []),
          ...hypothesisFacts
        ].filter(value => typeof value === "string" && value))];
        if (!relevantFactIds.length) return;
        try {
          const prompt = await root.knowledgeService.claimNextVerificationPrompt(relevantFactIds);
          if (!prompt) return;
          lastVerificationPromptTurn = verifiedAnswerTurnCount;
          pendingVerificationPrompt = prompt;
          updateDiagnostic({
            humanVerification: {
              promptId: prompt.id,
              targetFactId: prompt.target_fact_id,
              stage: "question-asked"
            }
          });
          if (!String(answer.text || "").includes(prompt.question)) {
            respond("Кстати, хочу сверить один вывод: " + prompt.question
              + " Можешь ответить из своего опыта или сказать «пропустить».");
          }
        } catch (error) {
          console.warn("[Knowcraft assistant] Verification dialogue is unavailable:", error);
        }
      }

    return Object.freeze({
      handlePendingVerificationReply,
      offerNextVerificationPrompt
    });
  };
})();
