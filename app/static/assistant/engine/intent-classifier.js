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

  root.classifyIntent = async function classifyIntent(value) {
    const text = String(value || "").trim();
    if (text.replace(/[^A-Za-zА-Яа-яЁё0-9]/g, "").length < 3) {
      return { intent: "unknown", score: 0, margin: 0 };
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
