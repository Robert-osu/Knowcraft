(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const DICTIONARY_URL = "/static/assistant/knowledge/frequency-dictionary-ru.txt";
  const MAX_DICTIONARY_WORDS = 40000;
  const MIN_WORD_LENGTH = 3;
  const MAX_CORRECTIONS_PER_MESSAGE = 2;
  const MAX_EDIT_DISTANCE = 2;

  let dictionaryPromise = null;

  // Project vocabulary is kept separate from the general frequency dictionary.
  const supplementalWords = [
    "помоги", "помогите", "пожалуйста", "подскажи", "объясни",
    "покажи", "повтори", "продолжай", "привет", "здравствуйте",
    "сканируй", "сканирование", "сканировать", "робот", "робота",
    "скала", "скалы", "скалу", "скале", "скалой", "скалою", "скал",
    "скалами", "скалах",
    "кристалл", "кристалла", "кристаллу", "кристаллом", "кристалле",
    "кристаллы", "кристаллов", "кристаллам", "кристаллами", "кристаллах",
    "добудь", "добудьте", "добуду", "добудет", "добудем",
    "добыть", "добывай", "добывайте", "добываю", "добывает",
    "добываем", "добывать", "добыча", "добычи", "добычу",
    "ресурсы", "инвентарь", "эволюция", "грузоподъемность",
    "грузоподъемности", "делаешь", "делаю", "делает", "делаем",
    "делаете", "делают", "умеешь", "умею", "умеет", "умеем",
    "умеете", "умеют", "занимаешься", "занимаюсь", "занимается",
    "занимаемся", "занимаетесь", "поживаешь", "работаешь",
    "думаешь", "говоришь", "отвечаешь", "сейчас", "сегодня",
    "зачем", "почему", "какой", "какая", "какое"
  ];

  const KEY_ROWS = [
    "йцукенгшщзхъ",
    "фывапролджэ",
    "ячсмитьбю"
  ];

  const CONTEXT_PATTERNS = [
    { pattern: /\bкакая\s+помо[щш]ь\b/u, expected: "помощь", weight: 7 },
    { pattern: /\bчто\s+ты\s+уме[её]ш[ьъ]?\b/u, expected: "умеешь", weight: 7 },
    { pattern: /\bрасс?кажи\s+о\s+себе\b/u, expected: "расскажи", weight: 5 },
    { pattern: /\bдобуд[ьи]?\s+кристал{1,2}\b/u, expected: "кристалл", weight: 6 },
    { pattern: /\bдобуд[ьи]?\s+скал[ауые]?\b/u, expected: "скалу", weight: 5 }
  ];

  function normalizeWord(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
  }

  // SymSpell delete signatures up to edit distance 2.
  function deleteVariants(word, maxDepth = MAX_EDIT_DISTANCE) {
    const variants = new Set([word]);
    let frontier = new Set([word]);
    for (let depth = 1; depth <= maxDepth; depth += 1) {
      const next = new Set();
      for (const value of frontier) {
        for (let index = 0; index < value.length; index += 1) {
          const deleted = value.slice(0, index) + value.slice(index + 1);
          if (!variants.has(deleted)) {
            variants.add(deleted);
            next.add(deleted);
          }
        }
      }
      frontier = next;
      if (!frontier.size) break;
    }
    return variants;
  }

  function editDistance(a, b, limit = MAX_EDIT_DISTANCE) {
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

        for (const line of source.split(/\r?\n/)) {
          const match = line.trim().match(/^([а-яё]+)\s+(\d+)$/i);
          if (!match) continue;
          const word = normalizeWord(match[1]);
          const frequency = Number(match[2]);
          if (word.length < 2 || frequencies.has(word)) continue;

          frequencies.set(word, frequency);
          for (const signature of deleteVariants(word)) {
            addIndexEntry(deleteIndex, signature, word);
          }
          if (frequencies.size >= MAX_DICTIONARY_WORDS) break;
        }

        for (const rawWord of supplementalWords) {
          const word = normalizeWord(rawWord);
          if (frequencies.has(word)) continue;
          frequencies.set(word, 50000);
          for (const signature of deleteVariants(word)) {
            addIndexEntry(deleteIndex, signature, word);
          }
        }

        return { frequencies, deleteIndex };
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

  function keyboardDistance(a, b) {
    if (a.length !== b.length) return 0;
    let adjacent = 0;
    let substitutions = 0;
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] === b[index]) continue;
      substitutions += 1;
      let close = false;
      for (const row of KEY_ROWS) {
        const position = row.indexOf(a[index]);
        if (position >= 0 &&
            (row[position - 1] === b[index] || row[position + 1] === b[index])) {
          close = true;
          break;
        }
      }
      if (close) adjacent += 1;
    }
    return substitutions ? adjacent / substitutions : 0;
  }

  function suffixProfile(word) {
    const suffixes = [
      "иями", "ями", "ами", "ого", "ему", "ыми", "ими", "ать",
      "ять", "ить", "ешь", "ишь", "ете", "ите", "ают", "яют",
      "ала", "яли", "ами", "ами", "ами", "ами", "ый", "ий",
      "ая", "яя", "ое", "ее", "ую", "юю", "ом", "ем", "ам",
      "ям", "ах", "ях", "ы", "и", "а", "я", "о", "е", "ь"
    ];
    return suffixes.find(suffix => word.length > suffix.length + 1 &&
      word.endsWith(suffix)) || "";
  }

  function morphologyScore(original, candidate, leftWord, rightWord) {
    let score = 0;
    const originalSuffix = suffixProfile(original);
    const candidateSuffix = suffixProfile(candidate);

    // Prefer candidates that preserve the inflectional ending where possible.
    if (originalSuffix && candidateSuffix) {
      if (originalSuffix === candidateSuffix) score += 1.2;
      else if (originalSuffix.slice(-2) === candidateSuffix.slice(-2)) score += 0.35;
    }

    const left = normalizeWord(leftWord);
    const right = normalizeWord(rightWord);
    const feminine = /^(какая|эта|моя|твоя|одна)$/u.test(left);
    const neuter = /^(какое|это|мое|твое|одно)$/u.test(left);
    const plural = /^(какие|эти|мои|твои|много)$/u.test(left);
    const masculine = /^(какой|этот|мой|твой|один)$/u.test(left);

    if (feminine && /(?:а|я)$/u.test(candidate)) score += 1.1;
    if (neuter && /(?:о|е)$/u.test(candidate)) score += 1.1;
    if (plural && /(?:ы|и)$/u.test(candidate)) score += 0.9;
    if (masculine && /(?:ый|ий|ой)$/u.test(candidate)) score += 0.7;

    if (/^(ты|вы)$/u.test(left) && /(?:ешь|ишь|ете|ите)$/u.test(candidate)) score += 0.8;
    if (/^(я)$/u.test(left) && /(?:ю|у|аю|яю|ываю)$/u.test(candidate)) score += 0.6;
    if (/^(о|об)$/u.test(left) && /(?:е|и)$/u.test(candidate)) score += 0.15;
    if (/^(кристалл|скалу|скала)$/u.test(right) && /^(добудь|добывай|добудете)$/u.test(candidate)) score += 1.2;

    return score;
  }

  function phraseContextScore(original, candidate, fullText, tokenStart, tokenEnd) {
    const before = fullText.slice(Math.max(0, tokenStart - 35), tokenStart);
    const after = fullText.slice(tokenEnd, Math.min(fullText.length, tokenEnd + 35));
    const local = normalizeWord(before + " " + candidate + " " + after);
    let score = 0;
    for (const item of CONTEXT_PATTERNS) {
      if (item.expected === candidate && item.pattern.test(local)) score += item.weight;
    }
    return score;
  }

  function collectCandidates(word, dictionary) {
    const candidates = new Set();
    for (const signature of deleteVariants(word)) {
      const bucket = dictionary.deleteIndex.get(signature);
      if (!bucket) continue;
      for (const candidate of bucket) candidates.add(candidate);
    }
    return candidates;
  }

  function rankCandidates(word, candidates, dictionary, context) {
    const ranked = [];
    for (const candidate of candidates) {
      if (candidate === word) continue;
      if (word.length <= 3 && candidate.length !== word.length) continue;
      const distance = editDistance(word, candidate, MAX_EDIT_DISTANCE);
      if (distance < 1 || distance > MAX_EDIT_DISTANCE) continue;

      const frequency = dictionary.frequencies.get(candidate) || 0;
      const keyboard = keyboardDistance(word, candidate);
      const morphology = morphologyScore(
        word, candidate, context.leftWord, context.rightWord
      );
      const phrase = phraseContextScore(
        word, candidate, context.fullText, context.start, context.end
      );

      // Frequency is a prior, not the decision: local grammatical and phrase
      // evidence can outweigh a merely more common spelling.
      const frequencyScore = Math.log10(frequency + 1);
      const score = frequencyScore - distance * 2.25 +
        keyboard * 1.15 + morphology + phrase;

      ranked.push({
        word: candidate, distance, frequency, keyboard,
        morphology, phrase, score
      });
    }
    ranked.sort((a, b) => b.score - a.score || a.distance - b.distance);
    return ranked;
  }

  function correctWord(rawWord, dictionary, context) {
    const word = normalizeWord(rawWord);
    if (word.length < MIN_WORD_LENGTH) return null;

    const candidates = collectCandidates(word, dictionary);
    if (!candidates.size) return null;

    const ranked = rankCandidates(word, candidates, dictionary, context);
    if (!ranked.length) return null;

    const best = ranked[0];
    const originalIsKnown = dictionary.frequencies.has(word);
    const runnerUp = ranked[1];
    const margin = runnerUp ? best.score - runnerUp.score : 99;

    // Existing dictionary words are only changed with strong phrase evidence.
    if (originalIsKnown && best.phrase < 5) return null;

    if (best.distance === 1) {
      if (best.frequency < (word.length <= 3 ? 100000 : 500)) return null;
      if (margin < (originalIsKnown ? 4.5 : 0.45)) return null;
      if (best.score < (originalIsKnown ? 7 : 2.2)) return null;
    } else {
      if (word.length < 6 || best.frequency < 10000) return null;
      if (margin < 1.4 || best.score < 4.2) return null;
    }

    return preserveCase(rawWord, best.word);
  }

  root.correctAssistantText = async function correctAssistantText(value) {
    const original = String(value || "");
    try {
      const dictionary = await loadDictionary();
      let corrections = 0;
      const changes = [];
      const tokens = [...original.matchAll(/[А-Яа-яЁё]{3,}/gu)];

      let correctedText = original;
      // Work right-to-left so source offsets remain valid while replacing.
      for (let index = tokens.length - 1; index >= 0; index -= 1) {
        if (corrections >= MAX_CORRECTIONS_PER_MESSAGE) break;
        const match = tokens[index];
        const rawWord = match[0];
        const start = match.index;
        const end = start + rawWord.length;
        const previous = tokens[index - 1]?.[0] || "";
        const next = tokens[index + 1]?.[0] || "";
        const corrected = correctWord(rawWord, dictionary, {
          fullText: original,
          start,
          end,
          leftWord: previous,
          rightWord: next
        });
        if (!corrected || normalizeWord(corrected) === normalizeWord(rawWord)) continue;

        correctedText = correctedText.slice(0, start) + corrected +
          correctedText.slice(end);
        corrections += 1;
        changes.unshift({ from: rawWord, to: corrected });
      }

      return { text: correctedText, corrections: changes };
    } catch (error) {
      console.warn("[Knowcraft assistant] Typo correction unavailable.", error);
      return { text: original, corrections: [] };
    }
  };

  root.typoCorrectionReady = true;
})();