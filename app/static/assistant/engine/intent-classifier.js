(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  // These are examples, not a second language model. E5 turns them into vectors
  // once per page session; the small prototype set stays in memory only.
  const examples = {
    gameplay: [
      "Как добывать ресурсы?",
      "Как копать камни и руду?",
      "Где найти кристаллы?",
      "Как работает сканирование?",
      "Как улучшить своего робота?",
      "Как строить сооружения?",
      "Как получить опыт за действия?",
      "Что делать с найденной рудой?"
    ],
    small_talk: [
      "Чё делаешь?",
      "Что ты делаешь сейчас?",
      "Чем занимаешься?",
      "Как дела?",
      "Как ты поживаешь?",
      "Ты тут? Просто хотел поговорить.",
      "Ты работаешь?",
      "Расскажи что-нибудь интересное."
    ],
    identity: [
      "Кто ты?",
      "Как тебя зовут?",
      "Что ты умеешь?",
      "Расскажи о себе.",
      "Для чего ты нужна?",
      "Как ты можешь мне помочь?"
    ],
    thanks: [
      "Спасибо!",
      "Большое спасибо.",
      "Благодарю тебя.",
      "Спасибо за помощь.",
      "Спасибки!",
      "Очень помогла, спасибо."
    ],
    greeting: [
      "Привет!",
      "Здравствуй!",
      "Доброе утро!",
      "Добрый вечер!",
      "Хай!",
      "Рад тебя видеть."
    ],
    continuation: [
      "Давай дальше.",
      "Продолжай, пожалуйста.",
      "Что дальше?",
      "Повтори предыдущий ответ.",
      "Покажи другой вариант.",
      "Расскажи подробнее."
    ],
    feedback: [
      "Это не то, что я спрашивал.",
      "Ты неправильно меня поняла.",
      "Я имел в виду другое.",
      "Ответ не подходит.",
      "Нет, не это.",
      "Ты меня не так поняла."
    ],
    command: [
      "Открой карту.",
      "Покажи мой инвентарь.",
      "Перейди к настройкам.",
      "Запусти игру.",
      "Открой меню.",
      "Поставь игру на паузу."
    ]
  };

  let prototypesPromise = null;

  function normalize(vector) {
    let squaredNorm = 0;
    for (const value of vector) squaredNorm += value * value;
    const norm = Math.sqrt(squaredNorm) || 1;
    return vector.map(value => value / norm);
  }

  function dot(a, b) {
    let score = 0;
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
      score += a[index] * b[index];
    }
    return score;
  }

  async function buildPrototypes() {
    if (prototypesPromise) return prototypesPromise;
    prototypesPromise = (async () => {
      if (typeof root.embedAssistantTexts !== "function") {
        throw new Error("Локальный модуль эмбеддингов ещё не загружен.");
      }

      const categories = Object.keys(examples);
      const phrases = categories.flatMap(category => examples[category]);
      const vectors = await root.embedAssistantTexts(phrases, "passage: ");
      let offset = 0;

      return categories.map(category => {
        const categoryVectors = vectors.slice(offset, offset + examples[category].length);
        offset += examples[category].length;

        const centroid = new Array(categoryVectors[0]?.length || 0).fill(0);
        for (const vector of categoryVectors) {
          for (let index = 0; index < centroid.length; index += 1) {
            centroid[index] += vector[index];
          }
        }
        return { intent: category, vector: normalize(centroid) };
      });
    })().catch(error => {
      prototypesPromise = null;
      throw error;
    });
    return prototypesPromise;
  }

  function normalizeText(value) {
    return String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^a-zа-я0-9]+/gi, " ")
      .trim()
      .replace(/\s+/g, " ");
  }

  // Damerau-Levenshtein distance: a single swapped pair ("приевт") counts
  // as one typo, while short words are deliberately excluded from fuzzy matching.
  function typoDistance(a, b, limit = 1) {
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    const rows = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = 0; i <= a.length; i += 1) rows[i][0] = i;
    for (let j = 0; j <= b.length; j += 1) rows[0][j] = j;

    for (let i = 1; i <= a.length; i += 1) {
      let rowMinimum = limit + 1;
      for (let j = 1; j <= b.length; j += 1) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let distance = Math.min(
          rows[i - 1][j] + 1,
          rows[i][j - 1] + 1,
          rows[i - 1][j - 1] + cost
        );
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          distance = Math.min(distance, rows[i - 2][j - 2] + 1);
        }
        rows[i][j] = distance;
        rowMinimum = Math.min(rowMinimum, distance);
      }
      if (rowMinimum > limit) return limit + 1;
    }
    return rows[a.length][b.length];
  }

  function matchesWithOneTypo(input, candidate) {
    const inputWords = input.split(" ");
    const candidateWords = candidate.split(" ");
    if (inputWords.length !== candidateWords.length) return false;

    let totalDistance = 0;
    for (let index = 0; index < inputWords.length; index += 1) {
      const actual = inputWords[index];
      const expected = candidateWords[index];
      if (actual === expected) continue;
      if (Math.min(actual.length, expected.length) < 4) return false;
      totalDistance += typoDistance(actual, expected, 1);
      if (totalDistance > 1) return false;
    }
    return totalDistance === 1;
  }

  // Short, unambiguous conversational phrases are handled deterministically.
  // This prevents the embedding model from confusing "кто ты" with a game question.
  const directPhrases = [
    { intent: "identity", phrases: ["кто ты", "кто ты такой", "кто ты такая", "как тебя зовут", "что ты умеешь", "расскажи о себе"] },
    { intent: "thanks", phrases: ["спасибо", "спс", "благодарю", "спасибо большое"] },
    { intent: "greeting", phrases: ["привет", "здравствуй", "здравствуйте", "хай", "доброе утро", "добрый день", "добрый вечер"] },
    { intent: "small_talk", phrases: ["че делаешь", "что делаешь", "чем занимаешься", "как дела", "как ты", "ты тут", "ты здесь", "ты работаешь"] },
    { intent: "continuation", phrases: ["дальше", "продолжай", "повтори", "давай дальше", "что дальше", "покажи другое"] },
    { intent: "feedback", phrases: ["не то", "неправильно", "я имел в виду другое", "ты не поняла"] }
  ];

  root.classifyIntent = async function classifyIntent(value) {
    const text = normalizeText(value);
    if (text.replace(/[^a-zа-я0-9]/gi, "").length < 3) {
      return { intent: "unknown", score: 0, margin: 0 };
    }

    for (const group of directPhrases) {
      if (group.phrases.some(phrase => text === phrase || text.startsWith(phrase + " "))) {
        return { intent: group.intent, score: 1, margin: 1, method: "phrase" };
      }
    }

    // Only a single, unambiguous typo in a known short phrase is corrected.
    // We classify the intent; the user's original message is never rewritten.
    for (const group of directPhrases) {
      if (group.phrases.some(phrase => matchesWithOneTypo(text, phrase))) {
        return { intent: group.intent, score: 0.95, margin: 0.95, method: "fuzzy-phrase" };
      }
    }

    const [queryVector, prototypes] = await Promise.all([
      root.embedAssistantTexts([text], "query: ").then(vectors => vectors[0]),
      buildPrototypes()
    ]);

    const ranked = prototypes.map(item => ({
      intent: item.intent,
      score: dot(queryVector, item.vector)
    })).sort((a, b) => b.score - a.score);

    const best = ranked[0];
    const second = ranked[1];
    const margin = second ? best.score - second.score : 1;

    // Conservative routing: uncertain messages never enter gameplay retrieval.
    const threshold = best.intent === "gameplay" ? 0.60 : 0.58;
    if (!best || best.score < threshold || margin < 0.025) {
      return { intent: "unknown", score: best?.score || 0, margin };
    }

    return { intent: best.intent, score: best.score, margin };
  };
})();
