/*
 * Основной sentence parser: LexicalLattice -> NP/VP alternatives -> SyntaxParse.
 * Сохраняет альтернативы, роли, coverage, score и unconsumed token indexes.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSyntaxSentenceParser({tokenCandidates,nounPhrases,finiteVerbReading,agreementScore,parseVerbFrames,buildVerb,selectTenseName,parseWhQuestion,getGrammar,getMorphology,realizeStructure,normalize}={}) {
    const required=[tokenCandidates,nounPhrases,finiteVerbReading,agreementScore,parseVerbFrames,buildVerb,selectTenseName,parseWhQuestion,getGrammar,getMorphology,normalize];
    if(required.some(value=>typeof value!=="function")||typeof realizeStructure!=="function") throw new Error("Syntax sentence parser dependencies are incomplete.");

      async function parseSingle(lattice, options = {}) {
        if (lattice?.type !== "LexicalLattice" || !Array.isArray(lattice.tokens)) {
          return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["invalid-lexical-lattice"] };
        }
        const grammar = getGrammar(), morphology = getMorphology();
        if (!grammar || !morphology) {
          return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["grammar-engine-unavailable"] };
        }
        const tokens = lattice.tokens;
        if (!tokens.length) return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["empty-token-sequence"] };
        const candidateSets = tokens.map(tokenCandidates);
        const nps=await nounPhrases(tokens,candidateSets,grammar,morphology,options);
        if(options.syntheticSubject?.tree?.category==="NP")nps.push(options.syntheticSubject);
        const whParse=await parseWhQuestion(lattice,candidateSets,nps,grammar,morphology,options);
        if (whParse) return whParse;
        const parses = [];
        for (let verbIndex = 0; verbIndex < tokens.length; verbIndex++) {
          for (const reading of candidateSets[verbIndex]) {
            if (!finiteVerbReading(reading)) continue;
            const subjects = nps.filter(np => np.grammaticalCase === "nominative"
              && (np.end < verbIndex || np.start > verbIndex))
              .map(np => ({ ...np, agreement: agreementScore(np, reading.features),
                positionScore: np.end < verbIndex ? 0.15 : 0 }))
              .filter(np => np.agreement > -1)
              .sort((left, right) => right.agreement + right.positionScore - left.agreement - left.positionScore
                || Math.abs(left.start - verbIndex) - Math.abs(right.start - verbIndex)
                || right.score - left.score);
            const subjectLimit = Math.max(1, Math.min(24, Number(options.maxSubjectCandidates) || 12));
            for (const subject of subjects.slice(0, subjectLimit)) {
              const vpResults = await parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options);
              for (let complementIndex = 0; complementIndex < vpResults.length; complementIndex++) {
                const vpResult = vpResults[complementIndex];
                const subjectTree = reading.features?.tense !== "past"
                  && ["я", "ты"].includes(subject.tree.pronoun?.lemma)
                  ? { ...subject.tree, agreement: { ...subject.tree.agreement, gender: null },
                      features: { ...subject.tree.features, gender: null }, animate: true }
                  : subject.tree;
                const clause = grammar.mkCl(subjectTree, vpResult.tree, { features: reading.features, punctuation: /[?？]\s*$/u.test(lattice.source) ? "?" : "." });
                if (!clause) continue;
                const tense = grammar.mkTense(selectTenseName(reading.features?.tense));
                const anteriority = grammar.mkAnteriority("ASimul");
                const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
                const polarity = grammar.mkPolarity("PPos");
                let tree = temp && polarity ? grammar.mkUseCl(temp, polarity, clause) : null;
                if (!tree) continue;
                if (/[?？]\s*$/u.test(lattice.source)) {
                  const question = grammar.mkQuestCl(clause);
                  tree = question && temp && polarity ? grammar.mkUseQCl(temp, polarity, question) : null;
                  if (!tree) continue;
                }
                const consumed = new Set(vpResult.consumed);
                const surface = await realizeStructure?.(tree);
                const coverage = consumed.size / tokens.length;
                const score = Math.round((coverage * 0.75 + Math.min(1, subject.agreement / 2.3) * 0.25) * 1000) / 1000;
                parses.push({
                  id: "parse-" + verbIndex + "-" + reading.lemma + "-" + subject.start + "-" + subject.end + "-c" + complementIndex,
                  score, tree, surface: surface || null,
                  roles: [
                    { role: "subject", tokenStart: subject.start, tokenEnd: subject.end, lemma: subject.tree.cn?.head?.lemma || subject.tree.pronoun?.lemma || null },
                    { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex, lemma: reading.lemma },
                    ...[...vpResult.consumed].filter(index => index !== verbIndex).map(index => ({ role: "complement-or-adverbial", tokenStart: index, tokenEnd: index }))
                  ],
                  consumedTokenIndexes: [...consumed].sort((x, y) => x - y),
                  unconsumedTokenIndexes: tokens.map((_, index) => index).filter(index => !consumed.has(index))
                });
              }
            }
          }
        }
        // Short passive participles enter the sentence as predicative
        // complements, not as finite verbs or nominal modifiers.
        for (let participleIndex = 0; participleIndex < tokens.length; participleIndex++) {
          for (const reading of candidateSets[participleIndex]) {
            const features = reading?.features || {};
            if (reading.partOfSpeech !== "verb" || features.form !== "participle" || !features.short) continue;
            const verb = await buildVerb(reading.lemma, grammar, morphology, features);
            if (!verb) continue;
            const subjects = nps.filter(np => np.grammaticalCase === "nominative"
              && (np.end < participleIndex || np.start > participleIndex))
              .map(np => ({ ...np, agreement: agreementScore(np, {
                tense: "past", number: features.number, gender: features.gender
              }) }))
              .filter(np => np.agreement > -1)
              .sort((left, right) => right.agreement - left.agreement || right.score - left.score);
            for (const subject of subjects.slice(0, Math.max(1, Math.min(12, Number(options.maxSubjectCandidates) || 12)))) {
              const participle = grammar.mkParticiple(verb, {
                form: features.participleForm,
                short: true,
                agreement: { number: features.number, gender: features.gender }
              });
              const ap = participle && grammar.mkAP(participle);
              const complement = ap && grammar.mkComp(ap);
              const vp = complement && grammar.mkUseComp(complement);
              const clause = vp && grammar.mkCl(subject.tree, vp, { features: { tense: "present" } });
              if (!clause) continue;
              const tense = grammar.mkTense("TPres");
              const anteriority = grammar.mkAnteriority("ASimul");
              const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
              const polarity = grammar.mkPolarity("PPos");
              const tree = temp && polarity ? grammar.mkUseCl(temp, polarity, clause) : null;
              if (!tree) continue;
              const consumed = new Set([participleIndex]);
              for (let index = subject.start; index <= subject.end; index++) consumed.add(index);
              const surface = await realizeStructure?.(tree);
              const coverage = consumed.size / tokens.length;
              parses.push({
                id: "participle-" + participleIndex + "-" + reading.lemma + "-" + subject.start,
                score: Math.round((coverage * 0.75 + Math.min(1, subject.agreement / 2.3) * 0.25) * 1000) / 1000,
                tree, surface: surface || null,
                roles: [
                  { role: "subject", tokenStart: subject.start, tokenEnd: subject.end,
                    lemma: subject.tree.cn?.head?.lemma || subject.tree.pronoun?.lemma || null },
                  { role: "predicative-participle", tokenStart: participleIndex, tokenEnd: participleIndex, lemma: reading.lemma }
                ],
                consumedTokenIndexes: [...consumed].sort((left, right) => left - right),
                unconsumedTokenIndexes: tokens.map((_, index) => index).filter(index => !consumed.has(index))
              });
            }
          }
        }
        parses.sort((left, right) => right.score - left.score);
        const best = parses.slice(0, Math.max(1, Math.min(5, Number(options.maxParses) || 3)));
        const chosen = best[0];
        const status = !chosen ? "unparsed" : chosen.unconsumedTokenIndexes.length ? "partial" : "parsed";
        return {
          type: "SyntaxParse", version: 1, status,
          parses: best,
          diagnostics: chosen ? (status === "parsed" ? [] : ["some-tokens-unattached"]) : ["no-supported-subject-predicate-frame"],
          latticeVersion: lattice.version
        };
      }

    return Object.freeze({parseSingle});
  }
  root.SyntaxSentenceParser=Object.freeze({create:createSyntaxSentenceParser});
})();
