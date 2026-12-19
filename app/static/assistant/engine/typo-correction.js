(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const DICTIONARY_URL = "/static/assistant/knowledge/frequency-dictionary-ru.txt";
  const PROJECT_DICTIONARY_URL = "/static/assistant/knowledge/typo-dictionary-ru.json";
  const MAX_DICTIONARY_WORDS = 40000;
  const MIN_WORD_LENGTH = 3;
  const MAX_CORRECTIONS_PER_MESSAGE = 2;
  const MAX_BEAM_WIDTH = 8;
  const MAX_BEAM_CANDIDATES = 3;
  const MAX_EDIT_DISTANCE = 2;

  let dictionaryPromise = null;

  // Project vocabulary is maintained in a dedicated JSON file.

  const KEY_ROWS = [
    "йцукенгшщзхъ",
    "фывапролджэ",
    "ячсмитьбю"
  ];

  const CONTEXT_PATTERNS = [
    { pattern: /(?:^|[^а-яё])какая(?:\s+\S+){0,3}\s+помо[щш]ь?(?=$|[^а-яё])/u, expected: "помощь", weight: 7 },
    { pattern: /(?:^|[^а-яё])добудь\s+кристал{1,2}(?=$|[^а-яё])/u, expected: "добудь", weight: 7 },
    { pattern: /(?:^|[^а-яё])что\s+ты\s+уме[её]ш[ьъ]?(?=$|[^а-яё])/u, expected: "умеешь", weight: 7 },
    { pattern: /(?:^|[^а-яё])привет(?=$|[^а-яё])/u, expected: "привет", weight: 5 },
    { pattern: /(?:^|[^а-яё])расс?кажи\s+о\s+себе(?=$|[^а-яё])/u, expected: "расскажи", weight: 5 },
    { pattern: /(?:^|[^а-яё])добуд[ьи]?\s+кристал{1,2}(?=$|[^а-яё])/u, expected: "кристалл", weight: 6 },
    { pattern: /(?:^|[^а-яё])добуд[ьи]?\s+скал[ауые]?(?=$|[^а-яё])/u, expected: "скалу", weight: 5 }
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


  function uniqueWords(values) {
    return [...new Set(values.map(normalizeWord).filter(word => /^[а-я]{2,}$/u.test(word)))];
  }

  // Generate productive forms from a lemma. Only irregular forms stay in the
  // lexicon as exceptions; ordinary case/person endings belong to morphology.
  function generateNounForms(entry) {
    const lemma = normalizeWord(entry.lemma);
    const forms = [lemma];
    const add = (...values) => forms.push(...values);
    const endsWithSibilant = /[гкхжчшщц]$/u.test(lemma);

    switch (entry.nounClass) {
      case "masculine-hard": {
        const plural = endsWithSibilant ? "и" : "ы";
        add(lemma+"а", lemma+"у", lemma+(endsWithSibilant ? "ем" : "ом"), lemma+"е");
        add(lemma+plural, lemma+(endsWithSibilant ? "ев" : "ов"), lemma+"ам", lemma+"ами", lemma+"ах");
        if (entry.animate) add(lemma+"а");
        break;
      }
      case "feminine-a": {
        const stem = lemma.slice(0,-1), i = /[гкхжчшщц]$/u.test(stem);
        add(stem+(i?"и":"ы"), stem+"е", stem+"у", stem+"ой");
        add(stem+(i?"и":"ы"), stem, stem+"ам", stem+"ами", stem+"ах");
        break;
      }
      case "feminine-ya": {
        const stem = lemma.slice(0,-1);
        add(stem+"и", stem+"ю", stem+"ей");
        add(stem+"и", stem+"ий", stem+"иям", stem+"иями", stem+"иях");
        break;
      }
      case "feminine-soft": {
        const stem = lemma.slice(0,-1);
        add(stem+"и", lemma, stem+"ью");
        add(stem+"и", stem+"ей", stem+"ям", stem+"ями", stem+"ях");
        break;
      }
      case "masculine-soft": {
        const stem = lemma.slice(0,-1);
        add(stem+"я", stem+"ю", stem+"ем", stem+"е");
        add(stem+"и", stem+"ей", stem+"ям", stem+"ями", stem+"ях");
        break;
      }
      case "neuter-e": {
        const stem = lemma.slice(0,-1);
        add(stem+"я", stem+"ю", lemma, stem+"ем", stem+"и");
        add(stem+"я", stem+"й", stem+"ям", stem+"ями", stem+"ях");
        break;
      }
      default:
        return [lemma];
    }
    return uniqueWords(forms);
  }

  function generateVerbForms(entry) {
    const lemma = normalizeWord(entry.lemma);
    const stem = normalizeWord(entry.presentStem || lemma.replace(/ся$|сь$|ть$/u, ""));
    const pastStem = normalizeWord(entry.pastStem || stem);
    const reflexive = Boolean(entry.reflexive || /ся$|сь$/u.test(lemma));
    const suffix = reflexive ? "ся" : "";
    let present = [];
    if (reflexive) {
      present = ["юсь","ешься","ется","емся","етесь","ются"].map(end => stem+end);
    } else if (entry.verbClass === "ova") {
      present = ["ую","уешь","ует","уем","уете","уют"].map(end => stem+end);
    } else {
      present = ["ю","ешь","ет","ем","ете","ют"].map(end => stem+end);
    }
    const past = [
      pastStem+"л"+(reflexive?"ся":""), pastStem+"ла"+(reflexive?"сь":""),
      pastStem+"ло"+(reflexive?"сь":""), pastStem+"ли"+(reflexive?"сь":"")
    ];
    const imperativeStem = normalizeWord(entry.imperativeStem || stem);
    const imperative = entry.imperative === false ? [] : [
      imperativeStem+(entry.verbClass === "e" ? "й" : "й")+suffix,
      imperativeStem+(entry.verbClass === "e" ? "йте" : "йте")+suffix
    ];
    return uniqueWords([lemma, ...present, ...past, ...imperative]);
  }

  function generateProjectForms(entry) {
    if (Array.isArray(entry.forms) && entry.forms.length) return uniqueWords([entry.lemma, ...entry.forms]);
    if (entry.partOfSpeech === "noun" && entry.nounClass) return generateNounForms(entry);
    if (entry.partOfSpeech === "verb" && entry.verbClass) return generateVerbForms(entry);
    return uniqueWords([entry.lemma]);
  }

  function registerProjectWord(word, entry, lemma, partOfSpeech, override, frequencies, deleteIndex, morphologyIndex) {
    if (!/^[а-я]{2,}$/u.test(word)) return;
    if (!frequencies.has(word)) {
      frequencies.set(word, 50000);
      for (const signature of deleteVariants(word)) addIndexEntry(deleteIndex, signature, word);
    }
    const features = {
      ...inferMorphFeatures(word, lemma, partOfSpeech, entry.gender),
      ...(override?.features || {})
    };
    let analyses = morphologyIndex.get(word);
    if (!analyses) {
      analyses = [];
      morphologyIndex.set(word, analyses);
    }
    const existing = analyses.find(item => item.lemma === lemma && item.partOfSpeech === partOfSpeech);
    if (existing) {
      existing.features = { ...existing.features, ...features };
    } else {
      analyses.push({ lemma, partOfSpeech, category: entry.category || "general", features });
    }
  }

  async function loadDictionary() {
    if (!dictionaryPromise) {
      dictionaryPromise = fetch(DICTIONARY_URL, {
        credentials: "same-origin",
        cache: "force-cache"
      }).then(async response => {
        if (!response.ok) throw new Error("Не удалось загрузить русский словарь.");
        const source = await response.text();
        let projectEntries = [];
        try {
          const projectResponse = await fetch(PROJECT_DICTIONARY_URL, {
            credentials: "same-origin",
            cache: "force-cache"
          });
          if (projectResponse.ok) {
            const projectDictionary = await projectResponse.json();
            if (projectDictionary && Array.isArray(projectDictionary.entries)) {
              projectEntries = projectDictionary.entries;
            }
          }
        } catch (error) {
          console.warn("[Knowcraft assistant] Project typo dictionary unavailable:", error);
        }

        const frequencies = new Map();
        const deleteIndex = new Map();
        const morphologyIndex = new Map();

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

        // The project lexicon stores lemmas and declension/conjugation classes.
        // Morphology generates regular forms; only lexical exceptions are listed.
        for (const entry of projectEntries) {
          const lemma = normalizeWord(entry.lemma);
          if (!lemma) continue;
          const basePartOfSpeech = entry.partOfSpeech ||
            (["action", "verb"].includes(entry.category) ? "verb" :
              ["resource", "entity", "attribute", "mechanic", "assistant"].includes(entry.category) ? "noun" : "unknown");
          const generatedForms = generateProjectForms(entry);
          for (const word of generatedForms) {
            const override = entry.exceptions?.[word] || {};
            const partOfSpeech = override.partOfSpeech || basePartOfSpeech;
            registerProjectWord(word, entry, lemma, partOfSpeech, override, frequencies, deleteIndex, morphologyIndex);
          }
          for (const [rawWord, override] of Object.entries(entry.exceptions || {})) {
            const word = normalizeWord(rawWord);
            registerProjectWord(word, entry, lemma, override.partOfSpeech || basePartOfSpeech, override, frequencies, deleteIndex, morphologyIndex);
          }
        }
        return { frequencies, deleteIndex, morphologyIndex };
      }).catch(error => {
        dictionaryPromise = null;
        throw error;
      });
    }
    return dictionaryPromise;
  }

  function inferMorphFeatures(word, lemma, partOfSpeech, lexicalGender = "") {
    if (partOfSpeech === "verb") {
      const reflexive = word.endsWith("ся") || word.endsWith("сь");
      const base = reflexive ? word.slice(0, -2) : word;
      const imperativeEndings = ["йте", "ьте", "ай", "яй", "уй", "й", "удь"];
      if (imperativeEndings.some(ending =>
        base.length > ending.length + 1 && base.endsWith(ending)
      )) {
        return { form: "imperative", ...(reflexive ? { reflexive: true } : {}) };
      }

      const endings = [
        ["ешь", { person: 2, number: "singular", tense: "present" }],
        ["ишь", { person: 2, number: "singular", tense: "present" }],
        ["ете", { person: 2, number: "plural", tense: "present" }],
        ["ите", { person: 2, number: "plural", tense: "present" }],
        ["ем", { person: 1, number: "plural", tense: "present" }],
        ["им", { person: 1, number: "plural", tense: "present" }],
        ["ют", { person: 3, number: "plural", tense: "present" }],
        ["ут", { person: 3, number: "plural", tense: "present" }],
        ["ят", { person: 3, number: "plural", tense: "present" }],
        ["ат", { person: 3, number: "plural", tense: "present" }],
        ["ет", { person: 3, number: "singular", tense: "present" }],
        ["ит", { person: 3, number: "singular", tense: "present" }],
        ["ю", { person: 1, number: "singular", tense: "present" }],
        ["у", { person: 1, number: "singular", tense: "present" }],
        ["ешься", { person: 2, number: "singular", tense: "present", reflexive: true }],
        ["ишься", { person: 2, number: "singular", tense: "present", reflexive: true }],
        ["етесь", { person: 2, number: "plural", tense: "present", reflexive: true }],
        ["итесь", { person: 2, number: "plural", tense: "present", reflexive: true }],
        ["ется", { person: 3, number: "singular", tense: "present", reflexive: true }],
        ["ится", { person: 3, number: "singular", tense: "present", reflexive: true }],
        ["ются", { person: 3, number: "plural", tense: "present", reflexive: true }],
        ["утся", { person: 3, number: "plural", tense: "present", reflexive: true }],
        ["ался", { gender: "masculine", number: "singular", tense: "past", reflexive: true }],
        ["алась", { gender: "feminine", number: "singular", tense: "past", reflexive: true }],
        ["алось", { gender: "neuter", number: "singular", tense: "past", reflexive: true }],
        ["ались", { number: "plural", tense: "past", reflexive: true }],
        ["ала", { gender: "feminine", number: "singular", tense: "past" }],
        ["яла", { gender: "feminine", number: "singular", tense: "past" }],
        ["ила", { gender: "feminine", number: "singular", tense: "past" }],
        ["ла", { gender: "feminine", number: "singular", tense: "past" }],
        ["оло", { gender: "neuter", number: "singular", tense: "past" }],
        ["ило", { gender: "neuter", number: "singular", tense: "past" }],
        ["ло", { gender: "neuter", number: "singular", tense: "past" }],
        ["яли", { number: "plural", tense: "past" }],
        ["или", { number: "plural", tense: "past" }],
        ["али", { number: "plural", tense: "past" }],
        ["ли", { number: "plural", tense: "past" }],
        ["ал", { gender: "masculine", number: "singular", tense: "past" }],
        ["ял", { gender: "masculine", number: "singular", tense: "past" }],
        ["ил", { gender: "masculine", number: "singular", tense: "past" }],
        ["л", { gender: "masculine", number: "singular", tense: "past" }]
      ];
      const match = endings.find(([ending]) =>
        base.length > ending.length + 1 && base.endsWith(ending)
      );
      if (match) {
        return {
          ...match[1],
          ...(reflexive ? { reflexive: true } : {})
        };
      }
      if (word === lemma || word.endsWith("ть") || word.endsWith("ться")) {
        return { form: "infinitive", ...(reflexive ? { reflexive: true } : {}) };
      }
      return {};
    }

    if (partOfSpeech === "noun") {
      const gender = lexicalGender ||
        (/[ая]$/u.test(lemma) ? "feminine" : /[ое]$/u.test(lemma) ? "neuter" : "masculine");
      // A dictionary lemma is its nominative singular form. Check it before
      // suffix heuristics, otherwise lemmas ending in -а/-я are misread as genitive.
      if (word === lemma) {
        return {
          gender,
          number: "singular",
          case: "nominative",
          cases: ["nominative"]
        };
      }
      if (lemma.endsWith("ия") && word === lemma.slice(0, -1) + "ей") {
        return {
          gender,
          number: "singular",
          case: "instrumental",
          cases: ["instrumental"]
        };
      }
      if (word.endsWith("и") && (lemma.endsWith("ия") || (lemma.endsWith("ь") && gender === "feminine"))) {
        return {
          gender,
          number: "singular",
          cases: ["genitive", "dative", "prepositional"]
        };
      }
      // Genitive plural has several productive patterns, including a zero
      // ending (скала -> скал) and -ей for many feminine soft-sign nouns.
      if ((/[ая]$/u.test(lemma) && word === lemma.slice(0, -1)) ||
          (gender === "feminine" && lemma.endsWith("ь") &&
            word === lemma.slice(0, -1) + "ей")) {
        return {
          gender,
          number: "plural",
          case: "genitive",
          cases: ["genitive"]
        };
      }

      // Some inflected forms are genuinely ambiguous across number and case.
      // Keep both readings instead of forcing a plural-only interpretation.
      if (gender === "feminine" && /[ая]$/u.test(lemma) && word === lemma.slice(0, -1) + "ы") {
        return {
          gender,
          numbers: ["singular", "plural"],
          cases: ["genitive", "nominative"],
          ambiguous: true
        };
      }
      if (gender === "feminine" && lemma.endsWith("я") && word === lemma.slice(0, -1) + "и") {
        return {
          gender,
          numbers: ["singular", "plural"],
          cases: ["genitive", "dative", "prepositional", "nominative"],
          ambiguous: true
        };
      }

      const pluralEndings = [
        ["ами", "instrumental"], ["ями", "instrumental"],
        ["ах", "prepositional"], ["ях", "prepositional"],
        ["ам", "dative"], ["ям", "dative"],
        ["ов", "genitive"], ["ев", "genitive"], ["ей", "genitive"],
        ["ы", "nominative"], ["и", "nominative"]
      ];
      for (const [ending, grammaticalCase] of pluralEndings) {
        if (word.length > ending.length + 1 && word.endsWith(ending)) {
          // -ей is genitive plural for feminine soft-sign nouns; for other
          // paradigms it may be an instrumental singular ending.
          if (ending === "ей" && !(gender === "feminine" && lemma.endsWith("ь"))) continue;
          return { gender, number: "plural", case: grammaticalCase, cases: [grammaticalCase] };
        }
      }

      const singularEndings = [
        ["ом", ["instrumental"]], ["ем", ["instrumental"]], ["ью", ["instrumental"]],
        ["ой", ["instrumental"]], ["ою", ["instrumental"]],
        ["ами", ["instrumental"]], ["ями", ["instrumental"]],
        ["у", gender === "masculine" ? ["dative"] : ["accusative"]],
        ["ю", gender === "masculine" ? ["dative"] : ["accusative"]],
        ["е", ["dative", "prepositional"]],
        ["и", ["genitive", "dative", "prepositional"]],
        ["а", gender === "masculine" ? ["genitive", "accusative"] : ["genitive"]],
        ["я", gender === "masculine" ? ["genitive", "accusative"] : ["genitive"]]
      ];
      for (const [ending, cases] of singularEndings) {
        if (word.length > ending.length + 1 && word.endsWith(ending)) {
          return {
            gender,
            number: "singular",
            ...(cases.length === 1 ? { case: cases[0] } : {}),
            cases
          };
        }
      }
      return { gender, number: "singular", case: "nominative", cases: ["nominative"] };
    }
    return {};
  }
  function analyzeMorphology(word, dictionary) {
    const normalized = normalizeWord(word);
    return (dictionary.morphologyIndex.get(normalized) || []).map(item => ({
      word: normalized,
      lemma: item.lemma,
      partOfSpeech: item.partOfSpeech,
      category: item.category,
      features: { ...item.features }
    }));
  }

  function morphologicalAgreementScore(candidate, leftWord, rightWord, dictionary) {
    const analyses = dictionary.morphologyIndex.get(normalizeWord(candidate)) || [];
    if (!analyses.length) return 0;
    const left = normalizeWord(leftWord);
    let bestScore = 0;

    for (const analysis of analyses) {
      const features = analysis.features || {};
      let analysisScore = 0;
      if (analysis.partOfSpeech === "verb") {
        if (left === "ты" && features.person === 2 && features.number === "singular") analysisScore = Math.max(analysisScore, 2.4);
        if (left === "вы" && features.person === 2 && features.number === "plural") analysisScore = Math.max(analysisScore, 2.2);
        if (left === "я" && features.person === 1 && features.number === "singular") analysisScore = Math.max(analysisScore, 2.0);
        if (left === "мы" && features.person === 1 && features.number === "plural") analysisScore = Math.max(analysisScore, 2.0);
        if (left === "они" && features.person === 3 && features.number === "plural") analysisScore = Math.max(analysisScore, 1.8);
      }

      if (analysis.partOfSpeech === "noun") {
        const pluralPossible = features.number === "plural" || features.numbers?.includes("plural");
        const singularPossible = features.number === "singular" ||
          features.numbers?.includes("singular") || !features.number;
        if (/^(какая|эта|моя|твоя|одна)$/u.test(left) && features.gender === "feminine" && singularPossible) analysisScore = Math.max(analysisScore, 0.9);
        if (/^(какое|это|мое|твое|одно)$/u.test(left) && features.gender === "neuter" && singularPossible) analysisScore = Math.max(analysisScore, 0.9);
        if (/^(какой|этот|мой|твой|один)$/u.test(left) && features.gender === "masculine" && singularPossible) analysisScore = Math.max(analysisScore, 0.9);
        if (/^(какие|эти|мои|твои|многие)$/u.test(left) && pluralPossible) analysisScore = Math.max(analysisScore, 1.0);

        const cases = features.cases || (features.case ? [features.case] : []);
        const requiredCase = /^(к|ко)$/u.test(left) ? "dative" :
          /^(без|для|из|от|до|около|у)$/u.test(left) ? "genitive" :
          /^(о|об|обо|при)$/u.test(left) ? "prepositional" :
          /^(над|под|между)$/u.test(left) ? "instrumental" : "";
        if (requiredCase && cases.includes(requiredCase)) analysisScore = Math.max(analysisScore, 1.7);
        else if (requiredCase && cases.length) analysisScore -= 0.6;
      }
      bestScore = Math.max(bestScore, analysisScore);
    }
    return bestScore;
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
    // Do not turn an infinitive after a modal verb into an imperative command.
    if (candidate === "добудь" &&
        /(?:^|[^а-яё])(?:можешь|может|могу|можем|можете|могут)\s+добудь(?=$|[^а-яё])/u.test(local)) {
      return 0;
    }
    let score = 0;
    for (const item of CONTEXT_PATTERNS) {
      if (item.expected === candidate && item.pattern.test(local)) score += item.weight;
    }
    return score;
  }

  // Lightweight Russian agreement and collocation evidence. This is deliberately
  // separate from semantic intent classification and never authorizes actions.
  function grammaticalContextScore(candidate, leftWord, rightWord) {
    const left = normalizeWord(leftWord);
    const right = normalizeWord(rightWord);
    let score = 0;

    const secondPerson = /^(ты)$/u.test(left);
    const politeSecondPerson = /^(вы)$/u.test(left);
    const firstPerson = /^(я)$/u.test(left);
    const feminineDeterminer = /^(какая|эта|моя|твоя|одна)$/u.test(left);
    const neuterDeterminer = /^(какое|это|мое|твое|одно)$/u.test(left);
    const pluralDeterminer = /^(какие|эти|мои|твои)$/u.test(left);

    if (secondPerson && /(?:ешь|ишь)$/u.test(candidate)) score += 1.8;
    if (politeSecondPerson && /(?:ете|ите)$/u.test(candidate)) score += 1.5;
    if (firstPerson && /(?:ю|у|аю|яю|ываю)$/u.test(candidate)) score += 1.2;

    if (feminineDeterminer && /(?:а|я)$/u.test(candidate)) score += 1.4;
    if (neuterDeterminer && /(?:о|е)$/u.test(candidate)) score += 1.4;
    if (pluralDeterminer && /(?:ы|и)$/u.test(candidate)) score += 1.1;

    // Common Russian government patterns help distinguish inflected forms.
    if (/^(о|об|обо)$/u.test(left) && /(?:е|и)$/u.test(candidate)) score += 0.35;
    if (/^(к|ко)$/u.test(left) && /(?:у|ю|е)$/u.test(candidate)) score += 0.25;
    if (/^(без|для|из|от|до|около)$/u.test(left) && /(?:а|я|ы|и)$/u.test(candidate)) score += 0.25;

    // Verb + object collocations found in the game's vocabulary.
    if (/^(добудь|добывай|добудете)$/u.test(left) &&
        /^(кристалл|скалу|ресурс|минерал)$/u.test(candidate)) score += 1.5;
    if (/^(добыть|добывать)$/u.test(left) &&
        /^(кристалл|скалу|ресурс|минерал)$/u.test(candidate)) score += 1.0;
    if (/^(расскажи|расскажите)$/u.test(left) && /^(себе|мне|нам)$/u.test(candidate)) score += 1.0;
    if (/^(о|об)$/u.test(left) && /^(себе|роботе|сканировании|эволюции)$/u.test(candidate)) score += 0.8;

    if (/^(кристалл|скалу|ресурс|минерал)$/u.test(right) &&
        /^(добудь|добывай|добудете)$/u.test(candidate)) score += 1.5;
    return score;
  }

  const CONTEXT_ADVERBS = new Set([
    "вообще", "действительно", "уже", "ещё", "еще", "сейчас", "очень", "крайне", "вполне", "достаточно", "всегда", "иногда", "часто", "редко", "снова",
    "быстро", "медленно", "хорошо", "плохо", "обычно", "наверное",
    "возможно", "точно", "просто", "почти", "тоже", "лишь", "даже",
    "подробнее", "сильно", "довольно", "совсем", "постоянно"
  ]);

  function isAdjectiveLikeModifier(word) {
    return /(?:ого|его|ому|ему|ыми|ими|ых|их|ой|ей|ую|юю|ая|яя|ое|ее|ые|ие|ый|ий|ым|им|ом|ем)$/u.test(word);
  }

  function isTransparentContextWord(word) {
    return CONTEXT_ADVERBS.has(word) || isAdjectiveLikeModifier(word);
  }

  function adjectiveFormSupportsCase(word, grammaticalCase) {
    const endingsByCase = {
      genitive: ["ого", "его", "ой", "ей", "ых", "их"],
      dative: ["ому", "ему", "ой", "ей", "ым", "им"],
      instrumental: ["ым", "им", "ой", "ей", "ыми", "ими"],
      prepositional: ["ом", "ем", "ой", "ей", "ых", "их"]
    };
    return (endingsByCase[grammaticalCase] || []).some(ending =>
      word.length > ending.length + 1 && word.endsWith(ending)
    );
  }

  function findGoverningPreposition(words) {
    const prepositions = /^(к|ко|без|для|из|от|до|около|у|о|об|обо|при|над|под|между)$/u;
    const modifiers = [];
    for (let index = words.length - 1; index >= Math.max(0, words.length - 6); index -= 1) {
      const word = words[index];
      if (prepositions.test(word)) return { word, modifiers };
      if (!isTransparentContextWord(word)) break;
      modifiers.push(word);
    }
    return null;
  }

  // Scores grammatical relations across a short phrase window, not only
  // the immediately adjacent token. This helps when adverbs or adjectives
  // separate the words that govern one another.
  function extendedMorphologyContextScore(candidate, context, dictionary) {
    const analyses = dictionary.morphologyIndex.get(normalizeWord(candidate)) || [];
    if (!analyses.length) return 0;
    const leftWords = (context.leftWords || [context.leftWord]).map(normalizeWord);
    const preceding = leftWords.slice(-6);
    const nearest = preceding[preceding.length - 1] || "";
    let bestScore = 0;

    for (const analysis of analyses) {
      const features = analysis.features || {};
      let analysisScore = 0;
      if (analysis.partOfSpeech === "verb") {
        let subjectIndex = -1;
        for (let index = preceding.length - 1; index >= Math.max(0, preceding.length - 6); index -= 1) {
          if (/^(ты|вы|я|мы|они)$/u.test(preceding[index])) {
            subjectIndex = index;
            break;
          }
          if (!CONTEXT_ADVERBS.has(preceding[index])) break;
        }
        if (subjectIndex >= 0) {
          const subject = preceding[subjectIndex];
          const compatible =
            (subject === "ты" && features.person === 2 && features.number === "singular") ||
            (subject === "вы" && features.person === 2 && features.number === "plural") ||
            (subject === "я" && features.person === 1 && features.number === "singular") ||
            (subject === "мы" && features.person === 1 && features.number === "plural") ||
            (subject === "они" && features.person === 3 && features.number === "plural");
          if (compatible) analysisScore = Math.max(analysisScore, subjectIndex === preceding.length - 1 ? 1.0 : 2.8);
        }
      }

      if (analysis.partOfSpeech === "noun") {
        const cases = features.cases || (features.case ? [features.case] : []);
        const pluralPossible = features.number === "plural" || features.numbers?.includes("plural");
        const singularPossible = features.number === "singular" ||
          features.numbers?.includes("singular") || !features.number;
        const governingPreposition = findGoverningPreposition(preceding);
        if (governingPreposition) {
          const requiredCase = /^(к|ко)$/u.test(governingPreposition.word) ? "dative" :
            /^(без|для|из|от|до|около|у)$/u.test(governingPreposition.word) ? "genitive" :
            /^(о|об|обо|при)$/u.test(governingPreposition.word) ? "prepositional" : "instrumental";
          const modifiersFit = governingPreposition.modifiers.every(word =>
            CONTEXT_ADVERBS.has(word) || adjectiveFormSupportsCase(word, requiredCase)
          );
          if (cases.includes(requiredCase) && modifiersFit) {
            analysisScore = Math.max(analysisScore, 1.5);
          } else if (cases.length) {
            analysisScore -= 0.7;
          }
        }

        const determiner = [...preceding].reverse().find(word =>
          /^(какая|какое|какой|какие|эта|это|этот|эти|моя|мое|мой|мои|твоя|твое|твой|твои|одна|одно|один)$/u.test(word)
        );
        if (determiner) {
          const compatible =
            (/^(какая|эта|моя|твоя|одна)$/u.test(determiner) && features.gender === "feminine" && singularPossible) ||
            (/^(какое|это|мое|твое|одно)$/u.test(determiner) && features.gender === "neuter" && singularPossible) ||
            (/^(какой|этот|мой|твой|один)$/u.test(determiner) && features.gender === "masculine" && singularPossible) ||
            (/^(какие|эти|мои|твои)$/u.test(determiner) && pluralPossible);
          if (compatible) analysisScore = Math.max(analysisScore, 1.1);
        }

        const quantifier = [...preceding].reverse().find(word =>
          /^(много|мало|немного|несколько)$/u.test(word)
        );
        if (quantifier && pluralPossible && cases.includes("genitive")) {
          analysisScore = Math.max(analysisScore, 1.8);
        }
        if (/^(два|две|три|четыре)$/u.test(nearest) && pluralPossible &&
            (cases.includes("accusative") || cases.includes("nominative"))) {
          analysisScore = Math.max(analysisScore, 0.8);
        }
      }
      bestScore = Math.max(bestScore, analysisScore);
    }
    return bestScore;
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

  function editEvidence(original, candidate) {
    const evidence = { transposition: false, omission: false, duplication: false, adjacentKeys: 0 };
    if (original.length === candidate.length) {
      for (let i = 0; i < original.length - 1; i += 1) {
        if (original[i] !== candidate[i] &&
            original[i] === candidate[i + 1] &&
            original[i + 1] === candidate[i]) {
          evidence.transposition = true;
          break;
        }
      }
      let substitutions = 0;
      for (let i = 0; i < original.length; i += 1) {
        if (original[i] === candidate[i]) continue;
        substitutions += 1;
        for (const row of KEY_ROWS) {
          const position = row.indexOf(original[i]);
          if (position >= 0 &&
              (row[position - 1] === candidate[i] || row[position + 1] === candidate[i])) {
            evidence.adjacentKeys += 1;
            break;
          }
        }
      }
      if (substitutions) evidence.adjacentKeys /= substitutions;
    } else {
      const longer = original.length > candidate.length ? original : candidate;
      const shorter = original.length > candidate.length ? candidate : original;
      for (let i = 0; i < longer.length; i += 1) {
        if (longer.slice(0, i) + longer.slice(i + 1) === shorter) {
          evidence.omission = true;
          if (i > 0 && longer[i] === longer[i - 1]) evidence.duplication = true;
          break;
        }
      }
    }
    return evidence;
  }

  function isProtectedToken(fullText, start, end) {
    const before = fullText.slice(Math.max(0, start - 2), start);
    const after = fullText.slice(end, Math.min(fullText.length, end + 2));
    // Do not rewrite words embedded in URLs, email-like strings, paths or coordinates.
    if (/[/:@.-]$/u.test(before) || /\\$/u.test(before) || /\d$/u.test(before) ||
        /^[/:@.-]/u.test(after) || /^\\/u.test(after) || /^\d/u.test(after)) {
      return true;
    }
    // Preserve text explicitly enclosed in quotation marks.
    const prefix = fullText.slice(0, start);
    const lastOpen = Math.max(prefix.lastIndexOf('"'), prefix.lastIndexOf("«"), prefix.lastIndexOf("“"));
    const lastClose = Math.max(prefix.lastIndexOf('"', lastOpen - 1), prefix.lastIndexOf("»"), prefix.lastIndexOf("”"));
    if (lastOpen > lastClose) {
      const tail = fullText.slice(end);
      if (tail.includes('"') || tail.includes("»") || tail.includes("”")) return true;
    }
    return false;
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
      const edit = editEvidence(word, candidate);
      const morphology = morphologyScore(
        word, candidate, context.leftWord, context.rightWord
      );
      const phrase = phraseContextScore(
        word, candidate, context.fullText, context.start, context.end
      );
      const grammar = grammaticalContextScore(
        candidate, context.leftWord, context.rightWord
      );
      const morphologyAgreement = morphologicalAgreementScore(
        candidate, context.leftWord, context.rightWord, dictionary
      );
      const extendedAgreement = extendedMorphologyContextScore(candidate, context, dictionary);

      // Frequency is only a prior. Agreement and local phrase evidence have
      // independent weights so rare but grammatically fitting forms can win.
      const frequencyScore = Math.log10(frequency + 1);
      const score = frequencyScore - distance * 2.25 +
        keyboard * 1.15 + morphology + phrase + grammar + morphologyAgreement + extendedAgreement +
        (edit.transposition ? 0.9 : 0) +
        (edit.omission ? 0.45 : 0) +
        (edit.duplication ? 0.35 : 0) +
        edit.adjacentKeys * 0.45;

      ranked.push({
        word: candidate, distance, frequency, keyboard,
        morphology, phrase, grammar, morphologyAgreement, extendedAgreement, edit, score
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

    const originalContext = grammaticalContextScore(
      word, context.leftWord, context.rightWord
    ) + phraseContextScore(
      word, word, context.fullText, context.start, context.end
    ) + morphologicalAgreementScore(
      word, context.leftWord, context.rightWord, dictionary
    ) + extendedMorphologyContextScore(word, context, dictionary);
    const candidateContext = best.grammar + best.phrase + best.morphologyAgreement + best.extendedAgreement;
    const contextGain = candidateContext - originalContext;

    // A valid dictionary word may be a typo too, but only when the candidate
    // is substantially better in context. Similar spellings alone are not enough.
    if (originalIsKnown && contextGain < 2.5) return null;

    if (best.distance === 1) {
      if (best.frequency < (word.length <= 3 ? 100000 : 500)) return null;
      if (margin < (originalIsKnown ? 1.5 : 0.45)) return null;
      if (best.score < (originalIsKnown ? 7 : 2.2)) return null;
    } else {
      if (word.length < 5 || best.frequency < 10000) return null;
      if (margin < 1.4 || best.score < 4.2) return null;
    }

    return preserveCase(rawWord, best.word);
  }

  // Public morphology API is owned by morphology-engine.js. Keep these
  // historical names as compatibility adapters for existing callers.
  root.analyzeRussianWord = async function analyzeRussianWord(value) {
    if (typeof root.morphologyEngine?.analyzeWord === "function") return root.morphologyEngine.analyzeWord(value);
    const dictionary = await loadDictionary();
    return analyzeMorphology(value, dictionary);
  };

  root.analyzeRussianText = async function analyzeRussianText(value) {
    if (typeof root.morphologyEngine?.analyzeText === "function") return root.morphologyEngine.analyzeText(value);
    const source = String(value || ""), dictionary = await loadDictionary();
    const matches = [...source.matchAll(/[а-яёa-z0-9-]+/giu)];
    const tokens = matches.map(match => {
      const surface = normalizeWord(match[0]), analyses = analyzeMorphology(surface, dictionary);
      const lemmas = [...new Set(analyses.map(item => item.lemma))], lemma = lemmas.length === 1 ? lemmas[0] : surface;
      return { surface, lemma, normalized: lemma, analyses, ambiguous: lemmas.length > 1 };
    });
    let normalizedText = "", cursor = 0;
    for (let index = 0; index < matches.length; index += 1) {
      const match = matches[index];
      normalizedText += source.slice(cursor, match.index) + tokens[index].lemma;
      cursor = match.index + match[0].length;
    }
    return { originalText: source, normalizedText: normalizedText + source.slice(cursor), tokens };
  };

  function buildBeamText(original, tokens, words) {
    let text = "";
    let cursor = 0;
    for (let index = 0; index < tokens.length; index += 1) {
      const match = tokens[index];
      text += original.slice(cursor, match.index) + words[index];
      cursor = match.index + match[0].length;
    }
    return text + original.slice(cursor);
  }

  function scorePhraseNaturalness(text, tokens, words, dictionary) {
    const normalized = words.map(normalizeWord);
    if (!normalized.length) return 0;
    let frequencyTotal = 0;
    let grammarTotal = 0;
    let grammarChecks = 0;

    for (let index = 0; index < normalized.length; index += 1) {
      const frequency = dictionary.frequencies.get(normalized[index]) || 1;
      frequencyTotal += Math.log10(frequency + 1);
      if (index > 0) {
        grammarTotal += morphologicalAgreementScore(
          normalized[index], normalized[index - 1], normalized[index + 1] || "", dictionary
        );
        grammarTotal += grammaticalContextScore(
          normalized[index], normalized[index - 1], normalized[index + 1] || ""
        );
        grammarChecks += 1;
      }
    }

    // Length-normalized features prevent short messages from receiving an
    // artificial advantage. This score is used only as a delta from the
    // untouched input, never as standalone evidence for a correction.
    const meanFrequency = frequencyTotal / normalized.length;
    const meanGrammar = grammarChecks ? grammarTotal / grammarChecks : 0;
    return meanFrequency * 0.12 + meanGrammar * 0.3;
  }

  function cosineSimilarity(left, right) {
    if (!left || !right || !left.length || !right.length) return 0;
    let dot = 0;
    let leftNorm = 0;
    let rightNorm = 0;
    const length = Math.min(left.length, right.length);
    for (let index = 0; index < length; index += 1) {
      dot += left[index] * right[index];
      leftNorm += left[index] * left[index];
      rightNorm += right[index] * right[index];
    }
    return leftNorm && rightNorm ? dot / Math.sqrt(leftNorm * rightNorm) : 0;
  }

  async function rankFinalBeams(beams, original, tokens, dictionary) {
    const baselineWords = tokens.map(item => item[0]);
    const baselineNaturalness = scorePhraseNaturalness(
      original, tokens, baselineWords, dictionary
    );
    const candidates = [{
      words: baselineWords,
      changes: [],
      score: 0,
      text: original,
      naturalness: baselineNaturalness
    }, ...beams
      .filter(beam => beam.changes.length > 0)
      .map(beam => ({
        ...beam,
        text: buildBeamText(original, tokens, beam.words),
        naturalness: scorePhraseNaturalness(
          original, tokens, beam.words, dictionary
        )
      }))];
    const semanticTexts = [original, ...candidates.slice(1).map(item => item.text)];
    let semanticVectors = null;

    // Reuse the already-loaded E5 worker through its public embedding API.
    // E5 similarity is a meaning-preservation signal, not a probability of
    // grammaticality. If it is unavailable, lexical scoring still works.
    if (typeof root.embedAssistantTexts === "function" && candidates.length > 1) {
      try {
        semanticVectors = await root.embedAssistantTexts(semanticTexts, "query: ");
      } catch (error) {
        console.warn("[Knowcraft assistant] Phrase semantic scoring unavailable:", error);
      }
    }

    const baselineVector = semanticVectors?.[0];
    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      const naturalnessDelta = candidate.naturalness - baselineNaturalness;
      const semanticSimilarity = baselineVector && index > 0
        ? cosineSimilarity(baselineVector, semanticVectors[index])
        : 1;
      candidate.phraseScore = naturalnessDelta * 0.35;
      candidate.semanticScore = baselineVector && index > 0
        ? (semanticSimilarity - 1) * 1.5
        : 0;
      candidate.semanticAvailable = Boolean(baselineVector);
      candidate.finalScore = candidate.score + candidate.phraseScore + candidate.semanticScore;
    }

    // The unchanged input is an explicit baseline. Phrase-level signals can
    // choose among already-qualified corrections, but cannot create one.
    return candidates.sort((a, b) =>
      b.finalScore - a.finalScore || a.changes.length - b.changes.length
    );
  }

  root.correctAssistantText = async function correctAssistantText(value) {
    const original = String(value || "");
    try {
      const dictionary = await loadDictionary();
      const tokens = [...original.matchAll(/[А-Яа-яЁё]{2,}/gu)];
      if (!tokens.length) return { text: original, corrections: [] };

      // Each beam contains one coherent partial reading of the sentence.
      // The unchanged spelling is always retained as a safe alternative.
      let beams = [{ words: [], score: 0, changes: [] }];

      for (let index = 0; index < tokens.length; index += 1) {
        const match = tokens[index];
        const rawWord = match[0];
        const word = normalizeWord(rawWord);
        const start = match.index;
        const end = start + rawWord.length;
        const nextBeams = [];

        for (const beam of beams) {
          const previousWords = beam.words;
          const leftWords = previousWords.slice(-6).map(normalizeWord);
          const rightWords = tokens.slice(index + 1, index + 7).map(item => normalizeWord(item[0]));
          const leftWord = leftWords[leftWords.length - 1] || "";
          const rightWord = rightWords[0] || "";
          const context = {
            fullText: original, start, end, leftWord, rightWord, leftWords, rightWords
          };

          // Unchanged spelling remains a valid path in every circumstance.
          nextBeams.push({
            words: [...previousWords, rawWord],
            score: beam.score,
            changes: beam.changes
          });

          if (beam.changes.length >= MAX_CORRECTIONS_PER_MESSAGE ||
              word.length < MIN_WORD_LENGTH ||
              isProtectedToken(original, start, end)) continue;

          const candidates = collectCandidates(word, dictionary);
          if (!candidates.size) continue;
          const ranked = rankCandidates(word, candidates, dictionary, context);
          if (!ranked.length) continue;

          const originalIsKnown = dictionary.frequencies.has(word);
          const originalContext =
            grammaticalContextScore(word, leftWord, rightWord) +
            phraseContextScore(word, word, original, start, end) +
            morphologicalAgreementScore(word, leftWord, rightWord, dictionary) +
            extendedMorphologyContextScore(word, context, dictionary);

          for (let candidateIndex = 0;
               candidateIndex < Math.min(MAX_BEAM_CANDIDATES, ranked.length);
               candidateIndex += 1) {
            const candidate = ranked[candidateIndex];
            const runnerUp = ranked[candidateIndex + 1];
            const margin = runnerUp ? candidate.score - runnerUp.score : 99;
            const candidateContext = candidate.grammar + candidate.phrase +
              candidate.morphologyAgreement + candidate.extendedAgreement;
            const contextGain = candidateContext - originalContext;
            if (originalIsKnown && contextGain < 2.5) continue;

            let minimumScore;
            let minimumMargin;
            if (candidate.distance === 1) {
              if (candidate.frequency < (word.length <= 3 ? 100000 : 500)) continue;
              minimumMargin = originalIsKnown ? 1.5 : 0.45;
              minimumScore = originalIsKnown ? 7 : 2.2;
            } else {
              if (word.length < 5 || candidate.frequency < 10000) continue;
              const strongSubjectAgreement = candidate.extendedAgreement >= 2.5;
              minimumMargin = strongSubjectAgreement ? 1.2 : 1.4;
              minimumScore = strongSubjectAgreement ? 3.2 : 4.2;
            }
            if (margin < minimumMargin || candidate.score < minimumScore) continue;

            let gain = candidate.score - minimumScore;
            // A choice may also improve agreement with the preceding word.
            if (previousWords.length) {
              const previous = normalizeWord(previousWords[previousWords.length - 1]);
              const beforePrevious = normalizeWord(previousWords[previousWords.length - 2] || "");
              const pairWithCandidate = grammaticalContextScore(previous, beforePrevious, candidate.word);
              const pairWithOriginal = grammaticalContextScore(previous, beforePrevious, word);
              gain += (pairWithCandidate - pairWithOriginal) * 0.5;
            }

            const correctedWord = preserveCase(rawWord, candidate.word);
            nextBeams.push({
              words: [...previousWords, correctedWord],
              score: beam.score + gain,
              changes: [...beam.changes, { from: rawWord, to: correctedWord }]
            });
          }
        }

        nextBeams.sort((a, b) =>
          b.score - a.score || a.changes.length - b.changes.length
        );
        beams = nextBeams.slice(0, MAX_BEAM_WIDTH);
      }

      const rankedBeams = await rankFinalBeams(beams, original, tokens, dictionary);
      const best = rankedBeams[0] || {
        words: tokens.map(item => item[0]), changes: [], text: original
      };
      if (!best.changes.length) return { text: original, corrections: [] };
      return {
        text: best.text,
        corrections: best.changes,
        diagnostics: {
          phraseScore: best.phraseScore || 0,
          semanticSimilarityScore: best.semanticScore || 0,
          semanticScoringAvailable: Boolean(best.semanticAvailable)
        }
      };
    } catch (error) {
      console.warn("[Knowcraft assistant] Typo correction unavailable.", error);
      return { text: original, corrections: [] };
    }
  };

  root.runTypoCorrectionCases = async function runTypoCorrectionCases() {
    const response = await fetch("/static/assistant/knowledge/typo-correction-cases-ru.json", {
      credentials: "same-origin",
      cache: "no-cache"
    });
    if (!response.ok) throw new Error("Не удалось загрузить набор проверочных фраз.");
    const payload = await response.json();
    const results = [];
    for (const item of payload.cases || []) {
      const actual = await root.correctAssistantText(item.input);
      results.push({
        id: item.id,
        kind: item.kind || "uncategorized",
        input: item.input,
        expected: item.expected,
        actual: actual.text,
        passed: actual.text === item.expected,
        corrections: actual.corrections
      });
    }
    const morphologyResults = [];
    for (const item of payload.morphologyCases || []) {
      const analyses = await root.analyzeRussianWord(item.input);
      const analysis = analyses.find(candidate =>
        candidate.lemma === item.lemma && candidate.partOfSpeech === item.partOfSpeech
      );
      const featureChecks = Object.entries(item.features || {}).every(([key, expected]) => {
        if (!analysis) return false;
        const actual = analysis.features[key];
        return Array.isArray(expected)
          ? Array.isArray(actual) && JSON.stringify(actual) === JSON.stringify(expected)
          : actual === expected;
      });
      const caseChecks = !item.cases || (
        analysis && item.cases.every(value => (analysis.features.cases || []).includes(value))
      );
      morphologyResults.push({
        id: item.id,
        input: item.input,
        expectedLemma: item.lemma,
        actual: analysis || null,
        passed: Boolean(analysis && featureChecks && caseChecks)
      });
    }
    const passed = results.filter(item => item.passed).length;
    const morphologyPassed = morphologyResults.filter(item => item.passed).length;
    const correctionCases = results.filter(item => item.expected !== item.input);
    const unchangedCases = results.filter(item => item.expected === item.input);
    const changedOutputs = results.filter(item => item.actual !== item.input);
    const exactCorrections = correctionCases.filter(item => item.actual === item.expected);
    const falseCorrections = changedOutputs.filter(item => item.expected === item.input);
    const wrongCorrections = changedOutputs.filter(item =>
      item.expected !== item.input && item.actual !== item.expected
    );
    const missedCorrections = correctionCases.filter(item => item.actual === item.input);
    const percent = (numerator, denominator) =>
      denominator ? Math.round(numerator / denominator * 10000) / 100 : null;
    const categoryMetrics = {};
    for (const item of results) {
      const category = item.kind || "uncategorized";
      if (!categoryMetrics[category]) {
        categoryMetrics[category] = { total: 0, passed: 0, failed: 0 };
      }
      categoryMetrics[category].total += 1;
      if (item.passed) categoryMetrics[category].passed += 1;
      else categoryMetrics[category].failed += 1;
    }
    return {
      total: results.length,
      passed,
      failed: results.length - passed,
      accuracy: percent(passed, results.length),
      metrics: {
        correctionCases: correctionCases.length,
        unchangedCases: unchangedCases.length,
        exactCorrections: exactCorrections.length,
        changedOutputs: changedOutputs.length,
        falseCorrections: falseCorrections.length,
        wrongCorrections: wrongCorrections.length,
        missedCorrections: missedCorrections.length,
        correctionPrecision: percent(exactCorrections.length, changedOutputs.length),
        correctionRecall: percent(exactCorrections.length, correctionCases.length),
        unchangedAccuracy: percent(
          unchangedCases.filter(item => item.actual === item.input).length,
          unchangedCases.length
        ),
        falseCorrectionRate: percent(falseCorrections.length, unchangedCases.length),
        categories: categoryMetrics
      },
      results,
      morphology: {
        total: morphologyResults.length,
        passed: morphologyPassed,
        failed: morphologyResults.length - morphologyPassed,
        accuracy: percent(morphologyPassed, morphologyResults.length),
        results: morphologyResults
      }
    };
  };

  root.typoCorrectionReady = true;
})();