(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const knowledgeUrl = "/static/assistant/knowledge/knowledge-base.json?v=ontology-10";
  const skillDefinitionsUrl = "/static/worlds/2d/evolution/shared/skills.json";
  let knowledgePromise = null;
  let skillDefinitionsPromise = null;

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

  function assessKnowledgeEvidence(result) {
    if (!result?.entry) return { decision: "unknown", confidence: 0, reason: "no-evidence" };
    const status = result.entry.verification?.status;
    if (status !== "verified" && !(status === "planned" && result.entry.plannedAnswer)) {
      return { decision: "unknown", confidence: 0, reason: "entry-not-source-verified" };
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

  function formatEvidenceAwareAnswer(entry) {
    const parts = Array.isArray(entry?.knowledgeParts) ? entry.knowledgeParts : [];
    if (!parts.length) return {
      text: String(entry?.answer || ""),
      knownParts: 1,
      unknownParts: 0,
      partial: false
    };
    const known = parts.filter(part => part?.status === "known" && String(part.text || "").trim());
    const unknown = parts.filter(part => part?.status === "unknown" && String(part.text || "").trim());
    const sections = [];
    if (known.length) sections.push("Что мне известно:\n" + known.map(part => "• " + part.text.trim()).join("\n"));
    if (unknown.length) sections.push("Чего я пока не знаю:\n" + unknown.map(part => "• " + part.text.trim()).join("\n"));
    return {
      text: sections.join("\n\n"),
      knownParts: known.length,
      unknownParts: unknown.length,
      partial: known.length > 0 && unknown.length > 0
    };
  }

  function buildFactAnswer(question, entry) {
    return root.factRealizer?.buildFactAnswer(question, entry) || null;
  }

  function evaluateLogic(facts, rules) {
    const records = Array.isArray(facts) ? facts
      : root.knowledgeSchema?.toLogicFacts(facts?.registry || facts) || [];
    return root.logicEngine?.evaluate(records, rules) || {
      facts: [], conclusions: [], conflicts: [], appliedRules: [], rejectedRules: [], complete: false
    };
  }

  async function findAnswer(question, knowledge) {
    let result = null;
    if (typeof root.searchKnowledgeSemantically === "function") {
      try {
        result = await root.searchKnowledgeSemantically(question, knowledge);
      } catch (error) {
        console.warn("[Knowcraft assistant] Semantic search unavailable.", error);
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
    if (!result) return null;
    const evidence = assessKnowledgeEvidence(result);
    const answer = result.entry.verification?.status === "planned"
      ? { text: result.entry.plannedAnswer, knownParts: 0, unknownParts: 1, partial: false }
      : (buildFactAnswer(question, result.entry) || formatEvidenceAwareAnswer(result.entry));
    return { ...result, knowledgeEvidence: evidence, knowledgeAnswer: answer };
  }

  root.knowledgeService = Object.freeze({
    loadKnowledge,
    loadPlayerSkills,
    addSkillKnowledge,
    findAnswer,
    buildFactAnswer,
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
    }
  });
})();
