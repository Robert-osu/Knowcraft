/*
 * Относительные придаточные и цепочки relative clauses.
 * Обрабатывает pronoun/relative-adverb markers, gaps, agreement,
 * attachment candidates и сохранение token spans/provenance.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSyntaxRelativeClauseParser({parseSingle,normalize,WH_PRONOUNS,WH_ADVERBS,PREPOSITIONAL_WH,tokenCandidates,finiteVerbReading,sliceLattice,tokenSpans,hasFiniteVerb,nounPhrases,getMorphology,realizeStructure}={}) {
    const required=[parseSingle,normalize,tokenCandidates,finiteVerbReading,sliceLattice,tokenSpans,hasFiniteVerb,realizeStructure];
    if(required.some(value=>typeof value!=="function")||!WH_PRONOUNS||!WH_ADVERBS||!PREPOSITIONAL_WH) throw new Error("Syntax relative clause parser dependencies are incomplete.");
    function isFullParticipleAt(tokens,index) {
      return Boolean(tokens[index] && tokenCandidates(tokens[index]).some(reading =>
        reading?.partOfSpeech==="verb" && reading.features?.form==="participle" && reading.features?.short!==true));
    }

    // Единственная точка присоединения именных модификаторов.
    // Тип конструкции сохраняется: RCl остаётся относительным придаточным,
    // Participle — причастием; порядок задаётся порядком вызовов.
    function attachNominalModifier(np,modifier,grammar) {
      if(!np||!modifier||!grammar)return null;
      if(modifier.kind==="relative")return grammar.mkRelNP(np,modifier.value)||null;
      if(modifier.kind==="participle"){
        if(np.cn?.category==="CN"){
          const cn=grammar.mkModCN(np.cn,modifier.value);
          return cn&&grammar.mkNP(cn,{
            grammaticalCase:np.grammaticalCase,
            number:np.agreement?.number,
            gender:np.agreement?.gender,
            animate:np.animate
          });
        }
        return {...np,postModifiers:Object.freeze([...(np.postModifiers||[]),modifier.value])};
      }
      return null;
    }

    // Общий сборщик упорядоченных сегментов относительной цепочки.
    // Разбор каждого сегмента остаётся типизированным в соответствующей ветви.
    function collectRelativeSegments(tokens,words,firstMarkerIndex,isMarker,{trailingParticiple=false}={}) {
      const segments=[];
      if(firstMarkerIndex<0||firstMarkerIndex>=tokens.length||typeof isMarker!=="function"
        ||!isMarker(words[firstMarkerIndex])){
        return {segments,trailingParticipleComma:-1};
      }
      let markerIndex=firstMarkerIndex,segmentStart=firstMarkerIndex+1,commaBefore=firstMarkerIndex-1;
      for(let index=segmentStart;index<tokens.length-1;index++){
        if(String(tokens[index].surface||tokens[index].normalized||"").trim()===","
          &&isMarker(words[index+1])){
          segments.push({markerIndex,pronounIndex:markerIndex,segmentStart,segmentEnd:index,commaBefore});
          markerIndex=index+1;segmentStart=index+2;commaBefore=index;index++;
        }
      }
      let trailingParticipleComma=-1;
      if(trailingParticiple){
        for(let index=segmentStart;index<tokens.length-1;index++){
          if(String(tokens[index].surface||tokens[index].normalized||"").trim()===","
            &&isFullParticipleAt(tokens,index+1)){
            trailingParticipleComma=index;break;
          }
        }
      }
      segments.push({
        markerIndex,pronounIndex:markerIndex,segmentStart,
        segmentEnd:trailingParticipleComma>=0?trailingParticipleComma:tokens.length,
        commaBefore
      });
      return {segments,trailingParticipleComma};
    }

    function antecedentAgreementMatches(np,{number=null,gender=null,genders=null,grammaticalCase=null,animate=null}={}) {
      if(np?.category!=="NP")return false;
      const agreement=np.agreement||{};
      if(number&&(agreement.number||"singular")!==number)return false;
      const allowedGenders=genders||(gender?[gender]:[]);
      if(number!=="plural"&&allowedGenders.length&&agreement.gender&&!allowedGenders.includes(agreement.gender))return false;
      if(grammaticalCase==="accusative"&&typeof animate==="boolean"&&Boolean(np.animate)!==animate)return false;
      return true;
    }

    // Антецеденты адресуются путём от корня S. Вложенные кандидаты
    // извлекаются только из грамматических NP-зависимостей, не из вложенных клауз.
    function collectNestedAntecedents(parent,path,constraints,output,depth=1,seen=new Set()) {
      const np=parent?.category==="NP"?parent:null;
      if(!np||seen.has(np))return;
      seen.add(np);
      const nested=[];
      for(let index=0;index<(np.cn?.relationalComplements||[]).length;index++){
        const complement=np.cn.relationalComplements[index];
        const phrase=complement?.phrase;
        if(phrase?.category==="NP")nested.push({
          np:phrase,
          path:[...path,"cn","relationalComplements",index,"phrase"],
          relation:"relational-complement",
          frame:complement.frame||null
        });
      }
      for(const item of nested){
        collectNestedAntecedents(item.np,item.path,constraints,output,depth+1,seen);
        if(antecedentAgreementMatches(item.np,constraints))output.push({...item,kind:"nested",depth});
      }
    }

    function replaceTreePath(source,path,value) {
      if(!Array.isArray(path)||!path.length)return value;
      const [key,...rest]=path;
      if(source==null||!(key in Object(source)))return null;
      const child=replaceTreePath(source[key],rest,value);
      if(child===null)return null;
      if(Array.isArray(source)){
        const next=source.slice();next[key]=child;return Object.freeze(next);
      }
      const next={...source,[key]:child};
      return Object.isFrozen(source)?Object.freeze(next):next;
    }

    function replaceAntecedent(mainTree,target,enriched) {
      if(!target?.path?.length)return null;
      return replaceTreePath(mainTree,target.path,enriched);
    }

    // Общая модель антецедента для всех ветвей цепочки.
    // Лексические ожидания ранжируют кандидатов, но не отменяют грамматическую совместимость.
    function resolveAntecedents(mainTree,constraints={}) {
      const candidates=[],roots=[],vp=mainTree?.clause?.predicate;
      if(vp?.category==="VP"){
        for(let index=(vp.complements||[]).length-1;index>=0;index--){
          const np=vp.complements[index],path=["clause","predicate","complements",index];
          if(np?.category==="NP"){
            roots.push({np,path,direct:antecedentAgreementMatches(np,constraints)?{kind:"complement",index,np,path,depth:0,relation:"clause-complement"}:null});
          }
        }
        for(let index=(vp.adverbials||[]).length-1;index>=0;index--){
          const pp=vp.adverbials[index],np=pp?.category==="PP"?pp.phrase:null;
          if(np?.category==="NP"){
            const path=["clause","predicate","adverbials",index,"phrase"];
            roots.push({np,path,direct:antecedentAgreementMatches(np,constraints)?{kind:"adverbial",index,np,pp,path,depth:0,relation:"adverbial-phrase"}:null});
          }
        }
      }
      const subject=mainTree?.clause?.subject;
      if(subject?.category==="NP"){
        const path=["clause","subject"];
        roots.push({np:subject,path,direct:antecedentAgreementMatches(subject,constraints)?{kind:"subject",index:-1,np:subject,path,depth:0,relation:"clause-subject"}:null});
      }
      for(const rootCandidate of roots){
        const nested=[];
        collectNestedAntecedents(rootCandidate.np,rootCandidate.path,constraints,nested);
        candidates.push(...nested);
        if(rootCandidate.direct)candidates.push(rootCandidate.direct);
      }
      const expected=constraints.expectedHeads;
      candidates.sort((left,right)=>{
        const lexical=expected?.size
          ?Number(expected.has(right.np.cn?.head?.lemma))-Number(expected.has(left.np.cn?.head?.lemma)):0;
        return lexical||(right.depth||0)-(left.depth||0);
      });
      return candidates;
    }
    function rankAntecedents(candidates,relativeInfos,expectedHeadsByType,relativeAdverbTypes) {
      if(!Array.isArray(candidates)||candidates.length<2)return candidates||[];
      const scored=candidates.map((candidate,index)=>{
        let score=0;
        for(const info of relativeInfos||[]){
          if(info.relativeKind!=="adverbial")continue;
          const expected=expectedHeadsByType[relativeAdverbTypes[info.marker]];
          if(expected?.has(candidate.np.cn?.head?.lemma))score++;
        }
        return {candidate,index,score};
      });
      scored.sort((left,right)=>right.score-left.score
        ||(right.candidate.depth||0)-(left.candidate.depth||0)
        ||left.index-right.index);
      return scored.map(item=>item.candidate);
    }

    // Сохраняет все допустимые позиции объектного relative gap как отдельные варианты.
    function buildRelativeObjectGapCandidates(vp,grammar) {
      if(vp?.category!=="VP"||!Array.isArray(vp.complements))return [];
      const candidates=[];
      for(let complementIndex=0;complementIndex<vp.complements.length;complementIndex++){
        const gap=vp.complements[complementIndex];
        const relativeNP=gap?.relativePronoun?gap:gap?.category==="PP"&&gap.phrase?.relativePronoun?gap.phrase:null;
        if(!relativeNP)continue;
        const replacement=grammar.mkRP();if(!replacement)continue;
        const complements=vp.complements.slice();
        if(gap.category==="PP")complements[complementIndex]={...gap,phrase:replacement};
        else complements[complementIndex]=replacement;
        candidates.push({complementIndex,gap,relativeNP,predicate:{...vp,complements:Object.freeze(complements)}});
      }
      return candidates;
    }

    // Единая финализация альтернатив для всех маршрутов относительных конструкций.
    // Дедупликация учитывает структуру дерева, роли и покрытие токенов:
    // разные точки присоединения не схлопываются только из-за одинаковой поверхности.
    function finalizeRelativeAlternatives(alternatives,maxParses) {
      const unique=new Map();
      for(const candidate of alternatives||[]){
        if(!candidate?.tree)continue;
        const consumed=[...(candidate.consumedTokenIndexes||[])].sort((a,b)=>a-b);
        const roles=candidate.roles||[];
        let treeKey;
        try{treeKey=JSON.stringify(candidate.tree);}catch{treeKey=null;}
        const key=treeKey===null
          ?String(candidate.id||"")+":"+consumed.join(",")
          :JSON.stringify([treeKey,roles,consumed]);
        const normalized={...candidate,consumedTokenIndexes:consumed,
          unconsumedTokenIndexes:[...(candidate.unconsumedTokenIndexes||[])].sort((a,b)=>a-b)};
        const previous=unique.get(key);
        if(!previous||(normalized.score||0)>(previous.score||0))unique.set(key,normalized);
      }
      return [...unique.values()].sort((left,right)=>
        left.unconsumedTokenIndexes.length-right.unconsumedTokenIndexes.length
        ||(right.score||0)-(left.score||0)
        ||right.consumedTokenIndexes.length-left.consumedTokenIndexes.length
        ||String(left.id||"").localeCompare(String(right.id||"")))
        .slice(0,Math.max(1,Math.min(24,Number(maxParses)||8)));
    }

    function mergeConsumedTokenIndexes(tokens,...groups) {
      const consumed=new Set();
      for(const group of groups)for(const index of group||[]){
        if(Number.isInteger(index)&&index>=0&&index<tokens.length)consumed.add(index);
      }
      return [...consumed].sort((left,right)=>left-right);
    }

    function getUnconsumedTokenIndexes(tokens,consumedIndexes) {
      const consumed=new Set(consumedIndexes||[]);
      return tokens.map((_,index)=>index).filter(index=>!consumed.has(index));
    }

    async function attachTrailingParticiples({tokens,mainParse,target,baseNP,startIndex,grammar,options}) {
      if(startIndex<0||typeof nounPhrases!=="function"||typeof getMorphology!=="function")return null;
      const morphology=getMorphology();
      const base=baseNP||target?.np;
      if(!morphology||!base)return null;
      const candidateSets=tokens.map(tokenCandidates);
      const phrases=await nounPhrases(tokens,candidateSets,grammar,morphology,options);
      const headLemma=base.cn?.head?.lemma;
      if(!headLemma)return null;
      const consumed=new Set(mainParse.consumedTokenIndexes||[]);
      const agreement=base.agreement||{};
      const candidates=phrases.filter(candidate=>candidate.participleIndex>=startIndex
        &&consumed.has(candidate.headIndex)
        &&candidate.tree?.cn?.head?.lemma===headLemma
        &&(candidate.tree.agreement?.number||candidate.number||"singular")===(agreement.number||"singular")
        &&(!agreement.gender||(candidate.tree.agreement?.gender||candidate.gender)===agreement.gender)
        &&(candidate.tree.cn.postModifiers||[]).some(modifier=>modifier?.category==="Participle"))
        .sort((left,right)=>left.participleIndex-right.participleIndex||right.score-left.score);
      let enriched=base;
      const consumedIndexes=new Set();
      let attached=0;
      for(const candidate of candidates){
        const modifier=(candidate.tree.cn.postModifiers||[]).find(item=>item?.category==="Participle");
        if(!modifier)continue;
        const modifierIndex=candidate.participleIndex;
        if(consumedIndexes.has(modifierIndex))continue;
        const next=attachNominalModifier(enriched,{kind:"participle",value:modifier},grammar);
        if(!next)continue;
        enriched=next;attached++;
        for(let index=modifierIndex;index<=candidate.end;index++)consumedIndexes.add(index);
      }
      return attached?{np:enriched,consumedIndexes:[...consumedIndexes].sort((a,b)=>a-b)}:null;
    }

    async function parseRelativeClauses({lattice,options={},nestedOptions={},parse,grammar,tokens,words}={}) {
      if(typeof parse!=="function"||!lattice||!Array.isArray(tokens)||!Array.isArray(words)||!grammar) throw new Error("Relative clause parse context is incomplete.");

              const commaIndex=tokens.findIndex(token=>String(token.surface||token.normalized||"").trim()===",");
              const relativeMarkerWords=new Set([
                "который","которая","которое","которые","которого","которой","которому","которую","которым","которых","котором","которыми","которою",
                "где","куда","откуда","когда","почему","зачем","как"
              ]);
              const relativeCommaIndex=tokens.findIndex((token,index)=>String(token.surface||token.normalized||"").trim()===","
                &&relativeMarkerWords.has(words[index+1]));
              const relativeForms={
                "который":{gender:"masculine",number:"singular",case:"nominative"},
                "которая":{gender:"feminine",number:"singular",case:"nominative"},
                "которое":{gender:"neuter",number:"singular",case:"nominative"},
                "которые":{number:"plural",case:"nominative"},
                "которого":{genders:["masculine","neuter"],number:"singular",case:"oblique"},
                "которой":{gender:"feminine",number:"singular",case:"oblique"},
                "которому":{genders:["masculine","neuter"],number:"singular",case:"oblique"},
                "которую":{gender:"feminine",number:"singular",case:"oblique"},
                "которым":{genders:["masculine","neuter"],number:"singular",case:"oblique"},
                "которых":{number:"plural",case:"oblique"},
                "котором":{genders:["masculine","neuter"],number:"singular",case:"oblique"},
                "которыми":{number:"plural",case:"oblique"},
                "которою":{gender:"feminine",number:"singular",case:"oblique"}
              };
              const relativeObjectForms=new Set(Object.keys(relativeForms));
              // A chain containing an adverbial must use the mixed-chain parser.
              // The older pronoun-only paths otherwise return a partial result before it runs.
              const hasRelativeAdverbialSegment=tokens.some((token,index)=>index>=relativeCommaIndex
                &&String(token.surface||token.normalized||"").trim()===","
                &&["где","куда","откуда","когда","почему","зачем","как"].includes(words[index+1]));
          
              let deferredRelativeFallback=null;
              if(!hasRelativeAdverbialSegment&&relativeCommaIndex>0&&relativeCommaIndex+2<tokens.length&&relativeForms[words[relativeCommaIndex+1]]?.case==="nominative"){
                const mainLattice=sliceLattice(lattice,0,relativeCommaIndex);
                const mainResult=await parse(mainLattice,nestedOptions);
                const firstRelativeForm=relativeForms[words[relativeCommaIndex+1]];
                const antecedentConstraints={number:firstRelativeForm.number||"singular",gender:firstRelativeForm.gender||null};
                const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
                const maxRelativeClauses=Math.max(1,Math.min(4,Number(options.maxRelativeClauses)||3));
                const mainParses=(mainResult.parses||[]).filter(candidate=>
                  candidate.tree?.category==="S"&&resolveAntecedents(candidate.tree,antecedentConstraints).length)
                  .sort((left,right)=>Number(!(right.unconsumedTokenIndexes||[]).length)-Number(!(left.unconsumedTokenIndexes||[]).length)
                    ||(right.score||0)-(left.score||0)
                    ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)
                  .slice(0,maxParses);
                const alternatives=[];
                const {segments}=collectRelativeSegments(tokens,words,relativeCommaIndex+1,
                  word=>relativeObjectForms.has(word));
                for(const mainParse of mainParses){
                  const mainTree=mainParse.tree;
                  const targets=resolveAntecedents(mainTree,antecedentConstraints);
                  for(const target of targets){
                    let states=[{enriched:target.np,attached:0,score:mainParse.score||0,
                      consumed:[...(mainParse.consumedTokenIndexes||[])],roles:[...(mainParse.roles||[])]}];
                    for(const segment of segments.slice(0,maxRelativeClauses)){
                      const relativeForm=relativeForms[words[segment.pronounIndex]];
                      const genders=relativeForm?.genders||(relativeForm?.gender?[relativeForm.gender]:[]);
                      const targetGender=target.np.agreement?.gender;
                      if(!relativeForm||(relativeForm.number||"singular")!==(firstRelativeForm.number||"singular")
                        ||(genders.length&&targetGender&&!genders.includes(targetGender))){states=[];break;}
                      const relativeLattice=sliceLattice(lattice,segment.segmentStart,segment.segmentEnd);
                      let relativeCandidates=[];
                      if(relativeForm.case==="nominative"){
                        const pronounLemma=relativeForm.number==="plural"?"они":relativeForm.gender==="feminine"?"она":relativeForm.gender==="neuter"?"оно":"он";
                        const syntheticTree=grammar.mkNP(grammar.mkPron(pronounLemma),{grammaticalCase:"nominative"});
                        const syntheticSubject=syntheticTree?{
                          category:"NP",start:-1,end:-1,grammaticalCase:"nominative",
                          number:relativeForm.number,gender:relativeForm.gender||targetGender||"masculine",
                          animate:Boolean(target.np.animate),tree:{...syntheticTree,syntheticRelativeSubject:true},score:3
                        }:null;
                        if(!syntheticSubject){states=[];break;}
                        const relativeResult=await parse(relativeLattice,{...options,syntheticSubject,_clauseDepth:(Number(options._clauseDepth)||0)+1});
                        relativeCandidates=(relativeResult?.parses||[]).filter(candidate=>candidate.tree?.category==="S"
                          &&candidate.tree.clause?.subject?.syntheticRelativeSubject
                          &&!(candidate.unconsumedTokenIndexes||[]).length).map(relativeParse=>{
                            const relativeTree=relativeParse.tree;
                            const relativeClause=grammar.mkRCl(null,relativeTree.clause.predicate,{kind:"relative-subject"});
                            return relativeClause?{relativeParse,relativeTree,relativeClause,
                              relativeConsumed:relativeParse.consumedTokenIndexes||[],
                              relativeRoles:(relativeParse.roles||[]).filter(role=>role.role!=="subject")}:null;
                          }).filter(Boolean);
                      }else{
                        const relativeResult=await parse(relativeLattice,{...options,_clauseDepth:(Number(options._clauseDepth)||0)+1});
                        relativeCandidates=(relativeResult?.parses||[]).filter(candidate=>{
                          const tree=candidate.tree,vp=tree?.clause?.predicate;
                          return tree?.category==="S"&&vp?.category==="VP"&&tree.clause?.subject?.category==="NP"
                            &&(vp.complements||[]).some(item=>item?.relativePronoun||(item?.category==="PP"&&item.phrase?.relativePronoun))
                            &&!(candidate.unconsumedTokenIndexes||[]).length;
                        }).flatMap(relativeParse=>{
                          const relativeTree=relativeParse.tree,relativeVP=relativeTree.clause.predicate;
                          return buildRelativeObjectGapCandidates(relativeVP,grammar).map(gapCandidate=>{
                            const relativeClause=grammar.mkRCl(relativeTree.clause.subject,gapCandidate.predicate,{
                              kind:"relative-object",complementIndex:gapCandidate.complementIndex,
                              preposition:gapCandidate.gap.category==="PP"?gapCandidate.gap.preposition?.text||null:null,
                              relativeAgreement:gapCandidate.relativeNP.agreement||null,
                              relativeCase:gapCandidate.relativeNP.grammaticalCase||null,
                              relativeAnimate:typeof gapCandidate.relativeNP.animate==="boolean"?gapCandidate.relativeNP.animate:null});
                            return relativeClause?{relativeParse,relativeTree,relativeClause,
                              relativeConsumed:relativeParse.consumedTokenIndexes||[],relativeRoles:relativeParse.roles||[]}:null;
                          }).filter(Boolean);
                        });
                      }
                      if(!relativeCandidates.length){states=[];break;}
                      const expanded=[];
                      for(const state of states)for(const candidate of relativeCandidates){
                        const features=candidate.relativeTree.features||{};
                        const tenseName=features.mood==="conditional"?"TCond":features.tense==="past"?"TPast":features.tense==="future"?"TFut":"TPres";
                        const temp=grammar.mkTTAnt(grammar.mkTense(tenseName),grammar.mkAnteriority(features.anteriority==="anterior"?"AAnter":"ASimul"));
                        const polarity=grammar.mkPolarity(features.polarity==="negative"?"PNeg":"PPos");
                        const relativeSentence=temp&&polarity?grammar.mkUseRCl(temp,polarity,candidate.relativeClause):null;
                        const enriched=relativeSentence?attachNominalModifier(state.enriched,{kind:"relative",value:relativeSentence},grammar):null;
                        if(!enriched)continue;
                        expanded.push({enriched,attached:state.attached+1,
                          score:state.score+(candidate.relativeParse.score||0),
                          consumed:[...state.consumed,segment.commaBefore,segment.pronounIndex,
                            ...candidate.relativeConsumed.map(index=>index+segment.segmentStart)],
                          roles:[...state.roles,
                            {role:relativeForm.case==="nominative"?"relative-subject":"relative-object",
                              tokenStart:segment.pronounIndex,tokenEnd:segment.pronounIndex,lemma:"который"},
                            ...candidate.relativeRoles.map(role=>({...role,
                              tokenStart:role.tokenStart+segment.segmentStart,tokenEnd:role.tokenEnd+segment.segmentStart}))]});
                      }
                      states=expanded.sort((left,right)=>right.score-left.score
                        ||right.consumed.length-left.consumed.length)
                        .slice(0,Math.max(maxParses,Math.min(48,maxParses*4)));
                      if(!states.length)break;
                    }
                    for(const state of states){
                      if(!state.attached)continue;
                      const tree=replaceAntecedent(mainTree,target,state.enriched);
                      if(!tree)continue;
                      const uniqueConsumed=mergeConsumedTokenIndexes(tokens,state.consumed);
                      const unconsumed=getUnconsumedTokenIndexes(tokens,uniqueConsumed);
                      const surface=await realizeStructure(tree);
                      alternatives.push({id:"relative-chain-"+relativeCommaIndex+"-"+alternatives.length,
                        score:Math.round((state.score/(state.attached+1))*1000)/1000,
                        tree,surface:surface||null,roles:state.roles,
                        consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed});
                    }
                  }
                }
                if(alternatives.length){
                  const parses=finalizeRelativeAlternatives(alternatives,maxParses);
                  const status=parses.some(item=>!item.unconsumedTokenIndexes.length)?"parsed":"partial";
                  return{type:"SyntaxParse",version:1,status,parses,
                    diagnostics:status==="parsed"?[]:["relative-clause-partial"],latticeVersion:lattice.version};
                }
                if(mainParses.length){
                  const unresolved=[];
                  for(const mainParse of mainParses){
                    const consumed=[...new Set(mainParse.consumedTokenIndexes||[])].sort((a,b)=>a-b);
                    const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.includes(index));
                    const surface=await realizeStructure?.(mainParse.tree);
                    unresolved.push({
                      id:"relative-chain-unresolved-"+relativeCommaIndex+"-"+unresolved.length,
                      score:mainParse.score||0,tree:mainParse.tree,surface:surface||null,
                      roles:[...(mainParse.roles||[])],consumedTokenIndexes:consumed,unconsumedTokenIndexes:unconsumed
                    });
                    if(unresolved.length>=maxParses)break;
                  }
                  deferredRelativeFallback={type:"SyntaxParse",version:1,status:"partial",parses:unresolved,
                    diagnostics:["relative-clause-unresolved"],latticeVersion:lattice.version};
                }
              }
                  const relativeAdverbTypes={
                "где":"place","куда":"place","откуда":"place",
                "когда":"time","почему":"reason","зачем":"reason","как":"manner"
              };
              const placeHeads=new Set(["город","страна","место","дом","деревня","улица","район","здание","комната","лес","область","регион","точка","база"]);
              const timeHeads=new Set(["день","год","месяц","неделя","час","момент","время","период","эпоха","вечер","утро","ночь","дата"]);
              const reasonHeads=new Set(["причина","повод","основание"]);
              const mannerHeads=new Set(["способ","метод","манера"]);
              const expectedHeadsByType={place:placeHeads,time:timeHeads,reason:reasonHeads,manner:mannerHeads};
              const isRelativeChainMarker=word=>Boolean(relativeAdverbTypes[word]||relativeObjectForms.has(word));

              async function buildRelativeInfoCandidates(segment,marker,{objectBase="markerIndex"}={}) {
                const form=relativeForms[marker]||null;
                const kind=relativeAdverbTypes[marker]?"adverbial":form?.case==="nominative"?"subject":form?"object":null;
                if(!kind)return [];
                const offset=kind==="object"?segment[objectBase]:segment.segmentStart;
                const relativeLattice=sliceLattice(lattice,offset,segment.segmentEnd);
                let result,syntheticSubject=null;
                if(kind==="adverbial")result=await parse(relativeLattice,nestedOptions);
                else if(kind==="subject"){
                  const lemma=form.number==="plural"?"они":form.gender==="feminine"?"она":form.gender==="neuter"?"оно":"он";
                  const syntheticTree=grammar.mkNP(grammar.mkPron(lemma),{grammaticalCase:"nominative"});
                  syntheticSubject=syntheticTree?{category:"NP",start:-1,end:-1,grammaticalCase:"nominative",
                    number:form.number,gender:form.gender||"masculine",
                    tree:{...syntheticTree,syntheticRelativeSubject:true},score:3}:null;
                  if(!syntheticSubject)return [];
                  result=await parse(relativeLattice,{...options,syntheticSubject,
                    _clauseDepth:(Number(options._clauseDepth)||0)+1});
                }else result=await parse(relativeLattice,{...options,_clauseDepth:(Number(options._clauseDepth)||0)+1});
                const parses=(result?.parses||[]).filter(candidate=>{
                  const tree=candidate.tree,vp=tree?.clause?.predicate;
                  if(tree?.category!=="S"||(candidate.unconsumedTokenIndexes||[]).length)return false;
                  if(kind==="adverbial")return tree.clause?.subject?.category==="NP"&&vp?.category==="VP";
                  if(kind==="subject")return Boolean(tree.clause?.subject?.syntheticRelativeSubject);
                  return vp?.category==="VP"&&tree.clause?.subject?.category==="NP"
                    &&(vp.complements||[]).some(item=>item?.relativePronoun
                      ||(item?.category==="PP"&&item.phrase?.relativePronoun));
                });
                const infos=[];
                for(const relativeParse of parses){
                  const tree=relativeParse.tree;let variants=[];
                  if(kind==="adverbial"){
                    const relativeClause=grammar.mkRCl(tree.clause.subject,tree.clause.predicate,{
                      kind:"relative-adverbial",adverb:marker,antecedentType:relativeAdverbTypes[marker]});
                    if(relativeClause)variants.push({relativeClause,relativeNP:null,relativeGapIndex:null});
                  }else if(kind==="subject"){
                    const relativeClause=grammar.mkRCl(null,tree.clause.predicate,{kind:"relative-subject"});
                    if(relativeClause)variants.push({relativeClause,relativeNP:null,relativeGapIndex:null});
                  }else{
                    variants=buildRelativeObjectGapCandidates(tree.clause.predicate,grammar).map(candidate=>{
                      const relativeClause=grammar.mkRCl(tree.clause.subject,candidate.predicate,{
                        kind:"relative-object",complementIndex:candidate.complementIndex,
                        preposition:candidate.gap.category==="PP"?candidate.gap.preposition?.text||null:null,
                        relativeAgreement:candidate.relativeNP.agreement||null,
                        relativeCase:candidate.relativeNP.grammaticalCase||null,
                        relativeAnimate:typeof candidate.relativeNP.animate==="boolean"?candidate.relativeNP.animate:null});
                      return relativeClause?{relativeClause,relativeNP:candidate.relativeNP,relativeGapIndex:candidate.complementIndex}:null;
                    }).filter(Boolean);
                  }
                  for(const variant of variants){
                    const {relativeClause,relativeNP}=variant,features=tree.features||{};
                    const tense=features.mood==="conditional"?"TCond":features.tense==="past"?"TPast"
                      :features.tense==="future"?"TFut":"TPres";
                    const temp=grammar.mkTTAnt(grammar.mkTense(tense),
                      grammar.mkAnteriority(features.anteriority==="anterior"?"AAnter":"ASimul"));
                    const polarity=grammar.mkPolarity(features.polarity==="negative"?"PNeg":"PPos");
                    const rs=temp&&polarity?grammar.mkUseRCl(temp,polarity,relativeClause):null;if(!rs)continue;
                    const consumed=(relativeParse.consumedTokenIndexes||[]).map(index=>index+offset);
                    const roles=(relativeParse.roles||[]).filter(item=>kind!=="subject"||item.role!=="subject")
                      .map(item=>({...item,tokenStart:item.tokenStart+offset,tokenEnd:item.tokenEnd+offset}));
                    infos.push({segment,marker,relativeParse,relativeTree:tree,relativeClause,relativeNP,
                      relativeGapIndex:variant.relativeGapIndex,relativeKind:kind,rs,offset,consumed,roles});
                  }
                }
                return infos.sort((a,b)=>(b.relativeParse.score||0)-(a.relativeParse.score||0)
                  ||b.consumed.length-a.consumed.length);
              }
              function combineRelativeInfoGroups(groups,maxParses,isCompatible=()=>true) {
                const limit=Math.max(maxParses,Math.min(48,maxParses*4));
                let states=[{infos:[],score:0,consumed:[]}];
                for(const group of groups){
                  if(!group?.length)return [];
                  const expanded=[];
                  for(const state of states)for(const candidate of group){
                    const infos=[...state.infos,candidate];
                    if(!isCompatible(infos))continue;
                    expanded.push({infos,score:state.score+(candidate.relativeParse.score||0),
                      consumed:[...state.consumed,...candidate.consumed]});
                  }
                  const unique=new Map();
                  for(const state of expanded){
                    const key=JSON.stringify(state.infos.map(info=>[info.segment.markerIndex,info.relativeKind,
                      info.relativeGapIndex??null,info.relativeParse.id||JSON.stringify(info.relativeParse.tree)]));
                    const previous=unique.get(key);if(!previous||state.score>previous.score)unique.set(key,state);
                  }
                  states=[...unique.values()].sort((a,b)=>b.score-a.score||b.consumed.length-a.consumed.length).slice(0,limit);
                  if(!states.length)break;
                }
                return states.map(state=>state.infos);
              }
              function relativeInfoCompatibleWithAntecedent(info,target) {
                if(info.relativeNP){const rel=info.relativeNP;return antecedentAgreementMatches(target.np,{
                  number:rel.agreement?.number||"singular",gender:rel.agreement?.gender||null,
                  grammaticalCase:rel.grammaticalCase,animate:rel.animate});}
                if(info.relativeKind==="subject"){
                  const form=relativeForms[info.marker],genders=form?.genders||(form?.gender?[form.gender]:[]);
                  return antecedentAgreementMatches(target.np,{number:form?.number||"singular",genders});
                }
                return true;
              }

              // Комбинации строятся отдельно для каждого антецедента.
              // Несовместимые состояния отбрасываются до beam pruning.
              function buildCompatibleRelativeChains(mainTree,groups,maxParses) {
                if(!groups?.length||!groups[0]?.length)return [];
                const chains=[];
                for(const first of groups[0]){
                  const form=relativeForms[first.marker];
                  const genders=form?.genders||(form?.gender?[form.gender]:[]);
                  const expected=expectedHeadsByType[relativeAdverbTypes[first.marker]];
                  const constraints=first.relativeNP
                    ?{number:first.relativeNP.agreement?.number||"singular",gender:first.relativeNP.agreement?.gender||null,
                      grammaticalCase:first.relativeNP.grammaticalCase,animate:first.relativeNP.animate}
                    :first.relativeKind==="subject"
                      ?{number:form?.number||"singular",genders}
                      :{expectedHeads:expected};
                  const targets=rankAntecedents(resolveAntecedents(mainTree,constraints),[first],
                    expectedHeadsByType,relativeAdverbTypes);
                  for(const target of targets){
                    if(!relativeInfoCompatibleWithAntecedent(first,target))continue;
                    const combinations=combineRelativeInfoGroups([[first],...groups.slice(1)],maxParses,
                      infos=>infos.every(info=>relativeInfoCompatibleWithAntecedent(info,target)));
                    for(const relativeInfos of combinations)chains.push({target,relativeInfos});
                  }
                }
                return chains;
              }

              const relativeSegments=relativeCommaIndex>0
                ?collectRelativeSegments(tokens,words,relativeCommaIndex+1,isRelativeChainMarker).segments
                :[];
              if(relativeSegments.length&&(relativeAdverbTypes[words[relativeCommaIndex+1]]||hasRelativeAdverbialSegment)){
                const mainLattice=sliceLattice(lattice,0,relativeCommaIndex),mainResult=await parse(mainLattice,nestedOptions);
                const mainParses=(mainResult.parses||[]).filter(candidate=>candidate.tree?.category==="S");
                const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
                const maxRelativeClauses=Math.max(1,Math.min(6,Number(options.maxRelativeClauses)||4));
                const alternatives=[],relativeInfoGroups=[];
                for(const segment of relativeSegments.slice(0,maxRelativeClauses)){
                  const candidates=await buildRelativeInfoCandidates(segment,words[segment.markerIndex],{objectBase:"markerIndex"});
                  if(!candidates.length){relativeInfoGroups.length=0;break;}relativeInfoGroups.push(candidates);
                }
                for(const mainParse of mainParses){
                  const compatibleRelativeChains=buildCompatibleRelativeChains(mainParse.tree,relativeInfoGroups,maxParses);
                  for(const {target,relativeInfos} of compatibleRelativeChains){
                    let enriched=target.np,attached=0,score=mainParse.score||0;
                    const consumed=[...(mainParse.consumedTokenIndexes||[])],roles=[...(mainParse.roles||[])];
                    for(const info of relativeInfos){
                      const next=attachNominalModifier(enriched,{kind:"relative",value:info.rs},grammar);if(!next)break;
                      enriched=next;attached++;score+=info.relativeParse.score||0;
                      consumed.push(info.segment.commaBefore,info.segment.markerIndex,...info.consumed);
                      const role=info.relativeKind==="adverbial"?"relative-adverbial":info.relativeKind==="subject"?"relative-subject":"relative-object";
                      roles.push({role,tokenStart:info.segment.markerIndex,tokenEnd:info.segment.markerIndex,lemma:info.marker},...info.roles);
                    }
                    if(attached!==relativeInfos.length)continue;
                    const tree=replaceAntecedent(mainTree,target,enriched);if(!tree)continue;
                    const uniqueConsumed=mergeConsumedTokenIndexes(tokens,consumed),unconsumed=getUnconsumedTokenIndexes(tokens,uniqueConsumed);
                    const surface=await realizeStructure(tree);
                    alternatives.push({id:"relative-mixed-chain-"+relativeCommaIndex+"-"+alternatives.length,
                      score:Math.round(score/(attached+1)*1000)/1000,tree,surface:surface||null,roles,
                      consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed});
                  }
                }
                if(!alternatives.length)for(const mainParse of mainParses.slice(0,maxParses)){
                  const consumed=[...new Set(mainParse.consumedTokenIndexes||[])].sort((a,b)=>a-b);
                  const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.includes(index));
                  const surface=await realizeStructure?.(mainParse.tree);
                  alternatives.push({id:"relative-mixed-chain-unresolved-"+relativeCommaIndex+"-"+alternatives.length,
                    score:mainParse.score||0,tree:mainParse.tree,surface:surface||null,roles:[...(mainParse.roles||[])],
                    consumedTokenIndexes:consumed,unconsumedTokenIndexes:unconsumed});
                }
                if(alternatives.length){
                  const parses=finalizeRelativeAlternatives(alternatives,maxParses);
                  const status=parses.some(item=>!item.unconsumedTokenIndexes.length)?"parsed":"partial";
                  return{type:"SyntaxParse",version:1,status,parses,
                    diagnostics:status==="parsed"?[]:["relative-mixed-chain-partial"],latticeVersion:lattice.version};
                }
              }
              if(!hasRelativeAdverbialSegment&&relativeCommaIndex>0&&relativeCommaIndex+1<tokens.length&&relativeObjectForms.has(words[relativeCommaIndex+1])){
                const mainLattice=sliceLattice(lattice,0,relativeCommaIndex),mainResult=await parse(mainLattice,nestedOptions);
                const mainParses=(mainResult?.parses||[]).filter(candidate=>candidate.tree?.category==="S");
                const {segments,trailingParticipleComma}=collectRelativeSegments(tokens,words,
                  relativeCommaIndex+1,isRelativeChainMarker,{trailingParticiple:true});
                const maxRelativeClauses=Math.max(1,Math.min(6,Number(options.maxRelativeClauses)||4));
                const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
                const alternatives=[],relativeInfoGroups=[];
                for(const segment of segments.slice(0,maxRelativeClauses)){
                  const candidates=await buildRelativeInfoCandidates(segment,words[segment.pronounIndex],{objectBase:"pronounIndex"});
                  if(!candidates.length){relativeInfoGroups.length=0;break;}relativeInfoGroups.push(candidates);
                }
                for(const mainParse of mainParses){
                  const compatibleRelativeChains=buildCompatibleRelativeChains(mainParse.tree,relativeInfoGroups,maxParses);
                  for(const {target,relativeInfos} of compatibleRelativeChains){
                    let enriched=target.np,attached=0,score=mainParse.score||0;
                    const consumed=[...(mainParse.consumedTokenIndexes||[])],roles=[...(mainParse.roles||[])];
                    for(const info of relativeInfos){
                      const next=attachNominalModifier(enriched,{kind:"relative",value:info.rs},grammar);if(!next)break;
                      enriched=next;attached++;score+=info.relativeParse.score||0;
                      consumed.push(info.segment.commaBefore,info.segment.markerIndex,info.segment.pronounIndex,...info.consumed);
                      const role=info.relativeKind==="adverbial"?"relative-adverbial":info.relativeKind==="subject"?"relative-subject":"relative-object";
                      roles.push({role,tokenStart:info.segment.markerIndex,tokenEnd:info.segment.markerIndex,lemma:info.marker},...info.roles);
                    }
                    if(attached!==relativeInfos.length)continue;
                    const trailing=trailingParticipleComma>=0
                      ?await attachTrailingParticiples({tokens,mainParse,target,baseNP:enriched,
                        startIndex:trailingParticipleComma+1,grammar,options}):null;
                    if(trailing){
                      enriched=trailing.np;consumed.push(trailingParticipleComma,...trailing.consumedIndexes);
                      roles.push({role:"participle-modifier",tokenStart:trailing.consumedIndexes[0],
                        tokenEnd:trailing.consumedIndexes.at(-1),lemma:"participle"});
                    }
                    const tree=replaceAntecedent(mainTree,target,enriched);if(!tree)continue;
                    const uniqueConsumed=mergeConsumedTokenIndexes(tokens,consumed),unconsumed=getUnconsumedTokenIndexes(tokens,uniqueConsumed);
                    const surface=await realizeStructure(tree);
                    alternatives.push({id:"relative-pronoun-led-mixed-chain-"+relativeCommaIndex+"-"+alternatives.length,
                      score:Math.round(score/(attached+1)*1000)/1000,tree,surface:surface||null,roles,
                      consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed});
                  }
                }
                if(alternatives.length){
                  const parses=finalizeRelativeAlternatives(alternatives,maxParses);
                  const status=parses.some(item=>!item.unconsumedTokenIndexes.length)?"parsed":"partial";
                  return{type:"SyntaxParse",version:1,status,parses,
                    diagnostics:status==="parsed"?[]:["relative-pronoun-led-mixed-chain-partial"],latticeVersion:lattice.version};
                }
              }

      return deferredRelativeFallback;
    }
    return Object.freeze({parseRelativeClauses});
  }
  root.SyntaxRelativeClauseParser=Object.freeze({create:createSyntaxRelativeClauseParser});
})();
