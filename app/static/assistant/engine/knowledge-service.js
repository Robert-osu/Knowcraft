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

  const knowledgeAnswerPipeline = root.createKnowledgeAnswerPipeline({
    assessKnowledgeEvidence,
    parseQuestionLogic,
    countLogicAtoms,
    resolveQuestionLogic,
    collectProofFactIds,
    retrieveFormulaCandidates,
    realizeLogicAtom,
    applyVerifiedRulesToRetrievedFacts,
    buildArgumentationMap,
    retrieveGraphCandidates,
    buildGraphCandidateAnswer,
    loadRelationSemantics,
    reportDegraded
  });
  const {
    buildFactAnswer,
    buildTopicSuggestions,
    evaluateLogic,
    buildConceptComparison,
    validateGeneratedAnswer,
    findCountQuestionEntries,
    searchDialogueClaims,
    findAnswer,
    realizePlannedAnswer
  } = knowledgeAnswerPipeline;

  const knowledgeVerification = root.createKnowledgeVerification();
  const {
    claimNextVerificationPrompt,
    submitVerificationResponse,
    skipVerificationPrompt,
    loadVerificationEvidenceSummary,
    assessAnswerEvidenceQuality,
    loadFactEvidenceQuality,
    loadVerificationPrompt,
    assessKnowledgeEvidence
  } = knowledgeVerification;

  const knowledgeGraphReasoning = root.createKnowledgeGraphReasoning({
    loadRelationSemantics,
    reportDegraded
  });
  const {
    retrieveGraphCandidates,
    graphOutgoing,
    graphPart,
    realizeGraphPhrase,
    realizeGraphObject,
    normalizeQuestionText,
    dotProduct,
    loadQuestionIntentPrototypes,
    identifyQuestionIntent,
    scoreFactForIntent,
    selectFactsForQuestion,
    realizeRelation,
    resolveFactConflicts,
    buildConnectedFactPaths,
    buildGraphFactProofAtom,
    buildExplicitCausalAnswer,
    buildHypothesisVerificationPlan,
    buildArgumentationMap,
    researchArgumentationGaps,
    buildGraphCandidateAnswer
  } = knowledgeGraphReasoning;

  const knowledgeLogic = root.createKnowledgeLogic({
    selectFactsForQuestion,
    realizeRelation,
    loadVerifiedLogicalRules,
    reportDegraded,
    realizeGraphObject,
    matchRelationalRule
  });
  const {
    parseQuestionLogic,
    countLogicAtoms,
    resolveQuestionLogic,
    collectProofFactIds,
    retrieveFormulaCandidates,
    loadFactReliability,
    realizeLogicAtom,
    collectRuleFactReferences,
    buildRuleConclusionExpression,
    applyVerifiedRulesToRetrievedFacts
  } = knowledgeLogic;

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
