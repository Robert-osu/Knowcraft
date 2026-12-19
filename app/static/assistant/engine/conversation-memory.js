(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MAX_TURNS = 16, MAX_FACTS = 32, MAX_TEXT = 420;
  const turns = [];
  const facts = new Map();
  const onceKeys = new Set();
  let currentTopic = null, sequence = 0, lastAssistantAct = null;
  let knowledgeContext = null;

  function clean(value) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  }
  function normalize(value) {
    return clean(value).toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^\p{L}\p{N}-]+/gu, " ").trim().replace(/\s+/g, " ");
  }
  function rememberFact(text, kind, confidence) {
    const value = clean(text), key = normalize(value);
    if (!key || key.length < 5) return;
    facts.delete(key);
    facts.set(key, { text: value, kind, confidence, updatedAt: ++sequence });
    while (facts.size > MAX_FACTS) facts.delete(facts.keys().next().value);
  }
  function extractUserFacts(text) {
    const patterns = [
      { kind: "goal", re: /(?:я хочу|мне нужно|мне надо|планирую|моя цель|хочу научиться)/i },
      { kind: "preference", re: /(?:мне нравится|мне не нравится|предпочитаю|не хочу|не используй|давай без)/i },
      { kind: "correction", re: /(?:^нет[, ]|не так|я имел в виду|я имела в виду|исправь|на самом деле)/i },
      { kind: "fact", re: /(?:я уже|я умею|я не умею|у меня есть|я использую|я работаю с)/i }
    ];
    const match = patterns.find(item => item.re.test(text));
    if (match) rememberFact(text, match.kind, match.kind === "correction" ? 1 : 0.82);
  }
  function addTurn(role, text, metadata = {}) {
    const value = clean(text);
    if (!value) return;
    if (metadata.onceKey && onceKeys.has(metadata.onceKey)) return;
    if (metadata.onceKey) onceKeys.add(metadata.onceKey);
    // Loading/progress messages are not part of the meaningful conversation.
    if (role === "assistant" && /^(сейчас (определю|попробую)|приняла\. ищу|сохраняю текущие координаты|прокладываю путь|ищу точку)/i.test(value)) return;
    const turn = { role, text: value, topic: metadata.topic || null, timestamp: ++sequence };
    turns.push(turn);
    if (role === "assistant") {
      const act = metadata.act || (/можешь спросить|могу (подсказать|рассказать)|давай поговорим/i.test(value)
        ? "offer" : /\?\s*$/.test(value) ? "question" : "answer");
      lastAssistantAct = { act, text: value, topic: metadata.topic || currentTopic, timestamp: turn.timestamp };
    }
    while (turns.length > MAX_TURNS) turns.shift();
    if (role === "user") extractUserFacts(value);
    if (metadata.topic) currentTopic = clean(metadata.topic);
  }
  function getContext(query = "") {
    const recent = turns.slice(-8);
    const lastUser = [...recent].reverse().find(turn => turn.role === "user");
    const relevantFacts = [...facts.values()].slice(-12);
    return {
      topic: currentTopic, recent, facts: relevantFacts, lastUserMessage: lastUser?.text || "", lastAssistant: lastAssistantAct,
      text: [
        currentTopic ? "Текущая тема: " + currentTopic : "",
        relevantFacts.length ? "Известные сведения: " + relevantFacts.map(item => "[" + item.kind + "] " + item.text).join(" | ") : "",
        recent.length ? "Последние реплики: " + recent.map(turn => (turn.role === "user" ? "Пользователь: " : "Комплекс: ") + turn.text).join(" | ") : "",
        query ? "Новый вопрос: " + clean(query) : ""
      ].filter(Boolean).join("\n")
    };
  }
  function getSummary() {
    const userTurns = turns.filter(turn => turn.role === "user").slice(-8);
    const assistantTurns = turns.filter(turn => turn.role === "assistant").slice(-6);
    const meaningfulAssistant = assistantTurns.filter(turn =>
      !/^(привет!|всегда пожалуйста|я здесь и готова помочь|не совсем поняла|пока не нашла|не удалось обработать)/i.test(turn.text)
    );
    const uniqueUserTurns = [];
    const seen = new Set();
    for (const turn of userTurns) {
      const key = normalize(turn.text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      uniqueUserTurns.push(turn.text);
    }
    return {
      topic: currentTopic,
      userMessages: uniqueUserTurns.slice(-5),
      latestAnswer: meaningfulAssistant.at(-1)?.text || "",
      facts: [...facts.values()].slice(-8)
    };
  }

  function resolveAssistantReply(query) {
    const normalized = normalize(query);
    if (!lastAssistantAct || normalized.length > 100) return null;
    const asksForTopics = /^(а )?(о чем|про что)( еще)?$/.test(normalized)
      || /^(какие темы|о чем можно поговорить|что ты можешь рассказать)$/.test(normalized);
    if (lastAssistantAct.act === "offer" && asksForTopics) {
      return { type: "offer_reply", previous: lastAssistantAct, topic: lastAssistantAct.topic };
    }
    const shortFollowUp = /^(а )?(почему|зачем|как|каким образом|быстрее|медленнее|эффективнее|дольше|сколько|и что|что еще|а еще|а если|подробнее|расскажи подробнее|а дальше|что дальше)$/.test(normalized);
    if (shortFollowUp && (currentTopic || lastAssistantAct.topic)) {
      return { type: "follow_up", previous: lastAssistantAct, topic: currentTopic || lastAssistantAct.topic };
    }
    return null;
  }

  function resolveFollowUp(query) {
    const context = getContext(), normalized = normalize(query);
    const refersBack = /^(а |и )?(он|она|оно|они|его|ее|их|это|этот|эта|эти|там|туда|так)\b/.test(normalized)
      || /^(подробнее|расскажи подробнее|а подробнее|что насчет (него|нее|этого|этой|них)|а насчет (него|нее|этого|этой|них)|а почему так|почему так|а зачем так|что дальше|а дальше)$/.test(normalized)
      || /^(а |и )?(первый|второй|третий|четвертый|последний|предыдущий)$/.test(normalized);
    if (normalized.length > 80 || !refersBack || (!context.topic && !context.lastUserMessage)) return null;
    return context;
  }
  root.conversationMemory = Object.freeze({
    addTurn, getContext, getSummary, resolveFollowUp, resolveAssistantReply,
    setTopic(topic) { if (topic) currentTopic = clean(topic); },
    setKnowledgeContext(context) {
      knowledgeContext = context && typeof context === "object"
        ? { entryId: context.entryId || null, subject: clean(context.subject),
            items: Array.isArray(context.items) ? context.items.map(clean).filter(Boolean) : [] }
        : null;
    },
    getKnowledgeContext() {
      return knowledgeContext ? { ...knowledgeContext, items: [...knowledgeContext.items] } : null;
    },
    clear() { turns.length = 0; facts.clear(); onceKeys.clear(); currentTopic = null; lastAssistantAct = null; knowledgeContext = null; }
  });
})();