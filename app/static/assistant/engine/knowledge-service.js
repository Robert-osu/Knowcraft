(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const knowledgeUrl = "/static/assistant/knowledge/knowledge-base.json?v=ontology-3";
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
    const definitions = await loadSkillDefinitions();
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
    const entries = skills.map(skill => {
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
      knowledgePromise = fetch(knowledgeUrl, { credentials: "same-origin" })
        .then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить базу знаний помощника.");
          return response.json();
        })
        .catch(error => {
          knowledgePromise = null;
          throw error;
        });
    }
    return knowledgePromise;
  }

  async function findAnswer(question, knowledge) {
    if (typeof root.searchKnowledgeSemantically === "function") {
      try {
        const semanticResult = await root.searchKnowledgeSemantically(question, knowledge);
        if (semanticResult) return semanticResult;
        console.info("[Knowcraft assistant] Semantic search found no confident match; falling back to keyword search.");
      } catch (error) {
        console.warn("[Knowcraft assistant] Semantic search unavailable; using keyword search.", error);
      }
    }
    return root.searchKnowledge(question, knowledge);
  }

  root.knowledgeService = Object.freeze({
    loadKnowledge,
    loadPlayerSkills,
    addSkillKnowledge,
    findAnswer
  });
})();
