// TODO(audit 2026-12-21): При передаче verified-фактов в речевой план сохранять
// происхождение и пределы проверки. Подтверждение в модели не равно абсолютной истине;
// различать наблюдение, сообщение, внесённое знание и вывод.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const knowledgeUrl = "/static/assistant/knowledge/knowledge-base.json?v=structured-facts-2";
  const skillDefinitionsUrl = "/static/worlds/2d/evolution/shared/skills.json";
  const relationSemanticsUrl = "/static/assistant/knowledge/relation-semantics.json?v=10";
  let knowledgePromise = null;
  let skillDefinitionsPromise = null;
  let relationSemanticsPromise = null;
  let logicalRulesPromise = null;

  function reportDegraded(error, stage) {
    root.reportDiagnosticWarning?.(error, { stage });
  }

  function loadRelationSemantics() {
    if (!relationSemanticsPromise) {
      relationSemanticsPromise = fetch(relationSemanticsUrl, { credentials: "same-origin" })
        .then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить семантическую модель отношений.");
          return response.json();
        })
        .catch(error => {
          relationSemanticsPromise = null;
          throw error;
        });
    }
    return relationSemanticsPromise;
  }

  function loadSkillDefinitions() {
    if (!skillDefinitionsPromise) {
      skillDefinitionsPromise = fetch(skillDefinitionsUrl, { credentials: "same-origin" })
        .then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить определения навыков.");
          return response.json();
        })
        .then(data => Array.isArray(data.skills) ? data.skills : [])
        .catch(error => {
          skillDefinitionsPromise = null;
          throw error;
        });
    }
    return skillDefinitionsPromise;
  }

  async function loadPlayerSkills() {
    const definitions = (await loadSkillDefinitions()).filter(definition => definition.status === "active");
    return Promise.all(definitions.map(async definition => {
      let progress = null;
      try {
        const response = await fetch("/api/game/skills/" + encodeURIComponent(definition.id), {
          credentials: "same-origin"
        });
        if (response.ok) progress = await response.json();
      } catch (error) {
        console.warn("[Knowcraft assistant] Skill progress unavailable:", definition.id, error);
      }
      return { ...definition, progress };
    }));
  }

  function addSkillKnowledge(knowledge, skills) {
    const attributeConcepts = {
      power: "robot_power",
      speed: "robot_action_speed",
      movement_speed: "robot_speed",
      precision: "robot_precision",
      efficiency: "robot_efficiency",
      cargo_capacity: "robot_cargo_capacity",
      durability: "robot_durability",
      repair_efficiency: "robot_repair_efficiency",
      environmental_resistance: "robot_environmental_resistance"
    };
    if (!knowledge || !Array.isArray(knowledge.entries)) return knowledge;
    const entries = skills.filter(skill => skill.status === "active").map(skill => {
      const name = String(skill.name || skill.id);
      const progress = skill.progress;
      const levelText = progress
        ? "Текущий уровень: " + progress.level + ", опыт: " + progress.current_xp + " из " + progress.required_xp + " (" + progress.progress_percent + "%)."
        : "Текущий прогресс навыка пока не удалось загрузить.";
      const actions = Array.isArray(skill.actions) && skill.actions.length
        ? "Связанные действия: " + skill.actions.join(", ") + "."
        : "";
      const attributes = Array.isArray(skill.attribute_bonus_targets) && skill.attribute_bonus_targets.length
        ? "Влияет на характеристики: " + skill.attribute_bonus_targets.join(", ") + "."
        : "";
      return {
        id: "skill-" + skill.id,
        topic: "skills",
        concept_refs: [...new Set([
          skill.id,
          ...(skill.attribute_bonus_targets || []).map(attribute => attributeConcepts[attribute]).filter(Boolean)
        ])],
        questions: [
          "Что такое навык " + name + "?",
          "Что даёт навык " + name + "?",
          "Как развит навык " + name + "?",
          "Какой у меня уровень навыка " + name + "?",
          "Расскажи о навыке " + name + "."
        ],
        keywords: [name, skill.id, ...(skill.actions || []), ...(skill.attribute_bonus_targets || [])],
        searchText: [name, skill.id, ...(skill.actions || []), ...(skill.attribute_bonus_targets || []),
        "навык умение способность развитие прокачка уровень робота"].join(". "),
      answer: name + ". " + levelText + " " + actions + " " + attributes
      };
    });
    const summary = {
      verification: { status: "unverified", reason: "Skill definitions are draft unless explicitly marked active." },
      id: "player-skills-overview",
      topic: "skills",
      concept_refs: [...new Set(skills.flatMap(skill => [
        skill.id,
        ...(skill.attribute_bonus_targets || []).map(attribute => attributeConcepts[attribute]).filter(Boolean)
      ]))],
      questions: [
        "Какие у меня навыки?",
        "Расскажи о моих навыках.",
        "Какие навыки развиты?",
        "Какой у меня прогресс навыков?",
        "Что прокачивать дальше?",
        "Как мне развивать робота?"
      ],
      keywords: ["навыки", "умения", "прокачка", "уровень навыка", "опыт навыков", ...skills.flatMap(skill => [skill.name, skill.id])],
      searchText: "Общий обзор навыков робота: список навыков, названия, развитие, уровни и прогресс опыта. Вопросы о том, какие навыки есть и как они прокачаны.",
      answer: skills.length
        ? "Вот твои навыки и их текущий прогресс:\n" + skills.map(skill => {
            const progress = skill.progress;
            return "• " + (skill.name || skill.id) + ": " + (progress
              ? "уровень " + progress.level + ", " + progress.current_xp + " из " + progress.required_xp + " XP"
              : "прогресс пока недоступен");
          }).join("\n") + "\nМогу подсказать, какие навыки связаны с нужными тебе действиями."
        : "Файл навыков загружен, но пока не содержит ни одного навыка."
    };
    return { ...knowledge, entries: [...knowledge.entries.filter(entry => entry.id !== summary.id && !String(entry.id).startsWith("skill-")), summary, ...entries] };
  }

  function loadKnowledge() {
    if (!knowledgePromise) {
      knowledgePromise = Promise.all([
        fetch(knowledgeUrl, { credentials: "same-origin" }).then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить базу знаний помощника.");
          return response.json();
        }),
        typeof root.loadGameOntology === "function" ? root.loadGameOntology() : Promise.resolve(null)
      ])
        .then(([data, ontology]) => root.knowledgeSchema?.normalize(data, ontology) || data)
        .catch(error => {
          knowledgePromise = null;
          throw error;
        });
    }
    return knowledgePromise;
  }

  function loadVerifiedLogicalRules() {
    if (!logicalRulesPromise) {
      logicalRulesPromise = fetch("/api/knowledge-graph/rules?verified_only=true", {
        credentials: "same-origin"
      })
        .then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить подтверждённые логические правила.");
          return response.json();
        })
        .then(data => Array.isArray(data.rules) ? data.rules : [])
        .catch(error => {
          logicalRulesPromise = null;
          throw error;
        });
    }
    return logicalRulesPromise;
  }

  async function matchRelationalRule(rule, maxMatches = 100) {
    const response = await fetch("/api/knowledge-graph/rules/match", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rule, max_matches: maxMatches })
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.detail || "Не удалось сопоставить правило с фактами графа.");
    }
    return response.json();
  }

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
    const ids = [...new Set((Array.isArray(factIds) ? factIds : [])
      .filter(value => typeof value === "string" && value.trim()))];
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
    if (!response.ok) throw new Error("Не удалось загрузить профили качества свидетельств.");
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

  async function buildFactAnswer(question, entry, knowledge) {
    return await root.factRealizer?.buildFactAnswer(question, entry, knowledge) || null;
  }

  function buildTopicSuggestions(knowledge, limit = 5) {
    const labels = {
      project: "идее и назначении Knowcraft",
      "assistant-role": "роли Комплекса",
      gameplay: "игровом мире и его механиках",
      mining: "добыче ресурсов",
      controls: "управлении роботом",
      scan: "сканировании территории",
      "world-concepts": "объектах игрового мира",
      player: "твоём игровом персонаже"
    };
    const seen = new Set();
    const topics = [];
    for (const entry of knowledge?.entries || []) {
      if (entry?.verification?.status !== "verified") continue;
      const topic = String(entry.topic || "").trim();
      if (!topic || seen.has(topic)) continue;
      const question = (entry.questions || []).find(value => String(value || "").trim());
      const label = labels[topic];
      if (!label || !question) continue;
      seen.add(topic);
      topics.push({ topic, label, question: String(question).trim(), sourceEntryId: entry.id });
    }
    const selected = topics.slice(0, Math.max(1, Math.min(8, Number(limit) || 5)));
    if (!selected.length) {
      return { text: "Пока в моей базе нет тем с подтверждёнными сведениями.", topics: [], source: "verified-knowledge-index" };
    }
    const lines = selected.map(item => "• " + item.label + " — например: «" + item.question + "».");
    return {
      text: "Я могу предложить темы, по которым у меня есть проверенные сведения:\n" +
        lines.join("\n") +
        "\nМожем начать с любой из них или выбрать другую тему.",
      topics: selected,
      source: "verified-knowledge-index"
    };
  }

  function evaluateLogic(facts, rules) {
    const records = Array.isArray(facts) ? facts
      : root.knowledgeSchema?.toLogicFacts(facts?.registry || facts) || [];
    return root.logicEngine?.evaluate(records, rules) || {
      facts: [], conclusions: [], conflicts: [], appliedRules: [], rejectedRules: [], complete: false
    };
  }

  function buildConceptComparison(question, knowledge) {
    const q = String(question || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
    if (!/(чем|разниц|отлич|сравн|общее|похож)/.test(q)) return null;
    const registry = knowledge?.registry || root.knowledgeSchema?.buildRegistry(knowledge, knowledge?.ontology);
    const matches = [];
    for (const concept of registry?.concepts || []) {
      if (concept.type !== "entity") continue;
      const aliases = [concept.name, ...(concept.aliases || [])]
        .filter(value => String(value || "").trim().length >= 3)
        .sort((x, y) => String(y).length - String(x).length);
      const alias = aliases.find(value => q.includes(String(value).toLocaleLowerCase("ru").replace(/ё/g, "е")));
      if (alias && !matches.some(item => item.id === concept.id)) matches.push({ id: concept.id, name: concept.name, alias: alias.length });
    }
    matches.sort((x, y) => y.alias - x.alias);
    if (matches.length !== 2) return null;
    const comparison = root.knowledgeSchema?.compareEntities(registry, matches[0].id, matches[1].id);
    if (!comparison?.found) return null;
    const supported = new Set(["properties.minable", "properties.passable", "properties.occupiesCell"]);
    const factFor = (entityId, key, value) => (registry.facts || []).find(fact =>
      fact.entityId === entityId && fact.key === key && fact.verification?.status === "verified"
      && JSON.stringify(fact.value) === JSON.stringify(value));
    const shared = [];
    for (const item of comparison.shared) {
      if (!supported.has(item.key)) continue;
      const left = factFor(matches[0].id, item.key, item.value), right = factFor(matches[1].id, item.key, item.value);
      if (left && right) shared.push({ key: item.key, value: item.value, factIds: [left.id, right.id] });
    }
    const different = [];
    for (const item of comparison.different) {
      if (!supported.has(item.key)) continue;
      const left = factFor(matches[0].id, item.key, item.left), right = factFor(matches[1].id, item.key, item.right);
      if (left && right) different.push({ key: item.key, leftValue: item.left, rightValue: item.right, factIds: [left.id, right.id] });
    }
    const factProvenance = [...new Set([...shared, ...different].flatMap(item => item.factIds))];
    if (!factProvenance.length) return null;
    return {
      text: "", generated: true, knownParts: shared.length + different.length,
      unknownParts: comparison.unknown.length ? 1 : 0, partial: comparison.unknown.length > 0,
      questionType: "concept-comparison", factProvenance,
      answerPlan: {
        type: "concept-comparison", deferredRealization: true,
        entities: { left: { id: matches[0].id, name: matches[0].name }, right: { id: matches[1].id, name: matches[1].name } },
        shared, different,
        unknown: comparison.unknown.map(item => ({ key: item.key, knownFor: item.knownFor || null })),
        factProvenance
      },
      validation: { status: "verified", reason: "comparison-plan-bound-to-paired-verified-facts", checkedAssertions: factProvenance.length }
    };
  }

  function validateGeneratedAnswer(answer, knowledge, entry = null) {
    if (!answer?.generated) return { valid: true, reason: "not-generated" };
    const validation = answer.validation;
    if (validation?.status !== "verified" || !(validation.checkedAssertions > 0)) {
      return { valid: false, reason: "missing-validation-evidence" };
    }
    if (answer.questionType === "knowledge-parts") {
      if (answer.sourceEntryId !== entry?.id) {
        return { valid: false, reason: "knowledge-parts-source-entry-mismatch" };
      }
      if (answer.generationMethod === "verified-source-knowledge-parts") {
        const sourceParts = answer.answerPlan?.sourceParts || [];
        const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
        const sourceEntries = new Map((knowledge?.entries || []).map(item => [item.id, item]));
        const expected = sourceParts.map(part => {
          const source = sourceEntries.get(part.sourceEntryId);
          const item = source?.knowledgeParts?.[part.partIndex];
          return source?.verification?.status === "verified" && item?.status === "known"
            && String(item.text || "").trim() === part.text
            ? part.sourceEntryId + ":knowledgeParts:" + part.partIndex : null;
        });
        if (!expected.length || expected.some(id => !id)
          || provenance.length !== expected.length
          || expected.some((id, index) => provenance[index] !== id)
          || validation.checkedAssertions !== expected.length) {
          return { valid: false, reason: "verified-source-knowledge-parts-provenance-invalid" };
        }
        return { valid: true, reason: "verified-source-knowledge-parts" };
      }
      if (entry?.verification?.status !== "verified") {
        return { valid: false, reason: "knowledge-parts-source-not-verified" };
      }
      const expected = (entry.knowledgeParts || [])
        .map((part, index) => ({ part, index }))
        .filter(item => item.part?.status === "known" && String(item.part.text || "").trim())
        .map(item => entry.id + ":knowledgeParts:" + item.index);
      const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
      if (!expected.length || provenance.length !== expected.length ||
          expected.some((id, index) => provenance[index] !== id) ||
          validation.checkedAssertions !== expected.length) {
        return { valid: false, reason: "knowledge-parts-provenance-invalid" };
      }
      return { valid: true, reason: "knowledge-parts-verified" };
    }
    if (answer.questionType === "concept-comparison") {
      const registry = knowledge?.registry || root.knowledgeSchema?.buildRegistry(knowledge, knowledge?.ontology);
      const plan = answer.answerPlan || {}, entities = plan.entities || {};
      if (plan.type !== "concept-comparison" || !entities.left?.id || !entities.right?.id || entities.left.id === entities.right.id)
        return { valid: false, reason: "comparison-entity-plan-invalid" };
      const facts = new Map((registry?.facts || []).filter(fact => fact.verification?.status === "verified").map(fact => [fact.id, fact]));
      const assertions = [...(plan.shared || []).map(item => ({ ...item, leftValue: item.value, rightValue: item.value })), ...(plan.different || [])];
      const expected = [];
      for (const item of assertions) {
        if (!item.key || !Array.isArray(item.factIds) || item.factIds.length !== 2)
          return { valid: false, reason: "comparison-assertion-shape-invalid" };
        const left = facts.get(item.factIds[0]), right = facts.get(item.factIds[1]);
        if (!left || !right || left.entityId !== entities.left.id || right.entityId !== entities.right.id
          || left.key !== item.key || right.key !== item.key
          || JSON.stringify(left.value) !== JSON.stringify(item.leftValue)
          || JSON.stringify(right.value) !== JSON.stringify(item.rightValue))
          return { valid: false, reason: "comparison-fact-pair-mismatch" };
        expected.push(left.id, right.id);
      }
      const unique = [...new Set(expected)], provenance = answer.factProvenance || [], planIds = plan.factProvenance || [];
      if (!unique.length || provenance.length !== unique.length || planIds.length !== unique.length
        || unique.some(id => !provenance.includes(id) || !planIds.includes(id))
        || validation.checkedAssertions !== unique.length)
        return { valid: false, reason: "comparison-provenance-invalid" };
      return { valid: true, reason: "comparison-paired-facts-verified", checkedAssertions: unique.length };
    }
    if (!entry || answer.sourceEntryId !== entry.id) {
      return { valid: false, reason: "source-entry-mismatch" };
    }
    if (answer.generationMethod === "verified-entry-name-realization") {
      const assertion = answer.answerPlan?.assertions?.[0];
      const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
      if (entry.verification?.status !== "verified"
        || !entry.facts?.name
        || assertion?.factKey !== "facts.name"
        || assertion?.value !== entry.facts.name
        || provenance.length !== 1
        || provenance[0] !== entry.id + ":facts:name"
        || validation.checkedAssertions !== 1) {
        return { valid: false, reason: "verified-entry-name-provenance-invalid" };
      }
      return { valid: true, reason: "verified-entry-name" };
    }
    if (answer.generationMethod === "atomic-fact-realization") {
      const sourceFacts = new Map((entry.atomicFacts || []).map(fact => [entry.id + ":atomicFacts:" + fact.id, fact]));
      const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
      const assertions = answer.answerPlan?.assertions || [];
      if (!provenance.length || provenance.length !== assertions.length ||
          provenance.length !== validation.checkedAssertions ||
          provenance.some((id, index) => {
            const fact = sourceFacts.get(id);
            return !fact || fact.object !== assertions[index]?.value ||
              fact.predicate !== assertions[index]?.predicate;
          })) {
        return { valid: false, reason: "atomic-fact-provenance-invalid" };
      }
      return { valid: true, reason: "atomic-facts-verified" };
    }
    const assertionCount = answer.answerPlan?.assertions?.length || 0;
    const provenanceCount = Array.isArray(answer.factProvenance) ? answer.factProvenance.length : 0;
    if (assertionCount && assertionCount !== validation.checkedAssertions) {
      return { valid: false, reason: "assertion-count-mismatch" };
    }
    if (!assertionCount && !provenanceCount) {
      return { valid: false, reason: "empty-provenance" };
    }
    return { valid: true, reason: "generated-answer-verified" };
  }

  function findCountQuestionEntries(question, knowledge) {
    if (!/(?:^|\s)сколько(?:\s|$)/u.test(String(question||"").toLocaleLowerCase("ru"))) return [];
    const words=new Set((String(question||"").toLocaleLowerCase("ru").replace(/ё/g,"е").match(/[а-я]+/gu)||[]));
    const matches=[];
    for(const entry of knowledge?.entries||[]){
      const facts=entry?.facts;
      if(!facts?.name)continue;
      const grammar=facts.grammar||{};
      const forms=[facts.name,...(grammar.forms||[]),...(grammar.pluralForms||[])]
        .map(value=>String(value||"").toLocaleLowerCase("ru").replace(/ё/g,"е"));
      if(forms.some(form=>form&&words.has(form)))matches.push(entry);
    }
    return matches;
  }

  function parseQuestionLogic(question) {
    const source = String(question || "").replace(/[?!.;]+/gu, " ").replace(/\\s+/gu, " ").trim();
    if (!source) return null;
    const tokens = source.match(/\\(|\\)|[а-яёa-z0-9_-]+|[^\\s]/giu) || [];
    const operators = new Set(["и", "или", "либо", "не"]);
    const normalized = tokens.map(token => token.toLocaleLowerCase("ru").replace(/ё/g, "е"));
    const output = [];
    let depth = 0;
    let expectingOperand = true;
    for (let i = 0; i < tokens.length; i++) {
      const token = normalized[i];
      if (token === "(") {
        depth++;
        output.push({ type: "open" });
        expectingOperand = true;
        continue;
      }
      if (token === ")") {
        if (!depth || expectingOperand) return null;
        depth--;
        output.push({ type: "close" });
        expectingOperand = false;
        continue;
      }
      if (token === "не") {
        if (!expectingOperand) return null;
        output.push({ type: "not" });
        continue;
      }
      if (token === "и" || token === "или" || token === "либо") {
        if (expectingOperand) return null;
        output.push({ type: token === "и" ? "and" : "or" });
        expectingOperand = true;
        continue;
      }
      if (operators.has(token)) return null;
      output.push({ type: "word", value: tokens[i] });
      expectingOperand = false;
    }
    if (depth || expectingOperand) return null;

    const groups = [];
    let current = [];
    for (const token of output) {
      if (token.type === "open" || token.type === "close" || token.type === "and" || token.type === "or" || token.type === "not") {
        if (current.length) groups.push({ type: "atom", text: current.join(" ") });
        current = [];
        groups.push(token);
      } else {
        current.push(token.value);
      }
    }
    if (current.length) groups.push({ type: "atom", text: current.join(" ") });

    let position = 0;
    function parsePrimary() {
      const token = groups[position++];
      if (!token) throw new Error("missing-operand");
      if (token.type === "not") return { type: "not", child: parsePrimary() };
      if (token.type === "open") {
        const expression = parseOr();
        if (groups[position++]?.type !== "close") throw new Error("unclosed-group");
        return expression;
      }
      if (token.type !== "atom" || !token.text.trim()) throw new Error("invalid-atom");
      return { type: "atom", text: token.text.trim() };
    }
    function parseAnd() {
      let expression = parsePrimary();
      while (groups[position]?.type === "and") {
        position++;
        const right = parsePrimary();
        expression = { type: "and", children: [expression, right] };
      }
      return expression;
    }
    function parseOr() {
      let expression = parseAnd();
      while (groups[position]?.type === "or") {
        position++;
        const right = parseAnd();
        expression = { type: "or", children: [expression, right] };
      }
      return expression;
    }
    try {
      const expression = parseOr();
      return position === groups.length ? expression : null;
    } catch (_) {
      return null;
    }
  }

  function countLogicAtoms(expression) {
    if (!expression) return 0;
    if (expression.type === "atom") return 1;
    if (expression.type === "not") return countLogicAtoms(expression.child);
    return (expression.children || []).reduce((sum, child) => sum + countLogicAtoms(child), 0);
  }

  async function resolveQuestionLogic(expression, facts, relationRegistry, context) {
    if (!expression) return null;
    if (expression.type === "atom") {
      const selection = await selectFactsForQuestion(
        expression.text, facts, relationRegistry, context?.dialogueContext || ""
      );
      const selected = selection.facts || [];
      if (!selected.length) return { type: "atom", truth: "unknown", reason: "no-matching-verified-fact", claim: { text: expression.text } };
      if (selected.length === 1) {
        const fact = selected[0];
        return {
          type: "atom", fact_id: fact.id, truth: "true", reason: "matched-verified-graph-fact",
          evidence: {
            fact_id: fact.id, subject: fact.subject, predicate: fact.predicate,
            object: fact.object, value: fact.value, status: fact.status,
            confidence: fact.confidence, source: fact.source
          }
        };
      }
      return {
        type: "and", truth: "true", reason: "all-selected-facts-support-question-clause",
        relevant_children: selected.map((_, index) => index),
        children: selected.map(fact => ({
          type: "atom", fact_id: fact.id, truth: "true", reason: "matched-verified-graph-fact",
          evidence: {
            fact_id: fact.id, subject: fact.subject, predicate: fact.predicate,
            object: fact.object, value: fact.value, status: fact.status,
            confidence: fact.confidence, source: fact.source
          }
        }))
      };
    }
    if (expression.type === "not") {
      const child = await resolveQuestionLogic(expression.child, facts, relationRegistry, context);
      return { type: "not", truth: child.truth === "true" ? "false" : child.truth === "false" ? "true" : "unknown", child };
    }
    const children = [];
    for (const child of expression.children || []) {
      children.push(await resolveQuestionLogic(child, facts, relationRegistry, context));
    }
    const truths = children.map(child => child.truth || "unknown");
    const truth = expression.type === "and"
      ? (truths.includes("false") ? "false" : truths.every(value => value === "true") ? "true" : "unknown")
      : (truths.includes("true") ? "true" : truths.every(value => value === "false") ? "false" : "unknown");
    const relevant = expression.type === "and"
      ? (truth === "false" ? children.map((child, index) => child.truth === "false" ? index : -1).filter(index => index >= 0)
        : truth === "unknown" ? children.map((child, index) => child.truth === "unknown" ? index : -1).filter(index => index >= 0)
          : children.map((_, index) => index))
      : (truth === "true" ? children.map((child, index) => child.truth === "true" ? index : -1).filter(index => index >= 0)
        : truth === "unknown" ? children.map((child, index) => child.truth === "unknown" ? index : -1).filter(index => index >= 0)
          : children.map((_, index) => index));
    return { type: expression.type, truth, children, relevant_children: relevant };
  }

  function collectProofFactIds(node, output = []) {
    if (!node || typeof node !== "object") return [...new Set(output)];
    if (node.type === "atom") {
      const id = node.fact_id || node.evidence?.fact_id || null;
      if (id) output.push(id);
      return [...new Set(output)];
    }
    if (node.type === "not") return collectProofFactIds(node.child, output);
    for (const child of Array.isArray(node.children) ? node.children : []) {
      collectProofFactIds(child, output);
    }
    return [...new Set(output)];
  }

  async function retrieveFormulaCandidates(question) {
    if (typeof fetch !== "function") return [];
    try {
      const response = await fetch("/api/knowledge-graph/formulas/query", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: String(question || ""), limit: 5 })
      });
      if (!response.ok) throw new Error("Logical formula retrieval failed: " + response.status);
      const payload = await response.json();
      return Array.isArray(payload.formulas) ? payload.formulas : [];
    } catch (error) {
      console.warn("[Knowcraft assistant] Logical formula retrieval unavailable:", error);
      reportDegraded(error, "logical-formula-retrieval");
      return [];
    }
  }

  const factReliabilityCache = new Map();

  async function loadFactReliability(factId) {
    if (!factId) return null;
    if (factReliabilityCache.has(factId)) return factReliabilityCache.get(factId);
    const request = fetch("/api/knowledge-graph/facts/" + encodeURIComponent(factId) + "/reliability", {
      credentials: "same-origin"
    }).then(async response => {
      if (!response.ok) throw new Error("Fact reliability unavailable: " + response.status);
      const payload = await response.json();
      return payload.assessment || null;
    }).catch(error => {
      console.warn("[Knowcraft assistant] Fact reliability unavailable:", error);
      return null;
    });
    factReliabilityCache.set(factId, request);
    return request;
  }

  async function realizeLogicAtom(node) {
    if (node?.type !== "atom") return null;
    const fact = node.evidence || {};
    if (node.fact_id && !fact.fact_id) return null;

    if (fact.subject && fact.predicate) {
      const subjectName = String(fact.subject.name || fact.subject.id || "Сущность");
      const firstPerson = fact.subject.id === "semantic:assistant"
        || fact.subject.metadata?.perspective === "first_person";
      let objectText = "";
      if (fact.object) {
        objectText = String(fact.object.metadata?.lemma || fact.object.name || fact.object.id || "");
      } else if (typeof fact.value === "string" || typeof fact.value === "number") {
        objectText = String(fact.value);
      } else if (typeof fact.value === "boolean") {
        objectText = fact.value ? "да" : "нет";
      } else if (fact.value && typeof fact.value === "object") {
        objectText = String(fact.value.label || fact.value.name || fact.value.value || "");
      }
      if (!objectText) return null;
      const realized = await realizeRelation(String(fact.predicate), subjectName, fact.object || objectText, firstPerson);
      if (!realized?.text) return null;
      const factId = fact.fact_id || node.fact_id;
      const assessment = await loadFactReliability(factId);
      const framedText = assessment
        ? (root.factRealizer?.frameEpistemicClaim?.(realized.text, assessment) || realized.text)
        : realized.text;
      return {
        text: framedText,
        reliability: assessment,
        factProvenance: [factId].filter(Boolean)
      };
    }

    const claim = node.claim;
    if (claim && typeof claim === "object") {
      const textValue = claim.text || claim.label || claim.description;
      if (typeof textValue === "string" && textValue.trim()) {
        return { text: textValue.trim(), factProvenance: [] };
      }
      const subject = claim.subject?.name || claim.subject || claim.entity;
      const predicate = claim.predicate || claim.relation;
      const object = claim.object?.name || claim.object || claim.value;
      if (subject && predicate && object != null) {
        const realized = await realizeRelation(String(predicate), String(subject), object, false);
        return realized?.text ? { text: realized.text, factProvenance: [] } : null;
      }
    }
    return null;
  }

  const appliedRuleAttempts = new Set();

  function collectRuleFactReferences(expression, output = []) {
    if (!expression || typeof expression !== "object") return output;
    if (expression.type === "atom" && typeof expression.fact_id === "string") {
      output.push(expression.fact_id);
    } else if (expression.type === "not") {
      collectRuleFactReferences(expression.child, output);
    } else if (Array.isArray(expression.children)) {
      expression.children.forEach(child => collectRuleFactReferences(child, output));
    }
    return [...new Set(output)];
  }

  function buildRuleConclusionExpression(conclusion) {
    if (!conclusion || typeof conclusion.subject_id !== "string"
      || typeof conclusion.predicate !== "string" || !Object.prototype.hasOwnProperty.call(conclusion, "value")) {
      return null;
    }
    const claim = { subject_id: conclusion.subject_id, predicate: conclusion.predicate };
    if (typeof conclusion.value !== "boolean") claim.value = conclusion.value;
    const atom = {
      type: "atom",
      claim,
      evidence: {
        status: "unknown",
        source: { type: "logical-rule-conclusion" },
        confidence: 0
      }
    };
    return conclusion.value === false ? { type: "not", child: atom } : atom;
  }

  async function applyVerifiedRulesToRetrievedFacts(retrieval) {
    const graph = retrieval?.graph;
    if (!graph || !Array.isArray(graph.facts) || !graph.facts.length) return [];
    let rules = [];
    try {
      rules = await loadVerifiedLogicalRules();
    } catch (error) {
      console.warn("[Knowcraft assistant] Verified logical rules unavailable:", error);
      reportDegraded(error, "verified-logical-rules-load");
      return [];
    }
    const currentFacts = graph.facts.filter(fact => fact.status === "verified");
    const currentIds = new Set(currentFacts.map(fact => fact.id));
    const derived = [];
    retrieval.hypotheses = Array.isArray(retrieval.hypotheses) ? retrieval.hypotheses : [];
    function buildRuleVerificationQuestion(rule) {
      if (typeof rule?.verification_question === "string" && rule.verification_question.trim()) {
        return rule.verification_question.trim().slice(0, 600);
      }
      const requirements = Array.isArray(rule?.verification_requirements)
        ? [...new Set(rule.verification_requirements.filter(item =>
          typeof item === "string" && item.trim()
        ).map(item => item.trim()))].slice(0, 2)
        : [];
      return requirements.length
        ? ("Чтобы проверить этот вывод, уточни, пожалуйста: "
          + requirements.join("; ") + ". Есть ли такие сведения?").slice(0, 600)
        : undefined;
    }

    function buildRuleVerificationRationale(rule, fallback) {
      return JSON.stringify({
        rationale: String(rule?.verification_rationale || fallback || "").slice(0, 300),
        requirements: Array.isArray(rule?.verification_requirements)
          ? [...new Set(rule.verification_requirements.filter(item =>
            typeof item === "string" && item.trim()
           ).map(item => item.trim().slice(0, 100)))].slice(0, 4)
          : []
      });
    }

    async function retainUnverifiedRuleHypothesis(result, rule, premiseIds, ruleFactId) {
      const fact = result?.fact;
      const independentPremiseIds = [...new Set(premiseIds || [])];
      if (fact?.status !== "unverified" || !fact.id || independentPremiseIds.length < 2) return;
      const value = fact.value && typeof fact.value === "object" ? fact.value : {};
      const subjectId = fact.subject_id || fact.subject?.id;
      const objectId = value.object_node_id || fact.object?.id;
      const subjectNode = (graph.nodes || []).find(node => node.id === subjectId);
      const objectNode = (graph.nodes || []).find(node => node.id === objectId);
      if (!subjectNode || !objectNode || !fact.predicate) return;
      const objectText = await realizeGraphObject(objectNode, graph);
      if (!objectText) return;
      const basisFactIds = [...new Set([...independentPremiseIds, ruleFactId])];
      if (!basisFactIds.length || !basisFactIds.every(id => currentIds.has(id) || id === ruleFactId)) return;
      const ruleText = value => typeof value === "string" && value.trim()
        ? value.trim().slice(0, 700) : null;
      const ruleList = value => Array.isArray(value)
        ? [...new Set(value.filter(item => typeof item === "string" && item.trim())
          .map(item => item.trim().slice(0, 300)))].slice(0, 6)
        : [];
      retrieval.hypotheses.push({
        subjectNodeId: subjectId,
        predicate: String(fact.predicate),
        objectNodeId: objectId,
        proposition: {
          kind: "relation-proposition",
          predicate: String(fact.predicate),
          subject: {
            id: subjectNode.id,
            name: subjectNode.id === "semantic:assistant"
              || subjectNode.metadata?.perspective === "first_person"
              ? "Я" : subjectNode.name || "Сущность",
            agreement: {
              person: subjectNode.id === "semantic:assistant"
                || subjectNode.metadata?.perspective === "first_person" ? 1 : 3,
              number: "singular"
            },
            grammar: subjectNode.grammar || subjectNode.metadata?.grammar || {},
            number: subjectNode.number || subjectNode.metadata?.number
          },
          object: {
            id: objectNode.id,
            name: objectText,
            grammar: objectNode.grammar || objectNode.metadata?.grammar || {},
            agreement: objectNode.agreement || objectNode.metadata?.agreement || {},
            number: objectNode.number || objectNode.metadata?.number
          },
          polarity: fact.polarity || "positive",
          factId: fact.id
        },
        inferenceType: "verified-rule-with-unverified-conclusion",
        basisFactIds,
        ruleFactId,
        derivedFactId: fact.id,
        derivationId: result?.derivation_id || null,
        verificationPromptId: result?.verification_prompt_id || null,
        ruleFactVerified: true,
        ruleFactSource: {
          channel: "preloaded-knowledge",
          kind: "verified-rule",
          id: ruleFactId
        },
        mechanism: ruleText(rule.mechanism || rule.explanation),
        scope: ruleText(rule.scope),
        conditions: ruleList(rule.conditions),
        exceptions: ruleList(rule.exceptions),
        verificationQuestion: ruleText(rule.verification_question),
        verificationRequirements: ruleList(rule.verification_requirements),
        limitations: [
          "Вывод получен применением правила, но его заключение ещё не подтверждено отдельно.",
          ...ruleList(rule.limitations)
        ]
      });
    }
    for (const record of rules) {
      const rule = record?.rule;
      const ruleFactId = record?.id;
      if (!ruleFactId || !rule) continue;
      if (rule.pattern && Array.isArray(rule.pattern.premises) && rule.pattern.conclusion) {
        try {
          const matchResult = await matchRelationalRule({
            premises: rule.pattern.premises,
            conclusion: rule.pattern.conclusion
          }, 100);
          for (const match of (matchResult.matches || [])) {
            const premiseIds = match.premise_fact_ids || [];
            if (!premiseIds.length || !premiseIds.every(id => currentIds.has(id))) continue;
            const conclusion = match.conclusion;
            if (!conclusion || typeof conclusion.subject_id !== "string"
              || typeof conclusion.predicate !== "string") continue;
            const value = conclusion.value;
            if (!value || typeof value !== "object"
              || typeof value.object_node_id !== "string") continue;
            const objectNode = (graph.nodes || []).find(node => node.id === value.object_node_id);
            if (!objectNode) continue;
            const alreadyPresent = currentFacts.some(fact =>
              fact.subject_id === conclusion.subject_id
              && fact.predicate === conclusion.predicate
              && JSON.stringify(fact.value) === JSON.stringify(value)
            );
            if (alreadyPresent) continue;
            const attemptKey = ruleFactId + ":" + premiseIds.join(",") + ":" + JSON.stringify(match.bindings);
            if (appliedRuleAttempts.has(attemptKey)) continue;
            appliedRuleAttempts.add(attemptKey);
            const response = await fetch("/api/knowledge-graph/derivations/relational", {
              method: "POST", credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                rule_fact_id: ruleFactId,
                premise_fact_ids: premiseIds,
                bindings: match.bindings,
                source: {
                  type: "assistant-relational-rule-inference",
                  rule_id: rule.rule_id || null,
                  question_context: "current-graph-retrieval"
                },
                verification_question: buildRuleVerificationQuestion(rule),
                verification_rationale: buildRuleVerificationRationale(
                  rule, "Проверка вывода, полученного сопоставлением отношений графа."
                )
              })
            });
            if (!response.ok) {
              const detail = await response.json().catch(() => ({}));
              if (response.status !== 409) console.warn(
                "[Knowcraft assistant] Relational rule application rejected:",
                detail.detail || response.status
              );
              continue;
            }
            const result = await response.json();
            if (result.fact?.status === "unverified") {
              await retainUnverifiedRuleHypothesis(result, rule, premiseIds, ruleFactId);
            }
            if (result.fact?.status === "verified") {
              const graphFact = { ...result.fact, object: objectNode };
              derived.push(graphFact);
              currentFacts.push(graphFact);
              currentIds.add(result.fact.id);
            }
          }
        } catch (error) {
          console.warn("[Knowcraft assistant] Relational rule application failed:", error);
      reportDegraded(error, "relational-rule-application");
        }
        continue;
      }
      if (!rule.expression || !rule.conclusion) continue;
      const premiseIds = collectRuleFactReferences(rule.expression);
      if (!premiseIds.length || !premiseIds.every(id => currentIds.has(id))) continue;
      const conclusion = rule.conclusion;
      if (!conclusion.value || typeof conclusion.value !== "object"
        || typeof conclusion.value.object_node_id !== "string"
        || !(graph.nodes || []).some(node => node.id === conclusion.value.object_node_id)) continue;
      const alreadyPresent = currentFacts.some(fact =>
        fact.subject_id === conclusion.subject_id
        && fact.predicate === conclusion.predicate
        && JSON.stringify(fact.value) === JSON.stringify(conclusion.value)
      );
      if (alreadyPresent) continue;
      const attemptKey = ruleFactId + ":" + [...premiseIds].sort().join(",");
      if (appliedRuleAttempts.has(attemptKey)) continue;
      appliedRuleAttempts.add(attemptKey);
      const expression = buildRuleConclusionExpression(conclusion);
      if (!expression) continue;
      try {
        const response = await fetch("/api/knowledge-graph/derivations", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            logical_key: "derived:" + String(rule.rule_id || ruleFactId) + ":" + conclusion.subject_id + ":" + conclusion.predicate,
            subject_id: conclusion.subject_id,
            predicate: conclusion.predicate,
            value: conclusion.value,
            rule_fact_id: ruleFactId,
            premise_fact_ids: premiseIds,
            expression,
            source: {
              type: "assistant-rule-inference",
              rule_id: rule.rule_id || null,
              question_context: "current-graph-retrieval"
            },
            verification_question: buildRuleVerificationQuestion(rule),
            verification_rationale: buildRuleVerificationRationale(
              rule, "Проверка наблюдением одной из предпосылок логического вывода."
            )
          })
        });
        if (!response.ok) {
          const detail = await response.json().catch(() => ({}));
          if (response.status !== 409) {
            console.warn("[Knowcraft assistant] Rule application rejected:", detail.detail || response.status);
          }
          continue;
        }
        const result = await response.json();
        if (result.fact?.status === "unverified") {
          await retainUnverifiedRuleHypothesis(result, rule, premiseIds, ruleFactId);
        }
        if (result.fact?.status === "verified") {
          const objectId = result.fact.value && typeof result.fact.value === "object"
            ? result.fact.value.object_node_id : null;
          const objectNode = objectId
            ? (graph.nodes || []).find(node => node.id === objectId) : null;
          if (objectNode) {
            const graphFact = { ...result.fact, object: objectNode };
            derived.push(graphFact);
            currentFacts.push(graphFact);
            currentIds.add(result.fact.id);
          }
        }
      } catch (error) {
        appliedRuleAttempts.delete(attemptKey);
        console.warn("[Knowcraft assistant] Rule application failed:", error);
      reportDegraded(error, "logical-rule-application");
      }
    }
    if (derived.length) graph.facts.push(...derived);
    return derived;
  }

  async function retrieveGraphCandidates(question, knowledge) {
    if (typeof fetch !== "function") return null;
    const requestGraph = async query => {
      const response = await fetch("/api/knowledge-graph/query", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, limit: 60, depth: 2, include_unverified: false })
      });
      if (!response.ok) throw new Error("Knowledge graph query failed: " + response.status);
      return response.json();
    };
    const mergeGraph = (target, incoming) => {
      const mergeRecords = (primary, secondary) => {
        const records = new Map();
        for (const item of [...(Array.isArray(primary) ? primary : []),
          ...(Array.isArray(secondary) ? secondary : [])]) {
          if (item?.id) records.set(item.id, item);
        }
        return [...records.values()];
      };
      const beforeFacts = (target.facts || []).length;
      const beforeRelations = (target.relations || []).length;
      target.nodes = mergeRecords(target.nodes, incoming.nodes);
      target.facts = mergeRecords(target.facts, incoming.facts);
      target.relations = mergeRecords(target.relations, incoming.relations);
      target.matched_nodes = mergeRecords(target.matched_nodes, incoming.matched_nodes);
      return {
        addedFactIds: (target.facts || []).filter(item =>
          !(incoming._knownFactIds || []).includes(item.id)).map(item => item.id),
        addedFacts: Math.max(0, target.facts.length - beforeFacts),
        addedRelations: Math.max(0, target.relations.length - beforeRelations)
      };
    };
    try {
      const rawQuestion = String(question || "").trim();
      const normalized = rawQuestion.toLocaleLowerCase("ru").replace(/ё/g, "е");
      const identityQuestion = /(?:кто\s+ты|кто\s+такая|кто\s+такой|твоя\s+роль|твоя\s+задача)/u.test(normalized);
      const graph = await requestGraph(identityQuestion ? rawQuestion + " Комплекс" : rawQuestion);
      const research = {
        attempted: false,
        queryCount: 1,
        focusNodeIds: (graph.matched_nodes || []).map(node => node.id).filter(Boolean),
        addedFactCount: 0,
        addedRelationCount: 0,
        steps: [{
          stage: "initial-question",
          query: rawQuestion,
          matchedNodeIds: (graph.matched_nodes || []).map(node => node.id).filter(Boolean),
          discoveredFactIds: (graph.facts || []).map(fact => fact.id).filter(Boolean)
        }]
      };
      const initialNames = [...new Set((graph.matched_nodes || [])
        .map(node => String(node.name || "").trim()).filter(Boolean))].slice(0, 4);
      if (initialNames.length) {
        research.attempted = true;
        const focusedQuery = [
          ...initialNames,
          "подтверждающие и опровергающие свидетельства",
          "источники и происхождение",
          "метод получения и дата"
        ].join(" ");
        try {
          const additional = await requestGraph(focusedQuery);
          research.queryCount += 1;
          const knownFactIds = new Set((graph.facts || []).map(item => item.id));
          const knownRelationIds = new Set((graph.relations || []).map(item => item.id));
          const merged = mergeGraph(graph, additional);
          const addedFactIds = (graph.facts || []).map(item => item.id)
            .filter(id => !knownFactIds.has(id));
          const addedRelationIds = (graph.relations || []).map(item => item.id)
            .filter(id => !knownRelationIds.has(id));
          research.addedFactCount += addedFactIds.length;
          research.addedRelationCount += addedRelationIds.length;
          research.steps.push({
            stage: "evidence-facets",
            query: focusedQuery,
            seedNodeIds: research.focusNodeIds,
            matchedNodeIds: (additional.matched_nodes || []).map(node => node.id).filter(Boolean),
            discoveredFactIds: addedFactIds,
            discoveredRelationIds: addedRelationIds
          });
        } catch (error) {
          console.warn("[Knowcraft assistant] Focused evidence research unavailable:", error);
          research.steps.push({ stage: "evidence-facets", status: "failed" });
        }
      }

      // Prioritize research directions from the evidence already present.
      // This is a search heuristic, not a truth or reliability score.
      const evidenceSignals = (graph.facts || []).reduce((signals, fact) => {
        const source = fact.source || {};
        const context = fact.context || {};
        const stance = String(source.stance || source.evidence_stance
          || context.stance || context.evidence_stance || "").toLowerCase();
        if (["refutes", "refute", "against", "contradicts"].includes(stance)) signals.refutations += 1;
        if (["supports", "support", "for", "confirms"].includes(stance)) signals.supports += 1;
        if (String(fact.predicate || "").toLowerCase() === "causes") signals.causalFacts += 1;
        return signals;
      }, { supports: 0, refutations: 0, causalFacts: 0 });
      const researchDirections = [
        {
          stage: "alternative-explanations",
          terms: ["альтернативные объяснения", "возможные опровержения", "контрсвидетельства"],
          priority: (evidenceSignals.refutations === 0 ? 3 : 0)
            + (evidenceSignals.supports > evidenceSignals.refutations ? 1 : 0),
          priorityReason: evidenceSignals.refutations === 0
            ? "no-explicit-refuting-evidence-in-current-result"
            : "compare-alternative-explanations"
        },
        {
          stage: "causal-and-context-check",
          terms: ["причины и условия", "связанные последствия", "контекст и ограничения"],
          priority: evidenceSignals.causalFacts === 0 ? 2 : 0,
          priorityReason: evidenceSignals.causalFacts === 0
            ? "no-explicit-causal-facts-in-current-result"
            : "expand-causal-context"
        }
      ].sort((left, right) => right.priority - left.priority);
      research.directionPriorities = researchDirections.map(item => ({
        stage: item.stage, priority: item.priority, reason: item.priorityReason
      }));
      const exploredNodeIds = new Set(research.focusNodeIds);
      for (const direction of researchDirections) {
        const seeds = (graph.matched_nodes || [])
          .filter(node => node.id && String(node.name || "").trim()
            && !exploredNodeIds.has(node.id))
          .slice(0, 2);
        if (!seeds.length) {
          research.steps.push({
            stage: direction.stage, status: "skipped",
            reason: "no-unexplored-research-seeds", priority: direction.priority
          });
          continue;
        }
        const query = [...new Set(seeds.map(node => String(node.name).trim())
          .concat(direction.terms))].join(" ");
        try {
          const incoming = await requestGraph(query);
          research.queryCount += 1;
          const knownFactIds = new Set((graph.facts || []).map(item => item.id));
          const knownRelationIds = new Set((graph.relations || []).map(item => item.id));
          const knownNodeIds = new Set((graph.matched_nodes || []).map(item => item.id));
          mergeGraph(graph, incoming);
          const discoveredFactIds = (graph.facts || []).map(item => item.id)
            .filter(id => !knownFactIds.has(id));
          const discoveredRelationIds = (graph.relations || []).map(item => item.id)
            .filter(id => !knownRelationIds.has(id));
          const newlyMatchedNodeIds = (incoming.matched_nodes || [])
            .map(node => node.id).filter(id => id && !knownNodeIds.has(id));
          const marginalGain = discoveredFactIds.length
            + discoveredRelationIds.length + newlyMatchedNodeIds.length;
          research.addedFactCount += discoveredFactIds.length;
          research.addedRelationCount += discoveredRelationIds.length;
          for (const node of seeds) exploredNodeIds.add(node.id);
          for (const id of newlyMatchedNodeIds) exploredNodeIds.add(id);
          research.steps.push({
            stage: direction.stage,
            status: "completed",
            priority: direction.priority,
            priorityReason: direction.priorityReason,
            query,
            researchQuestions: seeds.map(node => ({
              focusNodeId: node.id,
              focusConcept: String(node.name || ""),
              question: direction.stage === "alternative-explanations"
                ? "Какие альтернативные объяснения или контрсвидетельства связаны с этим понятием?"
                : "Какие причины, условия, последствия и ограничения связаны с этим понятием?",
              candidateHypothesis: {
                type: direction.stage,
                statement: direction.stage === "alternative-explanations"
                  ? "В графе знаний могут существовать альтернативные объяснения или контрсвидетельства."
                  : "В графе знаний могут существовать дополнительные причинные связи или контекстные ограничения.",
                status: discoveredFactIds.length || discoveredRelationIds.length
                  ? "evidence_retrieved_for_review" : "no_evidence_found_in_accessible_graph",
                factIds: discoveredFactIds,
                relationIds: discoveredRelationIds
              }
            })),
            seedNodeIds: seeds.map(node => node.id),
            matchedNodeIds: (incoming.matched_nodes || []).map(node => node.id).filter(Boolean),
            newlyMatchedNodeIds,
            discoveredFactIds,
            discoveredRelationIds,
            marginalGain
          });
          if (marginalGain === 0) {
            research.stoppedEarly = true;
            research.stopReason = "no-new-facts-relations-or-concepts";
            research.steps.push({
              stage: "research-stop",
              status: "stopped",
              reason: research.stopReason,
              nextStage: researchDirections[researchDirections.indexOf(direction) + 1]?.stage || null
            });
            break;
          }
        } catch (error) {
          console.warn("[Knowcraft assistant] Iterative evidence research unavailable:", direction.stage, error);
          research.steps.push({ stage: direction.stage, status: "failed", priority: direction.priority });
        }
      }
      research.finalFactIds = (graph.facts || []).map(fact => fact.id).filter(Boolean);
      research.finalRelationIds = (graph.relations || []).map(relation => relation.id).filter(Boolean);
      return {
        graph,
        matchedNodeIds: (graph.matched_nodes || []).map(node => node.id),
        research
      };
    } catch (error) {
      console.warn("[Knowcraft assistant] Knowledge graph retrieval unavailable.", error);
      reportDegraded(error, "knowledge-graph-retrieval");
      return null;
    }
  }

  function graphOutgoing(graph, nodeId) {
    return (graph.relations || []).filter(relation =>
      relation.source_node_id === nodeId && relation.status === "verified"
    );
  }

  function graphPart(relation, nodes) {
    const node = nodes.get(relation.target_node_id);
    if (!node) return null;
    const metadata = node.metadata || {};
    const source = relation.source || {};
    const type = relation.type || "";
    const partOfSpeech = metadata.part_of_speech
      || (/:(?:modifier):/u.test(type) ? "adjective"
        : /:action_verb$/u.test(type) ? "verb"
          : metadata.lemma ? "noun" : "other");
    return {
      lemma: metadata.lemma || node.name,
      partOfSpeech,
      features: source.features || {},
      agreeWith: source.agree_with
    };
  }

  async function realizeGraphPhrase(relations, nodes, prefix) {
    const indexed = suffix => relations
      .filter(relation => relation.type.startsWith(prefix + suffix))
      .map(relation => ({
        relation,
        index: Number(relation.type.match(/:(\d+)$/u)?.[1] || 0)
      }))
      .sort((a, b) => a.index - b.index)
      .map(item => graphPart(item.relation, nodes))
      .filter(Boolean);
    const phraseTerms = indexed(":phrase_term:");
    if (phraseTerms.length) {
      const phrase = await root.morphologyEngine?.realizePhrase?.(phraseTerms);
      return String(phrase || phraseTerms.map(part => part.lemma).join(" "));
    }
    const modifiers = indexed(":modifier:");
    const headRelation = relations.find(relation => relation.type === prefix + ":head");
    const head = headRelation ? graphPart(headRelation, nodes) : null;
    const parts = [...modifiers, ...(head ? [head] : [])];
    if (parts.length) {
      const phrase = await root.morphologyEngine?.realizePhrase?.(parts);
      return String(phrase || parts.map(part => part.lemma).join(" "));
    }
    return "";
  }

  async function realizeGraphObject(objectNode, graph) {
    if (!objectNode) return "";
    const nodes = new Map((graph.nodes || []).map(node => [node.id, node]));
    const relations = graphOutgoing(graph, objectNode.id);
    const directPhrase = await realizeGraphPhrase(relations, nodes, "object");
    const purposePrefix = relations
      .map(relation => relation.type.match(/^(object:purpose(?::\d+)?):(?:phrase_term|head|modifier):?/u)?.[1])
      .find(Boolean);
    let purposePhrase = "";
    if (purposePrefix) {
      purposePhrase = await realizeGraphPhrase(relations, nodes, purposePrefix);
    }
    const purposePreposition = relations.find(relation => /:purpose(?::\d+)?:preposition$/u.test(relation.type));
    const purposePrepNode = purposePreposition ? nodes.get(purposePreposition.target_node_id) : null;
    const purposePrefixText = purposePrepNode?.metadata?.lemma || purposePrepNode?.name || "";
    
    const verbRelation = relations.find(relation => /:action_verb$/u.test(relation.type));
    const verb = verbRelation ? graphPart(verbRelation, nodes) : null;
    const containerRelation = relations.find(relation => /:container$/u.test(relation.type));
    const container = containerRelation ? graphPart(containerRelation, nodes) : null;
    const prepositionRelation = relations.find(relation => /:preposition$/u.test(relation.type));
    const preposition = prepositionRelation ? graphPart(prepositionRelation, nodes) : null;

    const participantPrefixes = [...new Set(relations
      .map(relation => relation.type.match(/^(object:participant:\d+):(?:head|modifier|phrase_term)/u)?.[1])
      .filter(Boolean))].sort();
    const participantPhrases = [];
    for (const prefix of participantPrefixes) {
      const phrase = await realizeGraphPhrase(relations, nodes, prefix);
      if (phrase) participantPhrases.push(phrase);
    }

    if (directPhrase) {
      const phrase = [directPhrase].filter(Boolean);
      if (purposePhrase) phrase.push([purposePrefixText, purposePhrase].filter(Boolean).join(" "));
      return phrase.join(" ");
    }

    const components = [];
    if (preposition?.lemma) components.push(preposition.lemma);
    if (container?.lemma) {
      const inflectedContainer = await root.morphologyEngine?.realizePhrase?.([container]);
      components.push(inflectedContainer || container.lemma);
    }
    if (objectNode.name && objectNode.name !== objectNode.id && !verb) components.push(objectNode.name);
    components.push(...participantPhrases);
    if (verb?.lemma) components.push(verb.lemma);
    if (purposePhrase) components.push([purposePrefixText, purposePhrase].filter(Boolean).join(" "));
    return components.join(" ").trim() || String(objectNode.name || "");
  }

  function normalizeQuestionText(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/gu, "е")
      .replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/gu, " ").trim();
  }

  let questionIntentPrototypesPromise = null;

  function dotProduct(left, right) {
    let score = 0;
    for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
      score += left[index] * right[index];
    }
    return score;
  }

  async function loadQuestionIntentPrototypes(registry) {
    if (questionIntentPrototypesPromise) return questionIntentPrototypesPromise;
    questionIntentPrototypesPromise = (async () => {
      if (typeof root.embedAssistantTexts !== "function") {
        throw new Error("Локальная модель эмбеддингов недоступна.");
      }
      const intents = (registry?.questionIntents || []).filter(item => Array.isArray(item.examples) && item.examples.length);
      const examples = intents.flatMap(item => item.examples.map(example => ({ intent: item, example })));
      if (!examples.length) return [];
      const vectors = await root.embedAssistantTexts(examples.map(item => item.example), "passage: ");
      return examples.map((item, index) => ({ ...item, vector: vectors[index] }));
    })().catch(error => {
      questionIntentPrototypesPromise = null;
      throw error;
    });
    return questionIntentPrototypesPromise;
  }

  async function identifyQuestionIntent(question, registry, dialogueContext = "") {
    const query = normalizeQuestionText(question);
    if (!query) return { intent: null, score: 0, margin: 0, method: "empty-question" };
    try {
      const prototypes = await loadQuestionIntentPrototypes(registry);
      if (prototypes.length) {
        const contextualQuery = dialogueContext
          ? String(question) + " Контекст предыдущего диалога: " + String(dialogueContext)
          : String(question);
        const vectors = await root.embedAssistantTexts([contextualQuery], "query: ");
        const ranked = (registry.questionIntents || []).map(intent => {
          const scores = prototypes.filter(item => item.intent.id === intent.id)
            .map(item => dotProduct(vectors[0], item.vector)).sort((a, b) => b - a);
          return {
            intent,
            score: scores.length ? scores[0] * 0.8 + (scores[1] || 0) * 0.2 : 0
          };
        }).sort((a, b) => b.score - a.score);
        const best = ranked[0];
        const second = ranked[1];
        const margin = best && second ? best.score - second.score : best?.score || 0;
        if (best && best.score >= 0.56 && margin >= 0.025) {
          return { intent: best.intent, score: best.score, margin, method: "e5-question-intent", secondScore: second?.score ?? null };
        }
        var semanticAssessment = {
          intent: null, score: best?.score || 0, margin,
          method: "e5-question-intent-ambiguous",
          candidateIntent: best?.intent?.id || null
        };
      }
    } catch (error) {
      console.warn("[Knowcraft assistant] Semantic question intent unavailable:", error);
      reportDegraded(error, "semantic-question-intent");
    }

    // Exact phrase matching is a degraded fallback, not the primary classifier.
    const intents = (registry?.questionIntents || [])
      .map(intent => ({
        intent,
        match: (intent.patterns || [])
          .map(pattern => normalizeQuestionText(pattern))
          .filter(pattern => pattern && query.includes(pattern))
          .sort((a, b) => b.length - a.length)[0] || ""
      }))
      .filter(item => item.match)
      .sort((a, b) => b.match.length - a.match.length);
    return intents.length
      ? { intent: intents[0].intent, score: 1, margin: 1, method: "exact-phrase-fallback" }
      : semanticAssessment || { intent: null, score: 0, margin: 0, method: "no-question-intent" };
  }

  function scoreFactForIntent(fact, intent, registry) {
    if (!intent) return 0;
    const definition = registry?.relations?.[fact.predicate] || {};
    const focus = new Set(definition.questionFocus || []);
    const meanings = new Set(intent.preferredMeanings || []);
    const roles = new Set(intent.preferredRoles || []);
    let score = 0;
    if (focus.has(intent.id)) score += 5;
    if (meanings.has(definition.meaning)) score += 4;
    if (roles.has(definition.subjectRole)) score += 2;
    if (roles.has(definition.objectRole)) score += 3;
    return score;
  }

  async function selectFactsForQuestion(question, facts, registry, dialogueContext = "") {
    const classification = await identifyQuestionIntent(question, registry, dialogueContext);
    const intent = classification.intent;
    if (!intent) {
      return { ...classification, facts: [], scores: [] };
    }
    const scored = facts.map(fact => ({
      fact,
      score: scoreFactForIntent(fact, intent, registry)
    }));
    const maximum = Math.max(0, ...scored.map(item => item.score));
    if (!maximum) return { ...classification, facts: [], scores: [] };
    const selected = scored.filter(item => item.score >= Math.max(3, maximum - 1));
    return {
      ...classification,
      facts: selected.map(item => item.fact),
      scores: selected.map(item => item.score)
    };
  }

  async function realizeRelation(predicate, subjectName, objectValue, firstPerson) {
    let registry = null;
    try {
      registry = await loadRelationSemantics();
    } catch (error) {
      console.warn("[Knowcraft assistant] Relation semantics unavailable:", error);
      reportDegraded(error, "relation-semantics-use");
      return null;
    }
    const definition = registry?.relations?.[predicate];
    const syntax = definition?.syntax;
    if (!syntax || !root.utterancePlanner?.realizeRelation) return null;

    const objectText = typeof objectValue === "string"
      ? objectValue
      : String(objectValue?.metadata?.lemma || objectValue?.name || objectValue?.id || "");
    if (!objectText) return null;

    const grammar = root.russianGrammar;
    let objectCase = "nominative";
    let subjectCase = "nominative";
    if (syntax.kind === "verb") {
      const verb = await grammar?.getVerb?.(syntax.verbLemma);
      if (!verb || verb.complements.length !== 1) return null;
      objectCase = verb.complements[0].case;
    } else if (syntax.kind === "relational-noun") {
      subjectCase = syntax.subjectCase || "genitive";
    }
    const object = await root.utterancePlanner.realizeConcept({
      name: objectText,
      grammar: objectValue?.grammar || objectValue?.metadata?.grammar
        || (objectValue?.metadata?.lemma ? { lemma: objectValue.metadata.lemma } : {}),
      agreement: objectValue?.agreement || objectValue?.metadata?.agreement || {},
      number: objectValue?.number || objectValue?.metadata?.number
    }, objectCase);
    if (!object) return null;

    const subject = await root.utterancePlanner.realizeConcept({
      name: firstPerson ? "Я" : subjectName,
      agreement: { person: firstPerson ? 1 : 3, number: "singular" }
    }, subjectCase);
    if (!subject) return null;
    const text = await root.utterancePlanner.realizeRelation({
      predicate,
      subject,
      object,
      punctuation: "."
    }, { relationSemantics: registry });
    if (!text) return null;
    return {
      text,
      meaning: definition.meaning || "unspecified",
      subjectRole: definition.subjectRole || null,
      objectRole: definition.objectRole || null,
      strategy: "semantic-syntax-generation"
    };
  }

  function resolveFactConflicts(facts, registry) {
    const functional = new Set(registry?.functionalPredicates || []);
    const groups = new Map();
    for (const fact of facts) {
      if (!functional.has(fact.predicate)) continue;
      const key = fact.subject?.id + "::" + fact.predicate;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(fact);
    }
    const conflicts = [];
    const blockedIds = new Set();
    for (const [key, items] of groups) {
      const values = new Set(items.map(item => item.object?.id).filter(Boolean));
      if (values.size < 2) continue;
      const [subjectNodeId, predicate] = key.split("::");
      const conflict = {
        subjectNodeId,
        predicate,
        factIds: items.map(item => item.id),
        conflictingObjectNodeIds: [...values]
      };
      conflicts.push(conflict);
      for (const item of items) blockedIds.add(item.id);
    }
    return {
      facts: facts.filter(fact => !blockedIds.has(fact.id)),
      conflicts
    };
  }

  function buildConnectedFactPaths(primaryFacts, allFacts, registry, intent) {
    const policy = registry?.composition || {};
    const maxDepth = Math.max(0, Math.min(3, Number(policy.maxDepth ?? 2)));
    const maxSupportingFacts = Math.max(0, Math.min(8, Number(policy.maxSupportingFacts ?? 3)));
    const bySubject = new Map();
    for (const fact of allFacts) {
      if (!fact?.subject?.id || !fact?.object?.id || fact.status !== "verified") continue;
      if (!bySubject.has(fact.subject.id)) bySubject.set(fact.subject.id, []);
      bySubject.get(fact.subject.id).push(fact);
    }

    const selected = new Map();
    const paths = [];
    const queue = [];
    for (const fact of primaryFacts) {
      if (!fact?.id) continue;
      selected.set(fact.id, { fact, role: "primary", depth: 0 });
      paths.push({ factIds: [fact.id], depth: 0, role: "primary" });
      queue.push({ nodeId: fact.object.id, parentFact: fact, path: [fact.id], depth: 0 });
    }

    const compatibleRoles = (parentFact, candidate) => {
      const parent = registry?.relations?.[parentFact.predicate] || {};
      const next = registry?.relations?.[candidate.predicate] || {};
      const producedRole = parent.objectRole;
      const acceptedRoles = [
        next.subjectRole,
        ...(Array.isArray(next.subjectRoleAliases) ? next.subjectRoleAliases : [])
      ].filter(Boolean);
      if (!producedRole || !acceptedRoles.length) return false;
      if (acceptedRoles.includes("*") && policy.allowUniversalSubjectRole !== false) return true;
      return acceptedRoles.includes(producedRole);
    };

    let supportingCount = 0;
    while (queue.length && supportingCount < maxSupportingFacts) {
      const current = queue.shift();
      if (current.depth >= maxDepth) continue;
      const candidates = (bySubject.get(current.nodeId) || [])
        .filter(fact => !selected.has(fact.id) && compatibleRoles(current.parentFact, fact))
        .map(fact => ({
          fact,
          focusMatch: intent && (registry?.relations?.[fact.predicate]?.questionFocus || []).includes(intent.id),
          matchedObject: false
        }))
        .sort((a, b) => Number(b.focusMatch) - Number(a.focusMatch));
      for (const item of candidates) {
        if (supportingCount >= maxSupportingFacts) break;
        const fact = item.fact;
        const path = [...current.path, fact.id];
        selected.set(fact.id, { fact, role: "supporting", depth: current.depth + 1 });
        paths.push({ factIds: path, depth: current.depth + 1, role: "supporting" });
        supportingCount += 1;
        queue.push({
          nodeId: fact.object.id,
          parentFact: fact,
          path,
          depth: current.depth + 1
        });
      }
    }

    return {
      facts: [...selected.values()].map(item => item.fact),
      paths,
      roles: Object.fromEntries([...selected.entries()].map(([id, item]) => [id, item.role])),
      supportingFactIds: [...selected.entries()].filter(([, item]) => item.role === "supporting").map(([id]) => id)
    };
  }

  function buildGraphFactProofAtom(fact) {
    return {
      type: "atom", fact_id: fact.id, truth: "true",
      reason: "verified-graph-event-proposition",
      evidence: {
        fact_id: fact.id, subject: fact.subject, predicate: fact.predicate,
        object: fact.object, value: fact.value, status: fact.status,
        confidence: fact.confidence, source: fact.source
      }
    };
  }

  function buildExplicitCausalAnswer(question, graph, facts, nodes, matched, relationRegistry, context) {
    const normalized = String(question || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
    const causalIntent = (relationRegistry?.questionIntents || []).find(intent =>
      intent.id === "causal" && (intent.patterns || []).some(pattern =>
        normalized.includes(String(pattern).toLocaleLowerCase("ru").replace(/ё/g, "е"))
      )
    );
    if (!causalIntent) return null;
    const relationDefinition = relationRegistry?.relations?.causes;
    if (!relationDefinition || relationDefinition.meaning !== "causal_relation") return null;

    const byId = new Map(facts.map(fact => [fact.id, fact]));
    const causalFacts = facts.filter(fact =>
      fact.status === "verified" && fact.predicate === "causes"
      && fact.subject?.id && fact.object?.id
      && nodes.has(fact.subject.id) && nodes.has(fact.object.id)
      && matched.has(fact.object.id)
    );
    for (const causalFact of causalFacts) {
      const causeNode = nodes.get(causalFact.subject.id);
      const effectNode = nodes.get(causalFact.object.id);
      const causeFactId = causeNode?.metadata?.event_proposition_fact_id;
      const effectFactId = effectNode?.metadata?.event_proposition_fact_id;
      if (typeof causeFactId !== "string" || typeof effectFactId !== "string"
        || causeFactId === effectFactId) continue;
      const causeFact = byId.get(causeFactId);
      const effectFact = byId.get(effectFactId);
      const isUsableEventFact = fact => fact?.status === "verified"
        && fact.subject?.id && fact.object?.id
        && nodes.has(fact.subject.id) && nodes.has(fact.object.id)
        && fact.predicate !== "causes"
        && Boolean(relationRegistry?.relations?.[fact.predicate]?.syntax);
      if (!isUsableEventFact(causeFact) || !isUsableEventFact(effectFact)
        || causeFact.subject.id !== causeNode.id
        || effectFact.subject.id !== effectNode.id) continue;

      const proofTree = {
        type: "causal", truth: "true",
        reason: "explicit-verified-causal-graph-relation",
        fact_id: causalFact.id,
        fact_evidence: {
          fact_id: causalFact.id, subject: causalFact.subject, predicate: causalFact.predicate,
          object: causalFact.object, value: causalFact.value, status: causalFact.status,
          confidence: causalFact.confidence, source: causalFact.source
        },
        cause: buildGraphFactProofAtom(causeFact),
        effect: buildGraphFactProofAtom(effectFact)
      };
      const usedFacts = [causeFact, effectFact, causalFact];
      const factProvenance = [...new Set(usedFacts.map(fact => fact.id))];
      const assertions = usedFacts.map(fact => ({
        factId: fact.id, predicate: fact.predicate,
        subjectNodeId: fact.subject.id, objectNodeId: fact.object.id,
        role: fact.id === causalFact.id ? "causal-link"
          : fact.id === causeFact.id ? "cause" : "effect"
      }));
      return {
        entry: null,
        knowledgeAnswer: {
          text: "", generated: false,
          generationMethod: "explicit-causal-graph-proof",
          questionType: "causal", knownParts: 2, unknownParts: 0, partial: false,
          factProvenance,
          answerPlan: {
            type: "logical-proof",
            deferredRealization: context.deferRealization === true,
            realizationMode: "explicit-causal-relation",
            assertions, proofTree, causalRelationFactId: causalFact.id
          },
          validation: {
            status: "verified",
            reason: "cause-and-effect-event-propositions-linked-by-explicit-verified-causal-fact",
            checkedAssertions: usedFacts.length
          },
          graphEvidence: {
            causalRelationFactId: causalFact.id,
            causeFactId: causeFact.id,
            effectFactId: effectFact.id,
            matchedNodeIds: [...matched]
          }
        },
        knowledgeEvidence: {
          decision: "answer",
          confidence: Math.min(...usedFacts.map(fact => Number(fact.confidence) || 0)),
          reason: "explicit-causal-relation-and-both-event-propositions-are-verified",
          level: "verified"
        },
        method: "knowledge-graph-explicit-causal-proof",
        graphSelectedFacts: factProvenance
      };
    }
    return null;
  }

  function buildHypothesisVerificationPlan(hypotheses) {
    const items = Array.isArray(hypotheses) ? hypotheses : [];
    const unique = values => [...new Set(values.filter(value =>
      typeof value === "string" && value.trim()
    ).map(value => value.trim()))];
    const requirements = unique(items.flatMap(item =>
      Array.isArray(item.verificationRequirements) ? item.verificationRequirements : []
    )).slice(0, 4);
    const suppliedQuestions = unique(items.map(item => item.verificationQuestion || ""));
    let question = suppliedQuestions[0] || "";
    if (!question && requirements.length) {
      question = "Чтобы проверить это объяснение, нужно уточнить: "
        + requirements.slice(0, 2).join("; ") + ". Есть ли такие сведения?";
    }
    if (question && !/[?？]$/u.test(question)) question += "?";
    return {
      missingInformation: requirements,
      followUpQuestions: question ? [question] : [],
      questionBasis: question
        ? (suppliedQuestions.length ? "verified-rule-verification-question" : "explicit-rule-verification-requirements")
        : null
    };
  }

  function buildArgumentationMap(answer, retrieval) {
    const graph = retrieval?.graph || {};
    const answerPlan = answer?.answerPlan || {};
    const provenance = new Set((answer?.factProvenance || []).filter(Boolean));
    const facts = (graph.facts || []).filter(fact => fact?.id);
    const factById = new Map(facts.map(fact => [fact.id, fact]));
    const nodes = [];
    const edges = [];
    const nodeIds = new Set();
    const edgeIds = new Set();
    const addNode = node => {
      if (!node?.id || nodeIds.has(node.id) || nodes.length >= 80) return;
      nodeIds.add(node.id);
      nodes.push(node);
    };
    const addEdge = edge => {
      if (!edge?.id || edgeIds.has(edge.id) || edges.length >= 160
        || !nodeIds.has(edge.from) || !nodeIds.has(edge.to)) return;
      edgeIds.add(edge.id);
      edges.push(edge);
    };
    const conceptNodeId = id => "concept:" + id;
    const addConcept = (id, name) => addNode({
      id: conceptNodeId(id), type: "concept", label: String(name || id),
      sourceId: id
    });
    const addFact = fact => {
      if (!fact?.id) return;
      addNode({
        id: "claim:" + fact.id, type: "claim",
        label: [fact.subject?.name || fact.subject?.id, fact.predicate,
          fact.object?.name || fact.object?.id].filter(Boolean).join(" "),
        factId: fact.id, status: fact.status || "unknown",
        selectedForAnswer: provenance.has(fact.id)
      });
      if (fact.subject?.id) {
        addConcept(fact.subject.id, fact.subject.name);
        addEdge({ id: "subject:" + fact.id, from: conceptNodeId(fact.subject.id),
          to: "claim:" + fact.id, type: "subject" });
      }
      if (fact.object?.id) {
        addConcept(fact.object.id, fact.object.name);
        addEdge({ id: "object:" + fact.id, from: "claim:" + fact.id,
          to: conceptNodeId(fact.object.id), type: "object" });
      }
    };
    for (const id of provenance) {
      const fact = factById.get(id);
      addNode({
        id: "claim:" + id, type: "claim",
        label: fact
          ? [fact.subject?.name || fact.subject?.id, fact.predicate,
            fact.object?.name || fact.object?.id].filter(Boolean).join(" ")
          : "Утверждение " + id,
        factId: id, status: fact?.status || "referenced",
        selectedForAnswer: true
      });
    }
    for (const fact of facts) addFact(fact);
    const assertions = Array.isArray(answerPlan.assertions) ? answerPlan.assertions : [];
    for (const assertion of assertions) {
      const claim = nodes.find(item => item.id === "claim:" + assertion.factId);
      if (claim) claim.argumentRole = String(assertion.role || "primary");
    }
    const causalFactId = answerPlan.causalRelationFactId;
    if (causalFactId) {
      const causalId = "claim:" + causalFactId;
      for (const assertion of assertions) {
        if (!["cause", "effect"].includes(assertion.role)) continue;
        const eventId = "claim:" + assertion.factId;
        addEdge({
          id: "causal-proof:" + assertion.factId + ":" + causalFactId,
          from: eventId, to: causalId,
          type: assertion.role === "cause" ? "cause-premise" : "effect-premise"
        });
      }
    }
    const hypotheses = Array.isArray(answerPlan.hypotheses) ? answerPlan.hypotheses : [];
    hypotheses.forEach((hypothesis, index) => {
      const id = "hypothesis:" + (hypothesis.derivedFactId || index);
      addNode({
        id, type: "hypothesis", label: hypothesis.text || "Гипотеза",
        status: "unverified", alternativeGroup: hypothesis.alternativeGroup || null
      });
      for (const premiseId of hypothesis.basisFactIds || []) {
        const premiseNodeId = "claim:" + premiseId;
        if (!nodeIds.has(premiseNodeId)) {
          const premise = factById.get(premiseId);
          if (premise) addFact(premise);
          else addNode({ id: premiseNodeId, type: "claim", label: "Основание " + premiseId,
            factId: premiseId, status: "referenced" });
        }
        addEdge({ id: "premise:" + premiseId + ":" + id,
          from: premiseNodeId, to: id, type: "premise" });
      }
    });
    let proofNodeIndex = 0;
    const addProofStructure = (tree, parentId = null) => {
      if (!tree || typeof tree !== "object") return;
      let currentId = null;
      if (tree.type === "atom" && tree.fact_id) {
        currentId = "claim:" + tree.fact_id;
        if (!nodeIds.has(currentId)) {
          const fact = factById.get(tree.fact_id);
          if (fact) addFact(fact);
          else addNode({ id: currentId, type: "claim", label: "Утверждение " + tree.fact_id,
            factId: tree.fact_id, status: tree.truth || "unknown" });
        }
      } else {
        currentId = "proof:" + (++proofNodeIndex);
        addNode({ id: currentId, type: "logical-operator",
          label: String(tree.type || "proof"), truth: tree.truth || "unknown" });
      }
      if (parentId && currentId) {
        addEdge({ id: "proof-edge:" + currentId + ":" + parentId,
          from: currentId, to: parentId, type: "proof-premise" });
      }
      for (const child of tree.children || []) addProofStructure(child, currentId);
      for (const child of tree.relevant_children || []) {
        if (typeof child === "object") addProofStructure(child, currentId);
      }
    };
    if (answerPlan.proofTree) addProofStructure(answerPlan.proofTree);
    const groupedHypotheses = new Map();
    for (const node of nodes.filter(item => item.type === "hypothesis" && item.alternativeGroup)) {
      if (!groupedHypotheses.has(node.alternativeGroup)) groupedHypotheses.set(node.alternativeGroup, []);
      groupedHypotheses.get(node.alternativeGroup).push(node);
    }
    for (const group of groupedHypotheses.values()) {
      for (let index = 1; index < group.length; index += 1) {
        addEdge({ id: "alternative:" + group[0].id + ":" + group[index].id,
          from: group[0].id, to: group[index].id, type: "alternative" });
      }
    }
    for (const conflict of answerPlan.conflicts || []) {
      const ids = conflict.factIds || [];
      for (let index = 1; index < ids.length; index += 1) {
        addEdge({ id: "conflict:" + ids[0] + ":" + ids[index],
          from: "claim:" + ids[0], to: "claim:" + ids[index], type: "contradiction" });
      }
    }
    for (const relation of graph.relations || []) {
      if (relation.status !== "verified") continue;
      const source = "concept:" + relation.source_node_id;
      const target = "concept:" + relation.target_node_id;
      if (!nodeIds.has(source) || !nodeIds.has(target)) continue;
      const type = /caus/u.test(String(relation.type || "")) ? "causal"
        : /alternative|contradict|oppos/u.test(String(relation.type || "")) ? "alternative"
          : "graph-relation";
      addEdge({ id: "relation:" + relation.id, from: source, to: target,
        type, relationId: relation.id });
    }
    for (const left of facts) {
      for (const right of facts) {
        if (left.id === right.id || (!provenance.has(left.id) && !provenance.has(right.id))) continue;
        if (left.object?.id && left.object.id === right.subject?.id) {
          addEdge({
            id: "entity-path:" + left.id + ":" + right.id,
            from: "claim:" + left.id, to: "claim:" + right.id,
            type: "shared-entity-path",
            viaNodeId: left.object.id
          });
        }
      }
    }
    const selectedIds = [...provenance];
    return {
      schema: "knowcraft.argumentation-map",
      version: 1,
      nodes,
      edges,
      answerFactIds: selectedIds,
      researchHistory: retrieval?.research?.steps || [],
      limits: {
        nodeLimit: 160, edgeLimit: 320,
        note: "Структурная карта связей в доступном графе; ребро не является самостоятельным доказательством."
      }
    };
  }


  async function researchArgumentationGaps(argumentationMap, gapAnalysis, research, question, answerSnapshot = null, priorHistory = []) {
    const priorGapRevision = [...priorHistory].reverse().find(item =>
      (item.snapshot?.gapAnalysis?.gaps || []).length > 0) || null;
    const priorGapCount = priorGapRevision
      ? priorGapRevision.snapshot.gapAnalysis.gaps.length : 0;
    if (argumentationMap?.schema !== "knowcraft.argumentation-map"
      || !Array.isArray(gapAnalysis?.gaps)
      || (!gapAnalysis.gaps.length && !priorGapCount) || typeof fetch !== "function") {
      return { attempted: false, reason: "no-actionable-argumentation-gaps", steps: [] };
    }
    const previousRevisions = Array.isArray(argumentationMap.revisionHistory) ? argumentationMap.revisionHistory : [];
    const snapshot = {
      revision: Number(argumentationMap.revision || 1),
      answerFactIds: [...(argumentationMap.answerFactIds || [])],
      gapSummary: { count: gapAnalysis.gaps.length, kinds: [...new Set(gapAnalysis.gaps.map(gap => gap.kind))] },
      gapAnalysis,
      priorRevisionNumber: priorHistory.length ? priorHistory[priorHistory.length - 1].revision_number : null,
      conclusion: {
        text: String(answerSnapshot?.text || ""),
        factProvenance: [...(answerSnapshot?.factProvenance || [])],
        answerPlan: answerSnapshot?.answerPlan
          ? JSON.parse(JSON.stringify(answerSnapshot.answerPlan)) : null
      },
      nodes: (argumentationMap.nodes || []).slice(0, 160).map(node => ({ ...node })),
      edges: (argumentationMap.edges || []).slice(0, 320).map(edge => ({ ...edge }))
    };
    const historicalSnapshot = priorGapRevision?.snapshot
      || (priorHistory.length ? priorHistory[priorHistory.length - 1]?.snapshot : null);
    const historicalMap = historicalSnapshot?.argumentationMap || null;
    const nodeById = new Map([
      ...(historicalMap?.nodes || []).map(node => [node.id, node]),
      ...(argumentationMap.nodes || []).map(node => [node.id, node])
    ]);
    const historicalGaps = historicalSnapshot?.gapAnalysis?.gaps || [];
    const mergedGaps = [...new Map([...historicalGaps, ...gapAnalysis.gaps]
      .map(gap => [String(gap.kind) + ":" + String(gap.id || gap.requiredToResolve || ""), gap])).values()];
    const groups = [
      { stage: "proof-premise-recovery",
        kinds: ["answer-claim-missing-from-map","answer-claim-outside-proof-tree","logical-operator-without-premises","hypothesis-insufficient-premises","hypothesis-premise-not-verified","dangling-map-edge"],
        terms: ["проверенные предпосылки","логические основания","источники фактов","правила вывода"] },
      { stage: "causal-chain-recovery",
        kinds: ["causal-chain-incomplete","causal-link-node-missing"],
        terms: ["явная причинная связь","событие причина следствие","подтверждающие источники"] },
      { stage: "claim-verification-recovery",
        kinds: ["answer-claim-not-marked-verified"],
        terms: ["статус проверки факта","подтверждение или опровержение","источники метод дата"] }
    ].map(group => ({ ...group, gaps: mergedGaps.filter(gap => group.kinds.includes(gap.kind)) }))
      .filter(group => group.gaps.length);
    const steps = [], addedFactIds = new Set(), addedRelationIds = new Set();
    const queryGraph = async query => {
      const response = await fetch("/api/knowledge-graph/query", {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, limit: 40, depth: 2, include_unverified: false })
      });
      if (!response.ok) throw new Error("Targeted argumentation query failed: " + response.status);
      return response.json();
    };
    const mergeUnique = (target, incoming) => {
      const byId = new Map((target || []).filter(item => item?.id).map(item => [item.id, item]));
      for (const item of incoming || []) if (item?.id && !byId.has(item.id)) byId.set(item.id, item);
      return [...byId.values()];
    };
    for (const group of groups.slice(0, 2)) {
      const targetNodes = [...new Set(group.gaps.flatMap(gap => gap.nodeIds || []))]
        .map(id => nodeById.get(id)).filter(Boolean);
      const labels = [...new Set(targetNodes.map(node => String(node.label || "").trim())
        .filter(label => label && !/^Утверждение |^Основание /u.test(label)))].slice(0, 4);
      const missingRequirements = [...new Set(group.gaps.map(gap =>
        String(gap.requiredToResolve || "").trim()).filter(Boolean))].slice(0, 2);
      const query = [...new Set([...(labels.length ? labels : [String(question || "").trim()]),
        ...missingRequirements, ...group.terms])]
        .filter(Boolean).join(" ").slice(0, 950);
      const step = { stage: group.stage, triggeredByGapIds: group.gaps.map(gap => gap.id),
        targetNodeIds: [...new Set(group.gaps.flatMap(gap => gap.nodeIds || []))],
        missingRequirements, query, status: "pending" };
      if (!query.trim()) { step.status = "skipped"; step.reason = "no-grounded-query-terms"; steps.push(step); continue; }
      try {
        const incoming = await queryGraph(query);
        const verifiedFacts = (incoming.facts || []).filter(fact => fact?.id && fact.status === "verified");
        const verifiedGraph = { ...incoming, facts: verifiedFacts,
          relations: (incoming.relations || []).filter(item => item?.id && item.status === "verified") };
        const candidateMap = buildArgumentationMap({ factProvenance: [], answerPlan: {} },
          { graph: verifiedGraph, research: { steps: [] } });
        const beforeNodes = new Set((argumentationMap.nodes || []).map(node => node.id));
        const beforeEdges = new Set((argumentationMap.edges || []).map(edge => edge.id));
        argumentationMap.nodes = mergeUnique(argumentationMap.nodes, candidateMap.nodes).slice(0, 160);
        argumentationMap.edges = mergeUnique(argumentationMap.edges, candidateMap.edges)
          .filter(edge => argumentationMap.nodes.some(node => node.id === edge.from)
            && argumentationMap.nodes.some(node => node.id === edge.to)).slice(0, 320);
        const facts = verifiedFacts.map(fact => fact.id);
        const relations = verifiedGraph.relations.map(relation => relation.id);
        const existingFactNodes = new Set((argumentationMap.nodes || [])
          .filter(node => node.type === "claim").map(node => String(node.id).replace(/^claim:/u, "")));
        const existingRelationEdges = new Set((argumentationMap.edges || [])
          .map(edge => String(edge.id).replace(/^relation:/u, "")));
        const newlyAddedFactIds = facts.filter(id => !existingFactNodes.has(id));
        const newlyAddedRelationIds = relations.filter(id => !existingRelationEdges.has(id));
        facts.forEach(id => addedFactIds.add(id)); relations.forEach(id => addedRelationIds.add(id));
        step.status = "completed"; step.discoveredFactIds = facts; step.discoveredRelationIds = relations;
        step.addedNodeIds = argumentationMap.nodes.filter(node => !beforeNodes.has(node.id)).map(node => node.id);
        step.addedEdgeIds = argumentationMap.edges.filter(edge => !beforeEdges.has(edge.id)).map(edge => edge.id);
        step.newlyAddedFactIds = newlyAddedFactIds;
        step.newlyAddedRelationIds = newlyAddedRelationIds;
        step.marginalGain = newlyAddedFactIds.length + newlyAddedRelationIds.length
          + step.addedNodeIds.length + step.addedEdgeIds.length;
        step.matchedNodeIds = (incoming.matched_nodes || []).map(node => node.id).filter(Boolean);
        step.note = "Добавлены только записи со статусом verified. Это исследовательские кандидаты, не включённые автоматически в provenance ответа.";
      } catch (error) {
        console.warn("[Knowcraft assistant] Gap-directed research failed:", group.stage, error);
        step.status = "failed"; step.reason = String(error?.message || "query-failed");
      }
      steps.push(step);
    }
    argumentationMap.revisionHistory = [...previousRevisions, snapshot].slice(-4);
    const changed = steps.some(step => step.status === "completed" && step.marginalGain > 0);
    argumentationMap.revision = snapshot.revision + (changed ? 1 : 0);
    argumentationMap.researchHistory = [...(argumentationMap.researchHistory || []), ...steps].slice(-12);
    const result = { attempted: true,
      queryCount: steps.filter(step => ["completed","failed"].includes(step.status)).length,
      steps, addedFactIds: [...addedFactIds], addedRelationIds: [...addedRelationIds],
      answerFactIdsUnchanged: true, conclusionsRewritten: false };
    if (research && typeof research === "object") {
      research.gapDirected = result; research.steps = [...(research.steps || []), ...steps];
      research.finalFactIds = [...new Set([...(research.finalFactIds || []), ...addedFactIds])];
      research.finalRelationIds = [...new Set([...(research.finalRelationIds || []), ...addedRelationIds])];
    }
    return result;
  }

  async function buildGraphCandidateAnswer(question, retrieval, context = {}) {
    const graph = retrieval?.graph;
    if (!graph?.facts?.length) return null;
    const nodes = new Map((graph.nodes || []).map(node => [node.id, node]));
    const matched = new Set(retrieval.matchedNodeIds || []);
    const facts = graph.facts.filter(fact =>
      fact.status === "verified" && fact.subject?.id && fact.object?.id
      && nodes.has(fact.subject.id) && nodes.has(fact.object.id)
    );
    if (!facts.length) return null;

    const groups = new Map();
    for (const fact of facts) {
      if (!groups.has(fact.subject.id)) groups.set(fact.subject.id, []);
      groups.get(fact.subject.id).push(fact);
    }
    const ranked = [...groups.entries()].map(([subjectId, items]) => ({
      subject: nodes.get(subjectId) || items[0].subject,
      facts: items,
      score: (matched.has(subjectId) ? 4 : 0)
        + items.reduce((score, item) => score + (matched.has(item.object.id) ? 1 : 0), 0)
    })).sort((a, b) => b.score - a.score || b.facts.length - a.facts.length);
    const selectedGroup = ranked[0];
    if (!selectedGroup) return null;

    let relationRegistry = null;
    try {
      relationRegistry = await loadRelationSemantics();
    } catch (error) {
      console.warn("[Knowcraft assistant] Relation semantics unavailable:", error);
    }
    const causalAnswer = buildExplicitCausalAnswer(
      context.questionText || question, graph, facts, nodes, matched, relationRegistry, context
    );
    if (causalAnswer) return causalAnswer;

    const questionSelection = await selectFactsForQuestion(
      context.questionText || question,
      selectedGroup.facts,
      relationRegistry,
      context.dialogueContext || ""
    );
    const selectedFacts = questionSelection.facts;
    const questionIntent = questionSelection.intent;
    if (context.questionText && questionSelection.method) {
      context.onQuestionIntent?.({
        intent: questionIntent?.id || null,
        score: questionSelection.score,
        margin: questionSelection.margin,
        method: questionSelection.method,
        selectedFactIds: questionSelection.facts.map(fact => fact.id)
      });
    }
    const groundedHypotheses = (retrieval.hypotheses || []).filter(item =>
      (matched.has(item.subjectNodeId) || matched.has(item.objectNodeId))
      && item.proposition?.kind === "relation-proposition"
      && item.proposition.factId === item.derivedFactId
      && item.proposition.predicate === item.predicate
      && item.proposition.subject?.id === item.subjectNodeId
      && item.proposition.object?.id === item.objectNodeId
      && typeof item.proposition.subject?.name === "string" && item.proposition.subject.name.trim()
      && typeof item.proposition.object?.name === "string" && item.proposition.object.name.trim()
      && Array.isArray(item.basisFactIds) && item.basisFactIds.length > 0
      && item.basisFactIds.every(id => facts.some(fact => fact.id === id)
        || graph.facts.some(fact => fact.id === id && fact.status === "verified")
        || (id === item.ruleFactId && item.ruleFactVerified === true))
      && (!item.ruleFactId || (item.ruleFactVerified === true
        && item.basisFactIds.includes(item.ruleFactId)))
      && (!item.derivedFactId || !graph.facts.some(fact =>
        fact.id === item.derivedFactId && fact.status === "verified"))
    );
    if (!selectedFacts.length) {
      if (groundedHypotheses.length) {
        const groups = new Map();
        for (const item of groundedHypotheses) {
          const key = String(item.subjectNodeId) + ":" + String(item.predicate);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(item);
        }
        const candidates = [...groups.values()].sort((left, right) => right.length - left.length)[0] || [];
        const selectedHypotheses = candidates.slice(0, 3);
        const competingAlternatives = selectedHypotheses.length > 1
          && new Set(selectedHypotheses.map(item => item.objectNodeId)).size > 1;
        const basisFactIds = [...new Set(selectedHypotheses.flatMap(item => item.basisFactIds))];
        const verificationPlan = buildHypothesisVerificationPlan(selectedHypotheses);
        return {
          entry: null,
          knowledgeAnswer: {
            text: "",
            generated: true,
            generationMethod: "deferred-gf-rgl-grounded-hypothesis",
            questionType: questionIntent?.id || "hypothesis",
            knownParts: basisFactIds.length,
            unknownParts: 1,
            partial: true,
            epistemicStatus: "hypothesis",
            answerPlan: {
              type: "grounded-hypotheses",
              hypotheses: selectedHypotheses.map(item => ({
                inferenceType: item.inferenceType,
                subjectNodeId: item.subjectNodeId || null,
                predicate: item.predicate || null,
                objectNodeId: item.objectNodeId || null,
                proposition: item.proposition || null,
                basisFactIds: item.basisFactIds,
                ruleFactId: item.ruleFactId || null,
                ruleFactVerified: item.ruleFactVerified === true,
                ruleFactSource: item.ruleFactSource || null,
                limitations: item.limitations,
                mechanism: item.mechanism || null,
                scope: item.scope || null,
                conditions: item.conditions || [],
                exceptions: item.exceptions || [],
                verificationQuestion: item.verificationQuestion || null,
                verificationRequirements: item.verificationRequirements || [],
                derivedFactId: item.derivedFactId || null,
                derivationId: item.derivationId || null,
                verificationPromptId: item.verificationPromptId || null,
                alternativeGroup: competingAlternatives
                  ? String(item.subjectNodeId) + ":" + String(item.predicate) : null
              })),
              assertions: [],
              verification: verificationPlan,
              deferredRealization: true
            },
            factProvenance: basisFactIds,
            validation: {
              status: "verified",
              reason: "hypothesis-bases-are-current-verified-premises-and-rule-facts",
              checkedAssertions: basisFactIds.length
            }
          },
          knowledgeEvidence: {
            decision: "unknown",
            confidence: null,
            reason: "verified-rule-supports-unverified-hypothesis",
            level: "hypothesis"
          },
          method: "knowledge-graph-grounded-hypothesis",
          graphSelectedFacts: basisFactIds
        };
      }
      // Preserve directly relevant verified facts even when the graph cannot
      // answer the full question intent. This is a partial answer, not a guess.
      const directlyMatchedFacts = facts
        .filter(fact => matched.has(fact.subject.id) || matched.has(fact.object.id))
        .sort((left, right) => {
          const score = fact => (matched.has(fact.subject.id) ? 4 : 0)
            + (matched.has(fact.object.id) ? 2 : 0);
          return score(right) - score(left);
        })
        .slice(0, 3);
      const partialClauses = [];
      const partialFacts = [];
      for (const fact of directlyMatchedFacts) {
        const objectText = await realizeGraphObject(fact.object, graph);
        if (!objectText) continue;
        const subjectNode = nodes.get(fact.subject.id) || fact.subject;
        const realized = await realizeRelation(
          String(fact.predicate || ""),
          subjectNode.name || "Сущность",
          objectText,
          subjectNode.id === "semantic:assistant" || subjectNode.metadata?.perspective === "first_person"
        );
        if (!realized?.text) continue;
        partialClauses.push(realized.text);
        partialFacts.push(fact);
      }
      if (!partialFacts.length) return null;
      const partialFactIds = [...new Set(partialFacts.map(fact => fact.id))];
      return {
        entry: null,
        knowledgeAnswer: {
          text: partialClauses.join(" "),
          generated: true,
          generationMethod: "graph-grounded-partial-answer",
          questionType: questionIntent?.id || "partial-knowledge",
          knownParts: partialFacts.length,
          unknownParts: 1,
          partial: true,
          epistemicStatus: "supported",
          answerPlan: {
            type: "partial-graph-assertions",
            assertions: partialFacts.map(fact => ({
              factId: fact.id,
              predicate: fact.predicate,
              subjectNodeId: fact.subject.id,
              objectNodeId: fact.object.id,
              epistemicStatus: "verified",
              role: "known-context"
            })),
            unresolvedQuestionIntent: questionIntent?.id || null,
            deferredRealization: false
          },
          factProvenance: partialFactIds,
          validation: {
            status: "verified",
            reason: "partial-answer-contains-only-directly-matched-verified-graph-facts",
            checkedAssertions: partialFactIds.length
          }
        },
        knowledgeEvidence: {
          decision: "unknown",
          confidence: null,
          reason: "partial-known-facts-without-complete-question-answer",
          level: "partial"
        },
        method: "knowledge-graph-grounded-partial-answer",
        graphSelectedFacts: partialFactIds
      };
    }

    const conflictResolution = resolveFactConflicts(facts, relationRegistry);
    const selectedSubjects = new Set(selectedFacts.map(fact => fact.subject?.id).filter(Boolean));
    const selectedPredicates = new Set(selectedFacts.map(fact => fact.predicate));
    const focusedPredicates = new Set(Object.entries(relationRegistry?.relations || {})
      .filter(([, definition]) => (definition.questionFocus || []).includes(questionIntent?.id))
      .map(([predicate]) => predicate));
    const relevantConflicts = conflictResolution.conflicts.filter(conflict =>
      selectedSubjects.has(conflict.subjectNodeId)
      && (selectedPredicates.has(conflict.predicate) || focusedPredicates.has(conflict.predicate))
    );
    if (relevantConflicts.length) {
      const typedConflicts = relevantConflicts.map((conflict, index) => {
        const conflictFacts = conflict.factIds
          .map(factId => facts.find(fact => fact.id === factId))
          .filter(Boolean);
        const subject = conflictFacts[0]?.subject || null;
        const claims = conflictFacts.map(fact => ({
          factId: fact.id,
          source: fact.source || fact.provenance || null,
          sourceEntryId: fact.sourceEntryId || fact.source_entry_id || fact.source?.entryId || null,
          proposition: {
            kind: "relation-proposition",
            predicate: fact.predicate,
            subject: {
              id: fact.subject?.id,
              name: fact.subject?.id === "semantic:assistant"
                || fact.subject?.metadata?.perspective === "first_person"
                ? "Я" : fact.subject?.name || "Сущность",
              grammar: fact.subject?.grammar || fact.subject?.metadata?.grammar || {},
              agreement: fact.subject?.id === "semantic:assistant"
                || fact.subject?.metadata?.perspective === "first_person"
                ? { person: 1, number: "singular" }
                : fact.subject?.agreement || fact.subject?.metadata?.agreement || {},
              number: fact.subject?.number || fact.subject?.metadata?.number
            },
            object: {
              id: fact.object?.id,
              name: fact.object?.name || fact.object?.metadata?.lemma || "",
              grammar: fact.object?.grammar || fact.object?.metadata?.grammar || {},
              agreement: fact.object?.agreement || fact.object?.metadata?.agreement || {},
              number: fact.object?.number || fact.object?.metadata?.number
            },
            polarity: fact.polarity || "positive",
            factId: fact.id
          }
        }));
        return {
          ...conflict,
          id: "conflict-" + index,
          subject,
          values: conflictFacts.map(fact => fact.object?.name || fact.object?.metadata?.lemma || fact.object?.id),
          claims
        };
      });
      return {
        entry: null,
        knowledgeAnswer: {
          text: "",
          generated: true,
          generationMethod: "deferred-gf-rgl-conflict-realization",
          questionType: questionIntent?.id || "conflicting-evidence",
          knownParts: 0,
          unknownParts: 1,
          partial: true,
          epistemicStatus: "conflicting",
          answerPlan: {
            type: "conflicting-evidence",
            conflicts: typedConflicts,
            deferredRealization: true
          },
          factProvenance: typedConflicts.flatMap(conflict => conflict.factIds),
          validation: { status: "conflicted", reason: "multiple-current-values-for-functional-relation" }
        },
        knowledgeEvidence: {
          decision: "unknown",
          confidence: 0,
          reason: "conflicting-verified-graph-facts",
          level: "low"
        },
        method: "knowledge-graph-conflict"
      };
    }

    const composition = buildConnectedFactPaths(
      selectedFacts,
      conflictResolution.facts,
      relationRegistry,
      questionIntent
    );
    const answerFacts = composition.facts;
    const clauses = [];
    const used = [];
    const assertionRoles = {};
    if (context.deferRealization === true) {
      for (const fact of answerFacts) {
        if (!fact?.id || fact.status !== "verified") continue;
        used.push(fact);
        assertionRoles[fact.id] = composition.roles[fact.id] || "primary";
      }
    } else {
      for (const fact of answerFacts) {
        const objectText = await realizeGraphObject(fact.object, graph);
        if (!objectText) continue;
        const subjectNode = nodes.get(fact.subject.id) || fact.subject;
        const subjectName = subjectNode.name || "Сущность";
        const firstPerson = subjectNode.id === "semantic:assistant"
          || subjectNode.metadata?.perspective === "first_person";
        const predicate = String(fact.predicate || "");
        const realized = await realizeRelation(predicate, subjectName, objectText, firstPerson);
        if (!realized?.text) continue;
        clauses.push(realized.text);
        used.push(fact);
        assertionRoles[fact.id] = composition.roles[fact.id] || "primary";
      }
    }
    if ((!context.deferRealization && !clauses.length) || !used.length) return null;

    const uniqueFacts = [...new Map(used.map(fact => [fact.id, fact])).values()];
    const proofTree = {
      type: "and",
      truth: "true",
      reason: "all-selected-source-facts-are-verified",
      relevant_children: uniqueFacts.map((_, index) => index),
      children: uniqueFacts.map(fact => ({
        type: "atom",
        fact_id: fact.id,
        truth: "true",
        reason: "verified-graph-fact",
        evidence: {
          fact_id: fact.id,
          subject: fact.subject,
          predicate: fact.predicate,
          object: fact.object,
          value: fact.value,
          status: fact.status,
          confidence: fact.confidence,
          source: fact.source
        }
      }))
    };
    const logicalComposition = context.deferRealization === true
      ? null
      : await root.responseRealizer?.realizeLogicalProof(
        proofTree,
        realizeLogicAtom,
        { mode: "fact-composition" }
      );
    const hypothesisGroups = new Map();
    for (const item of groundedHypotheses) {
      const key = String(item.subjectNodeId) + ":" + String(item.predicate);
      if (!hypothesisGroups.has(key)) hypothesisGroups.set(key, []);
      hypothesisGroups.get(key).push(item);
    }
    const selectedHypothesisGroup = [...hypothesisGroups.values()]
      .sort((left, right) => right.length - left.length)[0] || [];
    const distinctConclusions = new Set(selectedHypothesisGroup.map(item => item.objectNodeId));
    const selectedHypotheses = selectedHypothesisGroup.slice(0, 3);
    const hypothesisBasisIds = [...new Set(selectedHypotheses.flatMap(item => item.basisFactIds))];
    const verifiedAnswerText = logicalComposition?.text || clauses.join(" ");
    const competingAlternatives = selectedHypotheses.length > 1 && distinctConclusions.size > 1;
    const verificationPlan = buildHypothesisVerificationPlan(selectedHypotheses);
    const hypothesisText = selectedHypotheses.length
      ? (competingAlternatives
        ? "Есть несколько альтернативных гипотез; имеющихся оснований недостаточно, чтобы выбрать одну: "
        : "Возможное объяснение, которое пока не подтверждено отдельно: ")
        + selectedHypotheses.map(item => {
          const details = [
            item.mechanism ? "Механизм по правилу: " + item.mechanism : "",
            item.scope ? "Область применимости: " + item.scope : "",
            item.conditions.length ? "Условия: " + item.conditions.join("; ") : "",
            item.exceptions.length ? "Исключения: " + item.exceptions.join("; ") : ""
          ].filter(Boolean);
          return item.text + (details.length ? " " + details.join(". ") + "." : "");
        }).join(" ")
        + (verificationPlan.followUpQuestions.length
          ? (verificationPlan.missingInformation.length
          ? " Для проверки нужно уточнить: " + verificationPlan.missingInformation.join("; ") + ". "
          : " Для проверки этой гипотезы ответь, пожалуйста: ")
          + verificationPlan.followUpQuestions[0]
          : "")
      : "";
    const answerText = [verifiedAnswerText, hypothesisText].filter(Boolean).join(" ");
    const answerProvenance = [...new Set([
      ...(logicalComposition?.factProvenance || uniqueFacts.map(fact => fact.id)),
      ...hypothesisBasisIds
    ])];
    return {
      entry: null,
      knowledgeAnswer: {
        ...(logicalComposition || {}),
        text: answerText,
        generated: true,
        generationMethod: logicalComposition
          ? "graph-facts-to-logical-and-realization"
          : "graph-compositional-fact-realization",
        questionType: questionIntent?.id || "graph-composition",
        knownParts: uniqueFacts.length,
        unknownParts: selectedHypotheses.length ? 1 : 0,
        partial: selectedHypotheses.length > 0,
        epistemicStatus: selectedHypotheses.length ? "hypothesis" : "verified",
        answerPlan: {
          ...(logicalComposition?.answerPlan || {}),
          type: "logical-proof",
          hypotheses: selectedHypotheses.map(item => ({
            text: item.text,
            inferenceType: item.inferenceType,
            basisFactIds: item.basisFactIds,
            limitations: item.limitations,
            mechanism: item.mechanism || null,
            scope: item.scope || null,
            conditions: item.conditions || [],
            exceptions: item.exceptions || [],
            verificationQuestion: item.verificationQuestion || null,
            verificationRequirements: item.verificationRequirements || [],
            derivedFactId: item.derivedFactId || null,
            derivationId: item.derivationId || null,
            verificationPromptId: item.verificationPromptId || null,
            alternativeGroup: competingAlternatives
              ? String(item.subjectNodeId) + ":" + String(item.predicate) : null
          })),
          verification: verificationPlan,
          deferredRealization: context.deferRealization === true,
          realizationMode: "fact-composition",
          assertions: uniqueFacts.map(fact => ({
            factId: fact.id,
            predicate: fact.predicate,
            subjectNodeId: fact.subject.id,
            objectNodeId: fact.object.id,
            role: assertionRoles[fact.id] || "primary"
          })),
          proofTree,
          paths: composition.paths
        },
        factProvenance: answerProvenance,
        validation: {
          status: "verified",
          reason: selectedHypotheses.length
            ? "verified-facts-with-separately-labeled-rule-grounded-hypotheses"
            : "logical-conjunction-grounded-in-current-verified-graph-facts",
          checkedAssertions: uniqueFacts.length
        },
        graphEvidence: {
          subjectNodeId: selectedHypotheses[0]?.subjectNodeId
            || selectedFacts[0]?.subject?.id
            || null,
          questionIntent: questionIntent?.id || null,
          primaryFactIds: selectedFacts.map(fact => fact.id),
          supportingFactIds: composition.supportingFactIds,
          matchedNodeIds: retrieval.matchedNodeIds || []
        }
      },
      knowledgeEvidence: {
        // Reliability score is an optional confidence estimate, not a gate for
        // using a logically true proof grounded in verified graph facts.
        decision: context.deferRealization === true
          ? (proofTree.truth === "true" && uniqueFacts.length ? "answer" : "unknown")
          : (logicalComposition?.answerPlan?.truth === "true"
            && logicalComposition?.validation?.status === "proof-tree-grounded" ? "answer" : "unknown"),
        confidence: logicalComposition?.reliability?.score ?? null,
        reason: questionIntent
          ? "verified-graph-proof-realized-for-question-intent"
          : "verified-graph-proof-realized",
        level: logicalComposition?.reliability?.reliability_label || "unknown"
      },
      method: "knowledge-graph-compositional-generation",
      graphSelectedFacts: uniqueFacts.map(fact => fact.id)
    };
  }
  async function searchDialogueClaims(question, limit = 5) {
    const response = await fetch("/api/assistant/dialogue-recall/search", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: String(question || "").slice(0, 420), limit })
    });
    if (!response.ok) throw new Error("Dialogue claim search failed: " + response.status);
    const result = await response.json();
    return Array.isArray(result.claims) ? result.claims : [];
  }

  async function findAnswer(question, knowledge, context = {}) {
    factReliabilityCache.clear();
    const parsedQuestionLogic = parseQuestionLogic(question);
    let proofTree = context.logicProofTree || null;
    let proofFormula = null;
    if (!proofTree) {
      const formulaCandidates = await retrieveFormulaCandidates(question);
      proofFormula = formulaCandidates.find(item => item?.evaluation?.explanation && Number(item.match_score || 0) >= 0.35) || null;
      proofTree = proofFormula?.evaluation?.explanation || null;
    }
    if (proofTree) {
      if (context.deferRealization === true) {
        const factIds = collectProofFactIds(proofTree);
        const proofTruth = proofFormula?.evaluation?.truth || proofTree.truth || "unknown";
        if (factIds.length && proofTruth !== "unknown") {
          return {
            entry: null,
            knowledgeAnswer: {
              text: "",
              generated: false,
              generationMethod: "deferred-logical-proof-realization",
              questionType: "logical-explanation",
              knownParts: factIds.length,
              unknownParts: proofTree.truth === "unknown" ? 1 : 0,
              partial: proofTree.truth === "unknown",
              factProvenance: factIds,
              answerPlan: {
                type: "logical-proof",
                deferredRealization: true,
                proofTree,
                formulaId: proofFormula?.id || null,
                logicalKey: proofFormula?.logical_key || null,
                formulaTruth: proofFormula?.evaluation?.truth || proofTree.truth || "unknown"
              }
            },
            knowledgeEvidence: {
              decision: "answer",
              confidence: null,
              reason: "logical-proof-preserved-for-content-first-realization",
              level: "unknown"
            },
            method: "logic-proof-content-planning"
          };
        }
      } else {
        const logicalAnswer = await root.responseRealizer?.realizeLogicalProof(
          proofTree,
          context.realizeLogicAtom || realizeLogicAtom
        );
        if (logicalAnswer && logicalAnswer.answerPlan?.truth !== "unknown") {
          return {
            entry: null,
            knowledgeAnswer: {
              ...logicalAnswer,
              answerPlan: {
                ...logicalAnswer.answerPlan,
                formulaId: proofFormula?.id || null,
                logicalKey: proofFormula?.logical_key || null,
                formulaTruth: proofFormula?.evaluation?.truth || logicalAnswer.answerPlan?.truth
              }
            },
            knowledgeEvidence: {
              decision: logicalAnswer.reliability?.score == null ? "unknown" : "answer",
              confidence: logicalAnswer.reliability?.score ?? 0,
              reason: "logical-proof-realized-from-source-facts-and-evidence-reliability",
              level: logicalAnswer.reliability?.reliability_label || "unknown"
            },
            method: "logic-proof-fact-realization"
          };
        }
      }
    }

    const graphRetrieval = await retrieveGraphCandidates(question, knowledge);
    if (graphRetrieval) {
      await applyVerifiedRulesToRetrievedFacts(graphRetrieval);
    }
    if (parsedQuestionLogic && countLogicAtoms(parsedQuestionLogic) > 1 && graphRetrieval?.graph?.facts?.length) {
      try {
        const relationRegistry = await loadRelationSemantics();
        const nodes = new Map((graphRetrieval.graph.nodes || []).map(node => [node.id, node]));
        const verifiedFacts = graphRetrieval.graph.facts.filter(fact =>
          fact.status === "verified" && fact.subject?.id && fact.object?.id
          && nodes.has(fact.subject.id) && nodes.has(fact.object.id)
        );
        const questionProof = await resolveQuestionLogic(parsedQuestionLogic, verifiedFacts, relationRegistry, context);
        const usedFacts = new Set(verifiedFacts.map(fact => fact.id));
        if (context.deferRealization === true) {
          const provenance = collectProofFactIds(questionProof);
          const grounded = provenance.length > 0 && provenance.every(id => usedFacts.has(id));
          if (grounded && questionProof.truth !== "unknown") {
            return {
              entry: null,
              knowledgeAnswer: {
                text: "",
                generated: false,
                generationMethod: "deferred-question-logic-realization",
                questionType: "logical-explanation",
                knownParts: provenance.length,
                unknownParts: questionProof.truth === "unknown" ? 1 : 0,
                partial: questionProof.truth === "unknown",
                factProvenance: provenance,
                answerPlan: {
                  type: "logical-proof", deferredRealization: true,
                  proofTree: questionProof, parsedQuestionLogic
                },
                argumentationMap: buildArgumentationMap({
                  factProvenance: provenance,
                  answerPlan: { proofTree: questionProof }
                }, graphRetrieval)
              },
              knowledgeEvidence: {
                decision: questionProof.truth === "true" || questionProof.truth === "false" ? "answer" : "unknown",
                confidence: null,
                reason: "question-connectives-resolved-from-verified-facts-before-realization",
                level: "unknown"
              },
              method: "question-logic-content-planning"
            };
          }
        } else {
          const proofAnswer = await root.responseRealizer?.realizeLogicalProof(questionProof, realizeLogicAtom);
          if (proofAnswer && proofAnswer.answerPlan?.truth !== "unknown") {
            const provenance = proofAnswer.factProvenance || [];
            const grounded = provenance.length > 0 && provenance.every(id => usedFacts.has(id));
            if (grounded) {
              return {
                entry: null,
                knowledgeAnswer: {
                  ...proofAnswer,
                  generationMethod: "question-logic-proof-from-verified-graph-facts",
                  answerPlan: { ...proofAnswer.answerPlan, parsedQuestionLogic, proofTree: questionProof },
                  argumentationMap: buildArgumentationMap({
                    ...proofAnswer, answerPlan: { ...proofAnswer.answerPlan, proofTree: questionProof }
                  }, graphRetrieval)
                },
                knowledgeEvidence: {
                  decision: proofAnswer.reliability?.score == null ? "unknown" : "answer",
                  confidence: proofAnswer.reliability?.score ?? 0,
                  reason: "question-connectives-resolved-through-verified-facts-and-evidence-reliability",
                  level: proofAnswer.reliability?.reliability_label || "unknown"
                },
                method: "question-logic-proof"
              };
            }
          }
        }
      } catch (error) {
        console.warn("[Knowcraft assistant] Question logic resolution unavailable:", error);
      reportDegraded(error, "question-logic-resolution");
      }
    }
    const graphAnswer = await buildGraphCandidateAnswer(question, graphRetrieval, context);
    if (graphAnswer) {
      if (graphAnswer.knowledgeAnswer) {
        graphAnswer.knowledgeAnswer.research = graphRetrieval?.research || null;
        graphAnswer.knowledgeAnswer.argumentationMap = buildArgumentationMap(
          graphAnswer.knowledgeAnswer, graphRetrieval
        );
      }
      return graphAnswer;
    }
    if (context.liveWorldRequested && context.deferRealization === true) {
      return {
        entry: null,
        knowledgeAnswer: {
          text: "",
          generated: false,
          generationMethod: "deferred-live-world-realization",
          questionType: "live-world-count",
          knownParts: 0,
          unknownParts: 0,
          partial: false,
          factProvenance: ["KnowcraftGameAgent.getVisibleResources"],
          answerPlan: {
            type: "live-world-snapshot",
            deferredRealization: true,
            snapshot: context.liveWorldSnapshot || null
          }
        },
        knowledgeEvidence: {
          decision: context.liveWorldSnapshot?.ready ? "answer" : "unknown",
          confidence: context.liveWorldSnapshot?.ready ? 1 : 0,
          reason: context.liveWorldSnapshot?.ready ? "live-runtime-snapshot-preserved-for-realization" : "live-runtime-snapshot-unavailable",
          level: context.liveWorldSnapshot?.ready ? "high" : "low"
        },
        method: "live-world-content-planning"
      };
    }
    const liveAnswer = context.liveWorldRequested
      ? await root.factRealizer?.buildLiveWorldAnswer(question, context.liveWorldSnapshot)
      : null;
    if (liveAnswer) {
      return {
        entry: null,
        knowledgeAnswer: liveAnswer,
        knowledgeEvidence: { decision: "answer", confidence: 1, reason: "live-runtime-fact", level: "high" },
        method: "fact-realizer-live-world"
      };
    }
    const countEntries=findCountQuestionEntries(question,knowledge);
    if(countEntries.length>1){
      return {
        entry:null,
        knowledgeAnswer:{
          text:"Ты спрашиваешь о количестве сразу нескольких объектов. Уточни, какой именно объект нужно посчитать.",
          knownParts:0,unknownParts:1,partial:false,generated:false,
          questionType:"entity-count"
        },
        knowledgeEvidence:{decision:"unknown",confidence:0,reason:"ambiguous-count-entities",level:"low"},
        method:"ambiguous-count-question"
      };
    }
    const countEntry=countEntries[0]||null;
    if(countEntry){
      if (context.deferRealization === true && countEntry.verification?.status === "verified") {
        return {
          entry: countEntry,
          knowledgeAnswer: {
            text: "",
            generated: false,
            generationMethod: "deferred-verified-entry-realization",
            questionType: "entity-count",
            knownParts: 0,
            unknownParts: 0,
            partial: false,
            factProvenance: [countEntry.id],
            answerPlan: { type: "verified-entry", deferredRealization: true, sourceEntryId: countEntry.id }
          },
          knowledgeEvidence: { decision: "answer", confidence: 1, reason: "verified-count-source-preserved-before-realization", level: "high" },
          method: "direct-count-content-planning"
        };
      }
      const countAnswer=await buildFactAnswer(question,countEntry,knowledge);
      if(countAnswer){
        countAnswer.generationMethod = "fact-realizer-verified-facts";
        const validation=validateGeneratedAnswer(countAnswer,knowledge,countEntry);
        if(validation.valid){
          return {
            entry:countEntry,
            knowledgeAnswer:countAnswer,
            knowledgeEvidence:{decision:"answer",confidence:1,reason:"verified-entity-count-fact",level:"high"},
            method:"direct-count-fact"
          };
        }
      }
      return {
        entry:countEntry,
        knowledgeAnswer:{
          text:"Я пока не знаю точное количество: в моей базе нет подтверждённого числового факта об этом объекте.",
          knownParts:0,unknownParts:1,partial:false,generated:false,
          questionType:"entity-count"
        },
        knowledgeEvidence:{decision:"unknown",confidence:0,reason:"missing-verified-count-fact",level:"low"},
        method:"count-fact-unavailable"
      };
    }
    const comparisonAnswer = buildConceptComparison(question, knowledge);
    if (comparisonAnswer) {
      const validation = validateGeneratedAnswer(comparisonAnswer, knowledge);
      if (!validation.valid) return null;
      return {
        entry: { id: "ontology-comparison", topic: "world-concepts", questions: [String(question || "")],
          keywords: ["сравнение понятий"], answer: "", verification: { status: "verified" } },
        knowledgeAnswer: { ...comparisonAnswer, generationMethod: "deferred-ontology-comparison" },
        knowledgeEvidence: { decision: "answer", confidence: 0.9,
          reason: "ontology-comparison-plan-grounded-in-paired-facts", level: "high" },
        method: "ontology-comparison"
      };
    }
    let result = null;
    if (typeof root.searchKnowledgeSemantically === "function") {
      try {
        result = await root.searchKnowledgeSemantically(question, knowledge);
      } catch (error) {
        console.warn("[Knowcraft assistant] Semantic search unavailable.", error);
      reportDegraded(error, "semantic-search");
      }
    }
    if (!result) {
      const lexical = root.searchKnowledge(question, knowledge);
      // Keyword-only retrieval is accepted only for a near-exact question match.
      if (lexical?.score >= 0.9) {
        result = {
          entry: lexical.entry,
          score: lexical.score,
          keywordScore: lexical.score,
          keywordAgreement: true,
          semanticScore: null,
          semanticMargin: null,
          conceptAgreement: false,
          method: "strict-keyword-only"
        };
      }
    }
    if (!result || result.entry?.verification?.status !== "verified") {
      try {
        const claims = await searchDialogueClaims(question, 5);
        const candidate = claims.find(item => Number(item.match_score || 0) >= 0.25
          && item.status === "unverified"
          && typeof item.source?.text === "string"
          && item.source.text.trim());
        if (candidate) {
          const original = candidate.source.text.trim();
          const deferred = context.deferRealization === true;
          const framedText = deferred ? "" : (root.factRealizer?.frameEpistemicClaim?.(
            original,
            { reliability_label: "unknown" },
            candidate.source
          ) || ("В одном из прошлых разговоров прозвучало: «" + original
            + "». Это сохранённое утверждение, но оно пока не подтверждено независимо."));
          return {
            entry: null,
            dialogueClaim: candidate,
            knowledgeAnswer: {
              text: framedText,
              generated: !deferred,
              unverified: true,
              epistemicStatus: "unverified-dialogue-claim",
              questionType: "recalled-dialogue-claim",
              factProvenance: [candidate.id],
              answerPlan: {
                type: "dialogue-claim",
                deferredRealization: deferred,
                epistemicStatus: "unverified",
                sourceText: original,
                sourceType: candidate.source?.type || "dialogue-user-claim",
                sourceRecordId: candidate.id,
                recordedAt: candidate.recorded_at || null
              }
            },
            knowledgeEvidence: {
              decision: "answer",
              confidence: 0,
              reason: "recalled-unverified-dialogue-claim",
              level: "unknown"
            },
            method: "dialogue-claim-recall"
          };
        }
      } catch (error) {
        console.warn("[Knowcraft assistant] Dialogue claim recall unavailable:", error);
      reportDegraded(error, "dialogue-claim-recall");
      }
    }
    if (!result) return null;
    if (result.entry && result.entry.verification?.status !== "verified") {
      const sourcedAnswer = await root.factRealizer?.buildKnowledgePartsAnswer?.(
        question, result.entry, knowledge
      );
      if (sourcedAnswer) {
        const validation = validateGeneratedAnswer(sourcedAnswer, knowledge, result.entry);
        if (validation.valid) {
          return {
            ...result,
            knowledgeAnswer: {
              ...sourcedAnswer,
              validation: { ...sourcedAnswer.validation, ...validation }
            },
            knowledgeEvidence: {
              decision: "answer",
              confidence: 0.9,
              reason: "answer-composed-from-verified-source-entries",
              level: "high"
            },
            method: "verified-source-knowledge-composition"
          };
        }
      }
    }
    const evidence = assessKnowledgeEvidence(result);
    if (context.deferRealization === true && result.entry.verification?.status === "verified"
      && evidence.decision === "answer") {
      return {
        ...result,
        knowledgeEvidence: evidence,
        knowledgeAnswer: {
          text: "",
          generated: false,
          generationMethod: "deferred-verified-entry-realization",
          questionType: "verified-knowledge-entry",
          knownParts: 0,
          unknownParts: 0,
          partial: false,
          factProvenance: [result.entry.id],
          answerPlan: {
            type: "verified-entry",
            deferredRealization: true,
            sourceEntryId: result.entry.id
          }
        }
      };
    }
    let answer = result.entry.verification?.status === "verified"
      ? await buildFactAnswer(question, result.entry, knowledge)
      : null;
    if (answer?.generated) answer.generationMethod = "fact-realizer-verified-facts";
    if (!answer || !String(answer.text || "").trim()) {
      answer = {
        text: "",
        knownParts: 0,
        unknownParts: 1,
        partial: false,
        generated: false,
        questionType: "unsupported-realization"
      };
    }
    const answerValidation = validateGeneratedAnswer(answer, knowledge, result.entry);
    if (!answerValidation.valid) {
      answer = {
        text: "",
        knownParts: 0,
        unknownParts: 1,
        partial: false,
        generated: false,
        questionType: "invalid-generated-answer",
        validation: { status: "unverified", reason: answerValidation.reason }
      };
    }
    const finalEvidence = String(answer.text || "").trim()
      ? evidence
      : { ...evidence, decision: "unknown", reason: "no-generated-answer", level: "low" };
    return { ...result, knowledgeEvidence: finalEvidence, knowledgeAnswer: answer };
  }

  async function realizePlannedAnswer(result, question, knowledge, communicativePlan = null) {
    const answer = result?.knowledgeAnswer || {};
    const plan = answer.answerPlan || {};
    if (plan.deferredRealization !== true) return null;

    if (plan.type === "conflicting-evidence") {
      const conflicts = Array.isArray(plan.conflicts) ? plan.conflicts : [];
      const thoughtConflicts = Array.isArray(communicativePlan?.content?.thought?.conflicts)
        ? communicativePlan.content.thought.conflicts : [];
      const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
      if (!conflicts.length || conflicts.length !== thoughtConflicts.length
        || communicativePlan?.grounding?.status !== "conflicted"
        || communicativePlan?.contextPolicy?.mayPresentAsFact !== false
        || communicativePlan?.contextPolicy?.requiresUncertaintyFraming !== true) return null;
      const expectedFactIds = [...new Set(conflicts.flatMap(item =>
        Array.isArray(item.factIds) ? item.factIds : []
      ))];
      const expectedConflictIds = [];
      for (const conflict of conflicts) {
        const claims = Array.isArray(conflict.claims) ? conflict.claims : [];
        const factIds = Array.isArray(conflict.factIds) ? conflict.factIds : [];
        const claimFactIds = claims.map(item => item.factId);
        const objectIds = new Set(claims.map(item => item.proposition?.object?.id));
        if (!conflict.id || !conflict.subjectNodeId || !conflict.predicate
          || claims.length < 2 || factIds.length !== claims.length
          || factIds.some(id => !provenance.includes(id))
          || factIds.some(id => !claimFactIds.includes(id))
          || claimFactIds.some(id => !factIds.includes(id))
          || objectIds.size < 2
          || claims.some(item => item.proposition?.factId !== item.factId
            || item.proposition?.subject?.id !== conflict.subjectNodeId
            || item.proposition?.predicate !== conflict.predicate)) return null;
        const thoughtConflict = thoughtConflicts.find(item => item.id === conflict.id);
        if (!thoughtConflict
          || JSON.stringify(thoughtConflict.factIds) !== JSON.stringify(conflict.factIds)
          || JSON.stringify(thoughtConflict.claims) !== JSON.stringify(conflict.claims)) return null;
        expectedConflictIds.push(conflict.id);
      }
      const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
      const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
      const realizedConflictIds = realized?.validation?.conflictIds || [];
      if (!realized?.text || realized.validation?.status !== "conflicting"
        || realizedFactIds.length !== expectedFactIds.length
        || expectedFactIds.some(id => !realizedFactIds.includes(id))
        || realizedConflictIds.length !== expectedConflictIds.length
        || expectedConflictIds.some(id => !realizedConflictIds.includes(id))) return null;
      return {
        ...realized,
        generated: true,
        generationMethod: "post-plan-gf-rgl-grounded-conflict-realization",
        questionType: answer.questionType || "conflicting-evidence",
        epistemicStatus: "conflicting",
        factProvenance: expectedFactIds,
        answerPlan: { ...plan, deferredRealization: false },
        validation: {
          status: "conflicted",
          reason: "conflicting-verified-claims-realized-without-selecting-a-winner",
          checkedAssertions: expectedFactIds.length
        }
      };
    }

    if (plan.type === "grounded-hypotheses") {
      const hypotheses = Array.isArray(plan.hypotheses) ? plan.hypotheses : [];
      const inferences = Array.isArray(communicativePlan?.content?.thought?.inferences)
        ? communicativePlan.content.thought.inferences : [];
      const provenance = Array.isArray(answer.factProvenance) ? answer.factProvenance : [];
      if (!hypotheses.length || hypotheses.length !== inferences.length
        || communicativePlan?.grounding?.status !== "hypothesis-grounded"
        || communicativePlan?.contextPolicy?.mayPresentAsFact !== false
        || communicativePlan?.contextPolicy?.requiresUncertaintyFraming !== true) return null;
      const expectedFactIds = [...new Set(hypotheses.flatMap(item =>
        Array.isArray(item.basisFactIds) ? item.basisFactIds : []
      ))];
      const expectedInferenceIds = [];
      for (const hypothesis of hypotheses) {
        if (!Array.isArray(hypothesis.basisFactIds) || !hypothesis.basisFactIds.length
          || !hypothesis.basisFactIds.every(id => provenance.includes(id))
          || (hypothesis.ruleFactId && (
            !hypothesis.ruleFactVerified
            || hypothesis.ruleFactSource?.channel !== "preloaded-knowledge"
            || hypothesis.ruleFactSource?.id !== hypothesis.ruleFactId
            || !provenance.includes(hypothesis.ruleFactId)
            || !hypothesis.basisFactIds.includes(hypothesis.ruleFactId)))
          || !hypothesis.derivedFactId
          || provenance.includes(hypothesis.derivedFactId)
          || hypothesis.proposition?.factId !== hypothesis.derivedFactId) return null;
        const inference = inferences.find(item =>
          item.derivedFactId === hypothesis.derivedFactId
          && item.status === "hypothesis"
          && item.proposition?.factId === hypothesis.derivedFactId);
        const hypothesisBasis = [...new Set(hypothesis.basisFactIds)];
        const inferenceBasis = [...new Set(inference?.basisFactIds || [])];
        if (!inference
          || inference.ruleFactId !== (hypothesis.ruleFactId || null)
          || inference.ruleFactVerified !== (hypothesis.ruleFactVerified === true)
          || JSON.stringify(inference.ruleFactSource) !== JSON.stringify(hypothesis.ruleFactSource || null)
          || inferenceBasis.length !== hypothesisBasis.length
          || hypothesisBasis.some(id => !inferenceBasis.includes(id))
          || inference.proposition?.predicate !== hypothesis.proposition.predicate
          || inference.proposition?.subject?.id !== hypothesis.proposition.subject?.id
          || inference.proposition?.object?.id !== hypothesis.proposition.object?.id
          || inference.proposition?.polarity !== hypothesis.proposition.polarity
          || JSON.stringify(inference.proposition) !== JSON.stringify(hypothesis.proposition)) return null;
        expectedInferenceIds.push(inference.id);
      }
      const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
      const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
      const realizedInferenceIds = realized?.validation?.inferenceIds || [];
      const expectedVerificationQuestion = (plan.verification?.followUpQuestions || [])
        .find(item => typeof item === "string" && item.trim()) || null;
      if (!realized?.text || realized.validation?.status !== "hypothesis"
        || realized.validation.verificationQuestion !== expectedVerificationQuestion
        || (expectedVerificationQuestion && !realized.text.includes(expectedVerificationQuestion))
        || realizedFactIds.length !== expectedFactIds.length
        || expectedFactIds.some(id => !realizedFactIds.includes(id))
        || realizedInferenceIds.length !== expectedInferenceIds.length
        || expectedInferenceIds.some(id => !realizedInferenceIds.includes(id))) return null;
      return {
        ...realized,
        generated: true,
        generationMethod: "post-plan-gf-rgl-grounded-hypothesis-realization",
        questionType: answer.questionType || "grounded-hypotheses",
        epistemicStatus: "hypothesis",
        factProvenance: expectedFactIds,
        answerPlan: { ...plan, deferredRealization: false },
        validation: {
          status: "hypothesis",
          reason: "typed-rule-conclusions-realized-with-verified-premises-and-explicit-uncertainty",
          checkedAssertions: expectedFactIds.length,
          verificationQuestion: expectedVerificationQuestion
        }
      };
    }

    if (plan.type === "logical-proof") {
      if (communicativePlan?.content?.propositionTree?.kind
        && communicativePlan.content.propositionCoverage?.complete === true
        && communicativePlan.grounding?.status === "verified"
        && communicativePlan.contextPolicy?.mayPresentAsFact === true) {
        const realized = await root.utterancePlanner?.realizePropositionTree?.(
          communicativePlan.content.propositionTree, communicativePlan
        );
        const expectedFactIds = new Set(
          communicativePlan.content.propositionCoverage.expectedFactIds || []
        );
        const realizedFactIds = Array.isArray(realized?.validation?.factIds)
          ? realized.validation.factIds : [];
        if (realized?.text && realizedFactIds.length
          && realizedFactIds.length === expectedFactIds.size
          && realizedFactIds.every(id => expectedFactIds.has(id))) {
          return {
            ...realized,
            generationMethod: "post-plan-gf-rgl-verified-proposition-realization",
            questionType: answer.questionType || "logical-proof",
            factProvenance: [...new Set(realizedFactIds)],
            answerPlan: { ...plan, deferredRealization: false },
            validation: {
              status: "verified",
              reason: "typed-propositions-realized-from-verified-proof-facts",
              checkedAssertions: realizedFactIds.length
            }
          };
        }
      }
      const thought = communicativePlan?.content?.thought;
      const discourse = communicativePlan?.content?.discoursePlan;
      const thoughtParts = Array.isArray(thought?.parts) ? thought.parts : [];
      const discourseSegments = Array.isArray(discourse?.segments) ? discourse.segments : [];
      const expectedThoughtFactIds = [...new Set(thoughtParts.flatMap(part =>
        Array.isArray(part.factIds) ? part.factIds : []
      ))];
      if (thought?.status === "fact-grounded"
        && thoughtParts.length > 0
        && discourseSegments.length === thoughtParts.length
        && expectedThoughtFactIds.length > 0
        && expectedThoughtFactIds.every(id =>
          communicativePlan.grounding?.factIds?.includes(id))
        && communicativePlan.grounding?.status === "verified"
        && communicativePlan.contextPolicy?.mayPresentAsFact === true
        && thoughtParts.every(part => part.epistemicStatus === "verified")) {
        const independentFactPlan = {
          ...communicativePlan,
          content: {
            ...communicativePlan.content,
            propositionTree: null
          }
        };
        const independentRealization = await root.utterancePlanner?.realizeCommunicativePlan?.(
          independentFactPlan
        );
        const realizedFactIds = Array.isArray(independentRealization?.validation?.factIds)
          ? [...new Set(independentRealization.validation.factIds)] : [];
        if (independentRealization?.text
          && realizedFactIds.length === expectedThoughtFactIds.length
          && expectedThoughtFactIds.every(id => realizedFactIds.includes(id))) {
          return {
            ...independentRealization,
            generationMethod: "post-plan-gf-rgl-independent-thought-realization",
            questionType: answer.questionType || "logical-proof",
            factProvenance: expectedThoughtFactIds,
            answerPlan: { ...plan, deferredRealization: false },
            validation: {
              status: "verified",
              reason: "independent-verified-facts-realized-without-asserting-unproven-logical-relations",
              checkedAssertions: expectedThoughtFactIds.length
            }
          };
        }
      }
      const realized = await root.responseRealizer?.realizeLogicalProof(
        plan.proofTree,
        realizeLogicAtom,
        { mode: plan.realizationMode || "logical-explanation" }
      );
      if (!realized?.text) return null;
      const expectedFactIds = new Set(Array.isArray(answer.factProvenance) ? answer.factProvenance : []);
      const realizedFactIds = Array.isArray(realized.factProvenance) ? realized.factProvenance : [];
      if (!realizedFactIds.length || realizedFactIds.some(id => !expectedFactIds.has(id))) return null;
      return {
        ...realized,
        generationMethod: "post-plan-logical-proof-realization",
        answerPlan: { ...realized.answerPlan, ...plan, deferredRealization: false },
        factProvenance: realizedFactIds
      };
    }

    if (plan.type === "verified-source-knowledge-parts") {
      const sourceParts = Array.isArray(plan.sourceParts) ? plan.sourceParts : [];
      const expectedFactIds = sourceParts.map(part =>
        part.sourceEntryId + ":knowledgeParts:" + part.partIndex
      );
      const selectedFactIds = [...new Set(communicativePlan?.content?.selectedFactIds || [])];
      const thought = communicativePlan?.content?.thought;
      const parts = Array.isArray(thought?.parts) ? thought.parts : [];
      const partFactIds = [...new Set(parts.flatMap(part =>
        Array.isArray(part.factIds) ? part.factIds : []
      ))];
      if (!sourceParts.length
        || sourceParts.some(part => typeof part.text !== "string" || !part.text.trim())
        || selectedFactIds.length !== expectedFactIds.length
        || expectedFactIds.some(id => !selectedFactIds.includes(id))
        || partFactIds.length !== expectedFactIds.length
        || expectedFactIds.some(id => !partFactIds.includes(id))
        || parts.length !== sourceParts.length
        || parts.some(part => part.epistemicStatus !== "verified"
          || part.proposition?.kind !== "source-text-proposition"
          || !part.proposition.factId
          || !part.factIds?.includes(part.proposition.factId))
        || communicativePlan?.grounding?.status !== "verified"
        || expectedFactIds.some(id => !communicativePlan.grounding?.factIds?.includes(id))
        || communicativePlan?.contextPolicy?.mayPresentAsFact !== true) return null;
      const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
      const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
      const expectedText = sourceParts.map(part => part.text.trim()).join(" ");
      if (!realized?.text
        || realized.validation?.status !== "source-text-preserved"
        || realized.text !== expectedText
        || realizedFactIds.length !== expectedFactIds.length
        || expectedFactIds.some(id => !realizedFactIds.includes(id))) return null;
      const candidateAnswer = {
        ...answer,
        ...realized,
        text: realized.text,
        generated: true,
        generationMethod: answer.generationMethod,
        questionType: "knowledge-parts",
        sourceEntryId: answer.sourceEntryId || result.entry?.id,
        knownParts: sourceParts.length,
        answerPlan: { ...plan, deferredRealization: false },
        factProvenance: expectedFactIds,
        validation: {
          ...(answer.validation || {}),
          status: "verified",
          checkedAssertions: expectedFactIds.length
        }
      };
      const validation = validateGeneratedAnswer(candidateAnswer, knowledge, result.entry);
      if (!validation.valid) return null;
      return {
        ...candidateAnswer,
        generationMethod: "post-plan-source-text-preservation",
        validation: { ...candidateAnswer.validation, ...validation, status: "verified" }
      };
    }
    if (plan.type === "verified-entry") {
      if (result.entry?.verification?.status !== "verified"
        || result.entry.id !== plan.sourceEntryId) return null;
      const selectedFactIds = [...new Set(
        communicativePlan?.content?.selectedFactIds || []
      )];
      if (selectedFactIds.length) {
        const allowedFactIds = new Set([
          ...(result.entry.atomicFacts || []).map(fact =>
            result.entry.id + ":atomicFacts:" + fact.id
          ),
          ...(Object.entries(result.entry.facts?.numericProperties || {}).flatMap(([key, fact]) => [
            result.entry.id + ":numericProperties:" + key,
            result.entry.id + ":numericProperties:" + (fact?.key || key)
          ])),
          ...(Object.keys(result.entry.facts?.derivedProperties || {}).map(key =>
            result.entry.id + ":derivedProperties:" + key
          )),
          ...(Object.keys(result.entry.facts?.derivedProperties || {}).map(key =>
            result.entry.id + ":derived:" + key
          )),
          ...(result.entry.facts?.name ? [result.entry.id + ":facts:name"] : [])
        ]);
        const thought = communicativePlan.content?.thought;
        const parts = Array.isArray(thought?.parts) ? thought.parts : [];
        const expectedPartFactIds = [...new Set(parts.flatMap(part =>
          Array.isArray(part.factIds) ? part.factIds : []
        ))];
        const selection = root.factRealizer?.selectVerifiedEntryPropositions?.(
          question, result.entry
        );
        const isDerivedMeasurement = selection?.kind === "verified-entry-derived-measurement";
        const expectedGroundingStatus = isDerivedMeasurement ? "derived" : "verified";
        const expectedMayPresentAsFact = !isDerivedMeasurement;
        if (thought?.status !== "fact-grounded"
          || !selection
          || selection.factIds.length !== selectedFactIds.length
          || selection.factIds.some(id => !selectedFactIds.includes(id))
          || !parts.length
          || parts.some(part => part.epistemicStatus
            !== (part.proposition?.epistemicStatus || "verified")
            || !part.proposition?.factId
            || !part.factIds?.includes(part.proposition.factId)
            || (part.proposition.epistemicStatus === "inferred"
              && (!part.proposition.ruleFactId
                || !Array.isArray(part.proposition.supportFactIds)
                || !part.proposition.supportFactIds.length
                || !part.proposition.supportFactIds.every(id => part.factIds.includes(id)))))
          || selectedFactIds.some(id => !allowedFactIds.has(id))
          || expectedPartFactIds.length !== selectedFactIds.length
          || selectedFactIds.some(id => !expectedPartFactIds.includes(id))
          || selectedFactIds.some(id => !communicativePlan.grounding?.factIds?.includes(id))
          || communicativePlan.grounding?.status !== expectedGroundingStatus
          || communicativePlan.contextPolicy?.mayPresentAsFact !== expectedMayPresentAsFact) {
          console.error("[Knowcraft assistant] Typed entry precheck failed:", JSON.stringify({
            selectionKind: selection?.kind, selectedFactIds, selectionFactIds: selection?.factIds,
            partFactIds: expectedPartFactIds, partStatuses: parts.map(part => part.epistemicStatus),
            grounding: communicativePlan.grounding?.status,
            mayPresentAsFact: communicativePlan.contextPolicy?.mayPresentAsFact,
            allowed: selectedFactIds.map(id => [id, allowedFactIds.has(id)])
          }));
          return null;
        }
        const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
        const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
        if (!realized?.text
          || realized.validation?.status !== "typed-syntax-realized"
          || realizedFactIds.length !== selectedFactIds.length
          || selectedFactIds.some(id => !realizedFactIds.includes(id))) {
          console.error("[Knowcraft assistant] Typed entry realization failed:", JSON.stringify({
            realized, selectedFactIds, realizedFactIds
          }));
          return null;
        }
        return {
          ...realized,
          generated: true,
          generationMethod: "post-plan-gf-rgl-verified-entry-fact-realization",
          questionType: answer.questionType || selection.kind,
          epistemicStatus: isDerivedMeasurement ? "derived" : "verified",
          factProvenance: selectedFactIds,
          answerPlan: { ...plan, deferredRealization: false },
          validation: {
            status: isDerivedMeasurement ? "derived" : "verified",
            reason: isDerivedMeasurement
              ? "numeric-measurement-derived-from-verified-premises-and-preloaded-rule"
              : "typed-propositions-realized-from-verified-entry",
            checkedAssertions: selectedFactIds.length
          }
        };
      }
      const realized = await buildFactAnswer(question, result.entry, knowledge);
      if (!realized?.text) return null;
      const validation = validateGeneratedAnswer(realized, knowledge, result.entry);
      if (!validation.valid) return null;
      return {
        ...realized,
        generationMethod: "post-plan-verified-entry-realization",
        validation: { ...realized.validation, ...validation },
        answerPlan: { ...realized.answerPlan, deferredRealization: false }
      };
    }

    if (plan.type === "live-world-snapshot") {
      const selection = root.factRealizer?.selectLiveWorldQuantityPropositions?.(
        question, plan.snapshot
      );
      const selectedFactIds = [...new Set(communicativePlan?.content?.selectedFactIds || [])];
      const expectedFactIds = [...new Set(selection?.factIds || [])];
      const thought = communicativePlan?.content?.thought;
      const parts = Array.isArray(thought?.parts) ? thought.parts : [];
      const partFactIds = [...new Set(parts.flatMap(part =>
        Array.isArray(part.factIds) ? part.factIds : []
      ))];
      if (!plan.snapshot?.ready || !selection || !expectedFactIds.length
        || selectedFactIds.length !== expectedFactIds.length
        || expectedFactIds.some(id => !selectedFactIds.includes(id))
        || partFactIds.length !== expectedFactIds.length
        || expectedFactIds.some(id => !partFactIds.includes(id))
        || parts.some(part => part.epistemicStatus !== "observed"
          || part.proposition?.kind !== "quantity-proposition"
          || !part.proposition.factId
          || !part.factIds?.includes(part.proposition.factId))
        || communicativePlan?.grounding?.status !== "runtime-observed"
        || expectedFactIds.some(id => !communicativePlan.grounding?.factIds?.includes(id))
        || communicativePlan?.contextPolicy?.mayPresentAsFact !== true) return null;
      const realized = await root.utterancePlanner?.realizeCommunicativePlan?.(communicativePlan);
      const realizedFactIds = [...new Set(realized?.validation?.factIds || [])];
      if (!realized?.text || realized.validation?.status !== "typed-syntax-realized"
        || realizedFactIds.length !== expectedFactIds.length
        || expectedFactIds.some(id => !realizedFactIds.includes(id))) return null;
      return {
        ...realized,
        generated: true,
        generationMethod: "post-plan-gf-rgl-live-world-quantity-realization",
        questionType: answer.questionType || "live-world-count",
        epistemicStatus: "observed",
        factProvenance: expectedFactIds,
        answerPlan: { ...plan, deferredRealization: false },
        validation: {
          status: "runtime-grounded",
          reason: "live-world-quantities-realized-from-current-game-observation",
          checkedAssertions: expectedFactIds.length,
          snapshotRevision: plan.snapshot.mapRevision ?? null
        }
      };
    }

    if (plan.type === "concept-comparison") {
      const validation = validateGeneratedAnswer(answer, knowledge);
      if (!validation.valid) return null;
      const realized = await root.utterancePlanner?.realizeConceptComparison?.(plan);
      if (!realized?.text) return null;
      return { ...realized, generated: true,
        generationMethod: "post-plan-gf-rgl-concept-comparison-realization",
        questionType: "concept-comparison", factProvenance: answer.factProvenance,
        answerPlan: { ...plan, deferredRealization: false },
        validation: { status: "verified", reason: validation.reason, checkedAssertions: validation.checkedAssertions } };
    }

    if (plan.type === "dialogue-claim") {
      const claim = result.dialogueClaim;
      const sourceText = String(claim?.source?.text || "").trim();
      if (!claim?.id || claim.id !== plan.sourceRecordId
        || claim.id !== answer.factProvenance?.[0]
        || !sourceText || sourceText !== plan.sourceText
        || (claim.source?.type || "dialogue-user-claim") !== plan.sourceType) return null;
      const text = root.factRealizer?.frameEpistemicClaim?.(
        sourceText,
        { reliability_label: "unknown" },
        claim.source
      );
      if (!text) return null;
      return {
        text,
        generated: true,
        generationMethod: "post-consent-dialogue-claim-framing",
        questionType: "recalled-dialogue-claim",
        unverified: true,
        epistemicStatus: "unverified-dialogue-claim",
        factProvenance: [claim.id],
        answerPlan: { ...plan, deferredRealization: false },
        validation: {
          status: "unverified",
          reason: "attributed-to-dialogue-source-not-independently-verified"
        }
      };
    }
    return null;
  }

  async function recordExplicitCausalClaim(claim, context = {}) {
    if (!claim || claim.predicate !== "causes"
      || claim.construction !== "explicit-event-event-active-causative") return null;
    const causeEvent = String(claim.causeEvent || "").trim();
    const effectEvent = String(claim.effectEvent || "").trim();
    const correctedText = String(context.correctedText || claim.sourceText || "").trim();
    if (!causeEvent || !effectEvent || !correctedText) {
      throw new TypeError("Explicit causal claim is missing event phrases or corrected source text.");
    }
    const response = await fetch("/api/knowledge-graph/causal-claims", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cause_event: causeEvent,
        effect_event: effectEvent,
        corrected_text: correctedText,
        turn_id: context.turnId == null ? null : String(context.turnId)
      })
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.detail || "Не удалось сохранить причинное утверждение в граф знаний.");
    }
    return response.json();
  }

  async function executeAlternativeResearchPlan(argumentation, options = {}) {
    const planGroups = Array.isArray(argumentation?.researchPlan) ? argumentation.researchPlan : [];
    if (!planGroups.length || typeof fetch !== "function") {
      return { attempted: false, reason: "no-alternative-research-plan", steps: [], discoveredFactIds: [] };
    }
    const steps = [];
    const discoveredFacts = new Map();
    const maxQueries = Math.min(8, Math.max(1, Number(options.maxQueries) || 8));
    const queryGraph = async query => {
      const response = await fetch("/api/knowledge-graph/query", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, limit: 40, depth: 2, include_unverified: false })
      });
      if (!response.ok) throw new Error("Alternative research query failed: " + response.status);
      return response.json();
    };
    const extractReferences = (fact, fields) => [...new Set(fields.flatMap(field => {
      const value = fact?.[field] ?? fact?.source?.[field] ?? fact?.context?.[field];
      return Array.isArray(value) ? value : value ? [value] : [];
    }).map(String))];
    const alternatives = (argumentation.alternativeExplanations || []).flatMap(group =>
      (group.alternatives || []).map(item => Object.assign(item, { effectEventId: group.effectEventId }))
    );
    for (const group of planGroups) {
      const queries = [...new Set((group.searchQueries || []).map(value => String(value || "").trim()).filter(Boolean))]
        .slice(0, maxQueries - steps.length);
      for (const query of queries) {
        if (steps.length >= maxQueries) break;
        const step = { scope: group.scope, effectEventId: group.effectEventId || null, query, status: "pending" };
        try {
          const incoming = await queryGraph(query);
          const verifiedFacts = (incoming.facts || []).filter(fact =>
            fact?.id && fact.status === "verified"
          );
          for (const fact of verifiedFacts) discoveredFacts.set(fact.id, fact);
          step.status = "completed";
          step.matchedNodeIds = (incoming.matched_nodes || []).map(node => node.id).filter(Boolean);
          step.discoveredFactIds = verifiedFacts.map(fact => fact.id);
          step.discoveredRelationIds = (incoming.relations || [])
            .filter(item => item?.id && item.status === "verified").map(item => item.id);
          step.note = "В результаты включены только verified-записи; само совпадение поискового запроса не считается поддержкой или опровержением.";
        } catch (error) {
          step.status = "failed";
          step.reason = String(error?.message || "query-failed");
        }
        steps.push(step);
      }
    }
    const evidenceFields = {
      support: ["supportsFactId", "supports_fact_id", "supportsFactIds", "supports_fact_ids"],
      refutation: ["refutesFactId", "refutes_fact_id", "refutesFactIds", "refutes_fact_ids"]
    };
    const assessments = [];
    for (const alternative of alternatives) {
      const support = [...(alternative.supportFactIds || [])], refutation = [...(alternative.refutationFactIds || [])], related = [];
      for (const fact of discoveredFacts.values()) {
        if (fact.id === alternative.factId) continue;
        const supports = extractReferences(fact, evidenceFields.support);
        const refutes = extractReferences(fact, evidenceFields.refutation);
        if (supports.includes(String(alternative.factId))) support.push(fact.id);
        if (refutes.includes(String(alternative.factId))) refutation.push(fact.id);
        const searchText = [fact.subject?.name, fact.object?.name, fact.predicate]
          .filter(Boolean).join(" ").toLocaleLowerCase("ru");
        if (searchText && (searchText.includes(String(alternative.causeLabel || "").toLocaleLowerCase("ru"))
          || searchText.includes(String(alternative.effectLabel || "").toLocaleLowerCase("ru")))) related.push(fact.id);
      }
      const status = support.length && refutation.length ? "supported-and-challenged"
        : support.length ? "explicit-support-found"
          : refutation.length ? "explicitly-challenged"
            : related.length ? "related-records-found-no-explicit-argument"
              : "no-explicit-argument-found-in-retrieved-results";
      assessments.push({
        alternativeFactId: alternative.factId,
        status,
        supportFactIds: [...new Set(support)],
        refutationFactIds: [...new Set(refutation)],
        relatedFactIds: related,
        searchedFactCount: discoveredFacts.size,
        note: "Поддержка и опровержение засчитываются только при явной ссылке найденного факта на ID причинного утверждения. Тематическая близость не является аргументом."
      });
    }
    const normalizeSource = value => String(value || "").trim().toLocaleLowerCase("ru")
      .replace(/^https?:\/\//u, "").split(/[/?#]/u, 1)[0].replace(/^www\./u, "");
    const retrievedPolarityContradictions = [];
    const retrievedFactList = [...discoveredFacts.values()];
    for (let index = 0; index < retrievedFactList.length; index++) {
      const left = retrievedFactList[index];
      for (let other = index + 1; other < retrievedFactList.length; other++) {
        const right = retrievedFactList[other];
        if (!left.subject?.id || left.subject.id !== right.subject?.id
          || !left.predicate || left.predicate !== right.predicate
          || !left.object?.id || left.object.id !== right.object?.id
          || !left.polarity || !right.polarity || left.polarity === right.polarity) continue;
        const originOf = fact => normalizeSource(
          fact.source?.origin || fact.source?.url || fact.source?.publisher
          || fact.context?.source_origin || ""
        );
        const leftOrigin = originOf(left), rightOrigin = originOf(right);
        retrievedPolarityContradictions.push({
          leftFactId: left.id,
          rightFactId: right.id,
          subjectId: left.subject.id,
          predicate: left.predicate,
          objectId: left.object.id,
          polarities: [left.polarity, right.polarity],
          declaredOrigins: [leftOrigin || null, rightOrigin || null],
          sourceRelation: !leftOrigin || !rightOrigin ? "origin-unknown"
            : leftOrigin === rightOrigin ? "same-declared-origin"
              : "different-declared-origins-independence-unverified",
          independenceEstablished: false,
          basis: "same-subject-predicate-object-with-opposing-explicit-polarity"
        });
      }
    }
    const evidenceFactIds = [...new Set([
      ...assessments.flatMap(item => [...item.supportFactIds, ...item.refutationFactIds]),
      ...retrievedPolarityContradictions.flatMap(item => [item.leftFactId, item.rightFactId])
    ])].slice(0, 24);
    const evidenceProfiles = await Promise.all(evidenceFactIds.map(async factId => {
      try {
        return { factId, ...(await loadFactEvidenceQuality(factId)) };
      } catch (error) {
        return { factId, quality: null, assessment: null, records: [],
          error: String(error?.message || "quality-profile-unavailable") };
      }
    }));
    const evidenceQualityByFact = new Map(evidenceProfiles.map(item => [item.factId, item]));
    const lineageValues = (record, keys) => keys.flatMap(key => {
      const value = record.source?.[key] ?? record.source?.lineage?.[key]
        ?? record.details?.[key] ?? record.details?.lineage?.[key];
      const values = Array.isArray(value) ? value : value ? [value] : [];
      return values.map(item => {
        if (typeof item === "string" || typeof item === "number") return String(item).trim();
        if (item && typeof item === "object") {
          return String(item.id || item.url || item.doi || item.identifier || item.name || "").trim();
        }
        return "";
      }).filter(Boolean);
    });
    const normalizeLineageRef = value => String(value || "").trim().toLocaleLowerCase("ru")
      .replace(/^https?:\/\//u, "").replace(/^www\./u, "").split(/[?#]/u, 1)[0]
      .replace(/\/$/u, "");
    const lineageIdentity = record => {
      const source = record.source || {};
      const details = record.details || {};
      const lineage = source.lineage || details.lineage || {};
      const canonical = [
        source.source_id, source.document_ref, source.doi, source.url,
        details.source_id, details.document_ref, details.doi, details.url,
        lineage.source_id, lineage.document_ref, lineage.doi, lineage.url
      ].find(value => typeof value === "string" && value.trim());
      return canonical ? normalizeLineageRef(canonical) : "";
    };
    const sourceLineageGraph = { version: 1, nodes: [], edges: [], comparisons: [] };
    const lineageNodeByKey = new Map();
    const lineageEdgeKeys = new Set();
    const addLineageNode = (key, type, label, metadata = {}) => {
      if (!key) return null;
      if (!lineageNodeByKey.has(key)) {
        const node = { id: key, type, label: String(label || key).slice(0, 240), ...metadata };
        lineageNodeByKey.set(key, node);
        sourceLineageGraph.nodes.push(node);
      }
      return lineageNodeByKey.get(key);
    };
    const addLineageEdge = (from, to, type, evidenceRecordId) => {
      if (!from || !to || from === to) return;
      const key = [from, to, type].join("|");
      if (lineageEdgeKeys.has(key)) return;
      lineageEdgeKeys.add(key);
      sourceLineageGraph.edges.push({ from, to, type, evidenceRecordId: evidenceRecordId || null });
    };
    for (const profile of evidenceProfiles) {
      for (const record of profile.records || []) {
        const evidenceKey = "evidence:" + record.id;
        const identity = lineageIdentity(record);
        const origin = normalizeSource(record.source?.origin || record.profile?.provenance?.origin);
        const sourceKey = identity ? "source:" + identity : origin ? "origin:" + origin : "";
        addLineageNode(evidenceKey, "evidence-record", record.id, {
          factId: profile.factId, assessmentStatus: record.assessmentStatus
        });
        if (sourceKey) {
          addLineageNode(sourceKey, identity ? "publication-or-document" : "declared-origin",
            identity || origin, { origin: origin || null });
          addLineageEdge(evidenceKey, sourceKey, "derived-from-source-record", record.id);
        }
        const citationRefs = lineageValues(record, [
          "cites", "cited_sources", "cited_source_ids", "references",
          "reference_ids", "derived_from", "primary_source_ids", "source_references",
          "citation_urls", "cited_urls", "cited_documents", "citation_dois",
          "primary_source", "primary_source_doi", "primary_source_dois", "derived_from_url"
        ]);
        const datasetRefs = lineageValues(record, [
          "dataset_id", "dataset_ids", "datasets", "data_source_id",
          "data_source_ids", "shared_dataset_ids", "study_id", "study_ids", "dataset", "data_sources", "dataset_url"
        ]);
        for (const reference of citationRefs) {
          const refKey = "source-ref:" + normalizeLineageRef(reference);
          addLineageNode(refKey, "referenced-source", reference);
          addLineageEdge(sourceKey || evidenceKey, refKey, "cites-or-derives-from", record.id);
        }
        for (const dataset of datasetRefs) {
          const datasetKey = "dataset:" + normalizeLineageRef(dataset);
          addLineageNode(datasetKey, "dataset-or-study", dataset);
          addLineageEdge(evidenceKey, datasetKey, "uses-dataset-or-study", record.id);
        }
      }
    }
    const lineageEvidence = evidenceProfiles.flatMap(profile => (profile.records || []).map(record => ({
      ...record, factId: profile.factId,
      identity: lineageIdentity(record),
      origin: normalizeSource(record.source?.origin || record.profile?.provenance?.origin),
      citations: lineageValues(record, [
        "cites", "cited_sources", "cited_source_ids", "references",
        "reference_ids", "derived_from", "primary_source_ids", "source_references"
      ]).map(normalizeLineageRef),
      datasets: lineageValues(record, [
        "dataset_id", "dataset_ids", "datasets", "data_source_id",
        "data_source_ids", "shared_dataset_ids", "study_id", "study_ids"
      ]).map(normalizeLineageRef)
    })));
    for (let i = 0; i < lineageEvidence.length; i++) {
      for (let j = i + 1; j < lineageEvidence.length; j++) {
        const left = lineageEvidence[i], right = lineageEvidence[j];
        const sharedCitations = left.citations.filter(value => right.citations.includes(value));
        const sharedDatasets = left.datasets.filter(value => right.datasets.includes(value));
        const citationDependency = Boolean(
          (left.identity && right.citations.includes(left.identity))
          || (right.identity && left.citations.includes(right.identity))
        );
        const sameIdentity = Boolean(left.identity && left.identity === right.identity);
        const sameOrigin = Boolean(left.origin && right.origin && left.origin === right.origin);
        const sharedGroup = Boolean(left.independenceGroup
          && left.independenceGroup === right.independenceGroup);
        const reasons = [];
        if (sameIdentity) reasons.push("same-publication-or-document");
        if (citationDependency) reasons.push("citation-or-derivation-dependency");
        if (sharedCitations.length) reasons.push("shared-referenced-source");
        if (sharedDatasets.length) reasons.push("shared-dataset-or-study");
        if (sameOrigin) reasons.push("same-declared-origin");
        if (sharedGroup) reasons.push("same-declared-independence-group");
        const dependent = reasons.some(reason => [
          "same-publication-or-document", "citation-or-derivation-dependency",
          "shared-referenced-source", "shared-dataset-or-study"
        ].includes(reason));
        sourceLineageGraph.comparisons.push({
          leftEvidenceRecordId: left.id, rightEvidenceRecordId: right.id,
          leftFactId: left.factId, rightFactId: right.factId,
          relationship: dependent ? "documented-dependency"
            : reasons.length ? "shared-origin-or-group-dependency-possible"
              : "lineage-unknown",
          reasons,
          sharedCitations, sharedDatasets,
          independenceEstablished: false,
          note: dependent
            ? "Общая публикация, явная ссылка или набор данных указывает на зависимость этих записей, но не оценивает истинность утверждения."
            : "Отсутствие найденной связи в метаданных не доказывает независимость источников."
        });
      }
    }
    sourceLineageGraph.nodes = sourceLineageGraph.nodes.slice(0, 240);
    const retainedLineageNodeIds = new Set(sourceLineageGraph.nodes.map(item => item.id));
    sourceLineageGraph.edges = sourceLineageGraph.edges
      .filter(item => retainedLineageNodeIds.has(item.from) && retainedLineageNodeIds.has(item.to))
      .slice(0, 480);
    sourceLineageGraph.comparisons = sourceLineageGraph.comparisons.slice(0, 120);
    const sourceReviews = assessments.map(assessment => {
      const linkedIds = [...new Set([...assessment.supportFactIds, ...assessment.refutationFactIds])];
      const records = linkedIds.flatMap(factId => {
        const profile = evidenceQualityByFact.get(factId);
        return (profile?.records || []).map(record => ({
          ...record, factId, sourceOrigin: normalizeSource(record.source?.origin || record.profile?.provenance?.origin),
          sourceIdentity: lineageIdentity(record),
          lineageRelationships: sourceLineageGraph.comparisons.filter(item =>
            item.leftEvidenceRecordId === record.id || item.rightEvidenceRecordId === record.id
          ),
          methodStatus: record.profile?.method?.status || "unknown",
          reproducibilityStatus: record.profile?.method?.reproducibility || "unknown",
          directness: record.profile?.directness?.status || "unknown",
          traceability: record.profile?.provenance?.status || "incomplete"
        }));
      });
      const accepted = records.filter(record => record.assessmentStatus === "accepted"
        && ["supports", "refutes"].includes(String(record.stance || "").toLowerCase()));
      const supportRecords = accepted.filter(record => String(record.stance).toLowerCase() === "supports");
      const refutationRecords = accepted.filter(record => String(record.stance).toLowerCase() === "refutes");
      const groupsFor = items => [...new Set(items.map(item => item.independenceGroup).filter(Boolean))];
      const originsFor = items => [...new Set(items.map(item => item.sourceOrigin).filter(Boolean))];
      const supportGroups = groupsFor(supportRecords), refutationGroups = groupsFor(refutationRecords);
      const allGroups = [...new Set([...supportGroups, ...refutationGroups])];
      const allOrigins = originsFor(accepted);
      const sameGroupOpposition = supportGroups.some(group => refutationGroups.includes(group));
      const sourceConflict = supportRecords.length && refutationRecords.length
        ? sameGroupOpposition ? "opposing-reports-within-declared-source-group"
          : allGroups.length > 1 ? "opposing-reports-across-declared-groups-independence-unverified"
            : "opposing-reports-independence-unknown"
        : "no-reviewed-cross-stance-conflict-found";
      const methodMissing = accepted.filter(item => item.methodStatus !== "specified").length;
      const reproducibilityMissing = accepted.filter(item => item.reproducibilityStatus !== "described").length;
      const directnessUnknown = accepted.filter(item => item.directness === "unknown").length;
      const untraceable = accepted.filter(item => item.traceability !== "traceable").length;
      const independence = allOrigins.length < 2
        ? allOrigins.length === 0 ? "origin-metadata-missing"
          : "single-declared-origin"
        : "multiple-declared-origins-independence-unverified";
      return {
        alternativeFactId: assessment.alternativeFactId,
        reviewedEvidenceFactIds: linkedIds,
        lineageEvidenceRecords: records.map(record => ({
          evidenceRecordId: record.id,
          factId: record.factId,
          sourceIdentity: record.sourceIdentity || null,
          sourceOrigin: record.sourceOrigin || null,
          lineageRelationships: record.lineageRelationships || []
        })),
        evidenceRecordCount: records.length,
        acceptedEvidenceRecordCount: accepted.length,
        pendingEvidenceRecordCount: records.filter(item => item.assessmentStatus === "pending").length,
        rejectedEvidenceRecordCount: records.filter(item => item.assessmentStatus === "rejected").length,
        conflict: {
          status: sourceConflict,
          supportSourceGroups: supportGroups,
          refutationSourceGroups: refutationGroups,
          independenceEstablished: false
        },
        sourceIndependence: {
          status: independence,
          declaredSourceGroupCount: allGroups.length,
          declaredOriginCount: allOrigins.length,
          origins: allOrigins,
          independenceEstablished: false,
          note: "Группы и происхождение взяты из заявленных метаданных; разные группы или домены сами по себе не доказывают независимость."
        },
        methodQuality: {
          specifiedCount: accepted.length - methodMissing,
          missingMethodCount: methodMissing,
          reproducibilityDescribedCount: accepted.length - reproducibilityMissing,
          missingReproducibilityCount: reproducibilityMissing,
          unknownDirectnessCount: directnessUnknown,
          incompleteTraceabilityCount: untraceable,
          limitations: [
            "Оцениваются только явно записанные метаданные метода и происхождения.",
            "Наличие описания метода не подтверждает корректность его применения.",
            "Неизвестные характеристики не трактуются как отрицательное свидетельство."
          ]
        },
        qualityProfilesUnavailable: evidenceProfiles.filter(item => item.error).map(item => ({
          factId: item.factId, reason: item.error
        }))
      };
    });
    const result = {
      attempted: true,
      queryCount: steps.length,
      steps,
      discoveredFactIds: [...discoveredFacts.keys()],
      assessments,
      sourceReviews,
      sourceLineageGraph,
      retrievedPolarityContradictions,
      evidenceQualityProfiles: evidenceProfiles.map(item => ({
        factId: item.factId,
        quality: item.quality || null,
        assessment: item.assessment || null,
        available: !item.error
      })),
      provenanceUnchanged: true,
      conclusionPromoted: false
    };
    argumentation.researchExecution = result;
    for (const assessment of assessments) {
      const alternative = alternatives.find(item => item.factId === assessment.alternativeFactId);
      if (alternative) {
        alternative.researchAssessment = assessment;
        alternative.researchStatus = assessment.status;
      }
    }
    for (const review of sourceReviews) {
      const alternative = alternatives.find(item => item.factId === review.alternativeFactId);
      if (alternative) alternative.sourceReview = review;
    }
    for (const group of argumentation.alternativeExplanations || []) {
      const groupAssessments = assessments.filter(item =>
        (group.alternatives || []).some(alternative => alternative.factId === item.alternativeFactId)
      );
      group.researchComparison = {
        searchedFactCount: discoveredFacts.size,
        explicitSupportCount: groupAssessments.filter(item => item.supportFactIds.length).length,
        explicitRefutationCount: groupAssessments.filter(item => item.refutationFactIds.length).length,
        relatedOnlyCount: groupAssessments.filter(item => item.status === "related-records-found-no-explicit-argument").length,
        sourceConflictCount: sourceReviews.filter(item =>
          (group.alternatives || []).some(alternative => alternative.factId === item.alternativeFactId)
          && item.conflict?.status !== "no-reviewed-cross-stance-conflict-found"
          && item.acceptedEvidenceRecordCount > 0
        ).length,
        methodMetadataGapCount: sourceReviews.filter(item =>
          (group.alternatives || []).some(alternative => alternative.factId === item.alternativeFactId)
          && (item.methodQuality?.missingMethodCount || item.methodQuality?.missingReproducibilityCount)
        ).length,
        independenceUnverifiedCount: sourceReviews.filter(item =>
          (group.alternatives || []).some(alternative => alternative.factId === item.alternativeFactId)
          && item.sourceIndependence?.independenceEstablished === false
        ).length,
        documentedDependencyPairCount: sourceLineageGraph.comparisons.filter(item =>
          item.relationship === "documented-dependency"
          && (group.alternatives || []).some(alternative =>
            [alternative.factId, ...(alternative.supportFactIds || []), ...(alternative.refutationFactIds || [])]
              .some(factId => factId === item.leftFactId || factId === item.rightFactId)
          )
        ).length,
        sharedDatasetPairCount: sourceLineageGraph.comparisons.filter(item =>
          item.sharedDatasets?.length
          && (group.alternatives || []).some(alternative =>
            [alternative.factId, ...(alternative.supportFactIds || []), ...(alternative.refutationFactIds || [])]
              .some(factId => factId === item.leftFactId || factId === item.rightFactId)
          )
        ).length,
        outcome: groupAssessments.some(item => item.supportFactIds.length || item.refutationFactIds.length)
          ? "reassessed-with-explicit-retrieved-links"
          : "no-explicit-argument-found-in-retrieved-results",
        note: "Повторная оценка ограничена найденными verified-записями и явными ссылками; отсутствие ссылки в результатах не доказывает отсутствие свидетельств в целом."
      };
    }
    return result;
  }

  root.knowledgeService = Object.freeze({
    recordExplicitCausalClaim,
    loadKnowledge,
    loadVerifiedLogicalRules,
    matchRelationalRule,
    claimNextVerificationPrompt,
    submitVerificationResponse,
    skipVerificationPrompt,
    loadVerificationPrompt,
    loadVerificationEvidenceSummary,
    loadFactEvidenceQuality,
    assessAnswerEvidenceQuality,
    researchArgumentationGaps,
    executeAlternativeResearchPlan,
    async saveArgumentationRevision(threadId, question, snapshot) {
      const response = await fetch("/api/knowledge-graph/argumentation/revisions", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ thread_id: threadId, question, snapshot })
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        throw new Error(detail.detail || "Не удалось сохранить историю аргументации.");
      }
      return response.json();
    },
    async loadArgumentationHistory(threadId, limit = 12) {
      if (!/^[a-f0-9]{16,64}$/.test(String(threadId || ""))) return [];
      const response = await fetch("/api/knowledge-graph/argumentation/history/"
        + encodeURIComponent(threadId) + "?limit=" + encodeURIComponent(limit), {
        credentials: "same-origin"
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        throw new Error(detail.detail || "Не удалось загрузить историю аргументации.");
      }
      const payload = await response.json();
      return Array.isArray(payload.revisions) ? payload.revisions : [];
    },
    searchDialogueClaims,
    loadSkillDefinitions,
    loadPlayerSkills,
    addSkillKnowledge,
    findAnswer,
    validateGeneratedAnswer,
    realizePlannedAnswer,
    buildFactAnswer,
    buildLogicExplanation(proofTree, realizeAtom, options) {
      return root.responseRealizer?.realizeLogicalProof(proofTree, realizeAtom, options) || Promise.resolve(null);
    },
    buildTopicSuggestions,
    inflectWord(lemma, features) {
      return root.morphologyEngine?.inflect(lemma, features) || Promise.resolve(null);
    },
    realizePhrase(parts) {
      return root.factRealizer?.realizePhrase(parts) || Promise.resolve("");
    },
    realizeCountedNoun(lemma, count, options) {
      return root.morphologyEngine?.realizeCountedNoun(lemma, count, options) || Promise.resolve(null);
    },
    evaluateLogic,
    getFactRegistry(knowledge) {
      return knowledge?.registry || root.knowledgeSchema?.buildRegistry(knowledge, knowledge?.ontology) || null;
    },
    getConcept(knowledge, conceptId) {
      const registry = knowledge?.registry || this.getFactRegistry(knowledge);
      return root.knowledgeSchema?.getConcept(registry, conceptId) || null;
    },
    findConcepts(knowledge, query) {
      const registry = knowledge?.registry || this.getFactRegistry(knowledge);
      return root.knowledgeSchema?.findConcepts(registry, query) || [];
    },
    getEntityFacts(knowledge, entityId, options) {
      const registry = knowledge?.registry || this.getFactRegistry(knowledge);
      return root.knowledgeSchema?.getEntityFacts(registry, entityId, options) || [];
    },
    compareEntities(knowledge, leftId, rightId) {
      const registry = knowledge?.registry || this.getFactRegistry(knowledge);
      return root.knowledgeSchema?.compareEntities(registry, leftId, rightId)
        || { found: false, shared: [], different: [], unknown: [] };
    },
    getRelatedConcepts(knowledge, conceptId, options) {
      const registry = knowledge?.registry || this.getFactRegistry(knowledge);
      return root.knowledgeSchema?.getRelatedConcepts(registry, conceptId, options) || [];
    },
    getEntityProfile(knowledge, entityId, options) {
      const registry = knowledge?.registry || this.getFactRegistry(knowledge);
      return root.knowledgeSchema?.getEntityProfile(registry, entityId, options) || null;
    },
    getConceptStatements(knowledge, conceptId, options) {
      const registry = knowledge?.registry || this.getFactRegistry(knowledge);
      return root.knowledgeSchema?.getConceptStatements(registry, conceptId, options) || [];
    },
    getConceptRelations(knowledge, conceptId, options) {
      const registry = knowledge?.registry || this.getFactRegistry(knowledge);
      return root.knowledgeSchema?.getConceptRelations(registry, conceptId, options) || [];
    }
  });
})();
