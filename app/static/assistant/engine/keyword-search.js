(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const synonyms = {
    копать: ["добывать", "добыча", "разрушать"],
    добывать: ["копать", "добыча", "ресурсы"],
    кристалл: ["кристаллы", "ресурсы"],
    двигать: ["движение", "управление", "ходить"],
    улучшить: ["эволюция", "развитие", "уровень"],
    сканер: ["сканирование", "сканировать"],
    добыть: ["добывать", "добыча"],
    добыча: ["добывать", "добыть"],
    кристаллы: ["кристалл"],
    ресурсы: ["ресурс"]
  };
  const stopWords = new Set(["как", "что", "мне", "я", "мой", "моя", "мои", "это", "этот", "эта", "эти", "для", "чтобы", "нужно", "надо", "можно", "ли", "не", "же", "а", "и", "в", "на", "по", "из", "с", "у", "к"]);
  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim().split(/\s+/).filter(token => token.length > 2 && !stopWords.has(token));
  }
  root.searchKnowledge = function searchKnowledge(question, knowledge) {
    const queryTokens = normalize(question);
    if (!queryTokens.length || !Array.isArray(knowledge?.entries)) return null;
    const expanded = new Set(queryTokens);
    queryTokens.forEach(token => (synonyms[token] || []).forEach(word => expanded.add(word)));
    let best = null;
    for (const entry of knowledge.entries) {
      const searchable = [...(entry.questions || []), ...(entry.keywords || [])].join(" ");
      const targetTokens = new Set(normalize(searchable));
      let matches = 0;
      for (const token of expanded) if (targetTokens.has(token)) matches += 1;
      const coverage = matches / Math.max(1, queryTokens.length);
      const precision = matches / Math.max(1, Math.min(targetTokens.size, expanded.size));
      const score = Math.min(1, coverage * 0.72 + precision * 0.28);
      if (!best || score > best.score) best = { entry, score };
    }
    return best;
  };
})();