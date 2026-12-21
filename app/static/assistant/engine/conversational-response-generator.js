(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  }

  // TRANSITIONAL LEGACY GENERATOR.
  // Do not add new canned replies, phrase tables, or question-pattern -> fixed-text
  // branches here. Replace this implementation with semantic response planning:
  // consume the corrected message's semantic representation, use graph-backed facts
  // when the utterance needs knowledge, construct an utterance plan, and realize it
  // through utterance-planner.js + syntax-generator.js (GF/RGL).
  // See docs/assistant-response-generation.md. Existing branches remain only until
  // that pipeline is implemented; they are not the target architecture.
  function generate(_question, _knowledge, _intent, _dialogueContext = null) {
    // Disabled compatibility API: canned conversational replies are not allowed.
    // Ordinary messages are handled by semantic-core -> knowledge-service ->
    // response-planner -> utterance/syntax realization.
    const legacyGenerator = () => {
    const q = normalize(question).replace(/[^а-яa-z0-9 ]/giu, " ").replace(/\s+/gu, " ").trim();
    let text = "";
    let questionType = "";
    let sourceEntryIds = [];
    if (intent === "ambiguous_action") {
      text = "Я поняла это как вопрос о возможности, а не как команду. Если хочешь поручить действие, сформулируй его прямо.";
      questionType = "capability-clarification";
    } else if (/^(?:привет|здравствуй|здравствуйте|хай|доброе утро|добрый день|добрый вечер)(?: комплекс)?$/u.test(q)) {
      text = "Привет! Я на связи. Что хочешь узнать?";
      questionType = "greeting";
    } else if (/^(?:спасибо|спс|благодарю|спасибо большое|очень помогла|очень помог)$/u.test(q)) {
      text = "Пожалуйста! Если понадобится, продолжим.";
      questionType = "thanks";
    } else if (/^(?:(?:что|че|чо) (?:ты )?)?(?:делаешь|делаеш|делешь|далешь)(?: сейчас)?(?: комплекс)?$/.test(q)
      || /^(?:чем (?:ты )?)?занимаешься(?: сейчас)?(?: комплекс)?$/.test(q)) {
      text = "Сейчас я обрабатываю твой вопрос и готова помочь с Knowcraft.";
      questionType = "current-activity";
    } else if (/^(?:как дела|как ты|как жизнь|как поживаешь|ты тут|ты здесь|ты работаешь|че дела|чо дела|че как|чё как)$/u.test(q)) {
      text = "Я на связи и готова продолжить разговор. Что обсудим?";
      questionType = "small-talk";
    } else if (/^(?:о чем поболтать|о чем поговорить|о чем можем поговорить|о чем можем поболтать|предложи темы|предложи тему|какие темы обсудим|какие темы ты знаешь)$/u.test(q)) {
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
        const label = labels[entry?.topic];
        const example = (entry?.questions || []).find(value => String(value || "").trim());
        if (entry?.verification?.status !== "verified" || !label || !example || seen.has(entry.topic)) continue;
        seen.add(entry.topic);
        topics.push({ label, example: String(example).trim(), id: entry.id });
      }
      if (topics.length) {
        text = "Можем обсудить:\n" + topics.slice(0, 6).map(item => "• " + item.label + " — например: «" + item.example + "»").join("\n");
        sourceEntryIds = topics.slice(0, 6).map(item => item.id);
      } else {
        text = "Пока в подтверждённой базе нет тем, которые я могу предложить.";
      }
      questionType = "topic-suggestions";
    } else if (/^(?:можешь ли ты|ты можешь|сможешь ли ты|умеешь ли ты)\b/u.test(q) && /\?$/u.test(String(question || "").trim())) {
      text = "Я поняла это как вопрос о возможности, а не как команду. Уточни, что именно ты хочешь узнать или поручить.";
      questionType = "capability-clarification";
    }
    if (!text && dialogueContext && (intent === "continuation" || intent === "feedback")) {
      const recent = Array.isArray(dialogueContext.recent) ? dialogueContext.recent : [];
      const previousAssistant = [...recent].reverse().find(turn => turn?.role === "assistant" && String(turn.text || "").trim());
      const previousUser = [...recent].reverse().find(turn => turn?.role === "user" && String(turn.text || "").trim());
      const topic = String(dialogueContext.topic || "").trim();
      if (previousAssistant || previousUser || topic) {
        const followUp = /^(?:а )?(?:подробнее|расскажи подробнее|почему|зачем|как|что дальше|а дальше|и что|что еще|а еще|а если)$/u.test(q);
        const refersToPrevious = /^(?:а )?(?:он|она|оно|они|это|этот|эта|эти|так|там|туда|его|ее|их)\b/u.test(q);
        if (followUp || refersToPrevious) {
          const subject = topic ? "теме «" + topic + "»" : "нашему предыдущему разговору";
          text = "Мы продолжаем разговор о " + subject + ". Я учту предыдущие реплики, но не буду додумывать недостающие факты. Уточни, какую часть разобрать дальше?";
          questionType = "contextual-follow-up";
        }
      }
    }
    if (!text) return null;
    return {
      text,
      generated: true,
      generationMethod: "conversational-response-generator",
      questionType,
      knownParts: sourceEntryIds.length,
      unknownParts: 0,
      partial: false,
      sourceEntryIds,
      factProvenance: sourceEntryIds,
      validation: { status: "conversational", reason: questionType === "contextual-follow-up"
        ? "recent-dialogue-context"
        : "dialogue-intent-and-verified-topic-index" }
    };
    };
    return null;
  }


  root.conversationalResponseGenerator = Object.freeze({ generate });
})();
