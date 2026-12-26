/*
 * Candidate scoring/ranking для typo correction.
 * Объединяет keyboard/edit evidence, morphology, agreement, government,
 * phrase context и protected-token policy, не изменяя source text.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createTypoCandidateRanking({
    normalizeWord,deleteVariants,editDistance,loadDictionary,analyzeMorphology,morphologicalAgreementScore,MAX_EDIT_DISTANCE,
    getAnalyzeRussianWord,getAnalyzeRussianText,getMorphologyEngine,reportDiagnosticWarning=()=>{}
  }={}) {
    const required=[normalizeWord,deleteVariants,editDistance,loadDictionary,analyzeMorphology,morphologicalAgreementScore,getAnalyzeRussianWord,getAnalyzeRussianText,getMorphologyEngine,reportDiagnosticWarning];
    if(required.some(value=>typeof value!=="function")||!Number.isFinite(MAX_EDIT_DISTANCE)) throw new Error("Typo candidate ranking dependencies are incomplete.");
    const KEY_ROWS=["йцукенгшщзхъ","фывапролджэ","ячсмитьбю"];
    const CONTEXT_PATTERNS=[
      {pattern:/(?:^|[^а-яё])какая(?:\s+\S+){0,3}\s+помо[щш]ь?(?=$|[^а-яё])/u,expected:"помощь",weight:7},
      {pattern:/(?:^|[^а-яё])добудь\s+кристал{1,2}(?=$|[^а-яё])/u,expected:"добудь",weight:7},
      {pattern:/(?:^|[^а-яё])что\s+ты\s+уме[её]ш[ьъ]?(?=$|[^а-яё])/u,expected:"умеешь",weight:7},
      {pattern:/(?:^|[^а-яё])привет(?=$|[^а-яё])/u,expected:"привет",weight:5},
      {pattern:/(?:^|[^а-яё])расс?кажи\s+о\s+себе(?=$|[^а-яё])/u,expected:"расскажи",weight:5},
      {pattern:/(?:^|[^а-яё])добуд[ьи]?\s+кристал{1,2}(?=$|[^а-яё])/u,expected:"кристалл",weight:6},
      {pattern:/(?:^|[^а-яё])добуд[ьи]?\s+скал[ауые]?(?=$|[^а-яё])/u,expected:"скалу",weight:5}
    ];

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
        const morphologyEngine = getMorphologyEngine();
        const analyzeRussianText = getAnalyzeRussianText();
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
    
      function scorePhraseNaturalness(words, dictionary) {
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

        // Normalize by phrase length; this is a delta signal, not standalone
        // authorization to alter a user's spelling.
        const meanFrequency = frequencyTotal / normalized.length;
        const meanGrammar = grammarChecks ? grammarTotal / grammarChecks : 0;
        return meanFrequency * 0.12 + meanGrammar * 0.3;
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
    
      function isCandidateAcceptable(word, candidate, runnerUp, dictionary) {
        // A known spelling is never replaced: contextual fluency alone must not
        // change the user's valid word, tense, polarity, or intended meaning.
        if (dictionary.frequencies.has(word)) {
          return { accepted: false, reason: "known-original" };
        }

        const margin = runnerUp ? candidate.score - runnerUp.score : 99;
        let minimumScore;
        let minimumMargin;

        if (candidate.distance === 1) {
          const minimumFrequency = word.length <= 3 ? 100000 : 500;
          if (candidate.frequency < minimumFrequency) {
            return { accepted: false, reason: "frequency" };
          }
          minimumMargin = 0.45;
          minimumScore = 2.2;
        } else {
          if (word.length < 5 || candidate.frequency < 10000) {
            return { accepted: false, reason: "frequency-or-length" };
          }
          const strongSubjectAgreement = candidate.extendedAgreement >= 2.5;
          minimumMargin = strongSubjectAgreement ? 1.2 : 1.4;
          minimumScore = strongSubjectAgreement ? 3.2 : 4.2;
        }

        if (margin < minimumMargin) {
          return { accepted: false, reason: "ambiguous-margin", margin, minimumMargin };
        }
        if (candidate.score < minimumScore) {
          return { accepted: false, reason: "low-score", score: candidate.score, minimumScore };
        }
        return { accepted: true, margin, minimumMargin, minimumScore };
      }


    return Object.freeze({
      preserveCase,grammaticalContextScore,scorePhraseNaturalness,collectCandidates,isProtectedToken,
      rankCandidates,isCandidateAcceptable
    });
  }
  root.TypoCandidateRanking=Object.freeze({create:createTypoCandidateRanking});
})();
