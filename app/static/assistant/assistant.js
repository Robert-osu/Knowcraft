(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const knowledgeUrl = "/static/assistant/knowledge/knowledge-base.json?v=ontology-2";
  const identity = Object.freeze({ name: "Комплекс", projectName: "Knowcraft" });
  root.identity = identity;
  let knowledgePromise = null;
  let skillDefinitionsPromise = null;

  const skillDefinitionsUrl = "/static/worlds/2d/evolution/shared/skills.json";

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
  function isContextualFollowUp(value) {
    const text = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
    if (!text || text.length > 90) return false;
    return /^(?:а |и )?(?:первый|второй|третий|четвертый|последний|предыдущий)(?:й|ая|ое|ие)?$/.test(text)
      || /^(?:а |и )?(?:он|она|оно|они|его|ее|их|этот|эта|это|эти|там|туда|так)\b/.test(text)
      || /^(?:подробнее|расскажи подробнее|а подробнее|что насчет (?:него|нее|этого|этой|них)|а насчет (?:него|нее|этого|этой|них)|а почему так|почему так|а зачем так|что дальше|а дальше)$/.test(text);
  }

  function contextualizeQuestion(question, knowledge) {
    const context = root.conversationMemory?.getKnowledgeContext?.();
    if (!context) return question;
    const text = String(question || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
    let subject = context.subject || "";
    const ordinal = text.match(/\b(первый|второй|третий|четвертый|последний)\b/);
    if (ordinal && context.items?.length) {
      const index = ordinal[1] === "первый" ? 0
        : ordinal[1] === "второй" ? 1
        : ordinal[1] === "третий" ? 2
        : ordinal[1] === "четвертый" ? 3
        : context.items.length - 1;
      const selected = context.items[index];
      if (selected) subject = "навык " + selected;
    }
    if (!subject && context.entryId) {
      const previousEntry = knowledge.entries.find(entry => entry.id === context.entryId);
      subject = previousEntry?.topic || "";
    }
    if (!subject) return question;
    return String(question).trim() + " " + subject + " " + (subject.startsWith("навык ") ? "" : "тема ");
  }

  function rememberAnswer(result, skills) {
    if (!result?.entry) return;
    const entry = result.entry;
    const isOverview = entry.id === "player-skills-overview";
    const skillNames = Array.isArray(skills) ? skills.map(skill => String(skill.name || skill.id)) : [];
    const skillEntry = String(entry.id || "").startsWith("skill-");
    const matchedSkill = skillEntry
      ? skillNames.find(name => entry.questions?.some(question => question.includes(name))) || entry.answer?.split(".")[0]
      : null;
    root.conversationMemory?.setKnowledgeContext?.({
      entryId: entry.id,
      subject: matchedSkill ? "навык " + matchedSkill
        : ([...(entry.questions || []).slice(0, 2), ...(entry.keywords || []).slice(0, 3)].join(" ") || entry.topic || ""),
      items: isOverview ? skillNames : []
    });
    root.conversationMemory?.setTopic(matchedSkill ? "навык " + matchedSkill : entry.topic || entry.questions?.[0] || "Knowcraft");
  }

  let requestId = 0;
  let activeCommandTaskId = null;
  let activeCommandRequestId = null;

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

  let responseCollector = null;

  async function waitForCompoundTask(gameAgent, task, currentRequest) {
    if (!task?.taskId || typeof gameAgent.waitForIdle !== "function") return;
    await gameAgent.waitForIdle();
    if (currentRequest !== requestId) return;
  }

  function respond(text, options = {}) {
    const output = options.vary && typeof root.varyResponse === "function"
      ? root.varyResponse(text, options.key || "assistant")
      : text;
    if (responseCollector && responseCollector.requestId === requestId) {
      if (!/^(?:сейчас (?:определю|попробую)|сейчас попробую разобраться|прокладываю путь|приняла\. ищу|сохраняю текущие координаты|ищу точку)/i.test(output)) {
        responseCollector.answers.push(output);
      }
      return;
    }
    root.conversationMemory?.addTurn("assistant", output, { act: options.act, topic: options.topic });
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-message", { detail: { text: output } }));
  }

  function isConversationSummaryRequest(value) {
    const text = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
    return /(?:о чем я говорил|о чем мы говорили|что я обсуждал|что мы обсуждали|что обсуждали|напомни (?:мне )?(?:разговор|обсуждение|к чему пришли)|к чему мы пришли|что мы решили|что я спрашивал|что я спрашивала|напомни контекст|кратко перескажи (?:разговор|обсуждение))/.test(text);
  }

  function isSubstantiveConversationMessage(value) {
    const text = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
    if (!text || isConversationSummaryRequest(text)) return false;
    return !/^(?:о чем|про что|почему|зачем|как|подробнее|а подробнее|что дальше|а дальше|и что|а если)$/.test(text);
  }

  function buildConversationSummary() {
    const summary = root.conversationMemory?.getSummary?.();
    if (!summary) return "Пока мне нечего пересказать: в этой сессии ещё нет сохранённой истории разговора.";
    const messages = (summary.userMessages || []).filter(isSubstantiveConversationMessage);
    if (!messages.length) {
      return "Мы ещё не успели ничего обсудить. Можем поговорить о Knowcraft — например, об исследовании мира, добыче ресурсов, сканировании или развитии робота. Или можем выбрать любую другую тему. О чём тебе хотелось бы поговорить?";
    }
    const excerpts = messages.slice(-4).map(value => {
      const text = String(value).replace(/\s+/g, " ").trim();
      return text.length > 150 ? text.slice(0, 147) + "…" : text;
    });
    let answer = "Ты говорил о следующем: " + excerpts.join("; ") + ".";
    if (summary.topic) answer += " Основная тема последнего обсуждения — " + summary.topic + ".";
    if (summary.latestAnswer && /(?:решили|нужно|следующ|сдела|добав|исправ|реализ)/i.test(summary.latestAnswer)) {
      const conclusion = summary.latestAnswer.replace(/\s+/g, " ").trim();
      answer += " Последний зафиксированный вывод: " + (conclusion.length > 180 ? conclusion.slice(0, 177) + "…" : conclusion);
    }
    return answer;
  }

  function handleAssistantCapabilities(question) {
    const phrase = String(question || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ")
      .trim()
      .replace(/\s+/g, " ");
    return /^(а )?(что ты можешь рассказать|что можешь рассказать|о чем ты можешь рассказать|что ты знаешь|что ты умеешь|что ты можешь|чем ты можешь помочь|чем можешь помочь|какие у тебя возможности|какие темы ты знаешь)$/.test(phrase);
  }

  function buildAssistantCapabilitiesAnswer() {
    return "Я могу рассказать о Knowcraft и помочь разобраться в его механиках: исследовании мира, управлении роботом, добыче кристаллов и скал, сканировании, характеристиках, навыках и эволюции. Могу объяснять, как работают игровые системы, подсказывать команды для робота и отвечать на вопросы о твоём прогрессе. Также могу поддержать обычный разговор и помнить недавний контекст нашей беседы. Что из этого тебе интересно?";
  }

  function handleSmallTalk(intent, question) {
    const replies = {
      greeting: "Привет! Можешь спросить меня о механиках Knowcraft или просто поболтать.",
      identity: "Я " + identity.name + " — помощник проекта " + identity.projectName + ". Помогаю разбираться в игровых механиках и могу поддержать беседу.",
      player_identity: "Ты — игрок, который управляет роботом в мире Knowcraft. Робот — твой игровой персонаж: ты исследуешь территорию, добываешь ресурсы, развиваешь его и выбираешь направление эволюции. Я — Комплекс, твой виртуальный помощник.",
      thanks: "Всегда пожалуйста! Если появятся вопросы, я рядом.",
      small_talk: "Я здесь и готова помочь тебе разобраться с Knowcraft. А ещё могу поддержать беседу!",
      continuation: "Уточни, пожалуйста, что именно продолжить или показать вместо предыдущего ответа.",
      feedback: "Поняла. Давай уточним: что именно я поняла неправильно?"
    };
    if (!replies[intent]) return false;
    if (intent === "small_talk") {
      const phrase = String(question || "").toLocaleLowerCase("ru")
        .replace(/ё/g, "е")
        .replace(/[^а-яa-z0-9]+/gi, " ")
        .trim()
        .replace(/\s+/g, " ");
      if (/^(что|че|чо) (ты )?делаешь$/.test(phrase) || /^чем (ты )?занимаешься$/.test(phrase)) {
        respond("Сейчас я наблюдаю за твоими действиями в мире Knowcraft и готова подсказать, как добывать ресурсы, сканировать местность и развивать робота.");
        return true;
      }
      if (/^(?:че|чо|что) как дела$/.test(phrase) || /^(?:как дела|как у тебя дела|как дела у тебя|как делишки|как жизнь|как поживаешь)$/.test(phrase)) {
        respond("У меня всё хорошо! Я на связи, слежу за тем, что происходит в Knowcraft, и готова помочь. А у тебя как дела?");
        return true;
      }
    }
    respond(replies[intent], { vary: true, key: "smalltalk:" + intent });
    return true;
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

  function isStopCommand(value) {
    const text = String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ")
      .trim()
      .replace(/\s+/g, " ");
    return new Set([
      "стоп",
      "стоп робот",
      "стоп роботик",
      "остановись",
      "останови",
      "останови робота",
      "останови добычу",
      "останови копание",
      "отмени добычу",
      "перестань копать",
      "хватит копать",
      "прекрати добычу",
      "прекрати",
      "прекрати действия",
      "отмена",
      "отмени",
      "хватит"
    ]).has(text);
  }

  async function handleSingleQuestion(event) {
    const question = String(event.detail?.text || "").trim();
    if (!question) return;
    if (!event.detail?.compoundPart) root.conversationMemory?.addTurn("user", question);
    const currentRequest = Number.isInteger(event.detail?.requestId)
      ? event.detail.requestId
      : ++requestId;

    if (isConversationSummaryRequest(question)) {
      const summary = root.conversationMemory?.getSummary?.();
      const hasPriorMessages = (summary?.userMessages || []).some(isSubstantiveConversationMessage);
      respond(buildConversationSummary(), { act: hasPriorMessages ? "answer" : "offer" });
      return;
    }

    if (handleAssistantCapabilities(question)) {
      respond(buildAssistantCapabilitiesAnswer(), { act: "offer" });
      return;
    }

    const conversationalReply = root.conversationMemory?.resolveAssistantReply?.(question);
    if (conversationalReply?.type === "offer_reply") {
      respond("Можем поговорить о Knowcraft: например, о добыче ресурсов, сканировании, развитии робота, навыках или исследовании мира. Или можем обсудить что-нибудь вне игры — выбирай, что тебе интереснее.");
      return;
    }

    // Emergency stop is handled before typo correction and semantic inference:
    // it must remain available even if the embedding model is still loading.
    if (isStopCommand(question)) {
      const gameAgent = window.KnowcraftGameAgent;
      if (typeof gameAgent?.cancel !== "function") {
        respond("Команда остановки пока недоступна: игровой контроллер ещё не готов.");
        return;
      }
      try {
        activeCommandTaskId = null;
        activeCommandRequestId = null;
        await gameAgent.cancel();
        if (currentRequest !== requestId) return;
        respond("Остановила все текущие действия робота и дождалась выключения добычи.");
      } catch (error) {
        console.error("[Knowcraft assistant] Could not stop game agent:", error);
        respond("Не удалось остановить действия робота. Попробуй ещё раз.");
      }
      return;
    }

    if (isConversationSummaryRequest(question)) {
      respond(buildConversationSummary());
      return;
    }

    respond("Сейчас определю, о чём ты спрашиваешь…");
    try {
      const classification = await root.classifyIntent(question);
      if (currentRequest !== requestId) return;

      if (handleSmallTalk(classification.intent, classification.correctedText || question)) return;

      if (classification.intent === "ambiguous_action") {
        respond("Ты спрашиваешь, могу ли я это сделать, или поручаешь выполнить? Если хочешь, чтобы я начала, скажи команду прямо — например: «добудь кристалл».");
        return;
      }

      if (classification.intent === "command") {
        const gameAgent = window.KnowcraftGameAgent;
        const command = classification.command;
        if (!command || typeof gameAgent?.submitTask !== "function") {
          respond("Игровой исполнитель пока не готов. Попробуй повторить команду после загрузки мира.");
          return;
        }

        try {
          if (command.action === "save_location") {
            if (typeof gameAgent.saveLocation !== "function") {
              respond("Сохранение координат пока недоступно.");
              return;
            }
            const task = gameAgent.saveLocation(command.args?.name);
            activeCommandTaskId = task.taskId;
            activeCommandRequestId = currentRequest;
            respond("Сохраняю текущие координаты под именем «" + command.args.name + "»…");
            if (event.detail?.compoundPart) await waitForCompoundTask(gameAgent, task, currentRequest);
            return;
          }
          if (command.action === "move_to" || command.action === "go_to_location") {
            activeCommandTaskId = null;
            activeCommandRequestId = null;
            await gameAgent.cancel();
            if (currentRequest !== requestId) return;
            const task = gameAgent.submitTask(command.action, command.args || {});
            activeCommandTaskId = task.taskId;
            activeCommandRequestId = currentRequest;
            if (command.action === "move_to") {
              respond("Прокладываю путь к координатам " + command.args.x + ", " + command.args.y + "…");
            } else {
              respond("Ищу точку «" + command.args.name + "» и прокладываю маршрут…");
            }
            if (event.detail?.compoundPart) await waitForCompoundTask(gameAgent, task, currentRequest);
            return;
          }
          if (command.action === "mine") {
            if (typeof gameAgent.mineNearest !== "function") {
              respond("Команда добычи пока недоступна.");
              return;
            }
            // A new mining request replaces the previous autonomous task.
            // Cancel first so the old task cannot block the new one in the runtime queue.
            activeCommandTaskId = null;
            activeCommandRequestId = null;
            await gameAgent.cancel();
            if (currentRequest !== requestId) return;
            const task = gameAgent.mineNearest(command.args?.types || ["crystal", "rock"]);
            activeCommandTaskId = task.taskId;
            activeCommandRequestId = currentRequest;
            const target = command.args?.types || [];
            const targetLabel = target.length === 1
              ? (target[0] === "crystal" ? "кристалл" : "скалу")
              : "ближайшие ресурсы";
            respond("Приняла. Ищу " + targetLabel + " и начинаю добычу.");
            if (event.detail?.compoundPart) await waitForCompoundTask(gameAgent, task, currentRequest);
            return;
          }
          respond("Я распознала команду, но пока не умею выполнять это действие.");
        } catch (error) {
          console.error("[Knowcraft assistant] Game command failed:", error);
          respond("Не получилось запустить действие: " + (error?.message || "неизвестная ошибка"));
        }
        return;
      }

      const memoryContext = root.conversationMemory?.resolveFollowUp(classification.correctedText || question)
        || (conversationalReply?.type === "follow_up" ? root.conversationMemory?.getContext(question) : null);
      const contextualFollowUp = (isContextualFollowUp(classification.correctedText || question) && !!root.conversationMemory?.getKnowledgeContext?.()) || !!memoryContext;
      if (classification.intent !== "gameplay" && !contextualFollowUp) {
        respond("Не совсем поняла, что ты имеешь в виду. Можешь уточнить вопрос или связать его с механикой игры?");
        return;
      }

      respond("Сейчас попробую разобраться…");
      const baseKnowledge = await loadKnowledge();
      if (currentRequest !== requestId) return;
      let knowledge = baseKnowledge;
      try {
        const skills = await loadPlayerSkills();
        if (currentRequest !== requestId) return;
        knowledge = addSkillKnowledge(baseKnowledge, skills);
      } catch (error) {
        console.warn("[Knowcraft assistant] Could not load dynamic skill knowledge:", error);
      }
      const originalSearchQuestion = classification.correctedText || question;
      const contextualQuestion = contextualizeQuestion(originalSearchQuestion, knowledge);
      const memoryDetails = memoryContext
        ? [memoryContext.topic ? "Текущая тема: " + memoryContext.topic : "",
            memoryContext.facts.slice(-5).map(item => item.text).join(" "),
            memoryContext.recent.slice(-4).map(turn => turn.role + ": " + turn.text).join(" ")]
            .filter(Boolean).join(" ")
        : "";
      const searchQuestion = contextualFollowUp
        ? [contextualQuestion, memoryDetails].filter(Boolean).join(" Контекст диалога: ")
        : originalSearchQuestion;
      const result = await findAnswer(searchQuestion, knowledge);
      if (currentRequest !== requestId) return;

      if (!result || root.getConfidenceLevel(result.score) === "low") {
        respond("Пока не нашла точного ответа. Попробуй сформулировать вопрос иначе или уточни, о какой механике игры идёт речь.");
        return;
      }
      rememberAnswer(result, knowledge.entries.filter(entry => String(entry.id || "").startsWith("skill-")).map(entry => ({
        name: entry.answer?.split(".")[0] || entry.id.replace(/^skill-/, "")
      })));
      if (root.getConfidenceLevel(result.score) === "medium") {
        respond("Возможно, ты имеешь в виду тему «" + result.entry.topic + "». " + result.entry.answer, { vary: true, key: "knowledge:" + result.entry.id });
        return;
      }
      respond(result.entry.answer, { vary: true, key: "knowledge:" + result.entry.id });
    } catch (error) {
      console.error("[Knowcraft assistant]", error);
      if (currentRequest === requestId) {
        respond("Не удалось обработать сообщение. Попробуй ещё раз немного позже.");
      }
    }
  }

  function respondOutsideCollector(text, options = {}) {
    const collector = responseCollector;
    responseCollector = null;
    try {
      respond(text, options);
    } finally {
      responseCollector = collector;
    }
  }

  function respondForTask(taskRequestId, text) {
    if (taskRequestId != null && taskRequestId === requestId
      && responseCollector?.requestId === taskRequestId) {
      respond(text);
    } else {
      respondOutsideCollector(text);
    }
  }

  async function handleQuestion(event) {
    const question = String(event.detail?.text || "").trim();
    if (!question) return;
    const parts = root.splitCompoundQuestions?.(question) || [question];
    if (parts.length < 2) return handleSingleQuestion(event);

    const currentRequest = ++requestId;
    root.conversationMemory?.addTurn("user", question);
    const answers = [];

    for (let index = 0; index < parts.length; index += 1) {
      if (currentRequest !== requestId) return;
      const collector = { requestId: currentRequest, answers: [] };
      responseCollector = collector;
      try {
        await handleSingleQuestion({
          detail: { text: parts[index], compoundPart: true, requestId: currentRequest }
        });
      } finally {
        if (responseCollector === collector) responseCollector = null;
      }
      const answer = collector.answers.filter(Boolean).join(" ");
      answers.push(answer || "Не удалось получить ответ на этот вопрос.");
    }

    if (currentRequest !== requestId) return;
    const combined = answers.map((answer, index) => (index + 1) + ". " + answer).join("\n\n");
    respond(combined);
  }

  window.addEventListener("knowcraft:agent-status", event => {
    const status = event.detail || {};
    if (activeCommandTaskId == null) return;

    const result = status.lastResult;
    if (result?.taskId === activeCommandTaskId) {
      const taskRequestId = activeCommandRequestId;
      activeCommandTaskId = null;
      activeCommandRequestId = null;
      const details = result.result || {};
      if (result.action === "mine" && details.mined) {
        respondForTask(taskRequestId, "Готово! Ресурс добыт.");
      } else if ((result.action === "move_to" || result.action === "go_to_location") && details.reached) {
        // go_to_location wraps the movement result; inspect its nested destination
        // and stopping tile so saved blocked locations are reported accurately too.
        const movement = details.movement || details;
        const location = details.location;
        const destination = movement.destination || (location
          ? { x: location.tileX, y: location.tileY }
          : details.destination);
        const label = result.action === "go_to_location"
          ? "«" + (location?.name || "сохранённой точке") + "»"
          : destination.x + ", " + destination.y;
        const stoppingAt = movement.stoppingAt;
        const stoppedAdjacent = stoppingAt && destination
          && (stoppingAt.x !== destination.x || stoppingAt.y !== destination.y);

        if (stoppedAdjacent) {
          const actualPosition = stoppingAt.x + ", " + stoppingAt.y;
          respondForTask(taskRequestId, "Точка " + label + " занята или недоступна. Я подошла к ней и остановилась рядом, на координатах " + actualPosition + ".");
        } else {
          respondForTask(taskRequestId, "Я пришла к точке " + label + ".");
        }
      } else if (result.action === "save_location" && details.saved) {
        const point = details.location;
        respondForTask(taskRequestId, "Запомнила «" + point.name + "»: координаты " + point.tileX + ", " + point.tileY + ". Точка сохранена для этого мира.");
      } else {
        respondForTask(taskRequestId, "Действие завершилось, но я не смогла подтвердить результат.");
      }
      return;
    }

    const failure = status.lastError;
    if (failure?.taskId === activeCommandTaskId) {
      const taskRequestId = activeCommandRequestId;
      activeCommandTaskId = null;
      activeCommandRequestId = null;
      respondForTask(taskRequestId, "Не удалось выполнить команду: " + failure.message);
    }
  });

  window.addEventListener("knowcraft:agent-interrupted", () => {
    if (activeCommandTaskId == null) return;
    activeCommandTaskId = null;
    activeCommandRequestId = null;
    requestId += 1;
    respondOutsideCollector("Отменила своё действие — ты перехватил управление роботом.");
  });

  window.addEventListener("knowcraft:assistant-query", handleQuestion);
  root.ready = true;
})();
