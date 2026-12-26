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
        if (/^-?\\d+$/u.test(surface)) {
          const value = Number(surface);
          if (Number.isSafeInteger(value)) values.push({
            id: "numeric:" + surface,
            lemma: String(value),
            partOfSpeech: "numeral",
            features: { kind: "digits", value, numericType: "integer" }
          });
        }
        const pronoun = PRONOUN_FORMS[surface];
        if (pronoun) values.push({ id: "closed:" + surface, lemma: pronoun[0], partOfSpeech: "pronoun", features: { cases: pronoun[1] } });
        if (surface === "как") values.push({
          id: "closed:name-marker:как", lemma: "как", partOfSpeech: "name-marker", features: {}
        });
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
                      const modifierOptions = [];
                      if (modifierReading.partOfSpeech === "adjective") {
                        const adjectiveEntry = await morphology.getLexicalEntry(modifierReading.lemma);
                        const adjective = grammar.mkA(modifierReading.lemma, {
                          forms: adjectiveEntry?.paradigm?.adjective?.full,
                          shortForms: adjectiveEntry?.paradigm?.adjective?.short || adjectiveEntry?.shortForms,
                          features: modifierReading.features,
                          comparative: adjectiveEntry?.comparative,
                          superlative: adjectiveEntry?.superlative
                        });
                        if (adjective) modifierOptions.push(adjective);
                      } else {
                        const participleVerb = await buildVerb(modifierReading.lemma, grammar, morphology, modifierReading.features);
                        const participleForm = modifierReading.features?.participleForm;
                        const frames = (participleVerb?.complements || []).filter(frame =>
                          !(participleForm?.startsWith("passive") && frame?.case === "accusative"));
                        const availablePhrases = result.filter(np => np.start > index && np.end < headIndex);
                        let assignments = [{ items: [], blocked: new Set([index]) }];
                        for (const frame of frames) {
                          if (!["NP", "PP"].includes(frame.category || "NP")) {
                            assignments = [];
                            break;
                          }
                          const requiredCase = frame.case || (frame.category === "PP" ? "prepositional" : "accusative");
                          const nextAssignments = [];
                          for (const assignment of assignments) {
                            const choices = availablePhrases.filter(np => np.grammaticalCase === requiredCase
                              && !Array.from({length:np.end-np.start+1},(_,offset)=>np.start+offset)
                                .some(tokenIndex=>assignment.blocked.has(tokenIndex)))
                              .sort((left, right) => right.score - left.score || left.start - right.start);
                            for (const candidate of choices) {
                              let phrase = candidate.tree, prepText = null;
                              if (frame.preposition || frame.category === "PP") {
                                const prepIndex = candidate.start - 1;
                                prepText = normalize(tokens[prepIndex]?.normalized || tokens[prepIndex]?.surface);
                                const expected = (Array.isArray(frame.preposition) ? frame.preposition : [frame.preposition])
                                  .filter(Boolean).map(normalize);
                                const prepMatch=grammar.matchPrepositionBefore(tokens,candidate.start,requiredCase,frame.preposition);
                                if(!prepMatch||prepMatch.start<=index)continue;
                                prepText=prepMatch.text;
                                const prep=grammar.mkPrep(prepText,requiredCase);
                                phrase=prep&&grammar.mkPP(prep,candidate.tree);
                                if(!phrase)continue;
                              }
                              if (!grammar.matchesVerbComplementFrame(frame,
                                phrase?.category === "PP" ? phrase.phrase : phrase, prepText)) continue;
                              const prepMatch=prepText?grammar.matchPrepositionBefore(tokens,candidate.start,requiredCase,frame.preposition):null;
                              const item={phrase,start:prepMatch?prepMatch.start:candidate.start,end:candidate.end};
                              const blocked = new Set(assignment.blocked);
                              for (let tokenIndex = item.start; tokenIndex <= item.end; tokenIndex++) blocked.add(tokenIndex);
                              nextAssignments.push({ items: [...assignment.items, item], blocked });
                            }
                          }
                          assignments = nextAssignments;
                          if (!assignments.length) break;
                        }
                        if (participleVerb && participleForm && assignments.length) {
                          for (const assignment of assignments) {
                            const dependents = assignment.items;
                            const agentCandidates = participleForm.startsWith("passive")
                              ? availablePhrases.filter(np => np.grammaticalCase === "instrumental"
                                && !dependents.some(item => overlaps(np, item.start, item.end))
                                && !grammar.matchPrepositionBefore(tokens,np.start,null)
                                && grammar.matchesParticipleAgent(np.tree))
                                .sort((left, right) => left.start - right.start || right.score - left.score)
                              : [];
                            for (const agent of [null, ...agentCandidates]) {
                              const blocked = new Set(assignment.blocked);
                              if (agent) for (let tokenIndex = agent.start; tokenIndex <= agent.end; tokenIndex++) blocked.add(tokenIndex);
                              for (const adjuncts of collectParticipleAdverbials(tokens, candidateSets, availablePhrases,
                                grammar, blocked, index + 1, headIndex - 1)) {
                              const modifier = grammar.mkParticiple(participleVerb, {
                                form: participleForm, short: false,
                                agreement: { case: grammaticalCase, number, gender },
                                dependents: dependents.map(item => item.phrase),
                                adverbials: adjuncts.adverbials,
                                ...(agent ? { agent: agent.tree } : {})
                              });
                              if (modifier) modifierOptions.push(modifier);
                              }
                            }
                          }
                        }
                      }
                      for (const modifier of modifierOptions) {
                      if (!modifier || modifier.category === "Participle" && modifier.short) continue;
                      nextPaths.push({ modifiers: [modifier, ...path.modifiers], start: index });
                      }
                    }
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
          const relativePronounReadings=candidateSets[headIndex].filter(reading=>
            normalize(reading?.lemma)==="который"&&reading?.partOfSpeech==="adjective");
          for(const reading of relativePronounReadings){
            for(const features of featureVariants(reading)){
              const grammaticalCase=features.case,number=features.number;
              if(!CASES.includes(grammaticalCase)||!["singular","plural"].includes(number))continue;
              const gender=features.gender||"masculine";
              const animate=typeof features.animate==="boolean"?features.animate:false;
              const agreement={person:3,number,gender};
              const tree={category:"NP",relativePronoun:true,grammaticalCase,agreement,animate};
              result.push({category:"NP",start:headIndex,end:headIndex,headIndex,
                grammaticalCase,number,gender,animate,tree,relativePronoun:true,score:2.5});
            }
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
        // Relational nouns take only lexically licensed complements. Build from
        // complete adjacent NPs, retaining the head index and the full span.
        // A bounded number of passes permits nested genitives without an
        // unbounded search over ambiguous morphology.
        if (typeof grammar.getRelationalNoun === "function"
          && typeof grammar.mkComplN2 === "function") {
          const relationalHeads = new Map();
          for (const base of result.slice()) {
            if (!base.tree?.cn?.head || base.relativePronoun
              || base.tree.cn.modifiers?.length || base.tree.cn.relationalComplements?.length) continue;
            const lemma = base.tree.cn.head.lemma;
            if (!relationalHeads.has(lemma)) {
              relationalHeads.set(lemma, await grammar.getRelationalNoun(lemma));
            }
          }
          let frontier = result.slice();
          for (let depth = 0; depth < 3 && frontier.length; depth++) {
            const added = [];
            const available = result.slice();
            for (const base of available) {
              const cn = base.tree?.cn;
              const noun = relationalHeads.get(cn?.head?.lemma);
              if (!cn || base.relativePronoun || noun?.category !== "N2"
                || noun.complement?.preposition || cn.modifiers?.length
                || cn.relationalComplements?.length || cn.postModifiers?.length) continue;
              for (const complement of frontier) {
                if (complement.start !== base.end + 1
                  || complement.grammaticalCase !== noun.complement.case
                  || complement.relativePronoun) continue;
                const joined = grammar.mkComplN2(noun, complement.tree);
                const tree = joined && grammar.mkNP(joined, {
                  grammaticalCase: base.grammaticalCase, number: base.number,
                  gender: base.gender, animate: base.animate
                });
                if (!tree) continue;
                added.push({ ...base, tree, end: complement.end,
                  score: base.score + complement.score + 0.15 });
              }
            }
            result.push(...added);
            frontier = added;
          }
        }
        // Attach post-nominal full participles through the GF/RGL constructors.
        // The parser only finds lexical spans and arguments; agreement and
        // government remain owned by the grammar.
        const basePhrases = result.slice();
        for (const base of basePhrases) {
          const headIndex = base.headIndex ?? base.end;
          // This constructor attaches participles as post-modifiers; do not
          // silently reorder pre-nominal surface material into post-nominal form.
          for (let participleIndex = base.end + 1;
            participleIndex < tokens.length && participleIndex <= base.end + 6; participleIndex++) {
            if (overlaps(base, participleIndex, participleIndex)) continue;
            for (const reading of candidateSets[participleIndex]) {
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
              let dependentAssignments=[{items:[],blocked:new Set()}];
              for (let frameIndex = 0; frameIndex < frames.length; frameIndex++) {
                const frame = frames[frameIndex];
                if (!["NP", "PP"].includes(frame.category || "NP")) continue;
                const requiredCase = frame.case || (frame.category === "PP" ? "prepositional" : "accusative");
                const nextAssignments=[];
                for(const assignment of dependentAssignments){
                  // Preserve a partial reading as well as every compatible
                  // complement; the final GF constructor validates each branch.
                  nextAssignments.push(assignment);
                  const candidates=basePhrases.filter(np=>np.start>participleIndex
                    &&np.grammaticalCase===requiredCase
                    &&(frame.preposition||frame.category==="PP"
                      ||!grammar.matchPrepositionBefore(tokens,np.start,null))
                    &&!overlaps(np,base.start,base.end)
                    &&!Array.from({length:np.end-np.start+1},(_,offset)=>np.start+offset).some(index=>assignment.blocked.has(index)))
                    .sort((left,right)=>left.start-right.start||right.score-left.score);
                  for(const candidate of candidates){
                    let phrase=candidate.tree,prepText=null;
                    if(frame.preposition||frame.category==="PP"){
                      const prepMatch=grammar.matchPrepositionBefore(tokens,candidate.start,requiredCase,frame.preposition);
                      if(!prepMatch||prepMatch.start<=participleIndex)continue;
                      prepText=prepMatch.text;
                      const prep=grammar.mkPrep(prepText,requiredCase);
                      phrase=prep&&grammar.mkPP(prep,candidate.tree);
                      if(!phrase)continue;
                    }
                    if(!grammar.matchesVerbComplementFrame(frame,phrase?.category==="PP"?phrase.phrase:phrase,prepText))continue;
                    const prepMatch=prepText?grammar.matchPrepositionBefore(tokens,candidate.start,requiredCase,frame.preposition):null;
                    const item={phrase,start:prepMatch?prepMatch.start:candidate.start,end:candidate.end};
                    const blocked=new Set(assignment.blocked);
                    for(let tokenIndex=item.start;tokenIndex<=item.end;tokenIndex++)blocked.add(tokenIndex);
                    nextAssignments.push({items:[...assignment.items,item],blocked});
                  }
                }
                dependentAssignments=nextAssignments;
              }
              for(const assignment of dependentAssignments){
                const dependentOptions=assignment.items;
              const agentCandidates = features.participleForm?.startsWith("passive")
                ? basePhrases.filter(np => np.grammaticalCase === "instrumental"
                  && !grammar.getPrepositionCases(normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface))?.length
                  && Math.abs(np.start - participleIndex) <= 4
                  && !overlaps(np, base.start, base.end)
                  && !dependentOptions.some(item => overlaps(np, item.start, item.end)))
                  .sort((left,right)=>Math.abs(left.start-participleIndex)-Math.abs(right.start-participleIndex)
                    ||right.score-left.score)
                : [];
              const agents = [null, ...agentCandidates.filter(candidate => grammar.matchesParticipleAgent(candidate.tree))];
              for (const agent of agents) {
              const blocked=new Set([participleIndex]);
              for(let tokenIndex=base.start;tokenIndex<=base.end;tokenIndex++)blocked.add(tokenIndex);
              for(const item of dependentOptions)for(let tokenIndex=item.start;tokenIndex<=item.end;tokenIndex++)blocked.add(tokenIndex);
              if(agent)for(let tokenIndex=agent.start;tokenIndex<=agent.end;tokenIndex++)blocked.add(tokenIndex);
              for(const adjuncts of collectParticipleAdverbials(tokens,candidateSets,basePhrases,grammar,blocked,participleIndex+1)){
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
              }
              }
              }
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
        // Missing or explicitly unknown valency is not evidence of an intransitive V frame.
        return null;
      }
    
      function overlaps(np, start, end) { return np.start <= end && np.end >= start; }
      async function buildInfinitiveVPs(readings, index, tokens, candidateSets, nps, subject, blocked, grammar, morphology, lattice, options, depth = 0) {
        if (depth > 3) return [];
        const precedingBoundary = blocked.size ? Math.max(...blocked) : index;
        const complementLowerBound = Math.min(index, precedingBoundary);
        const results = [];
    
        for (const reading of readings) {
          if (reading.partOfSpeech !== "verb" || reading.features?.form !== "infinitive") continue;
          const verb = await buildVerb(reading.lemma, grammar, morphology, reading.features);
          if (!verb) continue;
          const frames = verb.complements || [];
    
          async function expand(frameIndex, complements, consumed) {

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
                  const prepMatch=grammar.matchPrepositionBefore(tokens,np.start,requiredCase,frame.preposition);
                  return Boolean(prepMatch&&prepMatch.start>complementLowerBound);
                })
                .sort((left, right) => left.start - right.start || right.score - left.score);
              for (const selected of choices) {
                const nextConsumed = new Set(consumed);
                for (let tokenIndex = selected.start; tokenIndex <= selected.end; tokenIndex++) nextConsumed.add(tokenIndex);
                if(frame.preposition){const prepMatch=grammar.matchPrepositionBefore(tokens,selected.start,requiredCase,frame.preposition);if(prepMatch)for(let tokenIndex=prepMatch.start;tokenIndex<=prepMatch.end;tokenIndex++)nextConsumed.add(tokenIndex);}
                await expand(frameIndex + 1, [...complements, selected.tree], nextConsumed);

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
                  const prepMatch=grammar.matchPrepositionBefore(tokens,np.start,requiredCase,expectedValues);
                  return Boolean(prepMatch&&prepMatch.start>complementLowerBound);
                })
                .sort((left, right) => left.start - right.start || right.score - left.score);
              for (const selected of choices) {
                const prepMatch=grammar.matchPrepositionBefore(tokens,selected.start,requiredCase,expectedValues);
                const prepText=prepMatch?.text||"";
                const prep=grammar.mkPrep(prepText,requiredCase),pp=prep&&grammar.mkPP(prep,selected.tree);
                if (!pp) continue;
                const nextConsumed = new Set(consumed);
                if(prepMatch)for(let tokenIndex=prepMatch.start;tokenIndex<=prepMatch.end;tokenIndex++)nextConsumed.add(tokenIndex);
                for (let tokenIndex = selected.start; tokenIndex <= selected.end; tokenIndex++) nextConsumed.add(tokenIndex);
                await expand(frameIndex + 1, [...complements, pp], nextConsumed);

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

                }
              }
              return;
            }
          }
    
          await expand(0, [], new Set([index]));

        }
    
        return results;
      }
    

      // Preserve alternative adjunct attachments, including the unattached reading.
      function collectParticipleAdverbials(tokens,candidateSets,nps,grammar,blockedIndexes=new Set(),startIndex=0,endIndex=tokens.length-1) {
        const results=[], span=(start,end)=>Array.from({length:end-start+1},(_,i)=>start+i);
        const surfaceAt=i=>normalize(tokens[i]?.normalized||tokens[i]?.surface);
        function visit(index,adverbials,consumed) {
          while(index<=endIndex&&consumed.has(index))index++;
          if(index>endIndex||index>=tokens.length){
            results.push({adverbials:Object.freeze(adverbials),consumed});return;
          }
          const surface=surfaceAt(index),choices=[];
          for(const reading of candidateSets[index]||[]){
            if(reading.partOfSpeech==="adverb"){
              const tree=grammar.mkAdv(reading.lemma);
              if(tree)choices.push({tree,indices:[index]});
            }
          }
          const free=np=>np.end<=endIndex&&!span(np.start,np.end).some(i=>consumed.has(i));
          for(const np of nps.filter(np=>np.start===index&&np.grammaticalCase==="instrumental"&&free(np))){
            if(grammar.matchesParticipleAgent(np.tree))continue;
            const tree=grammar.mkInstrumentalAdv(np.tree);
            if(tree)choices.push({tree,indices:span(np.start,np.end)});
          }
          for(const np of nps.filter(np=>free(np)&&np.start>index)){
            const prepMatch=grammar.matchPrepositionAt(tokens,index,np.grammaticalCase);
            if(!prepMatch||prepMatch.end+1!==np.start)continue;
            const prep=grammar.mkPrep(prepMatch.text,np.grammaticalCase);
            const tree=prep&&grammar.mkPP(prep,np.tree);
            if(tree)choices.push({tree,indices:[...span(prepMatch.start,prepMatch.end),...span(np.start,np.end)]});
          }
          for(const choice of choices){
            visit(index+1,[...adverbials,choice.tree],new Set([...consumed,...choice.indices]));
          }
          visit(index+1,adverbials,new Set(consumed));
        }
        visit(Math.max(0,startIndex),[],new Set(blockedIndexes));
        const unique=new Map();
        for(const item of results){
          const key=JSON.stringify([item.adverbials,[...item.consumed].sort((a,b)=>a-b)]);
          if(!unique.has(key))unique.set(key,item);
        }
        return [...unique.values()];
      }

      async function parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options = {}) {
        const verb = options._activeVerb || await buildVerb(reading.lemma, grammar, morphology, reading.features);
        if (!verb) return [];
        if (!options._activeVerb && Array.isArray(verb.alternatives) && verb.alternatives.length) {
          const primary = { ...verb, alternatives: undefined };
          const variants = await Promise.all([primary, ...verb.alternatives].map(activeVerb =>
            parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology,
              { ...options, _activeVerb: activeVerb })));
          return variants.flat().sort((left, right) => right.consumed.size - left.consumed.size);
        }
        const initialConsumed = new Set([verbIndex]);
        if (subject && !subject.implicit) for (let index = subject.start; index <= subject.end; index++) initialConsumed.add(index);
        const results = [], resultGroups = [];
        const frames = verb.complements || [];
        // Preserve grammatical alternatives while bounding ambiguous adjunct branching.
        const MAX_FRAME_GROUPS = 64;
        const MAX_ADVERBIAL_VARIANTS = 32;
    
        async function expand(frameIndex, complements, consumed) {
          if (resultGroups.length >= MAX_FRAME_GROUPS) return;

          if (frameIndex >= frames.length) {
            const features = { tense: reading.features?.tense || "present", mood: "indicative", polarity: "positive",
              ...(reading.features?.aspect ? { aspect: reading.features.aspect } : {}) };
    
            const variants = [];
            async function attachAdverbials(index, adverbials, branchConsumed) {
              if (variants.length >= MAX_ADVERBIAL_VARIANTS) return;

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
              const ppChoices=nps.filter(np=>np.start>index
                &&![...branchConsumed].some(tokenIndex=>overlaps(np,tokenIndex,tokenIndex)))
                .sort((left,right)=>right.score-left.score||left.end-right.end);
              for(const possibleNP of ppChoices){
                const prepMatch=grammar.matchPrepositionAt(tokens,index,possibleNP.grammaticalCase);
                if(!prepMatch||prepMatch.end+1!==possibleNP.start)continue;
                const prep=grammar.mkPrep(prepMatch.text,possibleNP.grammaticalCase);
                const pp=prep&&grammar.mkPP(prep,possibleNP.tree);
                if(!pp)continue;
                adjunctChoices.push({tree:pp,consumed:[
                  ...Array.from({length:prepMatch.end-prepMatch.start+1},(_,offset)=>prepMatch.start+offset),
                  ...Array.from({length:possibleNP.end-possibleNP.start+1},(_,offset)=>possibleNP.start+offset)
                ]});
              }
    
              // Prefer complete adjunct attachments; the bounded result cap prevents runaway branching.
              for (const choice of adjunctChoices) {
                if (variants.length >= MAX_ADVERBIAL_VARIANTS) break;
                const nextConsumed = new Set(branchConsumed);
                for (const tokenIndex of choice.consumed) nextConsumed.add(tokenIndex);
                await attachAdverbials(index + 1, [...adverbials, choice.tree], nextConsumed);
              }
              // Keep the alternative in which this token is not an adjunct.
              if (variants.length < MAX_ADVERBIAL_VARIANTS) {
                await attachAdverbials(index + 1, adverbials, branchConsumed);
              }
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
                const prepMatch=grammar.matchPrepositionBefore(tokens,np.start,requiredCase,expectedValues);
                return Boolean(prepMatch);
              })
              .sort((left,right)=>Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex)||right.score-left.score);
            for(const selected of choices){
              const prepMatch=grammar.matchPrepositionBefore(tokens,selected.start,requiredCase,expectedValues);
              const prepText=prepMatch?.text||"";
              const prep=grammar.mkPrep(prepText,requiredCase),pp=prep&&grammar.mkPP(prep,selected.tree);
              if(!pp)continue;
              const nextConsumed=new Set(consumed);if(prepMatch)for(let index=prepMatch.start;index<=prepMatch.end;index++)nextConsumed.add(index);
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
              const prepMatch=grammar.matchPrepositionBefore(tokens,np.start,requiredCase,frame.preposition);
              const availablePreposition=prepMatch
                &&Array.from({length:prepMatch.end-prepMatch.start+1},(_,offset)=>prepMatch.start+offset).every(index=>!consumed.has(index))
                &&(!subject||prepMatch.end<subject.start||prepMatch.start>subject.end);
              return Boolean(availablePreposition);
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
            if(frame.preposition){const prepMatch=grammar.matchPrepositionBefore(tokens,selected.start,requiredCase,frame.preposition);if(prepMatch)for(let tokenIndex=prepMatch.start;tokenIndex<=prepMatch.end;tokenIndex++)nextConsumed.add(tokenIndex);}
            await expand(frameIndex + 1, [...complements, selected.tree], nextConsumed);

          }
        }
    
        await expand(0, [], initialConsumed);
        // Preserve all grammar-valid assignments for semantic resolution.
        const unique=new Map();
        for(const group of resultGroups)for(const item of group){
          const key=JSON.stringify([item.tree,[...item.consumed].sort((a,b)=>a-b)]);
          if(!unique.has(key))unique.set(key,item);
        }
        results.push(...unique.values());
        return results.sort((left, right) => right.consumed.size - left.consumed.size);
      }
    
      async function parseVerbFrame(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options = {}) {
        return (await parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options))[0] || null;
      }
    
      function findNominalHead(value, seen = new Set()) {
        if (!value || typeof value !== "object" || seen.has(value)) return null;
        seen.add(value);
        if (["N", "Pron", "PN"].includes(value.category) && value.lemma) return normalize(value.lemma);
        for (const child of Object.values(value)) {
          const found = findNominalHead(child, seen);
          if (found) return found;
        }
        return null;
      }

      // One projection path is shared by declarative and WH-question parsing.
      // Only typed PP adjuncts carrying grammar-owned semantic metadata qualify.
      function projectAdverbialRoles(vpResult, tokens, candidateSets, grammar, nps = []) {
        const adverbials = Array.isArray(vpResult?.tree?.adverbials) ? vpResult.tree.adverbials : [];
        const roles = [];
        for (const pp of adverbials) {
          if (pp?.category !== "PP" || !pp.preposition?.semanticRole) continue;
          const lemma = findNominalHead(pp.phrase);
          if (!lemma) continue;
          // Keep the exact NP span selected by the syntax builder; this also
          // handles modifiers before the nominal head without guessing offsets.
          const phrase = nps.find(np => np.tree === pp.phrase) || null;
          let headIndex = phrase?.end;
          if (!Number.isInteger(headIndex)) {
            const headIndexes = [];
            for (let index = 0; index < candidateSets.length; index++) {
              if (candidateSets[index]?.some(candidate =>
                ["noun", "pronoun"].includes(candidate.partOfSpeech)
                && normalize(candidate.lemma) === lemma
              )) headIndexes.push(index);
            }
            headIndex = headIndexes[headIndexes.length - 1];
          }
          if (!Number.isInteger(headIndex)) continue;
          const phraseStart = Number.isInteger(phrase?.start) ? phrase.start : headIndex;
          const prepMatch = grammar?.matchPrepositionBefore?.(
            tokens, phraseStart, pp.preposition.grammaticalCase, pp.preposition.lemma
          );
          if (!prepMatch) continue;
          roles.push({
            role: pp.preposition.semanticRole,
            tokenStart: prepMatch.start,
            tokenEnd: Number.isInteger(phrase?.end) ? phrase.end : headIndex,
            lemma,
            grammaticalCase: pp.preposition.grammaticalCase || null
          });
        }
        return roles;
      }

      const INTERROGATIVE_ADVERB_ROLES = Object.freeze({
        "где": "location",
        "куда": "goal",
        "откуда": "source",
        "почему": "cause",
        "как": "manner"
      });
      function projectInterrogativeAdverbRole(lemma, tokenStart = 0, tokenEnd = tokenStart) {
        const normalized = normalize(lemma);
        const role = INTERROGATIVE_ADVERB_ROLES[normalized];
        return role ? {
          role, tokenStart, tokenEnd, lemma: normalized, interrogative: true
        } : null;
      }

      function selectTenseName(tense) {
        return tense === "past" ? "TPast" : tense === "future" ? "TFut" : tense === "conditional" ? "TCond" : "TPres";
      }

    return Object.freeze({
      tokenCandidates, featureVariants, readingHasCase, possibleCases, possibleNumbers,
      nounPhrases, finiteVerbReading, buildVerb, overlaps,
      buildInfinitiveVPs, parseVerbFrames, parseVerbFrame, collectParticipleAdverbials,
      projectAdverbialRoles, projectInterrogativeAdverbRole, selectTenseName
    });
  }

  root.SyntaxPhraseBuilder = Object.freeze({ create: createSyntaxPhraseBuilder });
})();
