(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MAX_TURNS = 16, MAX_FACTS = 32, MAX_TEXT = 420;
  const turns = [];
  const facts = new Map();
  let currentTopic = null, sequence = 0;

  function clean(value) {
    return String(value || "").replace(/\\s+/g, " ").trim().slice(0, MAX_TEXT);
  }
  function normalize(value) {
    return clean(value).toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^\\p{L}\\p{N}-]+/gu, " ").trim().replace(/\\s+/g, " ");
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
      { kind: "goal", re: /\\b(?:я хочу|мне нужно|мне надо|планирую|моя цель|хочу научиться)\\b/i },
      { kind: "preference", re: /\\b(?:мне нравится|мне не нравится|предпочитаю|не хочу|не используй|давай без)\\b/i },
      { kind: "correction", re: /(?:^нет[, ]|\\bне так\\b|\\bя имел в виду\\b|\\bя имела в виду\\b|\\bисправь\\b|\\bна самом деле\\b)/i },
      { kind: "fact", re: /\\b(?:я уже|я умею|я не умею|у меня есть|я использую|я работаю с)\\b/i }
    ];
    const match = patterns.find(item => item.re.test(text));
    if (match) rememberFact(text, match.kind, match.kind === "correction" ? 1 : 0.82);
  }
  function addTurn(role, text, metadata = {}) {
    const value = clean(text);
    if (!value) return;
    turns.push({ role, text: value, topic: metadata.topic || null, timestamp: ++sequence });
    while (turns.length > MAX_TURNS) turns.shift();
    if (role === "user") extractUserFacts(value);
    if (metadata.topic) currentTopic = clean(metadata.topic);
  }
  function getContext(query = "") {
    const recent = turns.slice(-8);
    const lastUser = [...recent].reverse().find(turn => turn.role === "user");
    const relevantFacts = [...facts.values()].slice(-12);
    return {
      topic: currentTopic, recent, facts: relevantFacts, lastUserMessage: lastUser?.text || "",
      text: [
        currentTopic ? "Текущая тема: " + currentTopic : "",
        relevantFacts.length ? "Известные сведения: " + relevantFacts.map(item => "[" + item.kind + "] " + item.text).join(" | ") : "",
        recent.length ? "Последние реплики: " + recent.map(turn => (turn.role === "user" ? "Пользователь: " : "Комплекс: ") + turn.text).join(" | ") : "",
        query ? "Новый вопрос: " + clean(query) : ""
      ].filter(Boolean).join("\\n")
    };
  }
  function resolveFollowUp(query) {
    const context = getContext(), normalized = normalize(query);
    const refersBack = /^(а |и )?(он|она|оно|они|его|ее|их|это|этот|эта|эти|там|туда|так|почему|зачем|как|сколько|какой|какая|какие|что насчет|подробнее|а дальше)\\b/.test(normalized)
      || /^(а |и )?(первый|второй|третий|четвертый|последний|предыдущий)$/.test(normalized);
    if (normalized.length > 80 || !refersBack || (!context.topic && !context.lastUserMessage)) return null;
    return context;
  }
  root.conversationMemory = Object.freeze({
    addTurn, getContext, resolveFollowUp,
    setTopic(topic) { if (topic) currentTopic = clean(topic); },
    clear() { turns.length = 0; facts.clear(); currentTopic = null; }
  });
})();