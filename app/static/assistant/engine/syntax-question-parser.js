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
    normalize, PREPOSITIONAL_WH, WH_ADVERBS, WH_PRONOUNS,
    finiteVerbReading, parseVerbFrames, agreementScore, buildVerb,
    selectTenseName, overlaps, realizeStructure
  } = {}) {
    if (typeof normalize !== "function" || !PREPOSITIONAL_WH || !WH_ADVERBS || !WH_PRONOUNS
      || typeof finiteVerbReading !== "function" || typeof parseVerbFrames !== "function"
      || typeof agreementScore !== "function" || typeof buildVerb !== "function"
      || typeof selectTenseName !== "function" || typeof overlaps !== "function"
      || typeof realizeStructure !== "function") {
      throw new Error("Syntax question parser dependencies are incomplete.");
    }
      async function parseWhQuestion(lattice, candidateSets, nps, grammar, morphology, options) {
        const tokens = lattice.tokens, first = normalize(tokens[0]?.normalized || tokens[0]?.surface);
        const second = normalize(tokens[1]?.normalized || tokens[1]?.surface);
        const questionMark = /[?？]\s*$/u.test(lattice.source || "");
        // A leading wh-expression licenses an interrogative clause even when
        // the user omits the final question mark. Polar questions still require
        // punctuation because Russian declaratives share their word order.
        const hasWhDeterminerPrefix = candidateSets[0]?.some(reading =>
          reading.partOfSpeech === "adjective"
          && ["какой", "который"].includes(normalize(reading.lemma))
          && (reading.features?.case === "nominative"
            || reading.features?.cases?.includes("nominative")));
        const hasWhPrefix = Boolean(PREPOSITIONAL_WH[first + " " + second]
          || WH_ADVERBS.has(first) || WH_PRONOUNS[first] || hasWhDeterminerPrefix);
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
        const prepositionalWh = PREPOSITIONAL_WH[first + " " + second];
        const interrogativeAdverb = prepositionalWh
          ? grammar.mkPrepIP(grammar.mkPrep(prepositionalWh[0], prepositionalWh[2]),
              grammar.mkIP(prepositionalWh[1], { grammaticalCase: prepositionalWh[2] }))
          : WH_ADVERBS.has(first) ? grammar.mkIAdv(first) : null;
        const whPrefixLength = prepositionalWh ? 2 : 1;
        const finishWhParses=(results,diagnostic)=>{
          if(!results.length)return null;
          const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
          const parses=results.sort((left,right)=>right.score-left.score).slice(0,maxParses);
          const complete=parses.some(item=>!item.unconsumedTokenIndexes.length);
          return{type:"SyntaxParse",version:1,status:complete?"parsed":"partial",parses,
            diagnostics:complete?[]:[diagnostic],latticeVersion:lattice.version};
        };
    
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
                { role, tokenStart: 0, tokenEnd: prefixLength - 1 },
                { role: "subject", tokenStart: subject.start, tokenEnd: subject.end }
              ],
              consumedTokenIndexes: tokens.map((_, index) => index),
              unconsumedTokenIndexes: []
            });
            if (results.length >= maxParses * 4) return;
          }
        };
        if(prepositionalWh){
          const [prepText,whLemma,whCase]=prepositionalWh;
          const interrogative=grammar.mkIP(whLemma,{grammaticalCase:whCase});
          const prep=grammar.mkPrep(prepText,whCase);
          const placeholderLemma=whLemma==="кто"?"человек":"вещь";
          const placeholderCN=grammar.mkCN(grammar.mkN(placeholderLemma));
          const placeholderNP=placeholderCN&&grammar.mkNP(placeholderCN,{grammaticalCase:whCase,number:"singular",animate:whLemma==="кто"});
          const results=[],seen=new Set();
          const maxCandidates=Math.max(1,Math.min(24,Number(options.maxComplementCandidates)||8));
          const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
          if(interrogative&&prep&&placeholderNP){
            for(let verbIndex=whPrefixLength;verbIndex<tokens.length&&results.length<maxParses*4;verbIndex++){
              for(const reading of candidateSets[verbIndex]){
                if(!finiteVerbReading(reading))continue;
                const verb=await buildVerb(reading.lemma,grammar,morphology,reading.features);
                const frames=verb?.complements||[];
                const gapIndex=frames.findIndex(frame=>{
                  const expected=(Array.isArray(frame.preposition)?frame.preposition:[frame.preposition]).filter(Boolean).map(normalize);
                  const allomorph=expected.includes("в")&&prepText==="во"||expected.includes("с")&&prepText==="со"||expected.includes("о")&&prepText==="об";
                  return (frame.category||"NP")==="NP"&&frame.case===whCase
                    &&(expected.includes(normalize(prepText))||allomorph);
                });
                if(gapIndex<0)continue;
                const subjects=nps.filter(np=>np.grammaticalCase==="nominative")
                  .map(np=>({...np,agreement:agreementScore(np,reading.features)}))
                  .filter(np=>np.agreement>-1)
                  .sort((left,right)=>right.agreement-left.agreement||Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex));
                for(const subject of subjects.slice(0,4)){
                  const assignments=[];
                  const chooseFrame=(frameIndex,trees,consumed)=>{
                    if(assignments.length>=maxCandidates)return;
                    if(frameIndex>=frames.length){assignments.push({trees:[...trees],consumed:new Set(consumed)});return;}
                    const frame=frames[frameIndex];
                    if(frameIndex===gapIndex){chooseFrame(frameIndex+1,[...trees,placeholderNP],consumed);return;}
                    if((frame.category||"NP")!=="NP")return;
                    const choices=nps.filter(np=>np.grammaticalCase===frame.case
                        &&!overlaps(np,subject.start,subject.end)
                        &&!Array.from({length:whPrefixLength},(_,i)=>i).some(index=>overlaps(np,index,index)))
                      .filter(np=>!frame.preposition||normalize(tokens[np.start-1]?.normalized||tokens[np.start-1]?.surface)===normalize(frame.preposition))
                      .sort((left,right)=>Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex)||right.score-left.score);
                    for(const choice of choices){
                      const nextConsumed=new Set(consumed);
                      for(let index=choice.start;index<=choice.end;index++)nextConsumed.add(index);
                      if(frame.preposition)nextConsumed.add(choice.start-1);
                      chooseFrame(frameIndex+1,[...trees,choice.tree],nextConsumed);
                      if(assignments.length>=maxCandidates)break;
                    }
                  };
                  chooseFrame(0,[],new Set([0,1,verbIndex]));
                  for(let assignmentIndex=0;assignmentIndex<assignments.length&&results.length<maxParses*4;assignmentIndex++){
                    const assignment=assignments[assignmentIndex],consumed=new Set(assignment.consumed);
                    for(let index=subject.start;index<=subject.end;index++)consumed.add(index);
                    const features={tense:reading.features?.tense||"present",mood:"indicative",polarity:"positive",...(reading.features?.aspect?{aspect:reading.features.aspect}:{})};
                    const vp=grammar.mkVP(verb,assignment.trees,{features});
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
              for(const subject of subjects.slice(0,4)){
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
                  results.push({id:"wh-adverb-"+first+"-"+verbIndex+"-"+subject.start+"-"+candidateIndex,
                    score:consumed.size/tokens.length,tree,surface:surface||null,
                    roles:[{role:"interrogative-adverb",tokenStart:0,tokenEnd:whPrefixLength-1},
                      {role:"subject",tokenStart:subject.start,tokenEnd:subject.end},
                      {role:"predicate",tokenStart:verbIndex,tokenEnd:verbIndex},
                      ...[...vpResult.consumed].filter(index=>index!==verbIndex&&(index<subject.start||index>subject.end)).map(index=>({role:"complement-or-adverbial",tokenStart:index,tokenEnd:index}))],
                    consumedTokenIndexes:[...consumed].sort((a,b)=>a-b),unconsumedTokenIndexes:unconsumed});
                }
              }
            }
          }
          await addZeroCopulaWhComplement(grammar.mkCompIAdv(interrogative),
            "interrogative-adverb", whPrefixLength, results);
          return finishWhParses(results,"wh-question-partial");
        }
        const wh = WH_PRONOUNS[first];
        if (!wh && hasWhDeterminerPrefix) {
          const results = [], seen = new Set();
          const determinerReadings = candidateSets[0].filter(reading =>
            reading.partOfSpeech === "adjective"
            && ["какой", "который"].includes(normalize(reading.lemma))
            && (reading.features?.case === "nominative"
            || reading.features?.cases?.includes("nominative")));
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
          for(let verbIndex=0;verbIndex<tokens.length&&results.length<maxParses*4;verbIndex++){
            for(const reading of candidateSets[verbIndex]){
              if(!finiteVerbReading(reading))continue;
              const subjects=nps.filter(np=>np.grammaticalCase==="nominative")
                .map(np=>({...np,agreement:agreementScore(np,reading.features)}))
                .filter(np=>np.agreement>-1)
                .sort((left,right)=>right.agreement-left.agreement
                  ||Math.abs(left.start-verbIndex)-Math.abs(right.start-verbIndex));
              for(const subject of subjects.slice(0,6)){
                const vpResults=await parseVerbFrames(reading,verbIndex,lattice,tokens,candidateSets,nps,subject,grammar,morphology,options);
                for(let candidateIndex=0;candidateIndex<vpResults.length;candidateIndex++){
                  const vpResult=vpResults[candidateIndex],clause=grammar.mkCl(subject.tree,vpResult.tree);
                  const question=clause&&grammar.mkQuestCl(clause),tense=tenseAndPolarity(reading.features);
                  const negative=reading.features?.polarity==="negative"||[...vpResult.consumed].some(index=>words[index]==="не");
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
                  if(results.length>=maxParses*4)break;
                }
                if(results.length>=maxParses*4)break;
              }
              if(!subjects.length&&results.length<maxParses*4){
                const features=reading.features||{},person=Number(features.person||3),number=features.number||"singular";
                const gender=features.gender||"masculine";
                const pronounLemma=number==="plural"?(person===1?"мы":person===2?"вы":"они")
                  :person===1?"я":person===2?"ты":gender==="feminine"?"она":gender==="neuter"?"оно":"он";
                const pronoun=grammar.mkPron(pronounLemma);
                const subjectTree=pronoun&&grammar.mkNP(pronoun,{grammaticalCase:"nominative"});
                const vpResults=subjectTree?await parseVerbFrames(reading,verbIndex,lattice,tokens,candidateSets,nps,null,grammar,morphology,options):[];
                for(let candidateIndex=0;candidateIndex<vpResults.length;candidateIndex++){
                  const vpResult=vpResults[candidateIndex],clause=grammar.mkCl(subjectTree,vpResult.tree);
                  const baseQuestion=clause&&grammar.mkQuestCl(clause),question=baseQuestion?{...baseQuestion,implicitSubject:true}:null,tense=tenseAndPolarity(reading.features);
                  const negative=reading.features?.polarity==="negative"||[...vpResult.consumed].some(index=>words[index]==="не");
                  const polarity=grammar.mkPolarity(negative?"PNeg":"PPos");
                  const tree=question&&tense&&polarity?grammar.mkUseQCl(tense.temp,polarity,question):null;
                  if(!tree)continue;
                  const ordered=[...vpResult.consumed].sort((a,b)=>a-b);
                  const key=readingIdentity(reading)+"|polar-implicit|"+verbIndex+"|"+pronounLemma+"|"+ordered.join(",");
                  if(seen.has(key))continue;seen.add(key);
                  const unconsumed=tokens.map((_,index)=>index).filter(index=>!vpResult.consumed.has(index));
                  const surface=await realizeStructure(tree);
                  results.push({
                    id:"polar-question-implicit-"+verbIndex+"-"+pronounLemma+"-"+candidateIndex,
                    score:vpResult.consumed.size/tokens.length,tree,surface:surface||null,
                    roles:[{role:"implicit-subject",tokenStart:-1,tokenEnd:-1,lemma:pronounLemma},
                      {role:"predicate",tokenStart:verbIndex,tokenEnd:verbIndex},
                      ...[...vpResult.consumed].filter(index=>index!==verbIndex).map(index=>({role:"complement-or-adverbial",tokenStart:index,tokenEnd:index}))],
                    consumedTokenIndexes:ordered,unconsumedTokenIndexes:unconsumed
                  });
                  if(results.length>=maxParses*4)break;
                }
              }
              if(results.length>=maxParses*4)break;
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
            if (!tree || results.length >= maxCandidates * 4) return;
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
              if (verb?.category === "V3") {
                const frames = verb.complements || [];
                const gapIndex = frames.findIndex(frame => frame.case === wh.grammaticalCase && !frame.preposition);
                if (gapIndex >= 0 && frames.length === 2) {
                  const otherFrame = frames[gapIndex === 0 ? 1 : 0];
                  if (!otherFrame.preposition) {
                    const subjects = nps.filter(np => np.grammaticalCase === "nominative")
                      .map(np => ({ ...np, agreement: agreementScore(np, reading.features) }))
                      .filter(np => np.agreement > -1)
                      .sort((left, right) => right.agreement - left.agreement
                        || Math.abs(left.start - verbIndex) - Math.abs(right.start - verbIndex));
                    for (const subject of subjects.slice(0, 4)) {
                      const otherNps = nps.filter(np => np.grammaticalCase === otherFrame.case
                        && !overlaps(np, subject.start, subject.end))
                        .sort((left, right) => Math.abs(left.start - verbIndex) - Math.abs(right.start - verbIndex)
                          || right.score - left.score);
                      for (const other of otherNps.slice(0, 4)) {
                        const slash = gapIndex === 0
                          ? grammar.mkSlash3V3(verb, other.tree) : grammar.mkSlash2V3(verb, other.tree);
                        const clauseSlash = slash && grammar.mkSlashVP(subject.tree, slash);
                        const question = clauseSlash && grammar.mkQuestSlash(ip, clauseSlash);
                        const tense = tenseAndPolarity(reading.features);
                        const tree = question && tense
                          ? grammar.mkUseQCl(tense.temp, tense.polarity, question) : null;
                        const consumed = new Set([0, verbIndex]);
                        for (let index = subject.start; index <= subject.end; index++) consumed.add(index);
                        for (let index = other.start; index <= other.end; index++) consumed.add(index);
                        await addResult("wh-v3-" + first + "-" + verbIndex + "-" + subject.start + "-" + other.start,
                          verbIndex, reading, tree, consumed, [
                            { role: "wh-object", tokenStart: 0, tokenEnd: 0 },
                            { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex },
                            { role: "subject", tokenStart: subject.start, tokenEnd: subject.end },
                            { role: "explicit-complement", tokenStart: other.start, tokenEnd: other.end }
                          ]);
                        if (results.length >= maxCandidates * 4) break;
                      }
                      if (results.length >= maxCandidates * 4) break;
                    }
                  }
                }
              }
    
              if (verb?.category !== "V2") continue;
              const slash = grammar.mkSlashV2a(verb);
              if (!slash) continue;
              const subjects = nps.filter(np => np.grammaticalCase === "nominative")
                .map(np => ({ ...np, agreement: agreementScore(np, reading.features) }))
                .filter(np => np.agreement > -1)
                .sort((left, right) => right.agreement - left.agreement
                  || Math.abs(left.start - verbIndex) - Math.abs(right.start - verbIndex));
              for (const subject of subjects.slice(0, 4)) {
                const clauseSlash = grammar.mkSlashVP(subject.tree, slash);
                const question = clauseSlash && grammar.mkQuestSlash(ip, clauseSlash);
                const tense = tenseAndPolarity(reading.features);
                const tree = question && tense ? grammar.mkUseQCl(tense.temp, tense.polarity, question) : null;
                const consumed = new Set([0, verbIndex]);
                for (let index = subject.start; index <= subject.end; index++) consumed.add(index);
                await addResult("wh-object-" + first + "-" + verbIndex + "-" + subject.start,
                  verbIndex, reading, tree, consumed, [
                    { role: "wh-object", tokenStart: 0, tokenEnd: 0 },
                    { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex },
                    { role: "subject", tokenStart: subject.start, tokenEnd: subject.end }
                  ]);
                if (results.length >= maxCandidates * 4) break;
              }
              if (results.length >= maxCandidates * 4) break;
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
