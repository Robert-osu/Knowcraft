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
  // A conservative Russian suffix stemmer lets different grammatical forms
  // meet without requiring every case/conjugation in the knowledge base.
  const suffixes = [
    "иями", "ями", "ами", "иями", "ого", "ему", "ому", "ыми", "ими",
    "ать", "ять", "ить", "еть", "уть", "ыть", "ать", "ять",
    "ался", "ялась", "ались", "илась", "ились", "ывать", "ивать",
    "ами", "ями", "ах", "ях", "ов", "ев", "ей", "ам", "ям",
    "ом", "ем", "ой", "ей", "ую", "юю", "ая", "яя", "ое", "ее",
    "ые", "ие", "ый", "ий", "ой", "ть", "ти", "ет", "ют", "ит",
    "ат", "ят", "им", "ите", "ете", "ишь", "ешь", "ла", "ли",
    "а", "я", "ы", "и", "у", "ю", "е", "о"
  ].sort((a, b) => b.length - a.length);

  function stem(token) {
    if (token.length < 5) return token;
    for (const suffix of suffixes) {
      // Do not collapse distinct Russian words to very short stems (for example,
      // "добывать" must not become "доб" via the "-ывать" ending).
      if (token.endsWith(suffix) && token.length - suffix.length >= 4) {
        return token.slice(0, -suffix.length);
      }
    }
    return token;
  }

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim().split(/\s+/)
      .filter(token => token.length > 2 && !stopWords.has(token));
  }

  function normalizePhrase(value) {
    return String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim().replace(/\s+/g, " ");
  }

  root.searchKnowledge = function searchKnowledge(question, knowledge) {
    const queryTokens = normalize(question);
    if (!queryTokens.length || !Array.isArray(knowledge?.entries)) return null;
    const expanded = new Set(queryTokens.map(stem));
    queryTokens.forEach(token => {
      expanded.add(stem(token));
      (synonyms[token] || []).forEach(word => expanded.add(stem(word)));
    });
    const normalizedQuestion = normalizePhrase(question);
    let best = null;
    for (const entry of knowledge.entries) {
      const questions = Array.isArray(entry.questions) ? entry.questions : [];
      const exactQuestionMatch = questions.some(item => normalizePhrase(item) === normalizedQuestion);
      const searchable = [...questions, ...(entry.keywords || [])].join(" ");
      const targetTokens = new Set(normalize(searchable).map(stem));
      let matches = 0;
      for (const token of expanded) if (targetTokens.has(token)) matches += 1;
      const coverage = matches / Math.max(1, queryTokens.length);
      const precision = matches / Math.max(1, Math.min(targetTokens.size, expanded.size));
      const score = Math.min(1, coverage * 0.72 + precision * 0.28);
      if (!best || score > best.score
        || (score === best.score && exactQuestionMatch && !best.exactQuestionMatch)) {
        best = { entry, score, exactQuestionMatch };
      }
    }
    return best && best.score > 0 ? best : null;
  };
})();