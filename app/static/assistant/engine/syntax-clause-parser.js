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
    tokenCandidates, finiteVerbReading, getGrammar, realizeStructure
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
        return tokens.some(token => tokenCandidates(token).some(finiteVerbReading));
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
        tokenCandidates,finiteVerbReading,sliceLattice,tokenSpans,hasFiniteVerb,
        realizeStructure:tree=>root.syntaxGenerator?.realizeStructure?.(tree)
      });
      if (!relativeClauseParser) throw new Error("Syntax relative clause parser module is unavailable.");
      async function parse(lattice, options = {}) {
        if (lattice?.type !== "LexicalLattice" || !Array.isArray(lattice.tokens)) return parseSingle(lattice, options);
        const clauseDepth = Math.max(0, Number(options._clauseDepth) || 0);
        if (clauseDepth >= 3) return parseSingle(lattice, options);
        const nestedOptions = { ...options, _clauseDepth: clauseDepth + 1 };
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
        const subordinators = [
          "несмотря на то что", "для того чтобы", "перед тем как", "после того как",
          "до того как", "в то время как", "как только", "потому что", "так как",
          "до такой степени что", "настолько что", "столько что", "как будто",
          "если бы", "когда", "пока", "прежде чем", "едва", "поскольку", "ибо",
          "если", "хотя", "пусть", "пускай", "чтобы", "будто", "словно", "так что"
        ].sort((left, right) => right.split(" ").length - left.split(" ").length);
        const spans = tokenSpans(lattice);
        for (let index = 0; index < words.length; index++) {
          const marker = subordinators.find(value => {
            const parts = value.split(" ");
            return parts.every((part, offset) => words[index + offset] === part);
          });
          if (!marker) continue;
          const markerLength = marker.split(" ").length;
          const after = index + markerLength;
          if (after >= tokens.length) continue;
          let subordinateFirst = index === 0;
          let subordinateStart = after, subordinateEnd = tokens.length;
          let mainStart = 0, mainEnd = index;
          if (subordinateFirst) {
            const markerEnd = spans[after - 1]?.end || 0;
            const comma = String(lattice.source || "").indexOf(",", markerEnd);
            let splitIndex = comma >= 0
              ? spans.findIndex((span, tokenIndex) => tokenIndex >= after && span.start > comma)
              : -1;
            if (splitIndex < 0) {
              const finiteIndexes = [];
              for (let tokenIndex = after; tokenIndex < tokens.length; tokenIndex++) {
                if (hasFiniteVerb([tokens[tokenIndex]])) finiteIndexes.push(tokenIndex);
              }
              if (finiteIndexes.length >= 2) splitIndex = finiteIndexes[0] + 1;
            }
            if (splitIndex <= after || splitIndex >= tokens.length) continue;
            subordinateEnd = splitIndex;
            mainStart = splitIndex;
            mainEnd = tokens.length;
          } else {
            if (index === 0 || index >= tokens.length - 1) continue;
          }
          const subordinateLattice = sliceLattice(lattice, subordinateStart, subordinateEnd);
          const mainLattice = sliceLattice(lattice, mainStart, mainEnd);
          if (!hasFiniteVerb(subordinateLattice.tokens) || !hasFiniteVerb(mainLattice.tokens)) continue;
          const subordinateResult = await parse(subordinateLattice, nestedOptions);
          const mainResult = await parse(mainLattice, nestedOptions);
          const subordinateParses = (subordinateResult.parses || []).filter(item => item.tree?.category === "S");
          const mainParses = (mainResult.parses || []).filter(item => item.tree?.category === "S");
          const alternatives = [];
          const maxParses = Math.max(1, Math.min(24, Number(options.maxParses) || 8));
          for (const subordinate of subordinateParses) {
            for (const main of mainParses) {
              const adverbialClause = grammar.mkAdvCl(marker, subordinate.tree);
              const tree = adverbialClause && grammar.mkAdvS(adverbialClause, main.tree, {
                position: subordinateFirst ? "initial" : "final"
              });
              if (!tree) continue;
              const subordinateOffset = subordinateStart;
              const mainOffset = mainStart;
              const subordinateConsumed = (subordinate.consumedTokenIndexes || []).map(tokenIndex => tokenIndex + subordinateOffset);
              const mainConsumed = (main.consumedTokenIndexes || []).map(tokenIndex => tokenIndex + mainOffset);
              const markerIndexes = Array.from({ length: markerLength }, (_, offset) => index + offset);
              const consumed = [...subordinateConsumed, ...mainConsumed, ...markerIndexes].sort((x, y) => x - y);
              const uniqueConsumed = [...new Set(consumed)];
              const unconsumed = tokens.map((_, tokenIndex) => tokenIndex).filter(tokenIndex => !uniqueConsumed.includes(tokenIndex));
              const surface = await realizeStructure(tree);
              const status = unconsumed.length || (subordinate.unconsumedTokenIndexes || []).length
                || (main.unconsumedTokenIndexes || []).length ? "partial" : "parsed";
              alternatives.push({
                id: "subordinate-" + marker + "-" + index + "-" + alternatives.length,
                score: Math.round(((subordinate.score || 0) + (main.score || 0)) * 500) / 1000,
                tree, surface: surface || null,
                roles: [
                  ...(subordinate.roles || []).map(role => ({ ...role, tokenStart: role.tokenStart + subordinateOffset, tokenEnd: role.tokenEnd + subordinateOffset })),
                  ...(main.roles || []).map(role => ({ ...role, tokenStart: role.tokenStart + mainOffset, tokenEnd: role.tokenEnd + mainOffset }))
                ],
                consumedTokenIndexes: uniqueConsumed, unconsumedTokenIndexes: unconsumed
              });
              if (alternatives.length >= maxParses * 4) break;
            }
            if (alternatives.length >= maxParses * 4) break;
          }
          if (!alternatives.length) continue;
          alternatives.sort((left, right) => right.score - left.score);
          const parses = alternatives.slice(0, maxParses);
          const status = parses.some(item => !item.unconsumedTokenIndexes.length) ? "parsed" : "partial";
          return {
            type: "SyntaxParse", version: 1, status, parses,
            diagnostics: status === "parsed" ? [] : ["subordinate-clause-partial"],
            latticeVersion: lattice.version
          };
        }
        for (let index = 1; index < words.length - 1; index++) {
          const conjunction = words[index];
          if (!["и", "или"].includes(conjunction)) continue;
          const left = sliceLattice(lattice, 0, index), right = sliceLattice(lattice, index + 1, tokens.length);
          if (!hasFiniteVerb(left.tokens) || !hasFiniteVerb(right.tokens)) continue;
          const leftResult = await parse(left, nestedOptions), rightResult = await parse(right, nestedOptions);
          const leftParses = (leftResult.parses || []).filter(item => item.tree?.category === "S");
          const rightParses = (rightResult.parses || []).filter(item => item.tree?.category === "S");
          const alternatives = [];
          const maxParses = Math.max(1, Math.min(24, Number(options.maxParses) || 8));
          for (const leftParse of leftParses) {
            for (const rightParse of rightParses) {
              const tree = grammar.mkConjS([leftParse.tree, rightParse.tree], conjunction);
              if (!tree) continue;
              const consumed = [
                ...(leftParse.consumedTokenIndexes || []),
                index,
                ...(rightParse.consumedTokenIndexes || []).map(tokenIndex => tokenIndex + index + 1)
              ].sort((x, y) => x - y);
              const uniqueConsumed = [...new Set(consumed)];
              const unconsumed = tokens.map((_, tokenIndex) => tokenIndex).filter(tokenIndex => !uniqueConsumed.includes(tokenIndex));
              const surface = await realizeStructure(tree);
              alternatives.push({
                id: "coord-" + conjunction + "-" + index + "-" + alternatives.length,
                score: Math.round(((leftParse.score || 0) + (rightParse.score || 0)) * 500) / 1000,
                tree, surface: surface || null,
                roles: [...(leftParse.roles || []), ...(rightParse.roles || []).map(role => ({ ...role, tokenStart: role.tokenStart + index + 1, tokenEnd: role.tokenEnd + index + 1 }))],
                consumedTokenIndexes: uniqueConsumed, unconsumedTokenIndexes: unconsumed
              });
              if (alternatives.length >= maxParses * 4) break;
            }
            if (alternatives.length >= maxParses * 4) break;
          }
          if (!alternatives.length) continue;
          alternatives.sort((left, right) => right.score - left.score);
          const parses = alternatives.slice(0, maxParses);
          const status = parses.some(item => !item.unconsumedTokenIndexes.length) ? "parsed" : "partial";
          return {
            type: "SyntaxParse", version: 1, status, parses,
            diagnostics: status === "parsed" ? [] : ["coordination-partial"],
            latticeVersion: lattice.version
          };
        }
        return parseSingle(lattice, options);
      }

    return Object.freeze({ parse });
  }
  root.SyntaxClauseParser = Object.freeze({ create: createSyntaxClauseParser });
})();
