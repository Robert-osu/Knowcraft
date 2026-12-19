(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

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

  function isAssistantCapabilitiesRequest(question) {
    const phrase = String(question || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ")
      .trim()
      .replace(/\s+/g, " ");
    if (/^(а )?(что ты можешь рассказать|что можешь рассказать|о чем ты можешь рассказать|что ты знаешь|что ты умеешь|что ты можешь|чем ты можешь помочь|чем можешь помочь|какой помощи ты можешь оказать|какой помощи|какая помощь|какую помощь ты можешь оказать|какую помощь|в чем ты можешь помочь|в чем можешь помочь|с чем ты можешь помочь|с чем можешь помочь|чем именно ты можешь помочь|чем именно можешь помочь|какие у тебя возможности|какие темы ты знаешь)$/.test(phrase)) {
      return true;
    }
    return false;
  }

  async function matchesAssistantCapabilitiesRequest(question) {
    if (isAssistantCapabilitiesRequest(question)) return true;
    if (typeof root.analyzeRussianText !== "function") return false;
    try {
      const analysis = await root.analyzeRussianText(question);
      const normalized = String(analysis.normalizedText || "")
        .toLocaleLowerCase("ru").replace(/ё/g, "е")
        .replace(/[^а-яa-z0-9]+/gi, " ").trim().replace(/\s+/g, " ");
      // The noun is matched by lemma, so помощь/помощи/помощью share one route.
      // The interrogative is recognized as a grammatical family, not a form list.
      return /^(?:а )?(?:как[а-я]*|чем|в чем|с чем)(?: .*)?\bпомощь\b$/.test(normalized)
        || /^(?:а )?(?:чем|с чем|в чем)(?: ты)? (?:мочь|уметь)? ?(?:помочь|помогать)$/.test(normalized);
    } catch (error) {
      console.warn("[Knowcraft assistant] Capability morphology check unavailable:", error);
      return false;
    }
  }

  function buildAssistantCapabilitiesAnswer() {
    return "Я могу рассказать о Knowcraft и помочь разобраться в его механиках: исследовании мира, управлении роботом, добыче кристаллов и скал, сканировании, характеристиках, навыках и эволюции. Могу объяснять, как работают игровые системы, подсказывать команды для робота и отвечать на вопросы о твоём прогрессе. Также могу поддержать обычный разговор и помнить недавний контекст нашей беседы. Что из этого тебе интересно?";
  }

  function handleSmallTalk(intent, question, respond) {
    const replies = {
      greeting: "Привет! Можешь спросить меня о механиках Knowcraft или просто поболтать.",
      identity: "Я Комплекс — помощник проекта Knowcraft. Помогаю разбираться в игровых механиках и могу поддержать беседу.",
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

  root.dialogManager = Object.freeze({
    isConversationSummaryRequest,
    isSubstantiveConversationMessage,
    buildConversationSummary,
    isAssistantCapabilitiesRequest,
    matchesAssistantCapabilitiesRequest,
    buildAssistantCapabilitiesAnswer,
    handleSmallTalk
  });
})();