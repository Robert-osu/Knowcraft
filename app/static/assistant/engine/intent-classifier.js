(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const patterns = [
    { intent: "greeting", words: ["привет", "здравствуй", "добрый день", "доброе утро", "хай"] },
    { intent: "thanks", words: ["спасибо", "благодарю", "спс"] },
    { intent: "identity", words: ["кто ты", "что ты умеешь", "что ты такое", "как тебя зовут"] },
    { intent: "continuation", words: ["дальше", "что дальше", "и дальше", "а дальше", "продолжай", "продолжить", "еще", "другое", "другой", "другая", "не то", "повтори", "повторить", "покажи другое", "давай другое", "что-нибудь другое"] }
  ];
  root.classifyIntent = function classifyIntent(value) {
    const text = String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^A-Za-zА-Яа-яЁё0-9]+/g, " ")
      .trim()
      .replace(/\\s+/g, " ");
    for (const item of patterns) {
      if (item.words.some(word => text === word)) return item.intent;
    }
    return "question";
  };
})();