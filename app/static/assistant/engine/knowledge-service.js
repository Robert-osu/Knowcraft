// TODO(audit 2026-12-21): При передаче verified-фактов в речевой план сохранять
// происхождение и пределы проверки. Подтверждение в модели не равно абсолютной истине;
// различать наблюдение, сообщение, внесённое знание и вывод.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const knowledgeUrl = "/static/assistant/knowledge/knowledge-base.json?v=structured-facts-3-lighthouse";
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

  window.addEventListener("knowcraft:assistant-knowledge-updated", () => {
    // Runtime observations and verified graph rules can change independently
    // of the static knowledge file.
    knowledgePromise = null;
    logicalRulesPromise = null;
  });

  function loadKnowledge() {
    if (!knowledgePromise) {
      knowledgePromise = Promise.all([
        fetch(knowledgeUrl, { credentials: "same-origin" }).then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить базу знаний помощника.");
          return response.json();
        }),
        typeof root.loadGameOntology === "function" ? root.loadGameOntology() : Promise.resolve(null)
      ])
        .then(([data, ontology]) => {
          const enriched = root.agentAwareness?.augmentKnowledge(data) || data;
          return root.knowledgeSchema?.normalize(enriched, ontology) || enriched;
        })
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

  const knowledgeResearch = root.createKnowledgeResearch({
    loadFactEvidenceQuality
  });
  const {
    recordExplicitCausalClaim,
    executeAlternativeResearchPlan
  } = knowledgeResearch;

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
    clearFactReliabilityCache,
    realizeLogicAtom,
    collectRuleFactReferences,
    buildRuleConclusionExpression,
    applyVerifiedRulesToRetrievedFacts
  } = knowledgeLogic;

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
    reportDegraded,
    clearFactReliabilityCache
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
    realizePlannedAnswer,
    isAuthorizedRealizedUtterance
  } = knowledgeAnswerPipeline;

  root.knowledgeService = Object.freeze({
    recordExplicitCausalClaim,
    loadKnowledge,
    previewGraphCuration: (...args) => root.knowledgeGraphCuration.preview(...args),
    applySafeGraphCuration: (...args) => root.knowledgeGraphCuration.applySafe(...args),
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
    getAgentAwareness: () => root.agentAwareness?.getAgentKnowledge?.() || null,
    getAgentRuntimeSnapshot: () => root.agentAwareness?.getRuntimeSnapshot?.() || null,
    addAgentKnowledge: record => root.agentAwareness?.addKnowledge?.(record),
    getAgentThoughts: () => root.agentAwareness?.getThoughts?.() || [],
    getAgentGoals: () => root.agentAwareness?.getGoals?.() || [],
    proposeAgentAction: (action, args, rationale) => root.agentAwareness?.proposeAction?.(action, args, rationale),
    approveAgentAction: proposalId => root.agentAwareness?.approveAction?.(proposalId),
    rejectAgentAction: proposalId => root.agentAwareness?.rejectAction?.(proposalId),
    loadSkillDefinitions,
    loadPlayerSkills,
    addSkillKnowledge,
    findAnswer,
    validateGeneratedAnswer,
    realizePlannedAnswer,
    isAuthorizedRealizedUtterance,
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
