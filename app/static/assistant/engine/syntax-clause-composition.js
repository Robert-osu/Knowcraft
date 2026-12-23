/*
 * Композиция сложных клауз: subordinate и coordinated sentences.
 * Сохраняет конкурирующие границы, союзы и дочерние деревья до общего ранжирования.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSyntaxClauseComposition({sliceLattice,tokenSpans,hasFiniteVerb,realizeStructure}={}) {
    if(typeof sliceLattice!=="function"||typeof tokenSpans!=="function"||typeof hasFiniteVerb!=="function"||typeof realizeStructure!=="function") throw new Error("Syntax clause composition dependencies are incomplete.");

    function limit(options) {
      return Math.max(1, Math.min(24, Number(options?.maxParses) || 8));
    }
    function signature(item) {
      let tree;
      try { tree = JSON.stringify(item.tree); } catch (_) { tree = String(item.surface || item.id || ""); }
      const roles = (item.roles || []).map(role =>
        [role.role, role.tokenStart, role.tokenEnd, role.lemma || ""].join(":")).join("|");
      return [tree, (item.consumedTokenIndexes || []).join(","), roles].join("::");
    }
    function finalize(alternatives, options, lattice, diagnostic) {
      const unique = new Map();
      for (const item of alternatives) {
        const key = signature(item);
        const previous = unique.get(key);
        if (!previous || (item.score || 0) > (previous.score || 0)) unique.set(key, item);
      }
      const ranked = [...unique.values()].sort((left, right) =>
        (right.score || 0) - (left.score || 0)
        || (right.consumedTokenIndexes?.length || 0) - (left.consumedTokenIndexes?.length || 0));
      const parses = ranked.slice(0, limit(options));
      if (!parses.length) return null;
      const complete = parses.some(item => !(item.unconsumedTokenIndexes || []).length);
      return { type:"SyntaxParse", version:1, status:complete ? "parsed" : "partial",
        parses, diagnostics:complete ? [] : [diagnostic], latticeVersion:lattice.version };
    }
    function subordinateMarkers(words) {
      const markers = [
        "несмотря на то что", "для того чтобы", "перед тем как", "после того как",
        "до того как", "в то время как", "как только", "потому что", "так как",
        "до такой степени что", "настолько что", "столько что", "как будто",
        "если бы", "когда", "пока", "прежде чем", "едва", "поскольку", "ибо",
        "если", "хотя", "пусть", "пускай", "чтобы", "будто", "словно", "так что"
      ].sort((left,right)=>right.split(" ").length-left.split(" ").length);
      const found=[];
      for(let index=0;index<words.length;index++) {
        for(const marker of markers) {
          const parts=marker.split(" ");
          if(parts.every((part,offset)=>words[index+offset]===part))
            found.push({marker,index,length:parts.length});
        }
      }
      return found;
    }
    function initialSubordinateSplits(lattice, spans, after, tokens) {
      const source=String(lattice.source||"");
      const markerEnd=spans[after-1]?.end||0;
      const comma=source.indexOf(",",markerEnd);
      const candidates=new Set();
      if(comma>=0) {
        const split=spans.findIndex((span,index)=>index>=after&&span.start>comma);
        if(split>after&&split<tokens.length)candidates.add(split);
      }
      // Without a reliable comma, retain every boundary that leaves finite predicates
      // on both sides; the recursive grammar parser decides which split is licensed.
      for(let split=after+1;split<tokens.length;split++) {
        if(hasFiniteVerb(tokens.slice(after,split))&&hasFiniteVerb(tokens.slice(split)))
          candidates.add(split);
      }
      return [...candidates].sort((left,right)=>{
        if(comma>=0) {
          const commaSplit=spans.findIndex((span,index)=>index>=after&&span.start>comma);
          if(left===commaSplit)return -1;
          if(right===commaSplit)return 1;
        }
        return left-right;
      });
    }

    async function parseSubordinateClauses({lattice,options={},nestedOptions={},parse,grammar,tokens,words}={}) {
      if(typeof parse!=="function"||!grammar||!Array.isArray(tokens)||!Array.isArray(words)) throw new Error("Subordinate clause context is incomplete.");
      const spans=tokenSpans(lattice), alternatives=[];
      for(const {marker,index,length} of subordinateMarkers(words)) {
        const after=index+length;
        if(after>=tokens.length)continue;
        const splits=index===0 ? initialSubordinateSplits(lattice,spans,after,tokens) : [null];
        for(const split of splits) {
          const subordinateFirst=index===0;
          const subordinateStart=after, subordinateEnd=subordinateFirst?split:tokens.length;
          const mainStart=subordinateFirst?split:0, mainEnd=subordinateFirst?tokens.length:index;
          if(subordinateEnd<=subordinateStart||mainEnd<=mainStart)continue;
          const subordinateLattice=sliceLattice(lattice,subordinateStart,subordinateEnd);
          const mainLattice=sliceLattice(lattice,mainStart,mainEnd);
          if(!hasFiniteVerb(subordinateLattice.tokens)||!hasFiniteVerb(mainLattice.tokens))continue;
          const [subordinateResult,mainResult]=await Promise.all([
            parse(subordinateLattice,nestedOptions),parse(mainLattice,nestedOptions)
          ]);
          const subordinateParses=(subordinateResult?.parses||[]).filter(item=>item.tree?.category==="S");
          const mainParses=(mainResult?.parses||[]).filter(item=>item.tree?.category==="S");
          for(const subordinate of subordinateParses)for(const main of mainParses) {
            const adverbialClause=grammar.mkAdvCl(marker,subordinate.tree);
            const tree=adverbialClause&&grammar.mkAdvS(adverbialClause,main.tree,{
              position:subordinateFirst?"initial":"final"
            });
            if(!tree)continue;
            const subordinateOffset=subordinateStart,mainOffset=mainStart;
            const consumed=[
              ...(subordinate.consumedTokenIndexes||[]).map(tokenIndex=>tokenIndex+subordinateOffset),
              ...(main.consumedTokenIndexes||[]).map(tokenIndex=>tokenIndex+mainOffset),
              ...Array.from({length},(_,offset)=>index+offset)
            ];
            const uniqueConsumed=[...new Set(consumed)].sort((a,b)=>a-b);
            const unconsumed=tokens.map((_,tokenIndex)=>tokenIndex).filter(tokenIndex=>!uniqueConsumed.includes(tokenIndex));
            const surface=await realizeStructure(tree);
            alternatives.push({
              id:"subordinate-"+marker+"-"+index+"-"+(split??"final")+"-"+alternatives.length,
              score:Math.round(((subordinate.score||0)+(main.score||0))*500)/1000,
              tree,surface:surface||null,
              roles:[
                ...(subordinate.roles||[]).map(role=>({...role,tokenStart:role.tokenStart+subordinateOffset,tokenEnd:role.tokenEnd+subordinateOffset})),
                ...(main.roles||[]).map(role=>({...role,tokenStart:role.tokenStart+mainOffset,tokenEnd:role.tokenEnd+mainOffset})),
                {role:"subordinator",tokenStart:index,tokenEnd:index+length-1,lemma:marker}
              ],
              consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed
            });
          }
        }
      }
      return finalize(alternatives,options,lattice,"subordinate-clause-partial");
    }

    async function parseCoordinateClauses({lattice,options={},nestedOptions={},parse,grammar,tokens,words}={}) {
      if(typeof parse!=="function"||!grammar||!Array.isArray(tokens)||!Array.isArray(words)) throw new Error("Coordination clause context is incomplete.");
      const alternatives=[];
      for(let index=1;index<words.length-1;index++) {
        const conjunction=words[index];
        if(!["и","или"].includes(conjunction))continue;
        const left=sliceLattice(lattice,0,index),right=sliceLattice(lattice,index+1,tokens.length);
        if(!hasFiniteVerb(left.tokens)||!hasFiniteVerb(right.tokens))continue;
        const [leftResult,rightResult]=await Promise.all([parse(left,nestedOptions),parse(right,nestedOptions)]);
        const leftParses=(leftResult?.parses||[]).filter(item=>item.tree?.category==="S");
        const rightParses=(rightResult?.parses||[]).filter(item=>item.tree?.category==="S");
        for(const leftParse of leftParses)for(const rightParse of rightParses) {
          const tree=grammar.mkConjS([leftParse.tree,rightParse.tree],conjunction);
          if(!tree)continue;
          const consumed=[
            ...(leftParse.consumedTokenIndexes||[]),index,
            ...(rightParse.consumedTokenIndexes||[]).map(tokenIndex=>tokenIndex+index+1)
          ];
          const uniqueConsumed=[...new Set(consumed)].sort((a,b)=>a-b);
          const unconsumed=tokens.map((_,tokenIndex)=>tokenIndex).filter(tokenIndex=>!uniqueConsumed.includes(tokenIndex));
          const surface=await realizeStructure(tree);
          alternatives.push({
            id:"coord-"+conjunction+"-"+index+"-"+alternatives.length,
            score:Math.round(((leftParse.score||0)+(rightParse.score||0))*500)/1000,
            tree,surface:surface||null,
            roles:[
              ...(leftParse.roles||[]),
              ...(rightParse.roles||[]).map(role=>({...role,tokenStart:role.tokenStart+index+1,tokenEnd:role.tokenEnd+index+1})),
              {role:"coordinator",tokenStart:index,tokenEnd:index,lemma:conjunction}
            ],
            consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed
          });
        }
      }
      return finalize(alternatives,options,lattice,"coordination-partial");
    }
    return Object.freeze({parseSubordinateClauses,parseCoordinateClauses});
  }
  root.SyntaxClauseComposition=Object.freeze({create:createSyntaxClauseComposition});
})();
