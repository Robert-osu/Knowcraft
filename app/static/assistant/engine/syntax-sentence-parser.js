/*
 * Основной sentence parser: LexicalLattice -> NP/VP alternatives -> SyntaxParse.
 * Сохраняет альтернативы, роли, coverage, score и unconsumed token indexes.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSyntaxSentenceParser({tokenCandidates,nounPhrases,finiteVerbReading,agreementScore,parseVerbFrames,buildVerb,collectParticipleAdverbials,selectTenseName,parseWhQuestion,getGrammar,getMorphology,realizeStructure,normalize,projectAdverbialRoles}={}) {
    const required=[tokenCandidates,nounPhrases,finiteVerbReading,agreementScore,parseVerbFrames,buildVerb,collectParticipleAdverbials,selectTenseName,parseWhQuestion,getGrammar,getMorphology,normalize,projectAdverbialRoles];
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
            // Russian conversational polar questions commonly omit the second-person subject,
            // even when the user leaves off the question mark.
            if (!subjects.length && reading.features?.person === 2 && reading.features?.tense !== "past") {
              const tree = grammar.mkImplicitSubject?.(reading.features);
              if (tree?.pronoun?.lemma) subjects.push({
                tree, start: -1, end: -1, grammaticalCase: "nominative",
                implicit: true, agreement: agreementScore({ tree }, reading.features),
                positionScore: 0, score: 0
              });
            }
            for (const subject of subjects) {
              const polarQuestion = Boolean(subject.implicit) || /[?？]\s*$/u.test(lattice.source);
              const vpResults = await parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options);
              for (let complementIndex = 0; complementIndex < vpResults.length; complementIndex++) {
                const vpResult = vpResults[complementIndex];
                const subjectTree = reading.features?.tense !== "past"
                  && ["я", "ты"].includes(subject.tree.pronoun?.lemma)
                  ? { ...subject.tree, agreement: { ...subject.tree.agreement, gender: null },
                      features: { ...subject.tree.features, gender: null }, animate: true }
                  : subject.tree;
                const clause = grammar.mkCl(subjectTree, vpResult.tree, { features: reading.features, punctuation: polarQuestion ? "?" : "." });
                if (!clause) continue;
                const tense = grammar.mkTense(selectTenseName(reading.features?.tense));
                const anteriority = grammar.mkAnteriority("ASimul");
                const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
                const polarity = grammar.mkPolarity("PPos");
                let tree = temp && polarity ? grammar.mkUseCl(temp, polarity, clause) : null;
                if (!tree) continue;
                if (polarQuestion) {
                  const question = grammar.mkQuestCl(clause);
                  tree = question && temp && polarity ? grammar.mkUseQCl(temp, polarity, question) : null;
                  if (!tree) continue;
                }
                const consumed = new Set(vpResult.consumed);
                const argumentRoles = [];
                for (let frameIndex = 0; frameIndex < (vpResult.verb?.complements || []).length; frameIndex++) {
                  const frame = vpResult.verb.complements[frameIndex];
                  if (!frame?.role) continue;
                  const complement = vpResult.tree?.complements?.[frameIndex];
                  const findNominalHead = (value, seen = new Set()) => {
                    if (!value || typeof value !== "object" || seen.has(value)) return null;
                    seen.add(value);
                    if (["N", "Pron", "PN"].includes(value.category) && value.lemma) return value.lemma;
                    for (const child of Object.values(value)) {
                      const found = findNominalHead(child, seen);
                      if (found) return found;
                    }
                    return null;
                  };
                  const lemma = findNominalHead(complement);
                  if (!lemma) continue;
                  const headIndexes = [...consumed].filter(tokenIndex =>
                    candidateSets[tokenIndex]?.some(candidate =>
                      ["noun", "pronoun"].includes(candidate.partOfSpeech)
                      && normalize(candidate.lemma) === normalize(lemma)
                    )
                  ).sort((left, right) => left - right);
                  const headIndex = headIndexes[headIndexes.length - 1];
                  if (!Number.isInteger(headIndex)) continue;
                  const prepMatch = frame.preposition
                    ? grammar.matchPrepositionBefore(tokens, headIndex, frame.case, frame.preposition)
                    : null;
                  argumentRoles.push({
                    role: frame.role,
                    tokenStart: prepMatch?.start ?? headIndex,
                    tokenEnd: headIndex,
                    lemma,
                    grammaticalCase: frame.case || null
                  });
                }
                const adverbialRoles = projectAdverbialRoles(vpResult, tokens, candidateSets, grammar, nps);
                const surface = await realizeStructure?.(tree);
                const coverage = consumed.size / tokens.length;
                const score = Math.round((coverage * 0.75 + Math.min(1, subject.agreement / 2.3) * 0.25) * 1000) / 1000;
                parses.push({
                  id: "parse-" + verbIndex + "-" + reading.lemma + "-" + subject.start + "-" + subject.end + "-c" + complementIndex,
                  score, tree, surface: surface || null,
                  roles: [
                    { role: subject.implicit ? "implicit-subject" : "subject", tokenStart: subject.start, tokenEnd: subject.end, lemma: subject.tree.cn?.head?.lemma || subject.tree.pronoun?.lemma || null },
                    ...(polarQuestion ? [{ role: "polar-question", tokenStart: verbIndex, tokenEnd: verbIndex }] : []),
                    { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex, lemma: reading.lemma },
                    ...argumentRoles,
                    ...adverbialRoles,
                    ...[...vpResult.consumed].filter(index => index !== verbIndex
                      && !(Number.isInteger(subject.start) && Number.isInteger(subject.end)
                        && index >= subject.start && index <= subject.end)
                      && ![...argumentRoles, ...adverbialRoles].some(role =>
                        index >= role.tokenStart && index <= role.tokenEnd))
                      .map(index => ({ role: "complement-or-adverbial", tokenStart: index, tokenEnd: index }))
                  ],
                  consumedTokenIndexes: [...consumed].sort((x, y) => x - y),
                  unconsumedTokenIndexes: tokens.map((_, index) => index).filter(index => !consumed.has(index))
                });
              }
            }
          }
        }
        // Short passive participles are predicative complements. They may
        // occur alone in the present or with finite быть in the past.
        for (let participleIndex = 0; participleIndex < tokens.length; participleIndex++) {
          for (const reading of candidateSets[participleIndex]) {
            const features = reading?.features || {};
            if (reading.partOfSpeech !== "verb" || features.form !== "participle" || !features.short) continue;
            const verb = await buildVerb(reading.lemma, grammar, morphology, features);
            if (!verb) continue;
            const auxiliaryOptions = [];
            for (let auxiliaryIndex = Math.max(0, participleIndex - 2); auxiliaryIndex < participleIndex; auxiliaryIndex++) {
              for (const auxiliaryReading of candidateSets[auxiliaryIndex]) {
                const auxiliaryFeatures = auxiliaryReading?.features || {};
                if (auxiliaryReading.partOfSpeech !== "verb" || auxiliaryReading.lemma !== "быть"
                  || auxiliaryFeatures.tense !== "past") continue;
                auxiliaryOptions.push({ index: auxiliaryIndex, reading: auxiliaryReading, features: auxiliaryFeatures });
              }
            }
            // Keep the bare present predicate and each licensed past auxiliary
            // as separate alternatives; the grammar validates agreement.
            const constructions = [{ auxiliary: null, tense: "present" },
              ...auxiliaryOptions.map(auxiliary => ({ auxiliary, tense: "past" }))];
            for (const construction of constructions) {
              const auxiliary = construction.auxiliary;
              const auxiliaryGender = auxiliary?.features.gender
                || (auxiliary ? ({
                  "был": "masculine", "была": "feminine", "было": "neuter"
                })[normalize(tokens[auxiliary.index]?.normalized || tokens[auxiliary.index]?.surface)] : null);
              const auxiliaryNumber = auxiliary?.features.number
                || (auxiliary && normalize(tokens[auxiliary.index]?.normalized || tokens[auxiliary.index]?.surface) === "были" ? "plural" : null);
              const predicateAgreement = {
                tense: construction.tense,
                ...(auxiliaryGender ? { gender: auxiliaryGender } : {}),
                ...(auxiliaryNumber ? { number: auxiliaryNumber } : {})
              };
              const subjects = nps.filter(np => np.grammaticalCase === "nominative"
                && (np.end < participleIndex || np.start > participleIndex)
                && (!auxiliary || !(
                  np.start <= auxiliary.index && np.end >= auxiliary.index
                )))
                .map(np => ({ ...np, agreement: agreementScore(np, {
                  // Short participles are morphologically past even when the
                  // Russian copula is omitted in the present tense.
                  tense: "past",
                  number: features.number || auxiliaryNumber,
                  gender: features.gender || auxiliaryGender
                }) }))
                .filter(np => np.agreement > -1)
                .sort((left, right) => right.agreement - left.agreement || right.score - left.score);
              for (const subject of subjects) {
                const baseBlocked=new Set([participleIndex]);
                for(let index=subject.start;index<=subject.end;index++)baseBlocked.add(index);
                if(auxiliary)baseBlocked.add(auxiliary.index);
                const dependents=[],dependentSpans=[];
                const dependentFrames=(verb.complements||[]).filter(frame=>
                  !(features.participleForm?.startsWith("passive")&&frame?.case==="accusative"));
                let dependentAssignments=[{dependents:[],dependentSpans:[],blocked:new Set(baseBlocked)}];
                for(const frame of dependentFrames){
                  if(!["NP","PP",undefined].includes(frame.category||"NP"))continue;
                  const requiredCase=frame.case||(frame.category==="PP"?"prepositional":"accusative");
                  const nextAssignments=[];
                  for(const assignment of dependentAssignments){
                    nextAssignments.push(assignment);
                    const candidates=nps.filter(np=>np.grammaticalCase===requiredCase
                      &&(frame.preposition||frame.category==="PP"
                        ||!grammar.getPrepositionCases(normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface))?.length)
                      &&!Array.from({length:np.end-np.start+1},(_,offset)=>np.start+offset).some(index=>assignment.blocked.has(index)))
                      .sort((left,right)=>Math.abs(left.start-participleIndex)-Math.abs(right.start-participleIndex)||right.score-left.score);
                    for(const candidate of candidates){
                      const prepIndex=candidate.start-1;
                      const requiresPreposition=Boolean(frame.preposition)||frame.category==="PP";
                      const prepText=requiresPreposition?normalize(tokens[prepIndex]?.normalized||tokens[prepIndex]?.surface):null;
                      let phrase=candidate.tree;
                      if(requiresPreposition){
                        const expected=(Array.isArray(frame.preposition)?frame.preposition:[frame.preposition]).filter(Boolean);
                        if(prepIndex<0||!grammar.matchesPreposition(prepText,requiredCase)
                          ||(expected.length&&!grammar.matchesPrepositionForm(expected,prepText)))continue;
                        const prep=grammar.mkPrep(String(tokens[prepIndex]?.surface||prepText),requiredCase);
                        phrase=prep&&grammar.mkPP(prep,candidate.tree);
                      }
                      if(!phrase||!grammar.matchesVerbComplementFrame(frame,phrase.category==="PP"?phrase.phrase:phrase,prepText))continue;
                      const blocked=new Set(assignment.blocked);
                      if(requiresPreposition)blocked.add(prepIndex);
                      for(let index=candidate.start;index<=candidate.end;index++)blocked.add(index);
                      nextAssignments.push({
                        dependents:[...assignment.dependents,phrase],
                        dependentSpans:[...assignment.dependentSpans,{start:requiresPreposition?prepIndex:candidate.start,end:candidate.end}],
                        blocked
                      });
                    }
                  }
                  dependentAssignments=nextAssignments;
                }
                for(const assignment of dependentAssignments){
                  const dependents=assignment.dependents,dependentSpans=assignment.dependentSpans;
                  const baseBlocked=new Set(assignment.blocked);
                for(const adjuncts of collectParticipleAdverbials(tokens,candidateSets,nps,grammar,baseBlocked)){
                const blockedAfterAdjuncts=new Set(adjuncts.consumed);
                const agentCandidates = reading.features?.participleForm?.startsWith("passive")
                  ? nps.filter(np => np.grammaticalCase === "instrumental"
                    && !grammar.getPrepositionCases(normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface))?.length
                    && grammar.matchesParticipleAgent(np.tree)
                    && Math.abs(np.start - participleIndex) <= 4
                    && !Array.from({length:np.end-np.start+1},(_,offset)=>np.start+offset).some(index=>blockedAfterAdjuncts.has(index)))
                    .sort((left, right) => Math.abs(left.start - participleIndex) - Math.abs(right.start - participleIndex)
                      || right.score - left.score)
                  : [];
                const agents = [null, ...agentCandidates];
                for (const agent of agents) {
                  const participle = grammar.mkParticiple(verb, {
                    form: features.participleForm,
                    short: true,
                    agreement: { number: features.number, gender: features.gender },
                    dependents,
                    adverbials: adjuncts.adverbials,
                    ...(agent ? { agent: agent.tree } : {})
                  });
                  const ap = participle && grammar.mkAP(participle);
                  const complement = ap && grammar.mkComp(ap);
                  const vp = complement && grammar.mkUseComp(complement);
                  const clause = vp && grammar.mkCl(subject.tree, vp, { features: predicateAgreement });
                  if (!clause) continue;
                  const tense = grammar.mkTense(construction.tense === "past" ? "TPast" : "TPres");
                  const anteriority = grammar.mkAnteriority("ASimul");
                  const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
                  const polarity = grammar.mkPolarity("PPos");
                  const tree = temp && polarity ? grammar.mkUseCl(temp, polarity, clause) : null;
                  if (!tree) continue;
                  const consumed = new Set(blockedAfterAdjuncts);
                  if (agent) for (let index = agent.start; index <= agent.end; index++) consumed.add(index);
                  const surface = await realizeStructure?.(tree);
                  const coverage = consumed.size / tokens.length;
                  parses.push({
                    id: "participle-" + participleIndex + "-" + reading.lemma + "-" + subject.start
                      + (auxiliary ? "-aux-" + auxiliary.index : "")
                      + "-deps-" + dependentSpans.map(span=>span.start+"-"+span.end).join("_")
                      + (agent ? "-agent-" + agent.start : ""),
                    score: Math.round((coverage * 0.75 + Math.min(1, subject.agreement / 2.3) * 0.25
                      + (auxiliary ? 0.08 : 0) + (agent ? 0.06 : 0)) * 1000) / 1000,
                    tree, surface: surface || null,
                    roles: [
                      { role: "subject", tokenStart: subject.start, tokenEnd: subject.end,
                        lemma: subject.tree.cn?.head?.lemma || subject.tree.pronoun?.lemma || null },
                      ...(auxiliary ? [{ role: "auxiliary", tokenStart: auxiliary.index, tokenEnd: auxiliary.index, lemma: "быть" }] : []),
                      { role: "predicative-participle", tokenStart: participleIndex, tokenEnd: participleIndex, lemma: reading.lemma },
                      ...dependentSpans.map(span=>({role:"participle-complement",tokenStart:span.start,tokenEnd:span.end})),
                      ...[...adjuncts.consumed].filter(index=>!baseBlocked.has(index)).map(index=>({role:"participle-adverbial",tokenStart:index,tokenEnd:index})),
                      ...(agent ? [{ role: "passive-agent", tokenStart: agent.start, tokenEnd: agent.end,
                        lemma: agent.tree.cn?.head?.lemma || agent.tree.pronoun?.lemma || null }] : [])
                    ],
                    consumedTokenIndexes: [...consumed].sort((left, right) => left - right),
                    unconsumedTokenIndexes: tokens.map((_, index) => index).filter(index => !consumed.has(index))
                  });
                }
                }
              }
            }
          }
        }
                }
        parses.sort((left, right) => right.score - left.score);
        const best = parses;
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
