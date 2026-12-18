(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const patterns = [
    { intent: "greeting", words: ["привет", "здравствуй", "добрый день", "доброе утро", "хай"] },
    { intent: "thanks", words: ["спасибо", "благодарю", "спс"] },
    { intent: "identity", words: ["кто ты", "что ты умеешь", "что ты такое", "как тебя зовут"] }
  ];
  root.classifyIntent = function classifyIntent(value) {
    const text = String(value || "").toLocaleLowerCase("ru").trim().replace(/[!?.,]+/g, " ");
    for (const item of patterns) {
      if (item.words.some(word => text === word || text.startsWith(word + " "))) return item.intent;
    }
    return "question";
  };
})();