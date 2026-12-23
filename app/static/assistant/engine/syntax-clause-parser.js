/*
 * Оркестрация сложных синтаксических конструкций.
 * Владеет разбором дискурсивных префиксов, относительных цепочек,
 * подчинённых клауз и сочинённых предложений.
 * Сохраняет единый SyntaxParse и рекурсивно использует parseSingle.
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

      function sliceLattice(lattice, start, end) {
        const tokens = lattice.tokens.slice(start, end);
        return {
          type: "LexicalLattice", version: lattice.version,
          source: tokens.length ? String(lattice.source || "").slice(
            tokenSpans(lattice)[start]?.start ?? 0,
            end >= lattice.tokens.length ? undefined : (tokenSpans(lattice)[end]?.start ?? String(lattice.source || "").length)
          ).trim() : "",
          tokens
        };
      }
      function hasFiniteVerb(tokens) {
        return tokens.some(token => tokenCandidates(token).some(reading => {
          if(finiteVerbReading(reading))return true;
          const features=reading?.features||{};
          return reading?.partOfSpeech==="verb"&&features.form==="participle"
            &&features.short===true&&features.participleForm?.startsWith("passive");
        }));
      }
      function offsetParse(parseResult, offset) {
        const item = parseResult?.parses?.[0];
        if (!item) return null;
        return {
          ...item,
          consumedTokenIndexes: item.consumedTokenIndexes.map(index => index + offset),
          unconsumedTokenIndexes: item.unconsumedTokenIndexes.map(index => index + offset),
          roles: item.roles.map(role => ({ ...role, tokenStart: role.tokenStart + offset, tokenEnd: role.tokenEnd + offset }))
        };
      }
      function tokenSpans(lattice) {
        const source = String(lattice.source || "");
        let cursor = 0;
        return lattice.tokens.map(token => {
          const surface = String(token.surface || "");
          let start = source.toLocaleLowerCase("ru").indexOf(surface.toLocaleLowerCase("ru"), cursor);
          if (start < 0) start = cursor;
          const end = start + surface.length;
          cursor = end;
          return { start, end };
        });
      }
      const relativeClauseParser = root.SyntaxRelativeClauseParser?.create({
        parseSingle,normalize,WH_PRONOUNS,WH_ADVERBS,PREPOSITIONAL_WH,
        tokenCandidates,finiteVerbReading,sliceLattice,tokenSpans,hasFiniteVerb,nounPhrases,getMorphology,
        realizeStructure:tree=>root.syntaxGenerator?.realizeStructure?.(tree)
      });
      if (!relativeClauseParser) throw new Error("Syntax relative clause parser module is unavailable.");
      const clauseComposition = root.SyntaxClauseComposition?.create({
        sliceLattice,tokenSpans,hasFiniteVerb,realizeStructure:tree=>root.syntaxGenerator?.realizeStructure?.(tree)
      });
      if (!clauseComposition) throw new Error("Syntax clause composition module is unavailable.");
      async function parse(lattice, options = {}) {
        if (lattice?.type !== "LexicalLattice" || !Array.isArray(lattice.tokens)) return parseSingle(lattice, options);
        const clauseDepth = Math.max(0, Number(options._clauseDepth) || 0);
        const maxClauseDepth = Math.max(1, Math.min(12, Number(options.maxClauseDepth) || 8));
        if (clauseDepth >= maxClauseDepth) return parseSingle(lattice, options);
        const nestedOptions = { ...options, _clauseDepth: clauseDepth + 1, maxClauseDepth };
        const tokens = lattice.tokens;
        const words=tokens.map(token=>normalize(token.normalized||token.surface));
        const grammar=getGrammar();
        // Russian discourse particles may precede a fronted wh-phrase ("А где робот?").
        // Parse the interrogative clause without the particle, then restore its source span.
        if(/[?？]\s*$/u.test(lattice.source||"")){
          const discourseParticles=new Set(["а","ну","вот","тогда"]);
          let prefixLength=0;
          while(prefixLength<tokens.length&&discourseParticles.has(words[prefixLength])){
            prefixLength++;
            if(words[prefixLength]===",")prefixLength++;
          }
          const nextWord=words[prefixLength];
          const nextPair=nextWord+" "+words[prefixLength+1];
          const startsWh=Boolean(WH_PRONOUNS[nextWord]||WH_ADVERBS.has(nextWord)||PREPOSITIONAL_WH[nextPair]);
          if(prefixLength>0&&startsWh&&prefixLength<tokens.length){
            const tail= sliceLattice(lattice,prefixLength,tokens.length);
            const parsed=await parse(tail,nestedOptions);
            if(parsed?.parses?.length){
              const parses=parsed.parses.map(item=>{
                const consumed=[...new Set([...(item.consumedTokenIndexes||[]).map(index=>index+prefixLength),
                  ...Array.from({length:prefixLength},(_,index)=>index)])].sort((a,b)=>a-b);
                const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.includes(index));
                return {...item,
                  id:"discourse-prefixed-"+item.id,
                  roles:[...(prefixLength?[{role:"discourse-particle",tokenStart:0,tokenEnd:prefixLength-1}]:[]),
                    ...(item.roles||[]).map(role=>({...role,tokenStart:role.tokenStart<0?role.tokenStart:role.tokenStart+prefixLength,
                      tokenEnd:role.tokenEnd<0?role.tokenEnd:role.tokenEnd+prefixLength}))],
                  consumedTokenIndexes:consumed,unconsumedTokenIndexes:unconsumed};
              });
              const complete=parses.some(item=>!item.unconsumedTokenIndexes.length);
              return {type:"SyntaxParse",version:1,status:complete?"parsed":"partial",parses,
                diagnostics:complete?[]:[...(parsed.diagnostics||[]),"discourse-prefix-partial"],
                latticeVersion:lattice.version};
            }
          }
        }
        const relativeResult = await relativeClauseParser.parseRelativeClauses({
          lattice,options,nestedOptions,parse,grammar,tokens,words
        });
        if (relativeResult) return relativeResult;
        const clauseContext={lattice,options,nestedOptions,parse,grammar,tokens,words};
        const subordinateResult=await clauseComposition.parseSubordinateClauses(clauseContext);
        if(subordinateResult)return subordinateResult;
        const coordinateResult=await clauseComposition.parseCoordinateClauses(clauseContext);
        if(coordinateResult)return coordinateResult;
        return parseSingle(lattice, options);
      }

    return Object.freeze({ parse });
  }
  root.SyntaxClauseParser = Object.freeze({ create: createSyntaxClauseParser });
})();
