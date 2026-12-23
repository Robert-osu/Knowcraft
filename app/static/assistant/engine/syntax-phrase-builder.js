/*
 * Синтаксические именные и глагольные группы.
 * Владеет построением NP, валентностных VP, согласованием и
 * разбором глагольных рамок; не выбирает намерение и не исполняет команды.
 * Все входные токены поступают из LexicalLattice, построенной по corrected text.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function createSyntaxPhraseBuilder({
    normalize, CASES, PRONOUN_FORMS, ADVERBS
  } = {}) {
    if (typeof normalize !== "function" || !Array.isArray(CASES)
      || !PRONOUN_FORMS || !ADVERBS) {
      throw new Error("Syntax phrase builder dependencies are incomplete.");
    }

      function tokenCandidates(token) {
        const sourceValues = Array.isArray(token?.candidates) ? token.candidates : [];
        const values = [];
        // Expand correlated morphology bundles into independent parser readings.
        // Every grammar rule now sees one coherent case/number/gender/tense bundle.
        for (const candidate of sourceValues) {
          const variants=candidate?.features?.variants;
          if(Array.isArray(variants)&&variants.length) {
            variants.forEach((features,index)=>values.push({
              ...candidate,
              id:String(candidate.id||"candidate")+":m"+index,
              features:{...features}
            }));
          } else values.push(candidate);
        }
        const surface = normalize(token?.normalized || token?.surface);
        const pronoun = PRONOUN_FORMS[surface];
        if (pronoun) values.push({ id: "closed:" + surface, lemma: pronoun[0], partOfSpeech: "pronoun", features: { cases: pronoun[1] } });
        const prepositionCases=root.russianGrammar?.getPrepositionCases?.(surface);
        if (prepositionCases?.length) values.push({ id: "closed:" + surface, lemma: surface, partOfSpeech: "preposition", features: { cases: prepositionCases } });
        if (ADVERBS.has(surface)) values.push({ id: "closed:" + surface, lemma: surface, partOfSpeech: "adverb", features: {} });
        return values;
      }
    
      function featureVariants(reading) {
        const variants=reading?.features?.variants;
        return Array.isArray(variants)&&variants.length ? variants : [reading?.features||{}];
      }
      function readingHasCase(reading, grammaticalCase) {
        return featureVariants(reading).some(features=>{
          const cases=Array.isArray(features.cases)?features.cases:features.case?[features.case]:[];
          return cases.includes(grammaticalCase);
        });
      }
      function possibleCases(reading, variant=null) {
        const features=variant||reading?.features||{};
        const values=Array.isArray(features.cases)?features.cases:features.case?[features.case]:["nominative"];
        return values.filter(value=>CASES.includes(value));
      }
      function possibleNumbers(reading, variant=null) {
        const features=variant||reading?.features||{};
        return Array.isArray(features.numbers)?features.numbers:[features.number||"singular"];
      }
      async function nounPhrases(tokens, candidateSets, grammar, morphology, options = {}) {
        const result = [];
        const maxModifierVariants = Math.max(1, Math.min(24, Number(options.maxNounPhraseCandidates) || 12));
        for (let headIndex = 0; headIndex < tokens.length; headIndex++) {
          for (const reading of candidateSets[headIndex]) {
            if (reading.partOfSpeech !== "noun") continue;
            const entry = await morphology.getLexicalEntry(reading.lemma);
            const animate = Boolean(entry?.animate);
            // Build each NP from one real morphology bundle; never cross-product
            // aggregate case and number lists from different readings.
            for (const variant of featureVariants(reading)) {
              const gender = variant.gender || reading.features?.gender || entry?.gender || "masculine";
              for (const grammaticalCase of possibleCases(reading,variant)) {
                for (const number of possibleNumbers(reading,variant)) {
                let modifierPaths = [{ modifiers: [], start: headIndex }];
                for (let index = headIndex - 1; index >= 0; index--) {
                  const modifierReadings = candidateSets[index].filter(item => {
                    if (item.partOfSpeech === "adjective") {
                      return grammar.matchesAdjectiveAgreement(item, grammaticalCase, number, gender, animate);
                    }
                    const features = item?.features || {};
                    return item.partOfSpeech === "verb" && features.form === "participle"
                      && features.short !== true
                      && grammar.matchesAdjectiveAgreement(item, grammaticalCase, number, gender, animate);
                  });
                  if (!modifierReadings.length) {
                    const surface = normalize(tokens[index]?.normalized || tokens[index]?.surface);
                    const belongsToDependent = result.some(np => np.start <= index && np.end >= index
                      && np.start > headIndex - 7 && np.end < headIndex && np.grammaticalCase !== "nominative");
                    const isParticiplePhraseConnector = ADVERBS.has(surface)
                      || candidateSets[index].some(item => item.partOfSpeech === "preposition");
                    if (belongsToDependent || isParticiplePhraseConnector) continue;
                    break;
                  }
                  const nextPaths = [];
                  for (const path of modifierPaths) {
                    for (const modifierReading of modifierReadings) {
                      let modifier = null;
                      if (modifierReading.partOfSpeech === "adjective") {
                        const adjectiveEntry = await morphology.getLexicalEntry(modifierReading.lemma);
                        const adjective = grammar.mkA(modifierReading.lemma, {
                          forms: adjectiveEntry?.paradigm?.adjective?.full,
                          shortForms: adjectiveEntry?.paradigm?.adjective?.short || adjectiveEntry?.shortForms,
                          features: modifierReading.features,
                          comparative: adjectiveEntry?.comparative,
                          superlative: adjectiveEntry?.superlative
                        });
                        modifier = adjective;
                      } else {
                        const participleVerb = await buildVerb(modifierReading.lemma, grammar, morphology, modifierReading.features);
                        const participleForm = modifierReading.features?.participleForm;
                        const frames = (participleVerb?.complements || []).filter(frame =>
                          !(participleForm?.startsWith("passive") && frame?.case === "accusative"));
                        const dependents = [];
                        const availablePhrases = result.filter(np => np.start > index && np.end < headIndex);
                        for (const frame of frames) {
                          if (!["NP", "PP"].includes(frame.category || "NP")) break;
                          const requiredCase = frame.case || (frame.category === "PP" ? "prepositional" : "accusative");
                          const choices = availablePhrases.filter(np => np.grammaticalCase === requiredCase
                            && !dependents.some(item => overlaps(np, item.start, item.end)))
                            .sort((left, right) => right.score - left.score || left.start - right.start);
                          let selected = null;
                          for (const candidate of choices) {
                            let phrase = candidate.tree, prepText = null;
                            if (frame.preposition || frame.category === "PP") {
                              const prepIndex = candidate.start - 1;
                              prepText = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
                              const expected = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition])
                                .filter(Boolean).map(normalize);
                              if (prepIndex <= index || !grammar.matchesPreposition(prepText, requiredCase)
                                || (expected.length && !grammar.matchesPrepositionForm(expected, prepText))) continue;
                              const prep = grammar.mkPrep(String(tokens[prepIndex]?.surface || prepText), requiredCase);
                              phrase = prep && grammar.mkPP(prep, candidate.tree);
                              if (!phrase) continue;
                            }
                            if (!grammar.matchesVerbComplementFrame(frame,
                              phrase?.category === "PP" ? phrase.phrase : phrase, prepText)) continue;
                            selected = { phrase, start: candidate.start - (prepText ? 1 : 0), end: candidate.end };
                            break;
                          }
                          if (!selected) break;
                          dependents.push(selected);
                        }
                        const allFramesSatisfied = dependents.length === frames.length;
                        if (participleVerb && participleForm && allFramesSatisfied) {
                          const blocked = new Set([index]);
                          for (const item of dependents) {
                            for (let tokenIndex = item.start; tokenIndex <= item.end; tokenIndex++) blocked.add(tokenIndex);
                          }
                          const agentCandidates = participleForm.startsWith("passive")
                            ? availablePhrases.filter(np => np.grammaticalCase === "instrumental"
                              && !dependents.some(item => overlaps(np, item.start, item.end))
                              && !grammar.getPrepositionCases(normalize(tokens[np.start - 1]?.normalized || tokens[np.start - 1]?.surface))?.length
                              && grammar.matchesParticipleAgent(np.tree))
                              .sort((left, right) => left.start - right.start || right.score - left.score)
                            : [];
                          const agent = agentCandidates[0] || null;
                          if (agent) {
                            for (let tokenIndex = agent.start; tokenIndex <= agent.end; tokenIndex++) blocked.add(tokenIndex);
                          }
                          const adjuncts = collectParticipleAdverbials(tokens, candidateSets, availablePhrases,
                            grammar, blocked, index + 1, headIndex - 1);
                          modifier = grammar.mkParticiple(participleVerb, {
                            form: participleForm, short: false,
                            agreement: { case: grammaticalCase, number, gender },
                            dependents: dependents.map(item => item.phrase),
                            adverbials: adjuncts.adverbials,
                            ...(agent ? { agent: agent.tree } : {})
                          });
                        }
                      }
                      if (!modifier || modifier.category === "Participle" && modifier.short) continue;
                      nextPaths.push({ modifiers: [modifier, ...path.modifiers], start: index });
                      if (nextPaths.length >= maxModifierVariants) break;
                    }
                    if (nextPaths.length >= maxModifierVariants) break;
                  }
                  modifierPaths = nextPaths;
                  if (!modifierPaths.length) break;
                }
                const head = grammar.mkN(reading.lemma, {
                  gender, animate, nounClass: entry?.nounClass
                });
                for (const path of modifierPaths) {
                  const cn = head && grammar.mkCN(head, path.modifiers);
                  const phrase = cn && grammar.mkNP(cn, {
                    grammaticalCase, number, gender, animate
                  });
                  if (phrase) result.push({
                    category: "NP", start: path.start, end: headIndex, headIndex,
                    grammaticalCase, number, gender, animate, tree: phrase,
                    score: 2 + path.modifiers.length * 0.2
                  });
                }
                }
              }
            }
          }
          const surface=normalize(tokens[headIndex]?.normalized||tokens[headIndex]?.surface);
          const relativePronouns={
            "который":[["nominative","masculine","singular",false],["accusative","masculine","singular",false]],
            "которая":[["nominative","feminine","singular",false]],
            "которое":[["nominative","neuter","singular",false],["accusative","neuter","singular",false]],
            "которые":[["nominative",null,"plural",false],["accusative",null,"plural",false]],
            "которого":[["genitive","masculine","singular",false],["accusative","masculine","singular",true]],
            "которой":[["genitive","feminine","singular",false],["dative","feminine","singular",false],["instrumental","feminine","singular",false],["prepositional","feminine","singular",false]],
            "которому":[["dative","masculine","singular",false],["dative","neuter","singular",false]],
            "которую":[["accusative","feminine","singular",false]],
            "которым":[["instrumental","masculine","singular",false],["instrumental","neuter","singular",false],["dative",null,"plural",false]],
            "которых":[["genitive",null,"plural",false],["accusative",null,"plural",true],["prepositional",null,"plural",false]],
            "котором":[["prepositional","masculine","singular",false],["prepositional","neuter","singular",false]],
            "которыми":[["instrumental",null,"plural",false]],
            "которою":[["instrumental","feminine","singular",false]]
          };
          for(const [grammaticalCase,gender,number,animate] of relativePronouns[surface]||[]){
            const agreement={person:3,number,gender:gender||"masculine"};
            const tree={category:"NP",relativePronoun:true,grammaticalCase,agreement,animate};
            result.push({category:"NP",start:headIndex,end:headIndex,headIndex,grammaticalCase,number,gender:gender||"masculine",animate,tree,relativePronoun:true,score:2.5});
          }
          const pronoun = PRONOUN_FORMS[surface];
          if (pronoun) {
            const base = grammar.mkPron(pronoun[0]);
            const genders = ["я", "ты"].includes(pronoun[0]) ? ["masculine", "feminine"] : [null];
            for (const grammaticalCase of pronoun[1]) {
              for (const gender of genders) {
                const phrase = base && grammar.mkNP(base, { grammaticalCase, ...(gender ? { gender } : {}) });
                if (phrase) result.push({
                  category: "NP", start: headIndex, end: headIndex, headIndex,
                  grammaticalCase, number: phrase.agreement?.number || "singular",
                  gender: gender || phrase.agreement?.gender || "masculine",
                  animate: true, tree: phrase, score: gender ? 2.3 : 2.4
                });
              }
            }
          }
        }
        // Attach post-nominal full participles through the GF/RGL constructors.
        // The parser only finds lexical spans and arguments; agreement and
        // government remain owned by the grammar.
        const basePhrases = result.slice();
        const participleLimit = Math.max(1, Math.min(8, Number(options.maxParticipleCandidates) || 4));
        for (const base of basePhrases) {
          let attachedCount = 0;
          const headIndex = base.headIndex ?? base.end;
          // This constructor attaches participles as post-modifiers; do not
          // silently reorder pre-nominal surface material into post-nominal form.
          for (let participleIndex = base.end + 1;
            participleIndex < tokens.length && participleIndex <= base.end + 6 && attachedCount < participleLimit; participleIndex++) {
            if (overlaps(base, participleIndex, participleIndex)) continue;
            for (const reading of candidateSets[participleIndex]) {
              if (attachedCount >= participleLimit) break;
              const features = reading?.features || {};
              if (reading.partOfSpeech !== "verb" || features.form !== "participle" || features.short) continue;
              // Validate the surface participle bundle before attaching it to an NP.
              if (!grammar.matchesAdjectiveAgreement(reading, base.grammaticalCase,
                base.number, base.gender, base.animate)) continue;
              const verb = await buildVerb(reading.lemma, grammar, morphology, features);
              if (!verb) continue;
              const frames = (verb.complements || []).filter(frame =>
                !(features.participleForm?.startsWith("passive") && frame?.case === "accusative")
              );
              const dependentOptions = [];
              for (let frameIndex = 0; frameIndex < frames.length; frameIndex++) {
                const frame = frames[frameIndex];
                if (!["NP", "PP"].includes(frame.category || "NP")) continue;
                const requiredCase = frame.case || (frame.category === "PP" ? "prepositional" : "accusative");
                const candidates = basePhrases.filter(np => np.start > participleIndex
                  && np.grammaticalCase === requiredCase
                  && (frame.preposition || frame.category === "PP"
                    || !grammar.getPrepositionCases(normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface))?.length)
                  && !overlaps(np, base.start, base.end)
                  && !dependentOptions.some(item => overlaps(np, item.start, item.end)))
                  .sort((left, right) => left.start - right.start || right.score - left.score);
                let selected = null;
                for (const candidate of candidates) {
                  let phrase = candidate.tree, prepText = null;
                  if (frame.preposition || frame.category === "PP") {
                    const prepIndex = candidate.start - 1;
                    prepText = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
                    const expected = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition])
                      .filter(Boolean).map(normalize);
                    if (prepIndex <= participleIndex || !grammar.matchesPreposition(prepText, requiredCase)
                      || (expected.length && !grammar.matchesPrepositionForm(expected, prepText))) continue;
                    const prep = grammar.mkPrep(String(tokens[prepIndex]?.surface || prepText), requiredCase);
                    phrase = prep && grammar.mkPP(prep, candidate.tree);
                    if (!phrase) continue;
                  }
                  if (!grammar.matchesVerbComplementFrame(frame, phrase?.category === "PP" ? phrase.phrase : phrase, prepText)) continue;
                  selected = { phrase, start: candidate.start - (prepText ? 1 : 0), end: candidate.end };
                  break;
                }
                if (!selected) break;
                dependentOptions.push(selected);
              }
              const agentCandidates = features.participleForm?.startsWith("passive")
                ? basePhrases.filter(np => np.grammaticalCase === "instrumental"
                  && !grammar.getPrepositionCases(normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface))?.length
                  && Math.abs(np.start - participleIndex) <= 4
                  && !overlaps(np, base.start, base.end)
                  && !dependentOptions.some(item => overlaps(np, item.start, item.end)))
                  .sort((left,right)=>Math.abs(left.start-participleIndex)-Math.abs(right.start-participleIndex)
                    ||right.score-left.score)
                : [];
              const agent = agentCandidates.find(candidate => grammar.matchesParticipleAgent(candidate.tree));
              const blocked=new Set([participleIndex]);
              for(let tokenIndex=base.start;tokenIndex<=base.end;tokenIndex++)blocked.add(tokenIndex);
              for(const item of dependentOptions)for(let tokenIndex=item.start;tokenIndex<=item.end;tokenIndex++)blocked.add(tokenIndex);
              if(agent)for(let tokenIndex=agent.start;tokenIndex<=agent.end;tokenIndex++)blocked.add(tokenIndex);
              const adjuncts=collectParticipleAdverbials(tokens,candidateSets,basePhrases,grammar,blocked,participleIndex+1);
              const participle = grammar.mkParticiple(verb, {
                form: features.participleForm,
                short: false,
                agreement: { case: base.grammaticalCase, number: base.number, gender: base.gender },
                dependents: dependentOptions.map(item => item.phrase),
                adverbials: adjuncts.adverbials,
                ...(agent ? { agent: agent.tree } : {})
              });
              if (!participle) continue;
              const cn = base.tree?.cn && grammar.mkModCN(base.tree.cn, participle);
              const phrase = cn && grammar.mkNP(cn, {
                grammaticalCase: base.grammaticalCase,
                number: base.number,
                gender: base.gender,
                animate: base.animate
              });
              if (!phrase) continue;
              const adjunctIndexes=[...adjuncts.consumed].filter(index=>!blocked.has(index));
              const end = Math.max(base.end, participleIndex, ...dependentOptions.map(item => item.end), ...(agent ? [agent.end] : []), ...adjunctIndexes);
              const start = Math.min(base.start, participleIndex, ...dependentOptions.map(item => item.start), ...(agent ? [agent.start] : []), ...adjunctIndexes);
              result.push({
                ...base, tree: phrase, start, end,
                score: base.score + 0.35 + dependentOptions.length * 0.1 + (agent ? 0.12 : 0),
                participleIndex, agentIndex: agent?.start ?? null
              });
              attachedCount++;
            }
          }
        }
        return result;
      }
    
      function finiteVerbReading(reading) {
        const f = reading?.features || {};
        return reading?.partOfSpeech === "verb"
          && f.form !== "infinitive" && f.form !== "participle" && f.form !== "gerund"
          && ["present", "past", "future"].includes(f.tense);
      }
    
      async function buildVerb(lemma, grammar, morphology, fallbackFeatures = {}) {
        const lexicalEntry = await morphology.getLexicalEntry(lemma);
        const valency = await grammar.getVerb(lemma);
        if (valency) {
          const base = valency.category === "V" ? valency : valency.verb;
          const aspect = lexicalEntry?.aspect || fallbackFeatures.aspect || base?.aspect || "unknown";
          const voice = lexicalEntry?.voice || fallbackFeatures.voice || base?.voice || "active";
          const verb = base ? { ...base, aspect, voice,
            features: { ...(base.features || {}), aspect, voice } } : base;
          return valency.category === "V" ? verb : { ...valency, verb };
        }
        return grammar.mkV(lemma, {
          aspect: lexicalEntry?.aspect || fallbackFeatures.aspect || "unknown",
          voice: lexicalEntry?.voice || fallbackFeatures.voice || "active"
        });
      }
    
      function overlaps(np, start, end) { return np.start <= end && np.end >= start; }
      async function buildInfinitiveVPs(readings, index, tokens, candidateSets, nps, subject, blocked, grammar, morphology, lattice, options, depth = 0) {
        if (depth > 3) return [];
        const maxCandidates = Math.max(1, Math.min(24, Number(options.maxComplementCandidates) || 8));
        const precedingBoundary = blocked.size ? Math.max(...blocked) : index;
        const complementLowerBound = Math.min(index, precedingBoundary);
        const results = [];
    
        for (const reading of readings) {
          if (reading.partOfSpeech !== "verb" || reading.features?.form !== "infinitive") continue;
          const verb = await buildVerb(reading.lemma, grammar, morphology, reading.features);
          if (!verb) continue;
          const frames = verb.complements || [];
    
          async function expand(frameIndex, complements, consumed) {
            if (results.length >= maxCandidates) return;
            if (frameIndex >= frames.length) {
              const phrase = grammar.mkVP(verb, complements, { features: { mood: "infinitive" } });
              if (phrase) results.push({ tree: phrase, consumed: new Set(consumed) });
              return;
            }
    
            const frame = frames[frameIndex];
            if (frame.category === "NP" || !frame.category) {
              const requiredCase = frame.case || "accusative";
              const choices = nps.filter(np => np.start > complementLowerBound && np.grammaticalCase === requiredCase
                && ![...blocked].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex))
                && (!subject || !overlaps(np, subject.start, subject.end))
                && ![...consumed].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex)))
                .filter(np => {
                  if (!frame.preposition) return true;
                  const prepIndex = np.start - 1;
                  const prep = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
                  const expected = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition]).filter(Boolean).map(normalize);
                  return prepIndex > complementLowerBound && grammar.matchesPreposition(prep, requiredCase)
                    && (!expected.length || grammar.matchesPrepositionForm(expected, prep));
                })
                .sort((left, right) => left.start - right.start || right.score - left.score);
              for (const selected of choices) {
                const nextConsumed = new Set(consumed);
                for (let tokenIndex = selected.start; tokenIndex <= selected.end; tokenIndex++) nextConsumed.add(tokenIndex);
                if (frame.preposition) nextConsumed.add(selected.start - 1);
                await expand(frameIndex + 1, [...complements, selected.tree], nextConsumed);
                if (results.length >= maxCandidates) return;
              }
              return;
            }
    
            if (frame.category === "PP") {
              const requiredCase = frame.case || "prepositional";
              const expectedValues = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition])
                .filter(Boolean).map(normalize);
              const choices = nps.filter(np => np.start > complementLowerBound && np.grammaticalCase === requiredCase
                && ![...blocked].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex))
                && ![...consumed].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex))
                && (!subject || !overlaps(np, subject.start, subject.end)))
                .filter(np => {
                  const prepIndex = np.start - 1;
                  const prep = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
                  return prepIndex > complementLowerBound && grammar.matchesPreposition(prep, requiredCase)
                    && (!expectedValues.length || grammar.matchesPrepositionForm(expectedValues, prep));
                })
                .sort((left, right) => left.start - right.start || right.score - left.score);
              for (const selected of choices) {
                const prepText = String(tokens[selected.start - 1]?.surface || tokens[selected.start - 1]?.normalized || "");
                const prep = grammar.mkPrep(prepText, requiredCase), pp = prep && grammar.mkPP(prep, selected.tree);
                if (!pp) continue;
                const nextConsumed = new Set(consumed);
                nextConsumed.add(selected.start - 1);
                for (let tokenIndex = selected.start; tokenIndex <= selected.end; tokenIndex++) nextConsumed.add(tokenIndex);
                await expand(frameIndex + 1, [...complements, pp], nextConsumed);
                if (results.length >= maxCandidates) return;
              }
              return;
            }
    
            if (frame.category === "VP") {
              for (let nestedIndex = index + 1; nestedIndex < tokens.length; nestedIndex++) {
                const nestedAlternatives = await buildInfinitiveVPs(candidateSets[nestedIndex], nestedIndex, tokens,
                  candidateSets, nps, subject, new Set([...blocked, ...consumed]), grammar, morphology, lattice, options, depth + 1);
                for (const nested of nestedAlternatives) {
                  const nextConsumed = new Set(consumed);
                  for (const tokenIndex of nested.consumed) nextConsumed.add(tokenIndex);
                  await expand(frameIndex + 1, [...complements, nested.tree], nextConsumed);
                  if (results.length >= maxCandidates) return;
                }
              }
              return;
            }
    
            if(frame.category==="AP"){
              const adjectiveIndexes=tokens.map((_,adjectiveIndex)=>adjectiveIndex)
                .filter(adjectiveIndex=>adjectiveIndex>complementLowerBound&&adjectiveIndex!==index
                  &&!blocked.has(adjectiveIndex)&&!consumed.has(adjectiveIndex)
                  &&(!subject||!overlaps({start:adjectiveIndex,end:adjectiveIndex},subject.start,subject.end))
                  &&!nps.some(np=>np.start<=adjectiveIndex&&np.end>=adjectiveIndex
                    &&![...blocked,...consumed].some(tokenIndex=>overlaps(np,tokenIndex,tokenIndex))))
                .sort((left,right)=>{
                  const leftAfter=left>index,rightAfter=right>index;
                  if(leftAfter!==rightAfter)return leftAfter?-1:1;
                  return Math.abs(left-index)-Math.abs(right-index);
                });
              for(const adjectiveIndex of adjectiveIndexes){
                for(const adjective of candidateSets[adjectiveIndex].filter(item=>item.partOfSpeech==="adjective")){
                  const ap = grammar.mkAP(grammar.mkA(adjective.lemma, { features: adjective.features }));
                  if (!ap) continue;
                  const nextConsumed = new Set(consumed); nextConsumed.add(adjectiveIndex);
                  await expand(frameIndex + 1, [...complements, ap], nextConsumed);
                  if (results.length >= maxCandidates) return;
                }
              }
              return;
            }
    
            if (frame.category === "S" || frame.category === "QS") {
              const marker = frame.conjunction ? normalize(frame.conjunction) : (frame.category === "S" ? "что" : null);
              const markerIndexes = marker
                ? tokens.map((token, tokenIndex) => normalize(token.normalized || token.surface) === marker && tokenIndex > index ? tokenIndex : -1).filter(tokenIndex => tokenIndex >= 0)
                : [index];
              for (const markerIndex of markerIndexes) {
                const subStart = marker ? markerIndex + 1 : index + 1;
                const sub = sliceLattice(lattice, subStart, tokens.length);
                if (frame.category === "QS") sub.source += "?";
                const parsed = await parse(sub, { ...options, _clauseDepth: (Number(options._clauseDepth) || 0) + 1 });
                for (const candidate of (parsed.parses || []).filter(item => item.tree?.category === frame.category)) {
                  const nextConsumed = new Set(consumed);
                  if (marker) nextConsumed.add(markerIndex);
                  for (let tokenIndex = subStart; tokenIndex < tokens.length; tokenIndex++) nextConsumed.add(tokenIndex);
                  await expand(frameIndex + 1, [...complements, candidate.tree], nextConsumed);
                  if (results.length >= maxCandidates) return;
                }
              }
              return;
            }
          }
    
          await expand(0, [], new Set([index]));
          if (results.length >= maxCandidates) break;
        }
    
        return results;
      }
    

      function collectParticipleAdverbials(tokens,candidateSets,nps,grammar,blockedIndexes=new Set(),startIndex=0,endIndex=tokens.length-1) {
        const consumed=new Set(blockedIndexes),adverbials=[];
        const spanIndexes=(start,end)=>Array.from({length:end-start+1},(_,offset)=>start+offset);
        const isFree=(start,end)=>!spanIndexes(start,end).some(tokenIndex=>consumed.has(tokenIndex));
        const surfaceAt=index=>normalize(tokens[index]?.normalized||tokens[index]?.surface);
        const adverbAt=index=>candidateSets[index]?.find(item=>item.partOfSpeech==="adverb")||null;
        for(let index=Math.max(0,startIndex);index<tokens.length&&index<=endIndex;){
          if(consumed.has(index)){index++;continue;}
          const surface=surfaceAt(index);
          if(candidateSets[index]?.some(finiteVerbReading))break;
          const firstReading=adverbAt(index);
          if(firstReading){
            const members=[grammar.mkAdv(firstReading.lemma)].filter(Boolean);
            const memberIndexes=[index];
            let cursor=index+1, conjunction="и";
            while(cursor<tokens.length&&cursor<=endIndex){
              let separatorEnd=cursor;
              while(separatorEnd<tokens.length&&surfaceAt(separatorEnd)===",")separatorEnd++;
              let conjunctionIndex=separatorEnd;
              let nextIndex=conjunctionIndex;
              if(["и","или"].includes(surfaceAt(conjunctionIndex))){
                conjunction=surfaceAt(conjunctionIndex);
                nextIndex=conjunctionIndex+1;
              }else if(separatorEnd!==cursor){
                break;
              }else break;
              if(nextIndex>endIndex)break;
              const nextReading=adverbAt(nextIndex);
              if(!nextReading||candidateSets[nextIndex]?.some(finiteVerbReading))break;
              const nextMember=grammar.mkAdv(nextReading.lemma);
              if(!nextMember)break;
              members.push(nextMember);
              for(let tokenIndex=cursor;tokenIndex<=nextIndex;tokenIndex++)memberIndexes.push(tokenIndex);
              cursor=nextIndex+1;
            }
            const grouped=members.length>1?grammar.mkConjAdv?.(members,conjunction):null;
            const phrase=grouped||members[0];
            if(phrase){
              adverbials.push(phrase);
              for(const tokenIndex of memberIndexes)consumed.add(tokenIndex);
            }
            index=Math.max(index+1,cursor);
            continue;
          }
          const instrumentalCandidate=nps.filter(np=>np.start===index&&np.end<=endIndex&&np.grammaticalCase==="instrumental"
            &&isFree(np.start,np.end))
            .sort((left,right)=>right.score-left.score)[0];
          if(instrumentalCandidate&&!grammar.matchesParticipleAgent(instrumentalCandidate.tree)){
            const instrumentalAdv=grammar.mkInstrumentalAdv(instrumentalCandidate.tree);
            if(instrumentalAdv){
              adverbials.push(instrumentalAdv);
              for(let tokenIndex=instrumentalCandidate.start;tokenIndex<=instrumentalCandidate.end;tokenIndex++)consumed.add(tokenIndex);
              index=instrumentalCandidate.end+1;
              continue;
            }
          }
          if(grammar.getPrepositionCases(surface)?.length){
            const choices=nps.filter(np=>np.start===index+1&&np.end<=endIndex
              &&grammar.matchesPreposition(surface,np.grammaticalCase)
              &&isFree(np.start,np.end))
              .sort((left,right)=>right.score-left.score||left.end-right.end);
            const selected=choices[0];
            if(selected){
              const prep=grammar.mkPrep(String(tokens[index]?.surface||surface),selected.grammaticalCase);
              const pp=prep&&grammar.mkPP(prep,selected.tree);
              if(pp){
                adverbials.push(pp);consumed.add(index);
                for(let tokenIndex=selected.start;tokenIndex<=selected.end;tokenIndex++)consumed.add(tokenIndex);
                index=selected.end+1;
                continue;
              }
            }
          }
          index++;
        }
        return {adverbials:Object.freeze(adverbials),consumed};
      }

      async function parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options = {}) {
        const verb = await buildVerb(reading.lemma, grammar, morphology, reading.features);
        if (!verb) return [];
        const initialConsumed = new Set([verbIndex]);
        if (subject) for (let index = subject.start; index <= subject.end; index++) initialConsumed.add(index);
        /*
 * Синтаксические именные и глагольные группы.
 * Владеет построением NP, валентностных VP, согласованием и
 * разбором глагольных рамок; не выбирает намерение и не исполняет команды.
 * Все входные токены поступают из LexicalLattice, построенной по corrected text.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function createSyntaxPhraseBuilder({
    normalize, CASES, PRONOUN_FORMS, ADVERBS
  } = {}) {
    if (typeof normalize !== "function" || !Array.isArray(CASES)
      || !PRONOUN_FORMS || !ADVERBS) {
      throw new Error("Syntax phrase builder dependencies are incomplete.");
    }

      function tokenCandidates(token) {
        const sourceValues = Array.isArray(token?.candidates) ? token.candidates : [];
        const values = [];
        // Expand correlated morphology bundles into independent parser readings.
        // Every grammar rule now sees one coherent case/number/gender/tense bundle.
        for (const candidate of sourceValues) {
          const variants=candidate?.features?.variants;
          if(Array.isArray(variants)&&variants.length) {
            variants.forEach((features,index)=>values.push({
              ...candidate,
              id:String(candidate.id||"candidate")+":m"+index,
              features:{...features}
            }));
          } else values.push(candidate);
        }
        const surface = normalize(token?.normalized || token?.surface);
        const pronoun = PRONOUN_FORMS[surface];
        if (pronoun) values.push({ id: "closed:" + surface, lemma: pronoun[0], partOfSpeech: "pronoun", features: { cases: pronoun[1] } });
        const prepositionCases=root.russianGrammar?.getPrepositionCases?.(surface);
        if (prepositionCases?.length) values.push({ id: "closed:" + surface, lemma: surface, partOfSpeech: "preposition", features: { cases: prepositionCases } });
        if (ADVERBS.has(surface)) values.push({ id: "closed:" + surface, lemma: surface, partOfSpeech: "adverb", features: {} });
        return values;
      }
    
      function featureVariants(reading) {
        const variants=reading?.features?.variants;
        return Array.isArray(variants)&&variants.length ? variants : [reading?.features||{}];
      }
      function readingHasCase(reading, grammaticalCase) {
        return featureVariants(reading).some(features=>{
          const cases=Array.isArray(features.cases)?features.cases:features.case?[features.case]:[];
          return cases.includes(grammaticalCase);
        });
      }
      function possibleCases(reading, variant=null) {
        const features=variant||reading?.features||{};
        const values=Array.isArray(features.cases)?features.cases:features.case?[features.case]:["nominative"];
        return values.filter(value=>CASES.includes(value));
      }
      function possibleNumbers(reading, variant=null) {
        const features=variant||reading?.features||{};
        return Array.isArray(features.numbers)?features.numbers:[features.number||"singular"];
      }
      async function nounPhrases(tokens, candidateSets, grammar, morphology, options = {}) {
        const result = [];
        const maxModifierVariants = Math.max(1, Math.min(24, Number(options.maxNounPhraseCandidates) || 12));
        for (let headIndex = 0; headIndex < tokens.length; headIndex++) {
          for (const reading of candidateSets[headIndex]) {
            if (reading.partOfSpeech !== "noun") continue;
            const entry = await morphology.getLexicalEntry(reading.lemma);
            const animate = Boolean(entry?.animate);
            // Build each NP from one real morphology bundle; never cross-product
            // aggregate case and number lists from different readings.
            for (const variant of featureVariants(reading)) {
              const gender = variant.gender || reading.features?.gender || entry?.gender || "masculine";
              for (const grammaticalCase of possibleCases(reading,variant)) {
                for (const number of possibleNumbers(reading,variant)) {
                let modifierPaths = [{ modifiers: [], start: headIndex }];
                for (let index = headIndex - 1; index >= 0; index--) {
                  const modifierReadings = candidateSets[index].filter(item => {
                    if (item.partOfSpeech === "adjective") {
                      return grammar.matchesAdjectiveAgreement(item, grammaticalCase, number, gender, animate);
                    }
                    const features = item?.features || {};
                    return item.partOfSpeech === "verb" && features.form === "participle"
                      && features.short !== true
                      && grammar.matchesAdjectiveAgreement(item, grammaticalCase, number, gender, animate);
                  });
                  if (!modifierReadings.length) {
                    const surface = normalize(tokens[index]?.normalized || tokens[index]?.surface);
                    const belongsToDependent = result.some(np => np.start <= index && np.end >= index
                      && np.start > headIndex - 7 && np.end < headIndex && np.grammaticalCase !== "nominative");
                    const isParticiplePhraseConnector = ADVERBS.has(surface)
                      || candidateSets[index].some(item => item.partOfSpeech === "preposition");
                    if (belongsToDependent || isParticiplePhraseConnector) continue;
                    break;
                  }
                  const nextPaths = [];
                  for (const path of modifierPaths) {
                    for (const modifierReading of modifierReadings) {
                      let modifier = null;
                      if (modifierReading.partOfSpeech === "adjective") {
                        const adjectiveEntry = await morphology.getLexicalEntry(modifierReading.lemma);
                        const adjective = grammar.mkA(modifierReading.lemma, {
                          forms: adjectiveEntry?.paradigm?.adjective?.full,
                          shortForms: adjectiveEntry?.paradigm?.adjective?.short || adjectiveEntry?.shortForms,
                          features: modifierReading.features,
                          comparative: adjectiveEntry?.comparative,
                          superlative: adjectiveEntry?.superlative
                        });
                        modifier = adjective;
                      } else {
                        const participleVerb = await buildVerb(modifierReading.lemma, grammar, morphology, modifierReading.features);
                        const participleForm = modifierReading.features?.participleForm;
                        const frames = (participleVerb?.complements || []).filter(frame =>
                          !(participleForm?.startsWith("passive") && frame?.case === "accusative"));
                        const dependents = [];
                        const availablePhrases = result.filter(np => np.start > index && np.end < headIndex);
                        for (const frame of frames) {
                          if (!["NP", "PP"].includes(frame.category || "NP")) break;
                          const requiredCase = frame.case || (frame.category === "PP" ? "prepositional" : "accusative");
                          const choices = availablePhrases.filter(np => np.grammaticalCase === requiredCase
                            && !dependents.some(item => overlaps(np, item.start, item.end)))
                            .sort((left, right) => right.score - left.score || left.start - right.start);
                          let selected = null;
                          for (const candidate of choices) {
                            let phrase = candidate.tree, prepText = null;
                            if (frame.preposition || frame.category === "PP") {
                              const prepIndex = candidate.start - 1;
                              prepText = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
                              const expected = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition])
                                .filter(Boolean).map(normalize);
                              if (prepIndex <= index || !grammar.matchesPreposition(prepText, requiredCase)
                                || (expected.length && !grammar.matchesPrepositionForm(expected, prepText))) continue;
                              const prep = grammar.mkPrep(String(tokens[prepIndex]?.surface || prepText), requiredCase);
                              phrase = prep && grammar.mkPP(prep, candidate.tree);
                              if (!phrase) continue;
                            }
                            if (!grammar.matchesVerbComplementFrame(frame,
                              phrase?.category === "PP" ? phrase.phrase : phrase, prepText)) continue;
                            selected = { phrase, start: candidate.start - (prepText ? 1 : 0), end: candidate.end };
                            break;
                          }
                          if (!selected) break;
                          dependents.push(selected);
                        }
                        const allFramesSatisfied = dependents.length === frames.length;
                        if (participleVerb && participleForm && allFramesSatisfied) {
                          const blocked = new Set([index]);
                          for (const item of dependents) {
                            for (let tokenIndex = item.start; tokenIndex <= item.end; tokenIndex++) blocked.add(tokenIndex);
                          }
                          const agentCandidates = participleForm.startsWith("passive")
                            ? availablePhrases.filter(np => np.grammaticalCase === "instrumental"
                              && !dependents.some(item => overlaps(np, item.start, item.end))
                              && !grammar.getPrepositionCases(normalize(tokens[np.start - 1]?.normalized || tokens[np.start - 1]?.surface))?.length
                              && grammar.matchesParticipleAgent(np.tree))
                              .sort((left, right) => left.start - right.start || right.score - left.score)
                            : [];
                          const agent = agentCandidates[0] || null;
                          if (agent) {
                            for (let tokenIndex = agent.start; tokenIndex <= agent.end; tokenIndex++) blocked.add(tokenIndex);
                          }
                          const adjuncts = collectParticipleAdverbials(tokens, candidateSets, availablePhrases,
                            grammar, blocked, index + 1, headIndex - 1);
                          modifier = grammar.mkParticiple(participleVerb, {
                            form: participleForm, short: false,
                            agreement: { case: grammaticalCase, number, gender },
                            dependents: dependents.map(item => item.phrase),
                            adverbials: adjuncts.adverbials,
                            ...(agent ? { agent: agent.tree } : {})
                          });
                        }
                      }
                      if (!modifier || modifier.category === "Participle" && modifier.short) continue;
                      nextPaths.push({ modifiers: [modifier, ...path.modifiers], start: index });
                      if (nextPaths.length >= maxModifierVariants) break;
                    }
                    if (nextPaths.length >= maxModifierVariants) break;
                  }
                  modifierPaths = nextPaths;
                  if (!modifierPaths.length) break;
                }
                const head = grammar.mkN(reading.lemma, {
                  gender, animate, nounClass: entry?.nounClass
                });
                for (const path of modifierPaths) {
                  const cn = head && grammar.mkCN(head, path.modifiers);
                  const phrase = cn && grammar.mkNP(cn, {
                    grammaticalCase, number, gender, animate
                  });
                  if (phrase) result.push({
                    category: "NP", start: path.start, end: headIndex, headIndex,
                    grammaticalCase, number, gender, animate, tree: phrase,
                    score: 2 + path.modifiers.length * 0.2
                  });
                }
                }
              }
            }
          }
          const surface=normalize(tokens[headIndex]?.normalized||tokens[headIndex]?.surface);
          const relativePronouns={
            "который":[["nominative","masculine","singular",false],["accusative","masculine","singular",false]],
            "которая":[["nominative","feminine","singular",false]],
            "которое":[["nominative","neuter","singular",false],["accusative","neuter","singular",false]],
            "которые":[["nominative",null,"plural",false],["accusative",null,"plural",false]],
            "которого":[["genitive","masculine","singular",false],["accusative","masculine","singular",true]],
            "которой":[["genitive","feminine","singular",false],["dative","feminine","singular",false],["instrumental","feminine","singular",false],["prepositional","feminine","singular",false]],
            "которому":[["dative","masculine","singular",false],["dative","neuter","singular",false]],
            "которую":[["accusative","feminine","singular",false]],
            "которым":[["instrumental","masculine","singular",false],["instrumental","neuter","singular",false],["dative",null,"plural",false]],
            "которых":[["genitive",null,"plural",false],["accusative",null,"plural",true],["prepositional",null,"plural",false]],
            "котором":[["prepositional","masculine","singular",false],["prepositional","neuter","singular",false]],
            "которыми":[["instrumental",null,"plural",false]],
            "которою":[["instrumental","feminine","singular",false]]
          };
          for(const [grammaticalCase,gender,number,animate] of relativePronouns[surface]||[]){
            const agreement={person:3,number,gender:gender||"masculine"};
            const tree={category:"NP",relativePronoun:true,grammaticalCase,agreement,animate};
            result.push({category:"NP",start:headIndex,end:headIndex,headIndex,grammaticalCase,number,gender:gender||"masculine",animate,tree,relativePronoun:true,score:2.5});
          }
          const pronoun = PRONOUN_FORMS[surface];
          if (pronoun) {
            const base = grammar.mkPron(pronoun[0]);
            const genders = ["я", "ты"].includes(pronoun[0]) ? ["masculine", "feminine"] : [null];
            for (const grammaticalCase of pronoun[1]) {
              for (const gender of genders) {
                const phrase = base && grammar.mkNP(base, { grammaticalCase, ...(gender ? { gender } : {}) });
                if (phrase) result.push({
                  category: "NP", start: headIndex, end: headIndex, headIndex,
                  grammaticalCase, number: phrase.agreement?.number || "singular",
                  gender: gender || phrase.agreement?.gender || "masculine",
                  animate: true, tree: phrase, score: gender ? 2.3 : 2.4
                });
              }
            }
          }
        }
        // Attach post-nominal full participles through the GF/RGL constructors.
        // The parser only finds lexical spans and arguments; agreement and
        // government remain owned by the grammar.
        const basePhrases = result.slice();
        const participleLimit = Math.max(1, Math.min(8, Number(options.maxParticipleCandidates) || 4));
        for (const base of basePhrases) {
          let attachedCount = 0;
          const headIndex = base.headIndex ?? base.end;
          // This constructor attaches participles as post-modifiers; do not
          // silently reorder pre-nominal surface material into post-nominal form.
          for (let participleIndex = base.end + 1;
            participleIndex < tokens.length && participleIndex <= base.end + 6 && attachedCount < participleLimit; participleIndex++) {
            if (overlaps(base, participleIndex, participleIndex)) continue;
            for (const reading of candidateSets[participleIndex]) {
              if (attachedCount >= participleLimit) break;
              const features = reading?.features || {};
              if (reading.partOfSpeech !== "verb" || features.form !== "participle" || features.short) continue;
              // Validate the surface participle bundle before attaching it to an NP.
              if (!grammar.matchesAdjectiveAgreement(reading, base.grammaticalCase,
                base.number, base.gender, base.animate)) continue;
              const verb = await buildVerb(reading.lemma, grammar, morphology, features);
              if (!verb) continue;
              const frames = (verb.complements || []).filter(frame =>
                !(features.participleForm?.startsWith("passive") && frame?.case === "accusative")
              );
              const dependentOptions = [];
              for (let frameIndex = 0; frameIndex < frames.length; frameIndex++) {
                const frame = frames[frameIndex];
                if (!["NP", "PP"].includes(frame.category || "NP")) continue;
                const requiredCase = frame.case || (frame.category === "PP" ? "prepositional" : "accusative");
                const candidates = basePhrases.filter(np => np.start > participleIndex
                  && np.grammaticalCase === requiredCase
                  && (frame.preposition || frame.category === "PP"
                    || !grammar.getPrepositionCases(normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface))?.length)
                  && !overlaps(np, base.start, base.end)
                  && !dependentOptions.some(item => overlaps(np, item.start, item.end)))
                  .sort((left, right) => left.start - right.start || right.score - left.score);
                let selected = null;
                for (const candidate of candidates) {
                  let phrase = candidate.tree, prepText = null;
                  if (frame.preposition || frame.category === "PP") {
                    const prepIndex = candidate.start - 1;
                    prepText = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
                    const expected = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition])
                      .filter(Boolean).map(normalize);
                    if (prepIndex <= participleIndex || !grammar.matchesPreposition(prepText, requiredCase)
                      || (expected.length && !grammar.matchesPrepositionForm(expected, prepText))) continue;
                    const prep = grammar.mkPrep(String(tokens[prepIndex]?.surface || prepText), requiredCase);
                    phrase = prep && grammar.mkPP(prep, candidate.tree);
                    if (!phrase) continue;
                  }
                  if (!grammar.matchesVerbComplementFrame(frame, phrase?.category === "PP" ? phrase.phrase : phrase, prepText)) continue;
                  selected = { phrase, start: candidate.start - (prepText ? 1 : 0), end: candidate.end };
                  break;
                }
                if (!selected) break;
                dependentOptions.push(selected);
              }
              const agentCandidates = features.participleForm?.startsWith("passive")
                ? basePhrases.filter(np => np.grammaticalCase === "instrumental"
                  && !grammar.getPrepositionCases(normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface))?.length
                  && Math.abs(np.start - participleIndex) <= 4
                  && !overlaps(np, base.start, base.end)
                  && !dependentOptions.some(item => overlaps(np, item.start, item.end)))
                  .sort((left,right)=>Math.abs(left.start-participleIndex)-Math.abs(right.start-participleIndex)
                    ||right.score-left.score)
                : [];
              const agent = agentCandidates.find(candidate => grammar.matchesParticipleAgent(candidate.tree));
              const blocked=new Set([participleIndex]);
              for(let tokenIndex=base.start;tokenIndex<=base.end;tokenIndex++)blocked.add(tokenIndex);
              for(const item of dependentOptions)for(let tokenIndex=item.start;tokenIndex<=item.end;tokenIndex++)blocked.add(tokenIndex);
              if(agent)for(let tokenIndex=agent.start;tokenIndex<=agent.end;tokenIndex++)blocked.add(tokenIndex);
              const adjuncts=collectParticipleAdverbials(tokens,candidateSets,basePhrases,grammar,blocked,participleIndex+1);
              const participle = grammar.mkParticiple(verb, {
                form: features.participleForm,
                short: false,
                agreement: { case: base.grammaticalCase, number: base.number, gender: base.gender },
                dependents: dependentOptions.map(item => item.phrase),
                adverbials: adjuncts.adverbials,
                ...(agent ? { agent: agent.tree } : {})
              });
              if (!participle) continue;
              const cn = base.tree?.cn && grammar.mkModCN(base.tree.cn, participle);
              const phrase = cn && grammar.mkNP(cn, {
                grammaticalCase: base.grammaticalCase,
                number: base.number,
                gender: base.gender,
                animate: base.animate
              });
              if (!phrase) continue;
              const adjunctIndexes=[...adjuncts.consumed].filter(index=>!blocked.has(index));
              const end = Math.max(base.end, participleIndex, ...dependentOptions.map(item => item.end), ...(agent ? [agent.end] : []), ...adjunctIndexes);
              const start = Math.min(base.start, participleIndex, ...dependentOptions.map(item => item.start), ...(agent ? [agent.start] : []), ...adjunctIndexes);
              result.push({
                ...base, tree: phrase, start, end,
                score: base.score + 0.35 + dependentOptions.length * 0.1 + (agent ? 0.12 : 0),
                participleIndex, agentIndex: agent?.start ?? null
              });
              attachedCount++;
            }
          }
        }
        return result;
      }
    
      function finiteVerbReading(reading) {
        const f = reading?.features || {};
        return reading?.partOfSpeech === "verb"
          && f.form !== "infinitive" && f.form !== "participle" && f.form !== "gerund"
          && ["present", "past", "future"].includes(f.tense);
      }
    
      async function buildVerb(lemma, grammar, morphology, fallbackFeatures = {}) {
        const lexicalEntry = await morphology.getLexicalEntry(lemma);
        const valency = await grammar.getVerb(lemma);
        if (valency) {
          const base = valency.category === "V" ? valency : valency.verb;
          const aspect = lexicalEntry?.aspect || fallbackFeatures.aspect || base?.aspect || "unknown";
          const voice = lexicalEntry?.voice || fallbackFeatures.voice || base?.voice || "active";
          const verb = base ? { ...base, aspect, voice,
            features: { ...(base.features || {}), aspect, voice } } : base;
          return valency.category === "V" ? verb : { ...valency, verb };
        }
        return grammar.mkV(lemma, {
          aspect: lexicalEntry?.aspect || fallbackFeatures.aspect || "unknown",
          voice: lexicalEntry?.voice || fallbackFeatures.voice || "active"
        });
      }
    
      function overlaps(np, start, end) { return np.start <= end && np.end >= start; }
      async function buildInfinitiveVPs(readings, index, tokens, candidateSets, nps, subject, blocked, grammar, morphology, lattice, options, depth = 0) {
        if (depth > 3) return [];
        const maxCandidates = Math.max(1, Math.min(24, Number(options.maxComplementCandidates) || 8));
        const precedingBoundary = blocked.size ? Math.max(...blocked) : index;
        const complementLowerBound = Math.min(index, precedingBoundary);
        const results = [];
    
        for (const reading of readings) {
          if (reading.partOfSpeech !== "verb" || reading.features?.form !== "infinitive") continue;
          const verb = await buildVerb(reading.lemma, grammar, morphology, reading.features);
          if (!verb) continue;
          const frames = verb.complements || [];
    
          async function expand(frameIndex, complements, consumed) {
            if (results.length >= maxCandidates) return;
            if (frameIndex >= frames.length) {
              const phrase = grammar.mkVP(verb, complements, { features: { mood: "infinitive" } });
              if (phrase) results.push({ tree: phrase, consumed: new Set(consumed) });
              return;
            }
    
            const frame = frames[frameIndex];
            if (frame.category === "NP" || !frame.category) {
              const requiredCase = frame.case || "accusative";
              const choices = nps.filter(np => np.start > complementLowerBound && np.grammaticalCase === requiredCase
                && ![...blocked].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex))
                && (!subject || !overlaps(np, subject.start, subject.end))
                && ![...consumed].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex)))
                .filter(np => {
                  if (!frame.preposition) return true;
                  const prepIndex = np.start - 1;
                  const prep = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
                  const expected = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition]).filter(Boolean).map(normalize);
                  return prepIndex > complementLowerBound && grammar.matchesPreposition(prep, requiredCase)
                    && (!expected.length || grammar.matchesPrepositionForm(expected, prep));
                })
                .sort((left, right) => left.start - right.start || right.score - left.score);
              for (const selected of choices) {
                const nextConsumed = new Set(consumed);
                for (let tokenIndex = selected.start; tokenIndex <= selected.end; tokenIndex++) nextConsumed.add(tokenIndex);
                if (frame.preposition) nextConsumed.add(selected.start - 1);
                await expand(frameIndex + 1, [...complements, selected.tree], nextConsumed);
                if (results.length >= maxCandidates) return;
              }
              return;
            }
    
            if (frame.category === "PP") {
              const requiredCase = frame.case || "prepositional";
              const expectedValues = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition])
                .filter(Boolean).map(normalize);
              const choices = nps.filter(np => np.start > complementLowerBound && np.grammaticalCase === requiredCase
                && ![...blocked].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex))
                && ![...consumed].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex))
                && (!subject || !overlaps(np, subject.start, subject.end)))
                .filter(np => {
                  const prepIndex = np.start - 1;
                  const prep = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
                  return prepIndex > complementLowerBound && grammar.matchesPreposition(prep, requiredCase)
                    && (!expectedValues.length || grammar.matchesPrepositionForm(expectedValues, prep));
                })
                .sort((left, right) => left.start - right.start || right.score - left.score);
              for (const selected of choices) {
                const prepText = String(tokens[selected.start - 1]?.surface || tokens[selected.start - 1]?.normalized || "");
                const prep = grammar.mkPrep(prepText, requiredCase), pp = prep && grammar.mkPP(prep, selected.tree);
                if (!pp) continue;
                const nextConsumed = new Set(consumed);
                nextConsumed.add(selected.start - 1);
                for (let tokenIndex = selected.start; tokenIndex <= selected.end; tokenIndex++) nextConsumed.add(tokenIndex);
                await expand(frameIndex + 1, [...complements, pp], nextConsumed);
                if (results.length >= maxCandidates) return;
              }
              return;
            }
    
            if (frame.category === "VP") {
              for (let nestedIndex = index + 1; nestedIndex < tokens.length; nestedIndex++) {
                const nestedAlternatives = await buildInfinitiveVPs(candidateSets[nestedIndex], nestedIndex, tokens,
                  candidateSets, nps, subject, new Set([...blocked, ...consumed]), grammar, morphology, lattice, options, depth + 1);
                for (const nested of nestedAlternatives) {
                  const nextConsumed = new Set(consumed);
                  for (const tokenIndex of nested.consumed) nextConsumed.add(tokenIndex);
                  await expand(frameIndex + 1, [...complements, nested.tree], nextConsumed);
                  if (results.length >= maxCandidates) return;
                }
              }
              return;
            }
    
            if(frame.category==="AP"){
              const adjectiveIndexes=tokens.map((_,adjectiveIndex)=>adjectiveIndex)
                .filter(adjectiveIndex=>adjectiveIndex>complementLowerBound&&adjectiveIndex!==index
                  &&!blocked.has(adjectiveIndex)&&!consumed.has(adjectiveIndex)
                  &&(!subject||!overlaps({start:adjectiveIndex,end:adjectiveIndex},subject.start,subject.end))
                  &&!nps.some(np=>np.start<=adjectiveIndex&&np.end>=adjectiveIndex
                    &&![...blocked,...consumed].some(tokenIndex=>overlaps(np,tokenIndex,tokenIndex))))
                .sort((left,right)=>{
                  const leftAfter=left>index,rightAfter=right>index;
                  if(leftAfter!==rightAfter)return leftAfter?-1:1;
                  return Math.abs(left-index)-Math.abs(right-index);
                });
              for(const adjectiveIndex of adjectiveIndexes){
                for(const adjective of candidateSets[adjectiveIndex].filter(item=>item.partOfSpeech==="adjective")){
                  const ap = grammar.mkAP(grammar.mkA(adjective.lemma, { features: adjective.features }));
                  if (!ap) continue;
                  const nextConsumed = new Set(consumed); nextConsumed.add(adjectiveIndex);
                  await expand(frameIndex + 1, [...complements, ap], nextConsumed);
                  if (results.length >= maxCandidates) return;
                }
              }
              return;
            }
    
            if (frame.category === "S" || frame.category === "QS") {
              const marker = frame.conjunction ? normalize(frame.conjunction) : (frame.category === "S" ? "что" : null);
              const markerIndexes = marker
                ? tokens.map((token, tokenIndex) => normalize(token.normalized || token.surface) === marker && tokenIndex > index ? tokenIndex : -1).filter(tokenIndex => tokenIndex >= 0)
                : [index];
              for (const markerIndex of markerIndexes) {
                const subStart = marker ? markerIndex + 1 : index + 1;
                const sub = sliceLattice(lattice, subStart, tokens.length);
                if (frame.category === "QS") sub.source += "?";
                const parsed = await parse(sub, { ...options, _clauseDepth: (Number(options._clauseDepth) || 0) + 1 });
                for (const candidate of (parsed.parses || []).filter(item => item.tree?.category === frame.category)) {
                  const nextConsumed = new Set(consumed);
                  if (marker) nextConsumed.add(markerIndex);
                  for (let tokenIndex = subStart; tokenIndex < tokens.length; tokenIndex++) nextConsumed.add(tokenIndex);
                  await expand(frameIndex + 1, [...complements, candidate.tree], nextConsumed);
                  if (results.length >= maxCandidates) return;
                }
              }
              return;
            }
          }
    
          await expand(0, [], new Set([index]));
          if (results.length >= maxCandidates) break;
        }
    
        return results;
      }
    

      function collectParticipleAdverbials(tokens,candidateSets,nps,grammar,blockedIndexes=new Set(),startIndex=0,endIndex=tokens.length-1) {
        const consumed=new Set(blockedIndexes),adverbials=[];
        const spanIndexes=(start,end)=>Array.from({length:end-start+1},(_,offset)=>start+offset);
        const isFree=(start,end)=>!spanIndexes(start,end).some(tokenIndex=>consumed.has(tokenIndex));
        const surfaceAt=index=>normalize(tokens[index]?.normalized||tokens[index]?.surface);
        const adverbAt=index=>candidateSets[index]?.find(item=>item.partOfSpeech==="adverb")||null;
        for(let index=Math.max(0,startIndex);index<tokens.length&&index<=endIndex;){
          if(consumed.has(index)){index++;continue;}
          const surface=surfaceAt(index);
          if(candidateSets[index]?.some(finiteVerbReading))break;
          const firstReading=adverbAt(index);
          if(firstReading){
            const members=[grammar.mkAdv(firstReading.lemma)].filter(Boolean);
            const memberIndexes=[index];
            let cursor=index+1, conjunction="и";
            while(cursor<tokens.length&&cursor<=endIndex){
              let separatorEnd=cursor;
              while(separatorEnd<tokens.length&&surfaceAt(separatorEnd)===",")separatorEnd++;
              let conjunctionIndex=separatorEnd;
              let nextIndex=conjunctionIndex;
              if(["и","или"].includes(surfaceAt(conjunctionIndex))){
                conjunction=surfaceAt(conjunctionIndex);
                nextIndex=conjunctionIndex+1;
              }else if(separatorEnd!==cursor){
                break;
              }else break;
              if(nextIndex>endIndex)break;
              const nextReading=adverbAt(nextIndex);
              if(!nextReading||candidateSets[nextIndex]?.some(finiteVerbReading))break;
              const nextMember=grammar.mkAdv(nextReading.lemma);
              if(!nextMember)break;
              members.push(nextMember);
              for(let tokenIndex=cursor;tokenIndex<=nextIndex;tokenIndex++)memberIndexes.push(tokenIndex);
              cursor=nextIndex+1;
            }
            const grouped=members.length>1?grammar.mkConjAdv?.(members,conjunction):null;
            const phrase=grouped||members[0];
            if(phrase){
              adverbials.push(phrase);
              for(const tokenIndex of memberIndexes)consumed.add(tokenIndex);
            }
            index=Math.max(index+1,cursor);
            continue;
          }
          const instrumentalCandidate=nps.filter(np=>np.start===index&&np.end<=endIndex&&np.grammaticalCase==="instrumental"
            &&isFree(np.start,np.end))
            .sort((left,right)=>right.score-left.score)[0];
          if(instrumentalCandidate&&!grammar.matchesParticipleAgent(instrumentalCandidate.tree)){
            const instrumentalAdv=grammar.mkInstrumentalAdv(instrumentalCandidate.tree);
            if(instrumentalAdv){
              adverbials.push(instrumentalAdv);
              for(let tokenIndex=instrumentalCandidate.start;tokenIndex<=instrumentalCandidate.end;tokenIndex++)consumed.add(tokenIndex);
              index=instrumentalCandidate.end+1;
              continue;
            }
          }
          if(grammar.getPrepositionCases(surface)?.length){
            const choices=nps.filter(np=>np.start===index+1&&np.end<=endIndex
              &&grammar.matchesPreposition(surface,np.grammaticalCase)
              &&isFree(np.start,np.end))
              .sort((left,right)=>right.score-left.score||left.end-right.end);
            const selected=choices[0];
            if(selected){
              const prep=grammar.mkPrep(String(tokens[index]?.surface||surface),selected.grammaticalCase);
              const pp=prep&&grammar.mkPP(prep,selected.tree);
              if(pp){
                adverbials.push(pp);consumed.add(index);
                for(let tokenIndex=selected.start;tokenIndex<=selected.end;tokenIndex++)consumed.add(tokenIndex);
                index=selected.end+1;
                continue;
              }
            }
          }
          index++;
        }
        return {adverbials:Object.freeze(adverbials),consumed};
      }

      async function parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options = {}) {
        const verb = await buildVerb(reading.lemma, grammar, morphology, reading.features);
        if (!verb) return [];
        const initialConsumed = new Set([verbIndex]);
        if (subject) for (let index = subject.start; index <= subject.end; index++) initialConsumed.add(index);
        const maxCandidates = Math.max(1, Math.min(24, Number(options.maxComplementCandidates) || 24));
        const results = [], resultGroups = [];
        const frames = verb.complements || [];
    
        async function expand(frameIndex, complements, consumed) {

          if (frameIndex >= frames.length) {
            const features = { tense: reading.features?.tense || "present", mood: "indicative", polarity: "positive",
              ...(reading.features?.aspect ? { aspect: reading.features.aspect } : {}) };
    
            const variants = [];
            async function attachAdverbials(index, adverbials, branchConsumed) {
              if (variants.length >= maxCandidates) return;
              while (index < tokens.length && branchConsumed.has(index)) index++;
              if (index >= tokens.length) {
                const phrase = grammar.mkVP(verb, complements, { features, adverbials });
                if (phrase) variants.push({ tree: phrase, consumed: new Set(branchConsumed), verb, features });
                return;
              }
    
              const surface = normalize(tokens[index]?.normalized || tokens[index]?.surface);
              const adjunctChoices = [];
              for (const adverbReading of candidateSets[index].filter(item => item.partOfSpeech === "adverb")) {
                const adverb = grammar.mkAdv(adverbReading.lemma);
                if (adverb) adjunctChoices.push({ tree: adverb, consumed: [index] });
              }
              if (grammar.getPrepositionCases(surface)?.length) {
                const ppChoices = nps.filter(np => np.start === index + 1
                  && grammar.matchesPreposition(surface, np.grammaticalCase)
                  && ![...branchConsumed].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex)))
                  .sort((left, right) => right.score - left.score || left.end - right.end);
                for (const possibleNP of ppChoices) {
                  const prep = grammar.mkPrep(surface, possibleNP.grammaticalCase);
                  const pp = prep && grammar.mkPP(prep, possibleNP.tree);
                  if (!pp) continue;
                  adjunctChoices.push({ tree: pp,
                    consumed: [index, ...Array.from({ length: possibleNP.end - possibleNP.start + 1 }, (_, offset) => possibleNP.start + offset)] });
                }
              }
    
              // Prefer complete adjunct attachments; the bounded result cap prevents runaway branching.
              for (const choice of adjunctChoices) {
                const nextConsumed = new Set(branchConsumed);
                for (const tokenIndex of choice.consumed) nextConsumed.add(tokenIndex);
                await attachAdverbials(index + 1, [...adverbials, choice.tree], nextConsumed);
                if (variants.length >= maxCandidates) return;
              }
              // Keep the alternative in which this token is not an adjunct.
              await attachAdverbials(index + 1, adverbials, branchConsumed);
            }
    
            await attachAdverbials(0, [], new Set(consumed));
            if (variants.length) resultGroups.push(variants);
            return;
          }
    
          const frame=frames[frameIndex];
          if(frame.category==="PP"){
            const requiredCase=frame.case||"prepositional";
            const expectedValues=(Array.isArray(frame.preposition)?frame.preposition:[frame.preposition]).filter(Boolean).map(normalize);
            const choices=nps.filter(np=>np.grammaticalCase===requiredCase
              &&np.start>0
              &&![...consumed].some(tokenIndex=>overlaps(np,tokenIndex,tokenIndex))
              &&(!subject||!overlaps(np,subject.start,subject.end)))
              .filter(np=>{
                const prep=normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface);
                if (!grammar.matchesPreposition(prep, requiredCase)) return false;
                return grammar.matchesPreposition(prep, requiredCase)
                  &&(!expectedValues.length||grammar.matchesPrepositionForm(expectedValues,prep));
              })
              .sort((left,right)=>Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex)||right.score-left.score);
            for(const selected of choices){
              const prepText=String(tokens[selected.start-1]?.surface||tokens[selected.start-1]?.normalized||"");
              const prep=grammar.mkPrep(prepText,requiredCase),pp=prep&&grammar.mkPP(prep,selected.tree);
              if(!pp)continue;
              const nextConsumed=new Set(consumed);nextConsumed.add(selected.start-1);
              for(let index=selected.start;index<=selected.end;index++)nextConsumed.add(index);
              await expand(frameIndex+1,[...complements,pp],nextConsumed);

            }
            return;
          }
          if (frame.category === "VP") {
            for (let index = verbIndex + 1; index < tokens.length; index++) {
              const nestedAlternatives = await buildInfinitiveVPs(candidateSets[index], index, tokens, candidateSets, nps,
                subject, consumed, grammar, morphology, lattice, options);
              for (const nested of nestedAlternatives) {
                const nextConsumed = new Set(consumed);
                for (const tokenIndex of nested.consumed) nextConsumed.add(tokenIndex);
                await expand(frameIndex + 1, [...complements, nested.tree], nextConsumed);

              }
            }
            return;
          }
          if (frame.category === "S" || frame.category === "QS") {
            const marker = frame.conjunction ? normalize(frame.conjunction) : (frame.category === "S" ? "что" : null);
            const markerIndexes = marker
              ? tokens.map((token, index) => normalize(token.normalized || token.surface) === marker && index > verbIndex ? index : -1).filter(index => index >= 0)
              : [verbIndex];
            for (const markerIndex of markerIndexes) {
              const subordinateStart = marker ? markerIndex + 1 : verbIndex + 1;
              const subordinate = sliceLattice(lattice, subordinateStart, tokens.length);
              if (frame.category === "QS") subordinate.source += "?";
              const result = await parse(subordinate, { ...options, _clauseDepth: (Number(options._clauseDepth) || 0) + 1 });
              for (const candidate of (result.parses || []).filter(item => item.tree?.category === frame.category)) {
                const nextConsumed = new Set(consumed);
                if (marker) nextConsumed.add(markerIndex);
                for (let index = subordinateStart; index < tokens.length; index++) nextConsumed.add(index);
                await expand(frameIndex + 1, [...complements, candidate.tree], nextConsumed);

              }
            }
            return;
          }
          if (frame.category === "AP") {
            const adjectiveIndexes=tokens.map((_,index)=>index).filter(index=>index!==verbIndex
              &&candidateSets[index].some(item=>item.partOfSpeech==="adjective")
              &&!consumed.has(index)&&(!subject||!overlaps({start:index,end:index},subject.start,subject.end))
              &&!nps.some(np=>np.start<=index&&np.end>=index
                &&!Array.from({length:np.end-np.start+1},(_,offset)=>np.start+offset).some(tokenIndex=>consumed.has(tokenIndex))))
              .sort((left,right)=>{
                const leftAfter=left>verbIndex,rightAfter=right>verbIndex;
                if(leftAfter!==rightAfter)return leftAfter?-1:1;
                return Math.abs(left-verbIndex)-Math.abs(right-verbIndex);
              });
            for(const adjectiveIndex of adjectiveIndexes){
              const adjectiveReadings=candidateSets[adjectiveIndex].filter(item=>item.partOfSpeech==="adjective"
                &&(!subject||grammar.matchesAdjectiveAgreement(item,item.features?.case||"nominative",
                  subject.number||"singular",subject.gender||"masculine",subject.animate)));
              for(const adjective of adjectiveReadings){
                const ap = grammar.mkAP(grammar.mkA(adjective.lemma));
                if (!ap) continue;
                const nextConsumed = new Set(consumed); nextConsumed.add(adjectiveIndex);
                await expand(frameIndex + 1, [...complements, ap], nextConsumed);

              }
            }
            return;
          }
          if (frame.category && frame.category !== "NP") return;
          const requiredCase = frame.case || "accusative";
          const choices = nps.filter(np => np.grammaticalCase === requiredCase
            && (!subject || !overlaps(np, subject.start, subject.end))
            && ![...consumed].some(tokenIndex => overlaps(np, tokenIndex, tokenIndex)))
            .filter(np => {
              if (!frame.preposition) return true;
              const prepIndex = np.start - 1, prep = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
              const expected = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition]).filter(Boolean).map(normalize);
              const availablePreposition=prepIndex>=0&&!consumed.has(prepIndex)
                &&(!subject||prepIndex<subject.start||prepIndex>subject.end);
              return availablePreposition&&grammar.matchesPreposition(prep,requiredCase)
                &&(!expected.length||grammar.matchesPrepositionForm(expected,prep));
            })
            .sort((left,right)=>{
              const leftPrep=left.start-1,rightPrep=right.start-1;
              const leftAfter=leftPrep>verbIndex,rightAfter=rightPrep>verbIndex;
              if(leftAfter!==rightAfter)return leftAfter?-1:1;
              return Math.abs(leftPrep-verbIndex)-Math.abs(rightPrep-verbIndex)||right.score-left.score;
            });
          for (const selected of choices) {
            const nextConsumed = new Set(consumed);
            for (let index = selected.start; index <= selected.end; index++) nextConsumed.add(index);
            if (frame.preposition) nextConsumed.add(selected.start - 1);
            await expand(frameIndex + 1, [...complements, selected.tree], nextConsumed);

          }
        }
    
        await expand(0, [], initialConsumed);
        // All complement assignments have now passed the grammar constructors.
        // Apply the budget only here, interleaving assignments so one ambiguous
        // frame cannot consume the entire alternative set.
        for (let rank = 0; results.length < maxCandidates; rank++) {
          let added = false;
          for (const group of resultGroups) {
            if (!group[rank]) continue;
            results.push(group[rank]);
            added = true;
            if (results.length >= maxCandidates) break;
          }
          if (!added) break;
        }
        return results.sort((left, right) => right.consumed.size - left.consumed.size);
      }
    
      async function parseVerbFrame(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options = {}) {
        return (await parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options))[0] || null;
      }
    
      function selectTenseName(tense) {
        return tense === "past" ? "TPast" : tense === "future" ? "TFut" : tense === "conditional" ? "TCond" : "TPres";
      }

    return Object.freeze({
      tokenCandidates, featureVariants, readingHasCase, possibleCases, possibleNumbers,
      nounPhrases, finiteVerbReading, buildVerb, overlaps,
      buildInfinitiveVPs, parseVerbFrames, parseVerbFrame, collectParticipleAdverbials, selectTenseName
    });
  }

  root.SyntaxPhraseBuilder = Object.freeze({ create: createSyntaxPhraseBuilder });
})();
