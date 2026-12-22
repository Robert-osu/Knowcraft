(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MIN_WORD_LENGTH = 3;
  const MAX_CORRECTIONS_PER_MESSAGE = 2;
  const MAX_BEAM_WIDTH = 8;
  const MAX_BEAM_CANDIDATES = 3;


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

  const typoLexicon = root.TypoLexicon?.create({
    fetcher:(...args)=>fetch(...args),getMorphologyEngine:()=>root.morphologyEngine,
    reportDiagnosticWarning:(...args)=>root.reportDiagnosticWarning?.(...args),
    reportWarning:(...args)=>console.warn(...args)
  });
  if (!typoLexicon) throw new Error("Typo lexicon module is unavailable.");
  const {normalizeWord,deleteVariants,editDistance,addIndexEntry,uniqueWords,generateNounForms,generateVerbForms,generateProjectForms,registerProjectWord,loadDictionary,inferMorphFeatures,analyzeMorphology,morphologicalAgreementScore,MAX_EDIT_DISTANCE}=typoLexicon;
  const typoCandidateRanking = root.TypoCandidateRanking?.create({
    normalizeWord,deleteVariants,editDistance,loadDictionary,analyzeMorphology,morphologicalAgreementScore,MAX_EDIT_DISTANCE,
    getAnalyzeRussianWord:()=>root.analyzeRussianWord,
    getAnalyzeRussianText:()=>root.analyzeRussianText,
    getMorphologyEngine:()=>root.morphologyEngine,
    reportDiagnosticWarning:(...args)=>root.reportDiagnosticWarning?.(...args)
  });
  if (!typoCandidateRanking) throw new Error("Typo candidate ranking module is unavailable.");
  const {
    preserveCase,keyboardDistance,suffixProfile,morphologyScore,phraseContextScore,grammaticalContextScore,
    isAdjectiveLikeModifier,isTransparentContextWord,adjectiveFormSupportsCase,findGoverningPreposition,
    extendedMorphologyContextScore,collectCandidates,editEvidence,isProtectedToken,rankCandidates,correctWord
  } = typoCandidateRanking;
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
        root.reportDiagnosticWarning?.(error, { stage: "typo-semantic-scoring" });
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
            const originalPhrase = phraseContextScore(
              word, word, original, start, end
            );
            // Never replace a known word based only on a higher contextual score.
            // A different valid word can change tense, polarity, or the user's intent.
            if (originalIsKnown) continue;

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
      root.reportDiagnosticWarning?.(error, { stage: "typo-correction" });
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