(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const patterns = [
    { intent: "greeting", words: ["привет", "здравствуй", "добрый день", "доброе утро", "хай"] },
    { intent: "thanks", words: ["спасибо", "благодарю", "спс"] },
    { intent: "identity", words: ["кто ты", "что ты умеешь", "что ты такое", "как тебя зовут"] },
    { intent: "continuation", words: ["дальше", "продолжай", "продолжить", "еще", "ещё", "другое", "другой", "другая", "не то", "повтори", "повторить"] }
  ];
  root.classifyIntent = function classifyIntent(value) {
    const text = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").replace(/[^\\p{L}\\p{N}]+/gu, " ").trim().replace(/\\s+/g, " ");
    for (const item of patterns) {
      if (item.words.some(word => text === word || text.startsWith(word + " "))) return item.intent;
    }
    return "question";
  };
})();