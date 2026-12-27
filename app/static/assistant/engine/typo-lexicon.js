/*
 * Лексический индекс и морфологическая разметка для typo correction.
 * Загружает frequency/project dictionaries, строит delete/morphology indexes,
 * сохраняет ambiguity и использует morphology engine для продуктивных форм.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createTypoLexicon({fetcher,getMorphologyEngine,reportDiagnosticWarning=()=>{},reportWarning=()=>{}}={}) {
    if(typeof fetcher!=="function"||typeof getMorphologyEngine!=="function"||typeof reportDiagnosticWarning!=="function"||typeof reportWarning!=="function") throw new Error("Typo lexicon dependencies are incomplete.");
    const DICTIONARY_URL="/static/assistant/knowledge/frequency-dictionary-ru.txt";
    const PROJECT_DICTIONARY_URL="/static/assistant/knowledge/typo-dictionary-ru.json?v=99";
    const MAX_DICTIONARY_WORDS=40000;
    const MAX_EDIT_DISTANCE=2;
    let dictionaryPromise=null;

    // Persist expensive derived typo indexes in IndexedDB. Exact source
    // fingerprints invalidate the cache whenever either dictionary changes.
    const INDEX_CACHE_DB = "knowcraft-assistant-indexes";
    const INDEX_CACHE_STORE = "indexes";
    const INDEX_CACHE_KEY = "typo-lexicon-base";
    const INDEX_CACHE_SCHEMA = 2;
    const PROJECT_CACHE_KEY = "typo-lexicon-project";
    // Bump when morphology generation or project index semantics change.
    const PROJECT_CACHE_SCHEMA = 1;

    function openIndexCache() {
      if (typeof indexedDB === "undefined") return Promise.resolve(null);
      return new Promise(resolve => {
        let request;
        try { request = indexedDB.open(INDEX_CACHE_DB, 1); }
        catch (_) { resolve(null); return; }
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(INDEX_CACHE_STORE)) database.createObjectStore(INDEX_CACHE_STORE);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = request.onblocked = () => resolve(null);
      });
    }

    async function readProjectCache() {
      const database = await openIndexCache();
      if (!database) return new Map();
      try {
        const value = await new Promise((resolve, reject) => {
          const request = database.transaction(INDEX_CACHE_STORE, "readonly")
            .objectStore(INDEX_CACHE_STORE).get(PROJECT_CACHE_KEY);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        return value?.schema === PROJECT_CACHE_SCHEMA && value.entries instanceof Map
          ? value.entries : new Map();
      } catch (_) { return new Map(); }
      finally { database.close(); }
    }

    async function writeProjectCache(entries) {
      const database = await openIndexCache();
      if (!database) return;
      try {
        await new Promise((resolve, reject) => {
          const transaction = database.transaction(INDEX_CACHE_STORE, "readwrite");
          transaction.objectStore(INDEX_CACHE_STORE).put({
            schema: PROJECT_CACHE_SCHEMA, entries
          }, PROJECT_CACHE_KEY);
          transaction.oncomplete = resolve;
          transaction.onerror = transaction.onabort = () => reject(transaction.error);
        });
      } catch (error) {
        reportWarning("[Knowcraft assistant] Project typo cache could not be saved:", error);
      } finally { database.close(); }
    }

    // Cache each source entry independently, including its generated signatures
    // and morphology. Replaying cached entries never mutates the base cache.
    function buildProjectEntry(entry) {
      const frequencies = new Map(), deleteIndex = new Map(), morphologyIndex = new Map();
      const lemma = normalizeWord(entry.lemma);
      if (lemma) {
        const basePartOfSpeech = entry.partOfSpeech ||
          (["action", "verb"].includes(entry.category) ? "verb" :
            ["resource", "entity", "attribute", "mechanic", "assistant"].includes(entry.category) ? "noun" : "unknown");
        for (const word of generateProjectForms(entry)) {
          const override = entry.exceptions?.[word] || {};
          registerProjectWord(word, entry, lemma, override.partOfSpeech || basePartOfSpeech,
            override, frequencies, deleteIndex, morphologyIndex);
        }
        for (const [rawWord, override] of Object.entries(entry.exceptions || {})) {
          registerProjectWord(normalizeWord(rawWord), entry, lemma, override.partOfSpeech || basePartOfSpeech,
            override, frequencies, deleteIndex, morphologyIndex);
        }
      }
      return { frequencies, deleteIndex, morphologyIndex };
    }

    function mergeProjectEntry(entry, frequencies, deleteIndex, morphologyIndex) {
      const added = new Set();
      for (const [word, frequency] of entry.frequencies) {
        if (!frequencies.has(word)) {
          frequencies.set(word, frequency);
          added.add(word);
        }
      }
      for (const [signature, words] of entry.deleteIndex) {
        for (const word of words) if (added.has(word)) addIndexEntry(deleteIndex, signature, word);
      }
      for (const [word, analyses] of entry.morphologyIndex) {
        let bucket = morphologyIndex.get(word);
        if (!bucket) morphologyIndex.set(word, bucket = []);
        for (const analysis of analyses) {
          const existing = bucket.find(item => item.lemma === analysis.lemma && item.partOfSpeech === analysis.partOfSpeech);
          if (existing) existing.features = { ...existing.features, ...analysis.features };
          else bucket.push({ ...analysis, features: { ...analysis.features } });
        }
      }
    }

    async function getIndexFingerprint(source) {
      if (!window.crypto?.subtle || typeof TextEncoder === "undefined") return null;
      const payload = [
        "schema=" + INDEX_CACHE_SCHEMA,
        "maxWords=" + MAX_DICTIONARY_WORDS,
        "editDistance=" + MAX_EDIT_DISTANCE,
        source
      ].join("\\n");
      try {
        const digest = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
        return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      } catch (_) {
        return null;
      }
    }

    async function readCachedIndexes(fingerprint) {
      if (!fingerprint) return null;
      const database = await openIndexCache();
      if (!database) return null;
      try {
        const value = await new Promise((resolve, reject) => {
          const transaction = database.transaction(INDEX_CACHE_STORE, "readonly");
          const request = transaction.objectStore(INDEX_CACHE_STORE).get(INDEX_CACHE_KEY);
          request.onsuccess = () => resolve(request.result || null);
          request.onerror = () => reject(request.error);
        });
        if (value?.schema !== INDEX_CACHE_SCHEMA || value.fingerprint !== fingerprint) return null;
        if (!(value.frequencies instanceof Map) || !(value.deleteIndex instanceof Map) ||
            !(value.morphologyIndex instanceof Map)) return null;
        return { frequencies: value.frequencies, deleteIndex: value.deleteIndex, morphologyIndex: value.morphologyIndex };
      } catch (_) {
        return null;
      } finally {
        database.close();
      }
    }

    async function writeCachedIndexes(fingerprint, indexes) {
      if (!fingerprint) return;
      const database = await openIndexCache();
      if (!database) return;
      try {
        await new Promise((resolve, reject) => {
          const transaction = database.transaction(INDEX_CACHE_STORE, "readwrite");
          transaction.objectStore(INDEX_CACHE_STORE).put({
            schema: INDEX_CACHE_SCHEMA,
            fingerprint,
            frequencies: indexes.frequencies,
            deleteIndex: indexes.deleteIndex,
            morphologyIndex: indexes.morphologyIndex,
            savedAt: Date.now()
          }, INDEX_CACHE_KEY);
          transaction.oncomplete = resolve;
          transaction.onerror = transaction.onabort = () => reject(transaction.error);
        });
      } catch (error) {
        reportWarning("[Knowcraft assistant] Typo index cache could not be saved:", error);
      } finally {
        database.close();
      }
    }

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
        return getMorphologyEngine()?.generateForms(entry) || [normalizeWord(entry.lemma)];
      }
    
      function generateVerbForms(entry) {
        return getMorphologyEngine()?.generateForms(entry) || [normalizeWord(entry.lemma)];
      }
    
      function generateProjectForms(entry) {
        if (Array.isArray(entry.forms) && entry.forms.length) return uniqueWords([entry.lemma, ...entry.forms]);
        if (entry.partOfSpeech === "noun" && entry.nounClass) return generateNounForms(entry);
        if (entry.partOfSpeech === "verb") return generateVerbForms(entry);
        return uniqueWords([entry.lemma]);
      }
    
      function registerProjectWord(word, entry, lemma, partOfSpeech, override, frequencies, deleteIndex, morphologyIndex) {
        if (!/^[а-я]{2,}$/u.test(word)) return;
        if (!frequencies.has(word)) {
          frequencies.set(word, 50000);
          for (const signature of deleteVariants(word)) addIndexEntry(deleteIndex, signature, word);
        }
        const lexicalEntry = { ...entry, lemma, partOfSpeech };
        const sharedFeatures = getMorphologyEngine()?.featuresForForm(word, lexicalEntry);
        const inferredFeatures = sharedFeatures && Object.keys(sharedFeatures).length
          ? sharedFeatures
          : inferMorphFeatures(word, lemma, partOfSpeech, entry.gender);
        const features = {
          ...inferredFeatures,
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
    
      async function yieldDictionaryIndexing() {
        if (root.workScheduler?.yield) {
          await root.workScheduler.yield({ minimumDelay: 8 });
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 0));
      }

      async function loadDictionary() {
        if (!dictionaryPromise) {
          dictionaryPromise = fetcher(DICTIONARY_URL, {
            credentials: "same-origin",
            cache: "force-cache"
          }).then(async response => {
            if (!response.ok) throw new Error("Не удалось загрузить русский словарь.");
            const source = await response.text();
            let projectEntries = [];
            let projectDictionaryLoaded = false;
            try {
              const projectResponse = await fetcher(PROJECT_DICTIONARY_URL, {
                credentials: "same-origin",
                cache: "force-cache"
              });
              if (projectResponse.ok) {
                const projectDictionary = await projectResponse.json();
                if (projectDictionary && Array.isArray(projectDictionary.entries)) {
                  projectEntries = projectDictionary.entries;
                  projectDictionaryLoaded = true;
                }
              }
            } catch (error) {
              reportWarning("[Knowcraft assistant] Project typo dictionary unavailable:", error);
              reportDiagnosticWarning?.(error, { stage: "project-typo-dictionary-load" });
            }

            const fingerprint = await getIndexFingerprint(source);
            const cachedIndexes = await readCachedIndexes(fingerprint);
            if (cachedIndexes) reportWarning("[Knowcraft assistant] Restored base typo index from persistent cache.");
            const frequencies = cachedIndexes?.frequencies || new Map();
            const deleteIndex = cachedIndexes?.deleteIndex || new Map();
            const morphologyIndex = cachedIndexes?.morphologyIndex || new Map();
            const lines = cachedIndexes ? [] : source.split(/\r?\n/);
            let sliceStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();

            // Building SymSpell delete signatures for 40k words is CPU-heavy.
            // Keep each main-thread slice short so rendering and input continue.
            if (!cachedIndexes) for (const line of lines) {
              const match = line.trim().match(/^([а-яё]+)\s+(\d+)$/i);
              if (match) {
                const word = normalizeWord(match[1]);
                const frequency = Number(match[2]);
                if (word.length >= 2 && !frequencies.has(word)) {
                  frequencies.set(word, frequency);
                  for (const signature of deleteVariants(word)) {
                    addIndexEntry(deleteIndex, signature, word);
                  }
                }
              }
              if (frequencies.size >= MAX_DICTIONARY_WORDS) break;
              const now = typeof performance !== "undefined" ? performance.now() : Date.now();
              if (now - sliceStartedAt >= 4) {
                await yieldDictionaryIndexing();
                sliceStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
              }
            }

            // Persist only the base before adding project entries. Await the IDB
            // transaction so its structured clone cannot include project forms.
            if (!cachedIndexes) await writeCachedIndexes(fingerprint, { frequencies, deleteIndex, morphologyIndex });

            // Compare exact entry contents, not the entire dictionary. Changed
            // and removed entries are replaced by rebuilding the overlay from
            // current entries; unchanged entries reuse their derived data.
            const previousEntries = await readProjectCache();
            const nextEntries = new Map();
            let projectChanged = false;
            for (const entry of projectEntries) {
              const key = JSON.stringify(entry);
              let derived = nextEntries.get(key) || previousEntries.get(key);
              if (!derived) {
                derived = buildProjectEntry(entry);
                projectChanged = true;
              }
              nextEntries.set(key, derived);
              mergeProjectEntry(derived, frequencies, deleteIndex, morphologyIndex);
              const now = typeof performance !== "undefined" ? performance.now() : Date.now();
              if (now - sliceStartedAt >= 4) {
                await yieldDictionaryIndexing();
                sliceStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
              }
            }
            if (previousEntries.size !== nextEntries.size) projectChanged = true;
            if (projectDictionaryLoaded && projectChanged) await writeProjectCache(nextEntries);
            const indexes = { frequencies, deleteIndex, morphologyIndex };
            return indexes;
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

    return Object.freeze({normalizeWord,deleteVariants,editDistance,addIndexEntry,uniqueWords,generateNounForms,generateVerbForms,generateProjectForms,registerProjectWord,loadDictionary,inferMorphFeatures,analyzeMorphology,morphologicalAgreementScore,MAX_EDIT_DISTANCE});
  }
  root.TypoLexicon=Object.freeze({create:createTypoLexicon});
})();
