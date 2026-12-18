(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const DICTIONARY_URL = "/static/assistant/knowledge/frequency-dictionary-ru.txt";
  const MAX_DICTIONARY_WORDS = 40000;
  const MIN_WORD_LENGTH = 3;
  const MAX_CORRECTIONS_PER_MESSAGE = 2;

  let dictionaryPromise = null;

  // Small conversational/game vocabulary supplements the frequency list.
  // These are valid words, not typo-to-word mappings.
  const supplementalWords = [
    "помоги", "помогите", "пожалуйста", "подскажи", "объясни",
    "покажи", "повтори", "продолжай", "привет", "здравствуйте",
    "сканируй", "сканирование", "сканировать", "робот", "робота",
    // Knowcraft resource names and their common grammatical forms.
    "скала", "скалы", "скалу", "скале", "скалой", "скалою", "скал",
    "скалами", "скалах", "скалка",
    "кристалл", "кристалла", "кристаллу", "кристаллом", "кристалле",
    "кристаллы", "кристаллов", "кристаллам", "кристаллами", "кристаллах",
    // Mining verbs used in player commands.
    "добудь", "добудьте", "добуду", "добудет", "добудем",
    "добыть", "добывай", "добывайте", "добываю", "добывает",
    "добываем", "добывать", "добыча", "добычи", "добычу",
    "ресурсы", "добывать", "инвентарь",
    "эволюция", "грузоподъемность", "грузоподъемности",
    "делаешь", "делаю", "делает", "делаем", "делаете", "делают",
    "занимаешься", "занимаюсь", "занимается", "занимаемся", "занимаетесь",
    "поживаешь", "работаешь", "думаешь", "говоришь", "отвечаешь",
    "сейчас", "сегодня", "зачем", "почему", "какой", "какая", "какое"
  ];

  function normalizeWord(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
  }

  function deleteVariants(word) {
    const variants = new Set([word]);
    for (let index = 0; index < word.length; index += 1) {
      variants.add(word.slice(0, index) + word.slice(index + 1));
    }
    return variants;
  }

  // Damerau-Levenshtein distance, capped at two edits.
  function editDistance(a, b, limit = 2) {
    if (a === b) return 0;
    if (Math.abs(a.length - b.length) > limit) return limit + 1;

    const rows = Array.from({ length: a.length + 1 }, () =>
      new Array(b.length + 1).fill(0)
    );
    for (let i = 0; i <= a.length; i += 1) rows[i][0] = i;
    for (let j = 0; j <= b.length; j += 1) rows[0][j] = j;

    for (let i = 1; i <= a.length; i += 1) {
      let rowMinimum = limit + 1;
      for (let j = 1; j <= b.length; j += 1) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let value = Math.min(
          rows[i - 1][j] + 1,
          rows[i][j - 1] + 1,
          rows[i - 1][j - 1] + cost
        );
        if (i > 1 && j > 1 &&
            a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          value = Math.min(value, rows[i - 2][j - 2] + 1);
        }
        rows[i][j] = value;
        rowMinimum = Math.min(rowMinimum, value);
      }
      if (rowMinimum > limit) return limit + 1;
    }
    return rows[a.length][b.length];
  }

  function addIndexEntry(index, signature, word) {
    let bucket = index.get(signature);
    if (!bucket) {
      bucket = [];
      index.set(signature, bucket);
    }
    bucket.push(word);
  }

  async function loadDictionary() {
    if (!dictionaryPromise) {
      dictionaryPromise = fetch(DICTIONARY_URL, {
        credentials: "same-origin",
        cache: "force-cache"
      }).then(response => {
        if (!response.ok) throw new Error("Не удалось загрузить русский словарь.");
        return response.text();
      }).then(source => {
        const frequencies = new Map();
        const deleteIndex = new Map();
        const fallbackWords = [];

        for (const line of source.split(/\r?\n/)) {
          const match = line.trim().match(/^([а-яё]+)\s+(\d+)$/i);
          if (!match) continue;
          const word = normalizeWord(match[1]);
          const frequency = Number(match[2]);
          if (word.length < 2 || frequencies.has(word)) continue;

          frequencies.set(word, frequency);
          if (fallbackWords.length < 4000) fallbackWords.push(word);
          for (const signature of deleteVariants(word)) {
            addIndexEntry(deleteIndex, signature, word);
          }
          if (frequencies.size >= MAX_DICTIONARY_WORDS) break;
        }

        for (const rawWord of supplementalWords) {
          const word = normalizeWord(rawWord);
          if (!frequencies.has(word)) {
            frequencies.set(word, 50000);
            fallbackWords.push(word);
            for (const signature of deleteVariants(word)) {
              addIndexEntry(deleteIndex, signature, word);
            }
          }
        }

        return { frequencies, deleteIndex, fallbackWords };
      }).catch(error => {
        dictionaryPromise = null;
        throw error;
      });
    }
    return dictionaryPromise;
  }

  function preserveCase(original, corrected) {
    if (original === original.toLocaleUpperCase("ru")) {
      return corrected.toLocaleUpperCase("ru");
    }
    if (original[0] === original[0]?.toLocaleUpperCase("ru")) {
      return corrected[0].toLocaleUpperCase("ru") + corrected.slice(1);
    }
    return corrected;
  }

  function chooseCandidate(word, candidates, frequencies, maxDistance) {
    const ranked = [];
    for (const candidate of candidates) {
      if (candidate === word) continue;
      // For very short tokens, insertion/deletion candidates are often
      // unrelated common words (e.g. "от" for the typo "чот").
      // Keep candidate length stable and correct substitutions/transpositions.
      if (word.length <= 3 && candidate.length !== word.length) continue;
      const distance = editDistance(word, candidate, maxDistance);
      if (distance < 1 || distance > maxDistance) continue;
      ranked.push({
        word: candidate,
        distance,
        frequency: frequencies.get(candidate) || 0
      });
    }
    ranked.sort((a, b) =>
      a.distance - b.distance || b.frequency - a.frequency
    );

    const best = ranked[0];
    if (!best) return null;

    // Distance 1 is safe with a modest frequency floor. Distance 2 is
    // deliberately stricter to avoid changing names and valid rare words.
    const minimumFrequency = word.length <= 3 ? 100000 : (best.distance === 1 ? 500 : 10000);
    const requiredRatio = word.length <= 3 ? 10 : (best.distance === 1 ? 1.8 : 6);
    if (best.frequency < minimumFrequency) return null;

    const runnerUp = ranked.slice(1).find(item => item.distance === best.distance);
    if (runnerUp && runnerUp.word !== best.word &&
        best.frequency < runnerUp.frequency * requiredRatio) {
      return null;
    }
    return best;
  }

  function correctWord(rawWord, dictionary) {
    const word = normalizeWord(rawWord);
    if (word.length < MIN_WORD_LENGTH || dictionary.frequencies.has(word)) return null;

    const candidates = new Set();
    for (const signature of deleteVariants(word)) {
      const bucket = dictionary.deleteIndex.get(signature);
      if (bucket) {
        for (const candidate of bucket) candidates.add(candidate);
      }
    }

    let best = chooseCandidate(word, candidates, dictionary.frequencies, 1);
    if (!best && word.length >= 6) {
      // A bounded scan handles common two-character mistakes without
      // constructing the much larger full edit-distance-2 SymSpell index.
      for (const candidate of dictionary.fallbackWords) candidates.add(candidate);
      best = chooseCandidate(word, candidates, dictionary.frequencies, 2);
    }
    return best ? preserveCase(rawWord, best.word) : null;
  }

  root.correctAssistantText = async function correctAssistantText(value) {
    const original = String(value || "");
    try {
      const dictionary = await loadDictionary();
      let corrections = 0;
      const changes = [];

      const correctedText = original.replace(/[А-Яа-яЁё]{3,}/giu, rawWord => {
        if (corrections >= MAX_CORRECTIONS_PER_MESSAGE) return rawWord;
        const corrected = correctWord(rawWord, dictionary);
        if (!corrected || normalizeWord(corrected) === normalizeWord(rawWord)) {
          return rawWord;
        }
        corrections += 1;
        changes.push({ from: rawWord, to: corrected });
        return corrected;
      });

      return { text: correctedText, corrections: changes };
    } catch (error) {
      console.warn("[Knowcraft assistant] Typo correction unavailable.", error);
      return { text: original, corrections: [] };
    }
  };

  root.typoCorrectionReady = true;
})();
