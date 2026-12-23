/*
 * Оркестрация сложных синтаксических конструкций.
 * Объединяет конкурирующие маршруты до ранжирования итоговых разборов.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSyntaxClauseParser({
    parseSingle, normalize, WH_PRONOUNS, WH_ADVERBS, PREPOSITIONAL_WH,
    tokenCandidates, finiteVerbReading, nounPhrases, getMorphology, getGrammar, realizeStructure
  } = {}) {
    if (typeof parseSingle !== "function" || typeof normalize !== "function"
      || !WH_PRONOUNS || !WH_ADVERBS || !PREPOSITIONAL_WH
      || typeof tokenCandidates !== "function" || typeof finiteVerbReading !== "function"
      || typeof getGrammar !== "function" || typeof realizeStructure !== "function") {
      throw new Error("Syntax clause parser dependencies are incomplete.");
    }
    function tokenSpans(lattice) {
      const source=String(lattice.source||"");let cursor=0;
      return lattice.tokens.map(token=>{
        const surface=String(token.surface||"");
        let start=source.toLocaleLowerCase("ru").indexOf(surface.toLocaleLowerCase("ru"),cursor);
        if(start<0)start=cursor;
        const end=start+surface.length;cursor=end;return {start,end};
      });
    }
    function sliceLattice(lattice,start,end) {
      const tokens=lattice.tokens.slice(start,end),spans=tokenSpans(lattice),source=String(lattice.source||"");
      return {type:"LexicalLattice",version:lattice.version,
        source:tokens.length?source.slice(spans[start]?.start??0,end>=lattice.tokens.length?undefined:(spans[end]?.start??source.length)).trim():"",tokens};
    }
    function hasFiniteVerb(tokens) {
      return tokens.some(token=>tokenCandidates(token).some(reading=>{
        if(finiteVerbReading(reading))return true;
        const features=reading?.features||{};
        return reading?.partOfSpeech==="verb"&&features.form==="participle"
          &&features.short===true&&features.participleForm?.startsWith("passive");
      }));
    }
    function parseSignature(item) {
      let tree;try{tree=JSON.stringify(item.tree);}catch(_){tree=String(item.surface||"");}
      const roles=(item.roles||[]).map(role=>[role.role,role.tokenStart,role.tokenEnd,role.lemma||""].join(":")).join("|");
      return [tree,(item.consumedTokenIndexes||[]).join(","),roles].join("::");
    }
    function mergeResults(results,lattice,options) {
      const unique=new Map();
      for(const result of results)for(const item of result?.parses||[]) {
        if(!item?.tree)continue;
        const key=parseSignature(item),previous=unique.get(key);
        if(!previous||(item.score||0)>(previous.score||0))unique.set(key,item);
      }
      const ranked=[...unique.values()].sort((left,right)=>(right.score||0)-(left.score||0)
        ||(right.consumedTokenIndexes?.length||0)-(left.consumedTokenIndexes?.length||0));
      const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||12));
      const parses=ranked.slice(0,maxParses);
      const complete=parses.some(item=>!(item.unconsumedTokenIndexes||[]).length);
      return {type:"SyntaxParse",version:1,status:!parses.length?"unparsed":complete?"parsed":"partial",parses,
        diagnostics:complete?[]:results.flatMap(result=>result?.diagnostics||[]).filter((value,index,array)=>array.indexOf(value)===index),
        latticeVersion:lattice.version};
    }
    const relativeClauseParser=root.SyntaxRelativeClauseParser?.create({
      parseSingle,normalize,WH_PRONOUNS,WH_ADVERBS,PREPOSITIONAL_WH,
      tokenCandidates,finiteVerbReading,sliceLattice,tokenSpans,hasFiniteVerb,nounPhrases,getMorphology,
      realizeStructure:tree=>root.syntaxGenerator?.realizeStructure?.(tree)
    });
    if(!relativeClauseParser)throw new Error("Syntax relative clause parser module is unavailable.");
    const clauseComposition=root.SyntaxClauseComposition?.create({
      sliceLattice,tokenSpans,hasFiniteVerb,realizeStructure:tree=>root.syntaxGenerator?.realizeStructure?.(tree)
    });
    if(!clauseComposition)throw new Error("Syntax clause composition module is unavailable.");

    async function parse(lattice,options={}) {
      if(lattice?.type!=="LexicalLattice"||!Array.isArray(lattice.tokens))return parseSingle(lattice,options);
      const clauseDepth=Math.max(0,Number(options._clauseDepth)||0);
      const maxClauseDepth=Math.max(1,Math.min(12,Number(options.maxClauseDepth)||8));
      if(clauseDepth>=maxClauseDepth)return parseSingle(lattice,options);
      const nestedOptions={...options,_clauseDepth:clauseDepth+1,maxClauseDepth};
      const tokens=lattice.tokens,words=tokens.map(token=>normalize(token.normalized||token.surface)),grammar=getGrammar();
      if(/[?？]\\s*$/u.test(lattice.source||"")) {
        const discourseParticles=new Set(["а","ну","вот","тогда"]);let prefixLength=0;
        while(prefixLength<tokens.length&&discourseParticles.has(words[prefixLength])) {
          prefixLength++;if(words[prefixLength]===",")prefixLength++;
        }
        const nextWord=words[prefixLength],nextPair=nextWord+" "+words[prefixLength+1];
        const startsWh=Boolean(WH_PRONOUNS[nextWord]||WH_ADVERBS.has(nextWord)||PREPOSITIONAL_WH[nextPair]);
        if(prefixLength>0&&startsWh&&prefixLength<tokens.length) {
          const parsed=await parse(sliceLattice(lattice,prefixLength,tokens.length),nestedOptions);
          if(parsed?.parses?.length) {
            const prefixed=parsed.parses.map(item=>{
              const consumed=[...new Set([...(item.consumedTokenIndexes||[]).map(index=>index+prefixLength),...Array.from({length:prefixLength},(_,index)=>index)])].sort((a,b)=>a-b);
              return {...item,id:"discourse-prefixed-"+item.id,
                roles:[{role:"discourse-particle",tokenStart:0,tokenEnd:prefixLength-1},...(item.roles||[]).map(role=>({...role,tokenStart:role.tokenStart<0?role.tokenStart:role.tokenStart+prefixLength,tokenEnd:role.tokenEnd<0?role.tokenEnd:role.tokenEnd+prefixLength}))],
                consumedTokenIndexes:consumed,unconsumedTokenIndexes:tokens.map((_,index)=>index).filter(index=>!consumed.includes(index))};
            });
            return mergeResults([{parses:prefixed}],lattice,options);
          }
        }
      }
      const context={lattice,options,nestedOptions,parse,grammar,tokens,words};
      const relativeResult=await relativeClauseParser.parseRelativeClauses(context);
      const subordinateResult=await clauseComposition.parseSubordinateClauses(context);
      const coordinateResult=await clauseComposition.parseCoordinateClauses(context);
      const simpleResult=await parseSingle(lattice,options);
      return mergeResults([relativeResult,subordinateResult,coordinateResult,simpleResult],lattice,options);
    }
    return Object.freeze({parse});
  }
  root.SyntaxClauseParser=Object.freeze({create:createSyntaxClauseParser});
})();
