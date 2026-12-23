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
          
              if(!hasRelativeAdverbialSegment&&relativeCommaIndex>0&&relativeCommaIndex+2<tokens.length&&relativeForms[words[relativeCommaIndex+1]]?.case==="nominative"){
                const mainLattice=sliceLattice(lattice,0,relativeCommaIndex);
                const mainResult=await parse(mainLattice,nestedOptions);
                const firstRelativeForm=relativeForms[words[relativeCommaIndex+1]];
                const matches=np=>np?.category==="NP"&&(np.agreement?.number||"singular")===firstRelativeForm.number
                  &&(firstRelativeForm.number==="plural"||np.agreement?.gender===firstRelativeForm.gender);
                const findTarget=mainTree=>{
                  const mainVP=mainTree?.clause?.predicate;
                  if(mainVP?.category==="VP"){
                    for(let i=(mainVP.complements||[]).length-1;i>=0;i--){
                      const np=mainVP.complements[i];if(matches(np))return{kind:"complement",index:i,np};
                    }
                    for(let i=(mainVP.adverbials||[]).length-1;i>=0;i--){
                      const pp=mainVP.adverbials[i],np=pp?.category==="PP"?pp.phrase:null;
                      if(matches(np))return{kind:"adverbial",index:i,np,pp};
                    }
                  }
                  if(matches(mainTree?.clause?.subject))return{kind:"subject",index:-1,np:mainTree.clause.subject};
                  return null;
                };
                const mainParse=(mainResult.parses||[]).filter(candidate=>findTarget(candidate.tree))
                  .sort((left,right)=>Number(!(right.unconsumedTokenIndexes||[]).length)-Number(!(left.unconsumedTokenIndexes||[]).length)
                    ||(right.score||0)-(left.score||0)
                    ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
                const mainTree=mainParse?.tree,mainVP=mainTree?.clause?.predicate,target=findTarget(mainTree);
                if(target){
                  const segments=[];
                  let pronounIndex=relativeCommaIndex+1,segmentStart=relativeCommaIndex+2,commaBefore=relativeCommaIndex;
                  for(let index=segmentStart;index<tokens.length-1;index++){
                    if(String(tokens[index].surface||tokens[index].normalized||"").trim()===","
                      &&relativeObjectForms.has(words[index+1])){
                      segments.push({pronounIndex,segmentStart,segmentEnd:index,commaBefore});
                      pronounIndex=index+1;segmentStart=index+2;commaBefore=index;index++;
                    }
                  }
                  segments.push({pronounIndex,segmentStart,segmentEnd:tokens.length,commaBefore});
                  const maxRelativeClauses=Math.max(1,Math.min(4,Number(options.maxRelativeClauses)||3));
                  let enriched=target.np,attached=0;
                  const consumed=[...(mainParse.consumedTokenIndexes||[])],roles=[...(mainParse.roles||[])];
                  for(const segment of segments.slice(0,maxRelativeClauses)){
                    const relativeForm=relativeForms[words[segment.pronounIndex]];
                    const genders=relativeForm?.genders||(relativeForm?.gender?[relativeForm.gender]:[]);
                    const targetGender=target.np.agreement?.gender;
                    if(!relativeForm||(relativeForm.number||"singular")!==(firstRelativeForm.number||"singular")
                      ||(genders.length&&targetGender&&!genders.includes(targetGender)))break;
                    const relativeLattice=sliceLattice(lattice,segment.segmentStart,segment.segmentEnd);
                    let relativeParse,relativeTree,relativeClause,relativeConsumed=[],relativeRoles=[];
                    if(relativeForm.case==="nominative"){
                      const pronounLemma=relativeForm.number==="plural"?"они":relativeForm.gender==="feminine"?"она":relativeForm.gender==="neuter"?"оно":"он";
                      const syntheticTree=grammar.mkNP(grammar.mkPron(pronounLemma),{grammaticalCase:"nominative"});
                      const syntheticSubject=syntheticTree?{
                        category:"NP",start:-1,end:-1,grammaticalCase:"nominative",
                        number:relativeForm.number,gender:relativeForm.gender||targetGender||"masculine",
                        animate:Boolean(target.np.animate),tree:{...syntheticTree,syntheticRelativeSubject:true},score:3
                      }:null;
                      if(!syntheticSubject)break;
                      const relativeResult=await parseSingle(relativeLattice,{...options,syntheticSubject});
                      relativeParse=(relativeResult?.parses||[]).filter(candidate=>candidate.tree?.category==="S"
                        &&candidate.tree.clause?.subject?.syntheticRelativeSubject
                        &&!(candidate.unconsumedTokenIndexes||[]).length)
                        .sort((left,right)=>(right.score||0)-(left.score||0)
                          ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
                      relativeTree=relativeParse?.tree;
                      if(relativeTree)relativeClause=grammar.mkRCl(null,relativeTree.clause.predicate,{kind:"relative-subject"});
                      relativeConsumed=relativeParse?.consumedTokenIndexes||[];
                      relativeRoles=(relativeParse?.roles||[]).filter(role=>role.role!=="subject");
                    }else{
                      const relativeResult=await parse(relativeLattice,{...options,_clauseDepth:(Number(options._clauseDepth)||0)+1});
                      relativeParse=(relativeResult?.parses||[]).filter(candidate=>{
                        const tree=candidate.tree,vp=tree?.clause?.predicate;
                        return tree?.category==="S"&&vp?.category==="VP"&&tree.clause?.subject?.category==="NP"
                          &&(vp.complements||[]).some(item=>item?.relativePronoun||(item?.category==="PP"&&item.phrase?.relativePronoun))
                          &&!(candidate.unconsumedTokenIndexes||[]).length;
                      }).sort((left,right)=>(right.score||0)-(left.score||0)
                        ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
                      relativeTree=relativeParse?.tree;
                      const relativeVP=relativeTree?.clause?.predicate;
                      const relativeIndex=(relativeVP?.complements||[]).findIndex(item=>item?.relativePronoun
                        ||(item?.category==="PP"&&item.phrase?.relativePronoun));
                      const relativeGap=relativeIndex>=0?relativeVP.complements[relativeIndex]:null;
                      if(relativeGap){
                        const complements=(relativeVP.complements||[]).slice();
                        if(relativeGap.category==="PP")complements[relativeIndex]={...relativeGap,phrase:grammar.mkRP()};
                        else complements[relativeIndex]=grammar.mkRP();
                        const relativePreposition=relativeGap.category==="PP"?relativeGap.preposition?.text||null:null;
                        const predicate={...relativeVP,complements:Object.freeze(complements)};
                        const relativeNP=relativeGap.category==="PP"?relativeGap.phrase:relativeGap;
                        relativeClause=grammar.mkRCl(relativeTree.clause.subject,predicate,{
                          kind:"relative-object",complementIndex:relativeIndex,preposition:relativePreposition,
                          relativeAgreement:relativeNP?.agreement||null,
                          relativeCase:relativeNP?.grammaticalCase||null,
                          relativeAnimate:typeof relativeNP?.animate==="boolean"?relativeNP.animate:null
                        });
                      }
                      relativeConsumed=relativeParse?.consumedTokenIndexes||[];
                      relativeRoles=relativeParse?.roles||[];
                    }
                    if(!relativeParse||!relativeClause)break;
                    const features=relativeTree.features||{};
                    const tenseName=features.mood==="conditional"?"TCond":features.tense==="past"?"TPast":features.tense==="future"?"TFut":"TPres";
                    const temp=grammar.mkTTAnt(grammar.mkTense(tenseName),grammar.mkAnteriority(features.anteriority==="anterior"?"AAnter":"ASimul"));
                    const polarity=grammar.mkPolarity(features.polarity==="negative"?"PNeg":"PPos");
                    const relativeSentence=temp&&polarity?grammar.mkUseRCl(temp,polarity,relativeClause):null;
                    const nextEnriched=relativeSentence?attachNominalModifier(enriched,{kind:"relative",value:relativeSentence},grammar):null;
                    if(!nextEnriched)break;
                    enriched=nextEnriched;attached++;
                    consumed.push(segment.commaBefore,segment.pronounIndex,
                      ...relativeConsumed.map(index=>index+segment.segmentStart));
                    roles.push({role:relativeForm.case==="nominative"?"relative-subject":"relative-object",
                      tokenStart:segment.pronounIndex,tokenEnd:segment.pronounIndex,lemma:"который"},
                      ...relativeRoles.map(role=>({...role,tokenStart:role.tokenStart+segment.segmentStart,
                        tokenEnd:role.tokenEnd+segment.segmentStart})));
                  }
                  if(attached){
                    let tree;
                    if(target.kind==="subject")tree={...mainTree,clause:{...mainTree.clause,subject:enriched}};
                    else if(target.kind==="adverbial"){
                      const adverbials=(mainVP.adverbials||[]).slice();adverbials[target.index]={...target.pp,phrase:enriched};
                      tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,adverbials:Object.freeze(adverbials)}}};
                    }else{
                      const mainComplements=(mainVP.complements||[]).slice();mainComplements[target.index]=enriched;
                      tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,complements:Object.freeze(mainComplements)}}};
                    }
                    const uniqueConsumed=[...new Set(consumed)].sort((a,b)=>a-b);
                    const unconsumed=tokens.map((_,index)=>index).filter(index=>!uniqueConsumed.includes(index));
                    const surface=await realizeStructure(tree);
                    const status=unconsumed.length||(mainParse.unconsumedTokenIndexes||[]).length||attached<segments.length?"partial":"parsed";
                    return{type:"SyntaxParse",version:1,status,parses:[{
                      id:"relative-chain-"+relativeCommaIndex,score:Math.round(((mainParse.score||0)+attached)/(attached+1)*1000)/1000,
                      tree,surface:surface||null,roles,consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed
                    }],diagnostics:status==="parsed"?[]:["relative-clause-partial"],latticeVersion:lattice.version};
                  }else{
                    // Preserve the valid matrix clause if the first relative segment is unsupported.
                    const consumed=[...new Set(mainParse.consumedTokenIndexes||[])].sort((a,b)=>a-b);
                    const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.includes(index));
                    const surface=await realizeStructure?.(mainTree);
                    return{type:"SyntaxParse",version:1,status:"partial",parses:[{
                      id:"relative-chain-unresolved-"+relativeCommaIndex,score:mainParse.score||0,
                      tree:mainTree,surface:surface||null,roles:[...(mainParse.roles||[])],
                      consumedTokenIndexes:consumed,unconsumedTokenIndexes:unconsumed
                    }],diagnostics:["relative-clause-unresolved"],latticeVersion:lattice.version};
                  }
                }
              }
                  const relativeAdverbTypes={
                "где":"place","куда":"place","откуда":"place",
                "когда":"time","почему":"reason","зачем":"reason","как":"manner"
              };
              const isRelativeChainMarker=word=>Boolean(relativeAdverbTypes[word]||relativeObjectForms.has(word));
              const relativeSegments=[];
              if(relativeCommaIndex>0&&isRelativeChainMarker(words[relativeCommaIndex+1])){
                let markerIndex=relativeCommaIndex+1,segmentStart=markerIndex+1,commaBefore=relativeCommaIndex;
                for(let index=segmentStart;index<tokens.length-1;index++){
                  if(String(tokens[index].surface||tokens[index].normalized||"").trim()===","
                    &&isRelativeChainMarker(words[index+1])){
                    relativeSegments.push({markerIndex,segmentStart,segmentEnd:index,commaBefore});
                    markerIndex=index+1;segmentStart=index+2;commaBefore=index;index++;
                  }
                }
                relativeSegments.push({markerIndex,segmentStart,segmentEnd:tokens.length,commaBefore});
              }
              if(relativeSegments.length&&(relativeAdverbTypes[words[relativeCommaIndex+1]]||hasRelativeAdverbialSegment)){
                const mainLattice=sliceLattice(lattice,0,relativeCommaIndex);
                const mainResult=await parse(mainLattice,nestedOptions);
                const mainParses=(mainResult.parses||[]).filter(candidate=>candidate.tree?.category==="S");
                const placeHeads=new Set(["город","страна","место","дом","деревня","улица","район","здание","комната","лес","область","регион","точка","база"]);
                const timeHeads=new Set(["день","год","месяц","неделя","час","момент","время","период","эпоха","вечер","утро","ночь","дата"]);
                const reasonHeads=new Set(["причина","повод","основание"]);
                const mannerHeads=new Set(["способ","метод","манера"]);
                const expectedHeadsByType={place:placeHeads,time:timeHeads,reason:reasonHeads,manner:mannerHeads};
                const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
                const maxRelativeClauses=Math.max(1,Math.min(6,Number(options.maxRelativeClauses)||4));
                const alternatives=[];
                const relativeInfos=[];
                for(const segment of relativeSegments.slice(0,maxRelativeClauses)){
                  const marker=words[segment.markerIndex];
                  const relativeLattice=sliceLattice(lattice,segment.segmentStart,segment.segmentEnd);
                  let relativeParse=null,relativeTree=null,relativeClause=null,relativeNP=null,relativeKind=null;
                  if(relativeAdverbTypes[marker]){
                    const relativeResult=await parse(relativeLattice,nestedOptions);
                    relativeParse=(relativeResult.parses||[]).filter(candidate=>candidate.tree?.category==="S"
                      &&candidate.tree.clause?.subject?.category==="NP"
                      &&candidate.tree.clause?.predicate?.category==="VP"
                      &&!(candidate.unconsumedTokenIndexes||[]).length)
                      .sort((left,right)=>(right.score||0)-(left.score||0)
                        ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
                    relativeTree=relativeParse?.tree;
                    if(relativeTree)relativeClause=grammar.mkRCl(relativeTree.clause.subject,relativeTree.clause.predicate,{
                      kind:"relative-adverbial",adverb:marker,antecedentType:relativeAdverbTypes[marker]
                    });
                    relativeKind="adverbial";
                  }else{
                    const form=relativeForms[marker];
                    if(!form)break;
                    if(form.case==="nominative"){
                      const pronounLemma=form.number==="plural"?"они":form.gender==="feminine"?"она":form.gender==="neuter"?"оно":"он";
                      const syntheticTree=grammar.mkNP(grammar.mkPron(pronounLemma),{grammaticalCase:"nominative"});
                      const syntheticSubject=syntheticTree?{
                        category:"NP",start:-1,end:-1,grammaticalCase:"nominative",
                        number:form.number,gender:form.gender||"masculine",
                        tree:{...syntheticTree,syntheticRelativeSubject:true},score:3
                      }:null;
                      if(!syntheticSubject)break;
                      const result=await parseSingle(relativeLattice,{...options,syntheticSubject});
                      relativeParse=(result?.parses||[]).filter(candidate=>candidate.tree?.category==="S"
                        &&candidate.tree.clause?.subject?.syntheticRelativeSubject
                        &&!(candidate.unconsumedTokenIndexes||[]).length)
                        .sort((left,right)=>(right.score||0)-(left.score||0))[0];
                      relativeTree=relativeParse?.tree;
                      if(relativeTree)relativeClause=grammar.mkRCl(null,relativeTree.clause.predicate,{kind:"relative-subject"});
                      relativeKind="subject";
                    }else{
                      const objectRelativeLattice=sliceLattice(lattice,segment.markerIndex,segment.segmentEnd);
                      const result=await parse(objectRelativeLattice,{...options,_clauseDepth:(Number(options._clauseDepth)||0)+1});
                      relativeParse=(result.parses||[]).filter(candidate=>{
                        const tree=candidate.tree,vp=tree?.clause?.predicate;
                        return tree?.category==="S"&&vp?.category==="VP"&&tree.clause?.subject?.category==="NP"
                          &&(vp.complements||[]).some(item=>item?.relativePronoun||(item?.category==="PP"&&item.phrase?.relativePronoun))
                          &&!(candidate.unconsumedTokenIndexes||[]).length;
                      }).sort((left,right)=>(right.score||0)-(left.score||0)
                        ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
                      relativeTree=relativeParse?.tree;
                      const vp=relativeTree?.clause?.predicate;
                      const gapIndex=(vp?.complements||[]).findIndex(item=>item?.relativePronoun
                        ||(item?.category==="PP"&&item.phrase?.relativePronoun));
                      const gap=gapIndex>=0?vp.complements[gapIndex]:null;
                      relativeNP=gap?.relativePronoun?gap:gap?.category==="PP"?gap.phrase:null;
                      if(gap){
                        const complements=(vp.complements||[]).slice();
                        if(gap.category==="PP")complements[gapIndex]={...gap,phrase:grammar.mkRP()};
                        else complements[gapIndex]=grammar.mkRP();
                        const relativeNP=gap.category==="PP"?gap.phrase:gap;
                        relativeClause=grammar.mkRCl(relativeTree.clause.subject,{...vp,complements:Object.freeze(complements)},{
                          kind:"relative-object",complementIndex:gapIndex,
                          preposition:gap.category==="PP"?gap.preposition?.text||null:null,
                          relativeAgreement:relativeNP?.agreement||null,
                          relativeCase:relativeNP?.grammaticalCase||null,
                          relativeAnimate:typeof relativeNP?.animate==="boolean"?relativeNP.animate:null
                        });
                      }
                      relativeKind="object";
                    }
                  }
                  if(!relativeParse||!relativeClause)break;
                  const features=relativeTree.features||{};
                  const tenseName=features.mood==="conditional"?"TCond":features.tense==="past"?"TPast":features.tense==="future"?"TFut":"TPres";
                  const temp=grammar.mkTTAnt(grammar.mkTense(tenseName),grammar.mkAnteriority(features.anteriority==="anterior"?"AAnter":"ASimul"));
                  const polarity=grammar.mkPolarity(features.polarity==="negative"?"PNeg":"PPos");
                  const rs=temp&&polarity?grammar.mkUseRCl(temp,polarity,relativeClause):null;
                  if(!rs)break;
                  relativeInfos.push({segment,marker,relativeParse,relativeTree,relativeNP,relativeKind,rs});
                }
                if(relativeInfos.length>0){
                  for(const mainParse of mainParses){
                    const mainTree=mainParse.tree,mainVP=mainTree.clause.predicate,targets=[];
                    if(mainVP?.category==="VP"){
                      for(let i=(mainVP.complements||[]).length-1;i>=0;i--){
                        const np=mainVP.complements[i];if(np?.category==="NP")targets.push({kind:"complement",index:i,np});
                      }
                      for(let i=(mainVP.adverbials||[]).length-1;i>=0;i--){
                        const pp=mainVP.adverbials[i],np=pp?.category==="PP"?pp.phrase:null;
                        if(np?.category==="NP")targets.push({kind:"adverbial",index:i,np,pp});
                      }
                    }
                    if(mainTree.clause.subject?.category==="NP")targets.push({kind:"subject",index:-1,np:mainTree.clause.subject});
                    const compatible=target=>relativeInfos.every(info=>{
                      const np=target.np,rel=info.relativeNP;
                      if(rel){
                        const agreement=rel.agreement||{},targetAgreement=np.agreement||{};
                        return (targetAgreement.number||"singular")===(agreement.number||"singular")
                          &&((agreement.number||"singular")==="plural"||!agreement.gender||targetAgreement.gender===agreement.gender)
                          &&(rel.grammaticalCase!=="accusative"||Boolean(np.animate)===Boolean(rel.animate));
                      }
                      if(info.relativeKind==="subject"){
                        const form=relativeForms[info.marker],genders=form?.genders||(form?.gender?[form.gender]:[]);
                        return (np.agreement?.number||"singular")===(form?.number||"singular")
                          &&(!genders.length||!np.agreement?.gender||genders.includes(np.agreement.gender));
                      }
                      const expected=expectedHeadsByType[relativeAdverbTypes[info.marker]];
                      return true; // Lexical head lists rank preferred antecedents; they must not veto grammatically possible attachments.
                    });
                    targets.sort((left,right)=>{
                      const score=target=>relativeInfos.reduce((sum,info)=>{
                        const expected=expectedHeadsByType[relativeAdverbTypes[info.marker]];
                        return sum+(expected?.has(target.np.cn?.head?.lemma)?1:0);
                      },0);
                      return score(right)-score(left);
                    });
                    for(const target of targets.filter(compatible)){
                      let enriched=target.np,attached=0,score=mainParse.score||0;
                      const consumed=[...(mainParse.consumedTokenIndexes||[])],roles=[...(mainParse.roles||[])];
                      for(const info of relativeInfos){
                        const next=attachNominalModifier(enriched,{kind:"relative",value:info.rs},grammar);
                        if(!next)break;
                        enriched=next;attached++;score+=info.relativeParse.score||0;
                        consumed.push(info.segment.commaBefore,info.segment.markerIndex,
                          ...(info.relativeParse.consumedTokenIndexes||[]).map(index=>index+(info.relativeKind==="object"?info.segment.markerIndex:info.segment.segmentStart)));
                        const role=info.relativeKind==="adverbial"?"relative-adverbial":info.relativeKind==="subject"?"relative-subject":"relative-object";
                        roles.push({role,tokenStart:info.segment.markerIndex,tokenEnd:info.segment.markerIndex,
                          lemma:info.relativeKind==="adverbial"?info.marker:"который"},
                          ...(info.relativeKind==="subject"?info.relativeParse.roles||[]:(info.relativeParse.roles||[]))
                            .filter(item=>info.relativeKind!=="subject"||item.role!=="subject")
                            .map(item=>({...item,tokenStart:item.tokenStart+(info.relativeKind==="object"?info.segment.markerIndex:info.segment.segmentStart),tokenEnd:item.tokenEnd+(info.relativeKind==="object"?info.segment.markerIndex:info.segment.segmentStart)})));
                      }
                      if(attached!==relativeInfos.length)continue;
                      let tree;
                      if(target.kind==="subject")tree={...mainTree,clause:{...mainTree.clause,subject:enriched}};
                      else if(target.kind==="adverbial"){
                        const adverbials=(mainVP.adverbials||[]).slice();adverbials[target.index]={...target.pp,phrase:enriched};
                        tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,adverbials:Object.freeze(adverbials)}}};
                      }else{
                        const complements=(mainVP.complements||[]).slice();complements[target.index]=enriched;
                        tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,complements:Object.freeze(complements)}}};
                      }
                      const uniqueConsumed=[...new Set(consumed)].sort((a,b)=>a-b);
                      const unconsumed=tokens.map((_,index)=>index).filter(index=>!uniqueConsumed.includes(index));
                      const surface=await realizeStructure(tree);
                      alternatives.push({id:"relative-mixed-chain-"+relativeCommaIndex+"-"+alternatives.length,
                        score:Math.round(score/(attached+1)*1000)/1000,tree,surface:surface||null,roles,
                        consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed});
                      if(alternatives.length>=maxParses*4)break;
                    }
                    if(alternatives.length>=maxParses*4)break;
                  }
                }
                if(!alternatives.length){
                  // Keep a valid main-clause analysis when a following mixed relative chain
                  // cannot be attached; the untouched relative material remains unconsumed.
                  for(const mainParse of mainParses.slice(0,maxParses)){
                    const consumed=[...new Set(mainParse.consumedTokenIndexes||[])].sort((a,b)=>a-b);
                    const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.includes(index));
                    const surface=await realizeStructure?.(mainParse.tree);
                    alternatives.push({id:"relative-mixed-chain-unresolved-"+relativeCommaIndex+"-"+alternatives.length,
                      score:mainParse.score||0,tree:mainParse.tree,surface:surface||null,
                      roles:[...(mainParse.roles||[])],consumedTokenIndexes:consumed,unconsumedTokenIndexes:unconsumed});
                  }
                }
                if(alternatives.length){
                  alternatives.sort((left,right)=>right.score-left.score);
                  const parses=alternatives.slice(0,maxParses);
                  const status=parses.some(item=>!item.unconsumedTokenIndexes.length)?"parsed":"partial";
                  return{type:"SyntaxParse",version:1,status,parses,
                    diagnostics:status==="parsed"?[]:["relative-mixed-chain-partial"],latticeVersion:lattice.version};
                }
              }
              if(!hasRelativeAdverbialSegment&&relativeCommaIndex>0&&relativeCommaIndex+1<tokens.length&&relativeObjectForms.has(words[relativeCommaIndex+1])){
                const mainLattice=sliceLattice(lattice,0,relativeCommaIndex);
                const mainResult=await parse(mainLattice,nestedOptions);
                const mainParses=(mainResult?.parses||[]).filter(candidate=>candidate.tree?.category==="S");
                const segments=[];
                let pronounIndex=relativeCommaIndex+1,segmentStart=relativeCommaIndex+2,commaBefore=relativeCommaIndex;
                for(let index=segmentStart;index<tokens.length-1;index++){
                  if(String(tokens[index].surface||tokens[index].normalized||"").trim()===","
                    &&isRelativeChainMarker(words[index+1])){
                    segments.push({pronounIndex,segmentStart,segmentEnd:index,commaBefore});
                    pronounIndex=index+1;segmentStart=index+2;commaBefore=index;index++;
                  }
                }
                let trailingParticipleComma=-1;
                for(let index=segmentStart;index<tokens.length-1;index++){
                  if(String(tokens[index].surface||tokens[index].normalized||"").trim()===","
                    &&isFullParticipleAt(tokens,index+1)){trailingParticipleComma=index;break;}
                }
                segments.push({pronounIndex,segmentStart,
                  segmentEnd:trailingParticipleComma>=0?trailingParticipleComma:tokens.length,commaBefore});
                const maxRelativeClauses=Math.max(1,Math.min(6,Number(options.maxRelativeClauses)||4));
                const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
                const alternatives=[];
                for(const mainParse of mainParses){
                  const mainTree=mainParse.tree,mainVP=mainTree.clause.predicate,targets=[],relativeInfos=[];
                  for(const segment of segments.slice(0,maxRelativeClauses)){
                    const marker=words[segment.pronounIndex];
                    const relativeLattice=sliceLattice(lattice,segment.segmentStart,segment.segmentEnd);
                    let relativeParse=null,relativeTree=null,relativeClause=null,relativeNP=null,relativeKind=null;
                    if(relativeAdverbTypes[marker]){
                      const result=await parse(relativeLattice,nestedOptions);
                      relativeParse=(result?.parses||[]).filter(candidate=>candidate.tree?.category==="S"
                        &&candidate.tree.clause?.subject?.category==="NP"
                        &&candidate.tree.clause?.predicate?.category==="VP"
                        &&!(candidate.unconsumedTokenIndexes||[]).length)
                        .sort((left,right)=>(right.score||0)-(left.score||0)
                          ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
                      relativeTree=relativeParse?.tree;
                      if(relativeTree)relativeClause=grammar.mkRCl(relativeTree.clause.subject,relativeTree.clause.predicate,{
                        kind:"relative-adverbial",adverb:marker,antecedentType:relativeAdverbTypes[marker]
                      });
                      relativeKind="adverbial";
                    }else{
                      const form=relativeForms[marker];
                      if(!form)break;
                      if(form.case==="nominative"){
                        const lemma=form.number==="plural"?"они":form.gender==="feminine"?"она":form.gender==="neuter"?"оно":"он";
                        const syntheticTree=grammar.mkNP(grammar.mkPron(lemma),{grammaticalCase:"nominative"});
                        const syntheticSubject=syntheticTree?{
                          category:"NP",start:-1,end:-1,grammaticalCase:"nominative",
                          number:form.number,gender:form.gender||"masculine",
                          tree:{...syntheticTree,syntheticRelativeSubject:true},score:3
                        }:null;
                        if(!syntheticSubject)break;
                        const result=await parseSingle(relativeLattice,{...options,syntheticSubject});
                        relativeParse=(result?.parses||[]).filter(candidate=>candidate.tree?.category==="S"
                          &&candidate.tree.clause?.subject?.syntheticRelativeSubject
                          &&!(candidate.unconsumedTokenIndexes||[]).length)
                          .sort((left,right)=>(right.score||0)-(left.score||0))[0];
                        relativeTree=relativeParse?.tree;
                        if(relativeTree)relativeClause=grammar.mkRCl(null,relativeTree.clause.predicate,{kind:"relative-subject"});
                        relativeKind="subject";
                      }else{
                        const objectRelativeLattice=sliceLattice(lattice,segment.pronounIndex,segment.segmentEnd);
                        const result=await parse(objectRelativeLattice,{...options,_clauseDepth:(Number(options._clauseDepth)||0)+1});
                        relativeParse=(result?.parses||[]).filter(candidate=>{
                          const tree=candidate.tree,vp=tree?.clause?.predicate;
                          return tree?.category==="S"&&vp?.category==="VP"&&tree.clause?.subject?.category==="NP"
                            &&(vp.complements||[]).some(item=>item?.relativePronoun||(item?.category==="PP"&&item.phrase?.relativePronoun))
                            &&!(candidate.unconsumedTokenIndexes||[]).length;
                        }).sort((left,right)=>(right.score||0)-(left.score||0)
                          ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
                        relativeTree=relativeParse?.tree;
                        const vp=relativeTree?.clause?.predicate;
                        const gapIndex=(vp?.complements||[]).findIndex(item=>item?.relativePronoun
                          ||(item?.category==="PP"&&item.phrase?.relativePronoun));
                        const gap=gapIndex>=0?vp.complements[gapIndex]:null;
                        relativeNP=gap?.relativePronoun?gap:gap?.category==="PP"?gap.phrase:null;
                        if(gap){
                          const complements=(vp.complements||[]).slice();
                          if(gap.category==="PP")complements[gapIndex]={...gap,phrase:grammar.mkRP()};
                          else complements[gapIndex]=grammar.mkRP();
                          const relativeNP=gap.category==="PP"?gap.phrase:gap;
                          relativeClause=grammar.mkRCl(relativeTree.clause.subject,{...vp,complements:Object.freeze(complements)},{
                            kind:"relative-object",complementIndex:gapIndex,
                            preposition:gap.category==="PP"?gap.preposition?.text||null:null,
                            relativeAgreement:relativeNP?.agreement||null,
                            relativeCase:relativeNP?.grammaticalCase||null,
                            relativeAnimate:typeof relativeNP?.animate==="boolean"?relativeNP.animate:null
                          });
                        }
                        relativeKind="object";
                      }
                    }
                    if(!relativeParse||!relativeClause)break;
                    const features=relativeTree.features||{};
                    const tenseName=features.mood==="conditional"?"TCond":features.tense==="past"?"TPast":features.tense==="future"?"TFut":"TPres";
                    const temp=grammar.mkTTAnt(grammar.mkTense(tenseName),grammar.mkAnteriority(features.anteriority==="anterior"?"AAnter":"ASimul"));
                    const polarity=grammar.mkPolarity(features.polarity==="negative"?"PNeg":"PPos");
                    const rs=temp&&polarity?grammar.mkUseRCl(temp,polarity,relativeClause):null;
                    if(!rs)break;
                    relativeInfos.push({segment,marker,relativeParse,relativeTree,relativeNP,relativeKind,rs});
                    if(!targets.length&&relativeNP){
                      const agreement=relativeNP.agreement||{};
                      const matches=np=>np?.category==="NP"&&(np.agreement?.number||"singular")===(agreement.number||"singular")
                        &&((agreement.number||"singular")==="plural"||!agreement.gender||np.agreement?.gender===agreement.gender)
                        &&(relativeNP.grammaticalCase!=="accusative"||Boolean(np.animate)===Boolean(relativeNP.animate));
                      if(mainVP?.category==="VP"){
                        for(let i=(mainVP.complements||[]).length-1;i>=0;i--){const np=mainVP.complements[i];if(matches(np))targets.push({kind:"complement",index:i,np});}
                        for(let i=(mainVP.adverbials||[]).length-1;i>=0;i--){const pp=mainVP.adverbials[i],np=pp?.category==="PP"?pp.phrase:null;if(matches(np))targets.push({kind:"adverbial",index:i,np,pp});}
                      }
                      if(matches(mainTree.clause.subject))targets.push({kind:"subject",index:-1,np:mainTree.clause.subject});
                    }else if(!targets.length&&!relativeNP){
                      if(mainVP?.category==="VP"){
                        for(let i=(mainVP.complements||[]).length-1;i>=0;i--){const np=mainVP.complements[i];if(np?.category==="NP")targets.push({kind:"complement",index:i,np});}
                        for(let i=(mainVP.adverbials||[]).length-1;i>=0;i--){const pp=mainVP.adverbials[i],np=pp?.category==="PP"?pp.phrase:null;if(np?.category==="NP")targets.push({kind:"adverbial",index:i,np,pp});}
                      }
                      if(mainTree.clause.subject?.category==="NP")targets.push({kind:"subject",index:-1,np:mainTree.clause.subject});
                    }
                  }
                  if(!relativeInfos.length||!targets.length)continue;
                  const compatibleTargets=targets.filter(target=>relativeInfos.every(info=>{
                    const np=info.relativeNP;
                    if(np){
                      const agreement=np.agreement||{};
                      return (target.np.agreement?.number||"singular")===(agreement.number||"singular")
                        &&((agreement.number||"singular")==="plural"||!agreement.gender||target.np.agreement?.gender===agreement.gender)
                        &&(np.grammaticalCase!=="accusative"||Boolean(target.np.animate)===Boolean(np.animate));
                    }
                    if(info.relativeKind==="subject"){
                      const form=relativeForms[info.marker],genders=form?.genders||(form?.gender?[form.gender]:[]);
                      return (target.np.agreement?.number||"singular")===(form?.number||"singular")
                        &&(!genders.length||!target.np.agreement?.gender||genders.includes(target.np.agreement.gender));
                    }
                    const expected=expectedHeadsByType[relativeAdverbTypes[info.marker]];
                    return !expected||expected.has(target.np.cn?.head?.lemma);
                  }));
                  for(const target of compatibleTargets){
                    let enriched=target.np,attached=0,score=mainParse.score||0;
                    const consumed=[...(mainParse.consumedTokenIndexes||[])],roles=[...(mainParse.roles||[])];
                    for(const info of relativeInfos){
                      const next=attachNominalModifier(enriched,{kind:"relative",value:info.rs},grammar);
                      if(!next)break;
                      enriched=next;attached++;score+=info.relativeParse.score||0;
                      consumed.push(info.segment.commaBefore,info.segment.pronounIndex,
                        ...(info.relativeParse.consumedTokenIndexes||[]).map(index=>index+(info.relativeKind==="object"?info.segment.pronounIndex:info.segment.segmentStart)));
                      const role=info.relativeKind==="adverbial"?"relative-adverbial":info.relativeKind==="subject"?"relative-subject":"relative-object";
                      roles.push({role,tokenStart:info.segment.pronounIndex,tokenEnd:info.segment.pronounIndex,
                        lemma:info.relativeKind==="adverbial"?info.marker:"который"},
                        ...(info.relativeKind==="subject"?(info.relativeParse.roles||[]).filter(item=>item.role!=="subject"):(info.relativeParse.roles||[]))
                          .map(item=>({...item,tokenStart:item.tokenStart+(info.relativeKind==="object"?info.segment.pronounIndex:info.segment.segmentStart),tokenEnd:item.tokenEnd+(info.relativeKind==="object"?info.segment.pronounIndex:info.segment.segmentStart)})));
                    }
                    if(attached!==relativeInfos.length)continue;
                    const trailingAttachment=trailingParticipleComma>=0
                      ?await attachTrailingParticiples({tokens,mainParse,target,baseNP:enriched,startIndex:trailingParticipleComma+1,grammar,options})
                      :null;
                    if(trailingAttachment){
                      enriched=trailingAttachment.np;
                      consumed.push(trailingParticipleComma,...trailingAttachment.consumedIndexes);
                      const first=trailingAttachment.consumedIndexes[0],last=trailingAttachment.consumedIndexes.at(-1);
                      roles.push({role:"participle-modifier",tokenStart:first,tokenEnd:last,lemma:"participle"});
                    }
                    let tree;
                    if(target.kind==="subject")tree={...mainTree,clause:{...mainTree.clause,subject:enriched}};
                    else if(target.kind==="adverbial"){
                      const adverbials=(mainVP.adverbials||[]).slice();adverbials[target.index]={...target.pp,phrase:enriched};
                      tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,adverbials:Object.freeze(adverbials)}}};
                    }else{
                      const complements=(mainVP.complements||[]).slice();complements[target.index]=enriched;
                      tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,complements:Object.freeze(complements)}}};
                    }
                    const uniqueConsumed=[...new Set(consumed)].sort((a,b)=>a-b);
                    const unconsumed=tokens.map((_,index)=>index).filter(index=>!uniqueConsumed.includes(index));
                    const surface=await realizeStructure(tree);
                    alternatives.push({id:"relative-pronoun-led-mixed-chain-"+relativeCommaIndex+"-"+alternatives.length,
                      score:Math.round(score/(attached+1)*1000)/1000,tree,surface:surface||null,roles,
                      consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed});
                    if(alternatives.length>=maxParses*4)break;
                  }
                  if(alternatives.length>=maxParses*4)break;
                }
                if(alternatives.length){
                  alternatives.sort((left,right)=>right.score-left.score);
                  const parses=alternatives.slice(0,maxParses);
                  const status=parses.some(item=>!item.unconsumedTokenIndexes.length)?"parsed":"partial";
                  return{type:"SyntaxParse",version:1,status,parses,
                    diagnostics:status==="parsed"?[]:["relative-pronoun-led-mixed-chain-partial"],latticeVersion:lattice.version};
                }
              }

      return null;
    }
    return Object.freeze({parseRelativeClauses});
  }
  root.SyntaxRelativeClauseParser=Object.freeze({create:createSyntaxRelativeClauseParser});
})();
