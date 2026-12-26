/*
 * Разбор русских вопросительных конструкций.
 * Отвечает за wh-вопросы, предложные вопросительные группы,
 * нулевую связку и альтернативные структуры вопроса.
 * Не определяет намерение и не исполняет команды.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSyntaxQuestionParser({
    normalize, WH_ADVERBS, getWhPronounReadings, getWhPrepositionalReadings,
    finiteVerbReading, parseVerbFrames, agreementScore, buildVerb,
    selectTenseName, overlaps, readingHasCase, realizeStructure,
    projectAdverbialRoles, projectInterrogativeAdverbRole
  } = {}) {
    if (typeof normalize !== "function" || typeof getWhPrepositionalReadings !== "function" || !WH_ADVERBS || typeof getWhPronounReadings !== "function"
      || typeof finiteVerbReading !== "function" || typeof parseVerbFrames !== "function"
      || typeof agreementScore !== "function" || typeof buildVerb !== "function"
      || typeof selectTenseName !== "function" || typeof overlaps !== "function"
      || typeof readingHasCase !== "function" || typeof realizeStructure !== "function"
      || typeof projectAdverbialRoles !== "function" || typeof projectInterrogativeAdverbRole !== "function") {
      throw new Error("Syntax question parser dependencies are incomplete.");
    }
      async function parseWhQuestion(lattice, candidateSets, nps, grammar, morphology, options = {}) {
        const tokens = lattice.tokens, first = normalize(tokens[0]?.normalized || tokens[0]?.surface);
        const questionMark = /[?？]\s*$/u.test(lattice.source || "");
        // A leading wh-expression licenses an interrogative clause even when
        // the user omits the final question mark. Polar questions still require
        // punctuation because Russian declaratives share their word order.
        const hasWhDeterminerPrefix = candidateSets[0]?.some(reading =>
          reading.partOfSpeech === "adjective"
          && ["какой", "который"].includes(normalize(reading.lemma))
          && readingHasCase(reading,"nominative"));
        const simplePrepositionalWhReadings=getWhPrepositionalReadings(candidateSets[0],candidateSets[1]);
        const compoundPreposition=grammar.matchPrepositionAt?.(tokens,0)||null;
        const compoundPrepositionalWhReadings=compoundPreposition&&compoundPreposition.end>0
          ?getWhPrepositionalReadings([{partOfSpeech:"preposition",lemma:compoundPreposition.lemma,features:{cases:compoundPreposition.cases}}],
            candidateSets[compoundPreposition.end+1]||[])
            .map(reading=>({...reading,preposition:compoundPreposition.text,tokenLength:compoundPreposition.end+2}))
          :[];
        const prepositionalWhReadings=[...simplePrepositionalWhReadings,...compoundPrepositionalWhReadings];
        if (!options._prepositionalWhReading && prepositionalWhReadings.length > 1) {
          const alternatives = await Promise.all(prepositionalWhReadings.map(reading =>
            parseWhQuestion(lattice, candidateSets, nps, grammar, morphology,
              { ...options, _prepositionalWhReading: reading })));
          return finishWhParses(alternatives.flatMap(result => result?.parses || []), "pp-wh-partial");
        }
        const prepositionalWh = options._prepositionalWhReading || prepositionalWhReadings[0] || null;
        const hasWhPrefix = Boolean(prepositionalWh
          || WH_ADVERBS.has(first) || getWhPronounReadings(candidateSets[0]).length > 0 || hasWhDeterminerPrefix);
        if (!questionMark && !hasWhPrefix) return null;
        const readingIdentity = reading => [reading?.lemma||"",...Object.keys(reading?.features||{}).sort()
          .map(key=>key+":"+String(reading.features[key]))].join("|");
        const tenseAndPolarity = features => {
          const tense = grammar.mkTense(selectTenseName(features?.tense));
          const anteriority = grammar.mkAnteriority("ASimul");
          const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
          const polarity = grammar.mkPolarity("PPos");
          return temp && polarity ? { temp, polarity } : null;
        };
        const makeImplicitSubject = reading => {
          const features = reading?.features || {};
          const tree = grammar.mkImplicitSubject?.(features) || null;
          const lemma = tree?.pronoun?.lemma || null;
          return tree && lemma ? {
            tree, start: -1, end: -1, grammaticalCase: "nominative",
            agreement: agreementScore({ tree }, features), implicit: true, lemma
          } : null;
        };
        const subjectCandidatesForReading = (reading, verbIndex) => {
          const explicit = nps.filter(np => np.grammaticalCase === "nominative")
            .map(np => ({ ...np, agreement: agreementScore(np, reading.features) }))
            .filter(np => np.agreement > -1)
            .sort((left, right) => right.agreement - left.agreement
              || Math.abs(left.start - verbIndex) - Math.abs(right.start - verbIndex));
          return explicit.length ? explicit : [makeImplicitSubject(reading)].filter(Boolean);
        };
        const subjectRole = subject => subject.implicit
          ? { role: "implicit-subject", tokenStart: -1, tokenEnd: -1, lemma: subject.lemma }
          : { role: "subject", tokenStart: subject.start, tokenEnd: subject.end };
        const interrogativeAdverb = prepositionalWh
          ? grammar.mkPrepIP(grammar.mkPrep(prepositionalWh.preposition, prepositionalWh.grammaticalCase),
              grammar.mkIP(prepositionalWh.pronoun, { grammaticalCase: prepositionalWh.grammaticalCase }))
          : WH_ADVERBS.has(first) ? grammar.mkIAdv(first) : null;
        const whPrefixLength=prepositionalWh?(prepositionalWh.tokenLength||2):1;
        function finishWhParses(results,diagnostic) {
          if(!results.length)return null;
          const parses=results.sort((left,right)=>right.score-left.score);
          const complete=parses.some(item=>!item.unconsumedTokenIndexes.length);
          return{type:"SyntaxParse",version:1,status:complete?"parsed":"partial",parses,
            diagnostics:complete?[]:[diagnostic],latticeVersion:lattice.version};
        }
    
        // Russian present-tense nominal questions omit the copula.
        const addZeroCopulaWhComplement = async (interrogativeComplement, role, prefixLength, results) => {
          if (!interrogativeComplement) return;
          const maxParses = Math.max(1, Math.min(24, Number(options.maxParses) || 8));
          for (const subject of nps.filter(np => np.start === prefixLength
            && np.end === tokens.length - 1 && np.grammaticalCase === "nominative")) {
            const question = grammar.mkQuestIComp(interrogativeComplement, subject.tree);
            const tense = grammar.mkTense("TPres");
            const anteriority = grammar.mkAnteriority("ASimul");
            const temp = tense && anteriority ? grammar.mkTTAnt(tense, anteriority) : null;
            const polarity = grammar.mkPolarity("PPos");
            const tree = question && temp && polarity ? grammar.mkUseQCl(temp, polarity, question) : null;
            if (!tree) continue;
            const surface = await realizeStructure(tree);
            results.push({
              id: "zero-copula-wh-" + first + "-" + subject.start,
              score: 1, tree, surface: surface || null,
              roles: [
                projectInterrogativeAdverbRole(first, 0, prefixLength - 1) || { role, tokenStart: 0, tokenEnd: prefixLength - 1 },
                { role: "subject", tokenStart: subject.start, tokenEnd: subject.end }
              ],
              consumedTokenIndexes: tokens.map((_, index) => index),
              unconsumedTokenIndexes: []
            });

          }
        };
        if(prepositionalWh){
          const {preposition:prepText,pronoun:whLemma,grammaticalCase:whCase}=prepositionalWh;
          const interrogative=grammar.mkIP(whLemma,{grammaticalCase:whCase});
          const prep=grammar.mkPrep(prepText,whCase);
          const placeholderLemma=whLemma==="кто"?"человек":"вещь";
          const placeholderCN=grammar.mkCN(grammar.mkN(placeholderLemma));
          const placeholderNP=placeholderCN&&grammar.mkNP(placeholderCN,{grammaticalCase:whCase,number:"singular",animate:whLemma==="кто"});
          const results=[],seen=new Set();
          const maxCandidates=Math.max(1,Math.min(24,Number(options.maxComplementCandidates)||8));
          const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
          if(interrogative&&prep&&placeholderNP){
            for(let verbIndex=whPrefixLength;verbIndex<tokens.length;verbIndex++){
              for(const reading of candidateSets[verbIndex]){
                if(!finiteVerbReading(reading))continue;
                const verb=await buildVerb(reading.lemma,grammar,morphology,reading.features);
                const frameVerbs=verb?[verb,...(verb.alternatives||[])]:[];
                for(const frameVerb of frameVerbs){
                const frames=frameVerb.complements||[];
                const gapIndex=frames.findIndex(frame=>
                  frame.case===whCase&&grammar.matchesVerbComplementFrame(frame,placeholderNP,prepText)
                );
                if(gapIndex<0){
                  // "для чего" can be a purpose adjunct, not a verb-valency gap.
                  // Preserve it as a PP on the VP and realize the clause as an IAdv question.
                  if(prepText==="для"&&whLemma==="что"&&interrogativeAdverb){
                    const adjunctSubjects=nps.filter(np=>np.grammaticalCase==="nominative")
                      .map(np=>({...np,agreement:agreementScore(np,reading.features)}))
                      .filter(np=>np.agreement>-1)
                      .sort((left,right)=>right.agreement-left.agreement
                        ||Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex));
                    for(const subject of adjunctSubjects){
                      const vpResults=await parseVerbFrames(reading,verbIndex,lattice,tokens,
                        candidateSets,nps,subject,grammar,morphology,options);
                      for(let candidateIndex=0;candidateIndex<vpResults.length;candidateIndex++){
                        const vpResult=vpResults[candidateIndex];
                        const purposePP=grammar.mkPP(prep,placeholderNP);
                        const vp=purposePP&&grammar.mkAdvVP(vpResult.tree,purposePP);
                        const clause=vp&&grammar.mkCl(subject.tree,vp);
                        const question=clause&&grammar.mkQuestIAdv(interrogativeAdverb,clause);
                        const tense=tenseAndPolarity(reading.features);
                        const tree=question&&tense
                          ?grammar.mkUseQCl(tense.temp,tense.polarity,question):null;
                        if(!tree)continue;
                        const consumed=new Set([
                          ...vpResult.consumed,
                          ...Array.from({length:whPrefixLength},(_,index)=>index)
                        ]);
                        for(let index=subject.start;index<=subject.end;index++)consumed.add(index);
                        const ordered=[...consumed].sort((a,b)=>a-b);
                        const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.has(index));
                        const key="purpose-adjunct|"+readingIdentity(reading)+"|"+verbIndex
                          +"|"+subject.start+"|"+ordered.join(",");
                        if(seen.has(key))continue;
                        seen.add(key);
                        const surface=await realizeStructure(tree);
                        results.push({
                          id:"pp-wh-purpose-adjunct-"+verbIndex+"-"+subject.start+"-"+candidateIndex,
                          score:consumed.size/tokens.length,tree,surface:surface||null,
                          roles:[
                            {role:"wh-prepositional-adverbial",semanticRole:"purpose",
                              tokenStart:0,tokenEnd:whPrefixLength-1},
                            {role:"predicate",tokenStart:verbIndex,tokenEnd:verbIndex,lemma:reading.lemma},
                            {role:"subject",tokenStart:subject.start,tokenEnd:subject.end},
                            ...[...vpResult.consumed]
                              .filter(index=>index!==verbIndex&&(index<subject.start||index>subject.end))
                              .map(index=>({role:"explicit-complement",tokenStart:index,tokenEnd:index}))
                          ],
                          consumedTokenIndexes:ordered,unconsumedTokenIndexes:unconsumed
                        });
                      }
                    }
                  }
                  continue;
                }
                const subjects=nps.filter(np=>np.grammaticalCase==="nominative")
                  .map(np=>({...np,agreement:agreementScore(np,reading.features)}))
                  .filter(np=>np.agreement>-1)
                  .sort((left,right)=>right.agreement-left.agreement||Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex));
                for(const subject of subjects){
                  const assignments=[];
                  const chooseFrame=(frameIndex,trees,consumed)=>{

                    if(frameIndex>=frames.length){assignments.push({trees:[...trees],consumed:new Set(consumed)});return;}
                    const frame=frames[frameIndex];
                    if(frameIndex===gapIndex){chooseFrame(frameIndex+1,[...trees,placeholderNP],consumed);return;}
                    if((frame.category||"NP")!=="NP")return;
                    const choices=nps.filter(np=>
                        grammar.matchesVerbComplementFrame(frame,np.tree,
                          frame.preposition?(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface):null)
                        &&!overlaps(np,subject.start,subject.end)
                        &&!Array.from({length:whPrefixLength},(_,i)=>i).some(index=>overlaps(np,index,index)))
                      .sort((left,right)=>Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex)||right.score-left.score);
                    for(const choice of choices){
                      const nextConsumed=new Set(consumed);
                      for(let index=choice.start;index<=choice.end;index++)nextConsumed.add(index);
                      if(frame.preposition)nextConsumed.add(choice.start-1);
                      chooseFrame(frameIndex+1,[...trees,choice.tree],nextConsumed);

                    }
                  };
                  chooseFrame(0,[],new Set([0,1,verbIndex]));
                  for(let assignmentIndex=0;assignmentIndex<assignments.length;assignmentIndex++){
                    const assignment=assignments[assignmentIndex],consumed=new Set(assignment.consumed);
                    for(let index=subject.start;index<=subject.end;index++)consumed.add(index);
                    const features={tense:reading.features?.tense||"present",mood:"indicative",polarity:"positive",...(reading.features?.aspect?{aspect:reading.features.aspect}:{})};
                    const vp=grammar.mkVP(frameVerb,assignment.trees,{features});
                    const slash=vp&&grammar.mkVPSlashPrep(vp,prep);
                    const clauseSlash=slash&&grammar.mkSlashVP(subject.tree,slash);
                    const question=clauseSlash&&grammar.mkQuestSlash(interrogative,clauseSlash);
                    const tense=tenseAndPolarity(reading.features);
                    const tree=question&&tense?grammar.mkUseQCl(tense.temp,tense.polarity,question):null;
                    if(!tree)continue;
                    const ordered=[...consumed].sort((a,b)=>a-b);
                    const key=readingIdentity(reading)+"|"+verbIndex+"|"+subject.start+"|"+ordered.join(",");
                    if(seen.has(key))continue;seen.add(key);
                    const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.has(index));
                    const surface=await realizeStructure(tree);
                    results.push({id:"pp-wh-"+first+"-"+verbIndex+"-"+subject.start+"-"+assignmentIndex,
                      score:consumed.size/tokens.length,tree,surface:surface||null,
                      roles:[{role:"wh-prepositional-object",tokenStart:0,tokenEnd:whPrefixLength-1},
                        {role:"predicate",tokenStart:verbIndex,tokenEnd:verbIndex},
                        {role:"subject",tokenStart:subject.start,tokenEnd:subject.end},
                        ...ordered.filter(index=>index!==verbIndex&&index!==0&&index!==1
                          &&(index<subject.start||index>subject.end)).map(index=>({role:"explicit-complement",tokenStart:index,tokenEnd:index}))],
                      consumedTokenIndexes:ordered,unconsumedTokenIndexes:unconsumed});
                  }
                }
                }
              }
            }
          }
          return finishWhParses(results,"pp-wh-partial");
        }
        if(interrogativeAdverb){
          const interrogative=interrogativeAdverb,results=[],seen=new Set();
          for(let verbIndex=whPrefixLength;verbIndex<tokens.length;verbIndex++){
            for(const reading of candidateSets[verbIndex]){
              if(!finiteVerbReading(reading))continue;
              const subjects=nps.filter(np=>np.grammaticalCase==="nominative")
                .map(np=>({...np,agreement:agreementScore(np,reading.features)}))
                .filter(np=>np.agreement>-1)
                .sort((left,right)=>right.agreement-left.agreement||Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex));
              for(const subject of subjects){
                const vpResults=await parseVerbFrames(reading,verbIndex,lattice,tokens,candidateSets,nps,subject,grammar,morphology,options);
                for(let candidateIndex=0;candidateIndex<vpResults.length;candidateIndex++){
                  const vpResult=vpResults[candidateIndex],clause=grammar.mkCl(subject.tree,vpResult.tree);
                  const question=clause&&grammar.mkQuestIAdv(interrogative,clause),tense=tenseAndPolarity(reading.features);
                  const tree=question&&tense?grammar.mkUseQCl(tense.temp,tense.polarity,question):null;
                  if(!tree)continue;
                  const consumed=new Set([...vpResult.consumed,...Array.from({length:whPrefixLength},(_,index)=>index)]);
                  const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.has(index));
                  const key=readingIdentity(reading)+"|"+verbIndex+"|"+subject.start+"|"+[...consumed].sort((a,b)=>a-b).join(",");
                  if(seen.has(key))continue;seen.add(key);
                  const surface=await realizeStructure(tree);
                  const adverbialRoles=projectAdverbialRoles(vpResult,tokens,candidateSets,grammar,nps);
                  results.push({id:"wh-adverb-"+first+"-"+verbIndex+"-"+subject.start+"-"+candidateIndex,
                    score:consumed.size/tokens.length,tree,surface:surface||null,
                    roles:[projectInterrogativeAdverbRole(first,0,whPrefixLength-1)
                      || {role:"interrogative-adverb",tokenStart:0,tokenEnd:whPrefixLength-1},
                      {role:"subject",tokenStart:subject.start,tokenEnd:subject.end},
                      {role:"predicate",tokenStart:verbIndex,tokenEnd:verbIndex},
                      ...adverbialRoles,
                      ...[...vpResult.consumed].filter(index=>index!==verbIndex&&(index<subject.start||index>subject.end))
                        .filter(index=>!adverbialRoles.some(role=>index>=role.tokenStart&&index<=role.tokenEnd))
                        .map(index=>({role:"complement-or-adverbial",tokenStart:index,tokenEnd:index}))],
                    consumedTokenIndexes:[...consumed].sort((a,b)=>a-b),unconsumedTokenIndexes:unconsumed});
                }
              }
            }
          }
          await addZeroCopulaWhComplement(grammar.mkCompIAdv(interrogative),
            "interrogative-adverb", whPrefixLength, results);
          return finishWhParses(results,"wh-question-partial");
        }
        const whReadings = getWhPronounReadings(candidateSets[0]);
        if (!options._whPronounReading && whReadings.length > 1) {
          const alternatives = await Promise.all(whReadings.map(wh =>
            parseWhQuestion(lattice, candidateSets, nps, grammar, morphology,
              { ...options, _whPronounReading: wh })));
          return finishWhParses(alternatives.flatMap(result => result?.parses || []),
            "wh-pronoun-partial");
        }
        const wh = options._whPronounReading || whReadings[0] || null;
        if (!wh && hasWhDeterminerPrefix) {
          const results = [], seen = new Set();
          const determinerReadings = candidateSets[0].filter(reading =>
            reading.partOfSpeech === "adjective"
            && ["какой", "который"].includes(normalize(reading.lemma))
            && readingHasCase(reading,"nominative"));
          for (const determinerReading of determinerReadings) {
            for (const subjectPhrase of nps.filter(np => np.start === 0
              && np.grammaticalCase === "nominative" && np.tree?.cn?.head)) {
              const sourceCN = subjectPhrase.tree.cn;
              const modifiers = (sourceCN.modifiers || []).filter(modifier =>
                normalize(modifier.lemma) !== normalize(determinerReading.lemma));
              const commonNoun = grammar.mkCN(sourceCN.head, modifiers);
              const quantifier = grammar.mkIQuant(determinerReading.lemma, {
                gender: subjectPhrase.gender, number: subjectPhrase.number
              });
              const numeral = subjectPhrase.number === "plural" ? grammar.mkNumPl() : grammar.mkNumSg();
              const interrogativeDeterminer = quantifier && numeral
                ? grammar.mkIDet(quantifier, numeral) : null;
              const interrogativeSubject = interrogativeDeterminer && commonNoun
                ? grammar.mkIdetCN(interrogativeDeterminer, commonNoun) : null;
              if (!interrogativeSubject) continue;
              for (let verbIndex = subjectPhrase.end + 1; verbIndex < tokens.length; verbIndex++) {
                for (const reading of candidateSets[verbIndex]) {
                  if (!finiteVerbReading(reading)) continue;
                  const complementNps = nps.filter(np =>
                    !overlaps(np, subjectPhrase.start, subjectPhrase.end));
                  const vpResults = await parseVerbFrames(reading, verbIndex, lattice, tokens,
                    candidateSets, complementNps, null, grammar, morphology, options);
                  for (let candidateIndex = 0; candidateIndex < vpResults.length; candidateIndex++) {
                    const vpResult = vpResults[candidateIndex];
                    const question = grammar.mkQuestVP(interrogativeSubject, vpResult.tree);
                    const tense = tenseAndPolarity(reading.features);
                    const tree = question && tense
                      ? grammar.mkUseQCl(tense.temp, tense.polarity, question) : null;
                    if (!tree) continue;
                    const consumed = new Set([0, ...Array.from(
                      { length: subjectPhrase.end }, (_, offset) => offset + 1
                    ), ...vpResult.consumed]);
                    const ordered = [...consumed].sort((a, b) => a - b);
                    const unconsumed = tokens.map((_, index) => index)
                      .filter(index => !consumed.has(index));
                    const key = normalize(determinerReading.lemma) + "|" + readingIdentity(reading)
                      + "|" + verbIndex + "|" + subjectPhrase.end + "|" + ordered.join(",");
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const surface = await realizeStructure(tree);
                    results.push({
                      id: "wh-determiner-subject-" + first + "-" + verbIndex + "-" + candidateIndex,
                      score: consumed.size / tokens.length, tree, surface: surface || null,
                      roles: [
                        { role: "wh-subject", tokenStart: 0, tokenEnd: subjectPhrase.end,
                          lemma: determinerReading.lemma, headLemma: sourceCN.head.lemma },
                        { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex,
                          lemma: reading.lemma }
                      ],
                      consumedTokenIndexes: ordered, unconsumedTokenIndexes: unconsumed
                    });
                  }
                }
              }
            }
          }
          return finishWhParses(results, "wh-determiner-subject-partial");
        }
        if (!wh) {
          const results=[],seen=new Set();
          const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
          for(let verbIndex=0;verbIndex<tokens.length;verbIndex++){
            for(const reading of candidateSets[verbIndex]){
              if(!finiteVerbReading(reading))continue;
              const subjects=nps.filter(np=>np.grammaticalCase==="nominative")
                .map(np=>({...np,agreement:agreementScore(np,reading.features)}))
                .filter(np=>np.agreement>-1)
                .sort((left,right)=>right.agreement-left.agreement
                  ||Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex));
              for(const subject of subjects){
                const vpResults=await parseVerbFrames(reading,verbIndex,lattice,tokens,candidateSets,nps,subject,grammar,morphology,options);
                for(let candidateIndex=0;candidateIndex<vpResults.length;candidateIndex++){
                  const vpResult=vpResults[candidateIndex],clause=grammar.mkCl(subject.tree,vpResult.tree);
                  const question=clause&&grammar.mkQuestCl(clause),tense=tenseAndPolarity(reading.features);
                  const negative=reading.features?.polarity==="negative"||[...vpResult.consumed].some(index=>normalize(tokens[index]?.normalized || tokens[index]?.surface)==="не");
                  const polarity=grammar.mkPolarity(negative?"PNeg":"PPos");
                  const tree=question&&tense&&polarity?grammar.mkUseQCl(tense.temp,polarity,question):null;
                  if(!tree)continue;
                  const consumed=new Set([...vpResult.consumed,...Array.from({length:subject.end-subject.start+1},(_,offset)=>subject.start+offset)]);
                  const ordered=[...consumed].sort((a,b)=>a-b);
                  const key=readingIdentity(reading)+"|polar|"+verbIndex+"|"+subject.start+"|"+ordered.join(",");
                  if(seen.has(key))continue;seen.add(key);
                  const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.has(index));
                  const surface=await realizeStructure(tree);
                  results.push({
                    id:"polar-question-"+verbIndex+"-"+subject.start+"-"+candidateIndex,
                    score:consumed.size/tokens.length,tree,surface:surface||null,
                    roles:[{role:"subject",tokenStart:subject.start,tokenEnd:subject.end},
                      {role:"predicate",tokenStart:verbIndex,tokenEnd:verbIndex},
                      ...[...vpResult.consumed].filter(index=>index!==verbIndex
                        &&(index<subject.start||index>subject.end)).map(index=>({role:"complement-or-adverbial",tokenStart:index,tokenEnd:index}))],
                    consumedTokenIndexes:ordered,unconsumedTokenIndexes:unconsumed
                  });

                }

              }
              if(!subjects.length){
                const implicitSubject = makeImplicitSubject(reading);
                const subjectTree = implicitSubject?.tree || null;
                const vpResults=subjectTree?await parseVerbFrames(reading,verbIndex,lattice,tokens,candidateSets,nps,null,grammar,morphology,options):[];
                for(let candidateIndex=0;candidateIndex<vpResults.length;candidateIndex++){
                  const vpResult=vpResults[candidateIndex],clause=grammar.mkCl(subjectTree,vpResult.tree);
                  const baseQuestion=clause&&grammar.mkQuestCl(clause),question=baseQuestion?{...baseQuestion,implicitSubject:true}:null,tense=tenseAndPolarity(reading.features);
                  const negative=reading.features?.polarity==="negative"||[...vpResult.consumed].some(index=>normalize(tokens[index]?.normalized || tokens[index]?.surface)==="не");
                  const polarity=grammar.mkPolarity(negative?"PNeg":"PPos");
                  const tree=question&&tense&&polarity?grammar.mkUseQCl(tense.temp,polarity,question):null;
                  if(!tree)continue;
                  const ordered=[...vpResult.consumed].sort((a,b)=>a-b);
                  const key=readingIdentity(reading)+"|polar-implicit|"+verbIndex+"|"+implicitSubject.lemma+"|"+ordered.join(",");
                  if(seen.has(key))continue;seen.add(key);
                  const unconsumed=tokens.map((_,index)=>index).filter(index=>!vpResult.consumed.has(index));
                  const surface=await realizeStructure(tree);
                  results.push({
                    id:"polar-question-implicit-"+verbIndex+"-"+implicitSubject.lemma+"-"+candidateIndex,
                    score:vpResult.consumed.size/tokens.length,tree,surface:surface||null,
                    roles:[{role:"implicit-subject",tokenStart:-1,tokenEnd:-1,lemma:implicitSubject.lemma},
                      {role:"predicate",tokenStart:verbIndex,tokenEnd:verbIndex},
                      ...[...vpResult.consumed].filter(index=>index!==verbIndex).map(index=>({role:"complement-or-adverbial",tokenStart:index,tokenEnd:index}))],
                    consumedTokenIndexes:ordered,unconsumedTokenIndexes:unconsumed
                  });

                }
              }

            }
          }
          return finishWhParses(results,"polar-question-partial");
        }
        const ip = grammar.mkIP(wh.lemma, { grammaticalCase: wh.grammaticalCase });
        if (!ip) return null;
        if (wh.role === "object") {
          const results = [], seen = new Set();
          const maxCandidates = Math.max(1, Math.min(24, Number(options.maxParses) || 8));
          const addResult = async (id, verbIndex, reading, tree, consumed, roles) => {
            if (!tree) return;
            const ordered = [...consumed].sort((a, b) => a - b);
            const key = (id.startsWith("wh-v3-") ? "v3" : "v2") + "|" + readingIdentity(reading) + "|" + verbIndex + "|" + ordered.join(",");
            if (seen.has(key)) return;
            seen.add(key);
            const unconsumed = tokens.map((_, index) => index).filter(index => !consumed.has(index));
            const surface = await realizeStructure(tree);
            results.push({ id, score: consumed.size / tokens.length, tree, surface: surface || null,
              roles, consumedTokenIndexes: ordered, unconsumedTokenIndexes: unconsumed });
          };
    
          for (let verbIndex = 1; verbIndex < tokens.length && results.length < maxCandidates * 4; verbIndex++) {
            for (const reading of candidateSets[verbIndex]) {
              if (!finiteVerbReading(reading)) continue;
              const verb = await buildVerb(reading.lemma, grammar, morphology, reading.features);
              const frameVerbs = verb ? [verb, ...(verb.alternatives || [])] : [];
              for (const frameVerb of frameVerbs) {
  
                  const frames = frameVerb.complements || [];
                  const gapIndex = frames.findIndex(frame => !frame.preposition
                    && grammar.matchesVerbComplementFrame(frame,{category:"NP",caseExplicit:true,grammaticalCase:wh.grammaticalCase}));
                  if (gapIndex >= 0 && frames.length === 2) {
                    const otherFrame = frames[gapIndex === 0 ? 1 : 0];
                    if (!otherFrame.preposition) {
                      const subjects = subjectCandidatesForReading(reading, verbIndex);
                      for (const subject of subjects) {
                        const otherNps = nps.filter(np => grammar.matchesVerbComplementFrame(otherFrame,np.tree)
                          && !overlaps(np, subject.start, subject.end))
                          .sort((left, right) => Math.abs(left.start - verbIndex) - Math.abs(right.start - verbIndex)
                            || right.score - left.score);
                        for (const other of otherNps) {
                          const slash = gapIndex === 0
                            ? grammar.mkSlash3V3(frameVerb, other.tree) : grammar.mkSlash2V3(frameVerb, other.tree);
                          const clauseSlash = slash && grammar.mkSlashVP(subject.tree, slash);
                          const question = clauseSlash && grammar.mkQuestSlash(ip, clauseSlash);
                          const tense = tenseAndPolarity(reading.features);
                          const tree = question && tense
                            ? grammar.mkUseQCl(tense.temp, tense.polarity, question) : null;
                          const consumed = new Set([0, verbIndex]);
                          if (subject.start >= 0) {
                    for (let index = subject.start; index <= subject.end; index++) consumed.add(index);
                  }
                          for (let index = other.start; index <= other.end; index++) consumed.add(index);
                          await addResult("wh-v3-" + first + "-" + verbIndex + "-" + subject.start + "-" + other.start,
                            verbIndex, reading, tree, consumed, [
                              { role: "wh-object", tokenStart: 0, tokenEnd: 0 },
                              { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex },
                              subjectRole(subject),
                              { role: "explicit-complement", tokenStart: other.start, tokenEnd: other.end }
                            ]);
  
                        }
  
                      }
                    }
                  }
      
                if (frameVerb?.category !== "V2") continue;
                const frame = frameVerb.complements?.[0];
                if (!frame || !grammar.matchesVerbComplementFrame(frame,
                  { category: "NP", caseExplicit: true, grammaticalCase: wh.grammaticalCase })) continue;
                const slash = grammar.mkSlashV2a(frameVerb);
                if (!slash) continue;
                const subjects = subjectCandidatesForReading(reading, verbIndex);
                for (const subject of subjects) {
                  const clauseSlash = grammar.mkSlashVP(subject.tree, slash);
                  const question = clauseSlash && grammar.mkQuestSlash(ip, clauseSlash);
                  const tense = tenseAndPolarity(reading.features);
                  const tree = question && tense ? grammar.mkUseQCl(tense.temp, tense.polarity, question) : null;
                  const consumed = new Set([0, verbIndex]);
                  if (subject.start >= 0) {
                            for (let index = subject.start; index <= subject.end; index++) consumed.add(index);
                          }
                  await addResult("wh-object-" + first + "-" + verbIndex + "-" + subject.start,
                    verbIndex, reading, tree, consumed, [
                      { role: "wh-object", tokenStart: 0, tokenEnd: 0 },
                      { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex },
                      subjectRole(subject)
                    ]);
  
                }
  
              }

            }
          }
          const objectParse = finishWhParses(results, "wh-object-partial");
          if (objectParse) return objectParse;
        }
        if(wh.role==="subject"||wh.allowSubject){
          const results=[],seen=new Set();
          for(let verbIndex=1;verbIndex<tokens.length;verbIndex++){
            for(const reading of candidateSets[verbIndex]){
              if(!finiteVerbReading(reading))continue;
              const vpResults=await parseVerbFrames(reading,verbIndex,lattice,tokens,candidateSets,nps,null,grammar,morphology,options);
              for(let candidateIndex=0;candidateIndex<vpResults.length;candidateIndex++){
                const vpResult=vpResults[candidateIndex],question=grammar.mkQuestVP(ip,vpResult.tree);
                const tense=tenseAndPolarity(reading.features),tree=question&&tense?grammar.mkUseQCl(tense.temp,tense.polarity,question):null;
                if(!tree)continue;
                const consumed=new Set([...vpResult.consumed,0]);
                const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.has(index));
                const key=readingIdentity(reading)+"|"+verbIndex+"|"+[...consumed].sort((a,b)=>a-b).join(",");
                if(seen.has(key))continue;seen.add(key);
                const surface=await realizeStructure(tree);
                results.push({id:"wh-subject-"+first+"-"+verbIndex+"-"+candidateIndex,score:consumed.size/tokens.length,
                  tree,surface:surface||null,
                  roles:[{role:"wh-subject",tokenStart:0,tokenEnd:0},{role:"predicate",tokenStart:verbIndex,tokenEnd:verbIndex},
                    ...[...vpResult.consumed].filter(index=>index!==verbIndex).map(index=>({role:"complement-or-adverbial",tokenStart:index,tokenEnd:index}))],
                  consumedTokenIndexes:[...consumed].sort((a,b)=>a-b),unconsumedTokenIndexes:unconsumed});
              }
            }
          }
          await addZeroCopulaWhComplement(grammar.mkCompIP(ip), "wh-complement", 1, results);
          return finishWhParses(results,"wh-subject-partial");
        }
    
        return null;
      }
    return Object.freeze({ parseWhQuestion });
  }
  root.SyntaxQuestionParser = Object.freeze({ create: createSyntaxQuestionParser });
})();
