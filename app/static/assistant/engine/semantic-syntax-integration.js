/*
 * Интеграция синтаксического разбора в семантические роли.
 * Выбирает только поддержанные parse alternatives, сохраняет неоднозначность
 * и уточняет лексические readings по ролям и валентности.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSemanticSyntaxIntegration({morphologyEngine,russianGrammar,resolveContextualParseAlternatives,normalizeCoreRoleAssignment}={}) {
    if (!morphologyEngine || typeof morphologyEngine.getLexicalEntry !== "function"
      || typeof resolveContextualParseAlternatives !== "function"
      || typeof normalizeCoreRoleAssignment !== "function") throw new Error("Semantic syntax integration dependencies are incomplete.");
    function featureVariants(candidate) {
      const variants=candidate?.features?.variants;
      return Array.isArray(variants)&&variants.length ? variants : [candidate?.features||{}];
    }
    function hasCompatibleCase(candidate, expectedCases, allowUnspecified=true) {
      const expected=new Set((Array.isArray(expectedCases)?expectedCases:[expectedCases]).filter(Boolean));
      if(!expected.size)return true;
      return featureVariants(candidate).some(features=>{
        const cases=features.cases || (features.case?[features.case]:[]);
        return cases.length ? cases.some(value=>expected.has(value)) : allowUnspecified;
      });
    }
    async function resolve(lexicalAnalysis,tokens,text,context={}) {
          // The parser consumes the same corrected-text lattice as lexical analysis.
          // Keep alternatives: a lexical reading is not itself a semantic ambiguity.
          const parsedSyntax = lexicalAnalysis.syntax || null;
          const parses = Array.isArray(parsedSyntax?.parses) ? parsedSyntax.parses : [];
          const fullParses = parses.filter(p => !(p.unconsumedTokenIndexes || []).length);
          // Scores remain ranking metadata; semantic compatibility must see every
          // complete parse before any candidate is selected or discarded.
          let bestParses = fullParses.length ? fullParses.slice() : parses.slice();
          const dialogueContext = context || {};
          const contextualParseResolution = await resolveContextualParseAlternatives(
            bestParses, tokens, text, dialogueContext
          );
          if (contextualParseResolution.status === "resolved") bestParses = contextualParseResolution.parses;
          const syntaxRoles = bestParses.length ? (bestParses[0].roles || []) : [];
          const normalizedRoleSets = bestParses.map(parse =>
            normalizeCoreRoleAssignment(parse, tokens));
          const normalizedRoleSignature = roles => JSON.stringify((roles || []).map(role => ({
            role: role.role, lemma: role.lemma, tokenStart: role.tokenStart,
            tokenEnd: role.tokenEnd, grammaticalCase: role.grammaticalCase,
            predicateTokenStart: role.predicateTokenStart ?? null
          })));
          const normalizedSignatures = new Set(normalizedRoleSets.map(normalizedRoleSignature));
          const normalizedSemanticRoles = contextualParseResolution.status === "resolved"
            ? (contextualParseResolution.selectedRoles || [])
            : normalizedSignatures.size === 1 ? (normalizedRoleSets[0] || []) : [];
          // Only resolve a token when every retained complete parse agrees on its grammatical role
          // and that role licenses a unique reading. Preserve the original lattice.
          const resolution = [];
          const predicateRoleSets = bestParses.map(parse => (parse.roles || [])
            .filter(role => role.role === "predicate" && role.lemma)
            .map(role => ({ lemma: role.lemma, tokenStart: role.tokenStart }))
            .sort((left, right) => left.tokenStart - right.tokenStart));
          const predicateSignatures = new Set(predicateRoleSets.map(items => JSON.stringify(items)));
          // Valency is attached to each predicate only when every retained parse
          // agrees on the complete coordinated predicate chain.
          const agreedPredicateRoles = predicateRoleSets.length && predicateSignatures.size === 1
            ? predicateRoleSets[0] : [];
          const predicateValencies = new Map();
          if (typeof russianGrammar?.getVerbValency === "function") {
            for (const predicate of agreedPredicateRoles) {
              predicateValencies.set(predicate.tokenStart,
                await russianGrammar.getVerbValency(predicate.lemma));
            }
          }
          for (const token of tokens) {
            const roleSets = bestParses.map(p => (p.roles || []).filter(r =>
              r.tokenStart >= 0 && r.tokenStart <= token.index && r.tokenEnd >= token.index
            ).map(r => r.role).sort().join("|"));
            const role = roleSets.length && roleSets.every(r => r === roleSets[0]) ? roleSets[0] : "";
            const heads = bestParses.map(p => (p.roles || []).find(r =>
              r.role === role && r.tokenStart <= token.index && r.tokenEnd >= token.index && r.lemma
            )).filter(Boolean);
            let candidates = token.candidates.filter(candidate => {
              // A role can span modifiers as well as its head. Only constrain the
              // head when every best parse identifies the same single-token head.
              if (!heads.length || heads.length !== bestParses.length
                || !heads.every(head => head.lemma === heads[0].lemma)) return true;
              const head = heads[0];
              if (head.tokenStart !== head.tokenEnd) return true;
              const sameLemma = String(candidate.lemma || "").toLocaleLowerCase("ru").replace(/ё/g, "е") ===
                String(head.lemma).toLocaleLowerCase("ru").replace(/ё/g, "е");
              if (role === "predicate") return candidate.partOfSpeech === "verb" && sameLemma;
              if (role === "subject") {
                return ["noun", "pronoun"].includes(candidate.partOfSpeech) && sameLemma
                  && hasCompatibleCase(candidate,"nominative");
              }
              if (["object", "wh-object", "relative-object"].includes(role)) {
                return ["noun", "pronoun"].includes(candidate.partOfSpeech) && sameLemma
                  && (!head.grammaticalCase || hasCompatibleCase(candidate,head.grammaticalCase));
              }
              return true;
            });
      
            // Use verb valency to resolve noun/pronoun readings in parser-identified
            // complement spans. Never guess when the lexicon does not define a frame
            // or when no candidate satisfies it; modifiers and adverbials stay intact.
            const agreedRoleHead = heads.length === bestParses.length
              && heads.length && heads.every(head => head.lemma === heads[0].lemma)
              ? heads[0] : null;
            const predicateStart = agreedRoleHead?.predicateTokenStart
              ?? (agreedPredicateRoles.length === 1 ? agreedPredicateRoles[0].tokenStart : null);
            const predicateValency = Number.isInteger(predicateStart)
              ? predicateValencies.get(predicateStart) : null;
            const complementCases = predicateValency?.status === "known"
              ? [...new Set((predicateValency.complements || []).map(item => item.case).filter(Boolean))]
              : [];
            if (["explicit-complement", "complement-or-adverbial"].includes(role)
              && complementCases.length && candidates.length > 1) {
              const nominal = candidates.filter(candidate => ["noun", "pronoun"].includes(candidate.partOfSpeech));
              const compatible = nominal.filter(candidate => hasCompatibleCase(candidate, complementCases, false));
              if (compatible.length) {
                const nonNominal = candidates.filter(candidate => !["noun", "pronoun"].includes(candidate.partOfSpeech));
                candidates = [...nonNominal, ...compatible];
              }
            }
            resolution.push({
              index: token.index,
              role: role || null,
              candidateIndexes: candidates.map(candidate => token.candidates.indexOf(candidate)),
              status: candidates.length === 1 ? "resolved" : candidates.length ? "alternatives" : "unresolved"
            });
          }
          // Retained parses may disagree about who acts on whom. Keep that
          // distinction separate from mere morphological alternatives.
          const semanticAmbiguities = [];
          if (fullParses.length && bestParses.length > 1) {
            const coreRoles = new Set(["subject", "predicate", "object", "wh-subject", "wh-object"]);
            const signatures = new Map();
            for (const parse of bestParses) {
              const roles = (parse.roles || []).filter(role => coreRoles.has(role.role))
                .map(role => ({ role: role.role, start: role.tokenStart, end: role.tokenEnd,
                  lemma: role.lemma || null, predicateTokenStart: role.predicateTokenStart ?? null }))
                .sort((a, b) => a.role.localeCompare(b.role) || a.start - b.start);
              if (!roles.some(role => role.role === "predicate")) continue;
              const signature = JSON.stringify(roles);
              if (!signatures.has(signature)) signatures.set(signature, roles);
            }
            if (signatures.size > 1) semanticAmbiguities.push({
              type: "competing-core-role-assignments",
              status: "unresolved",
              alternatives: [...signatures.values()]
            });
          }
          // Diagnostics describe the parser and the selected alternatives separately.
          // A complete parse is not evidence of complete GF/RGL coverage.
          const indexesOf = alternatives => [...new Set(alternatives.flatMap(
            parse => Array.isArray(parse.unconsumedTokenIndexes) ? parse.unconsumedTokenIndexes : []
          ))].sort((a, b) => a - b);
          const diagnostic = {
            parserStatus: parsedSyntax?.status || "not-run",
            parserCodes: Array.isArray(parsedSyntax?.diagnostics) ? parsedSyntax.diagnostics : [],
            alternativeCount: parses.length,
            completeAlternativeCount: fullParses.length,
            selectedAlternativeCount: bestParses.length,
            selectedUnconsumedTokenIndexes: indexesOf(bestParses),
            allUnconsumedTokenIndexes: indexesOf(parses),
            selectedAlternatives: bestParses.map(parse => ({
              id: parse.id ?? null,
              score: Number.isFinite(parse.score) ? parse.score : null,
              consumedTokenIndexes: parse.consumedTokenIndexes || [],
              unconsumedTokenIndexes: parse.unconsumedTokenIndexes || [],
              roles: parse.roles || [],
              category: parse.tree?.category || null
            })),
            coverage: {
              parser: "observed",
              gfRgl: "not-verified-by-parser"
            }
          };
          const parsedStructure = bestParses.length ? {
            status: fullParses.length ? "built" : "partial",
            scope: "sentence-parser", construction: "sentence." + (bestParses[0].tree?.category || "unknown"),
            category: bestParses[0].tree?.category || null,
            parses: bestParses, roles: syntaxRoles, semanticRoles: normalizedSemanticRoles,
            parseResolution: contextualParseResolution, resolution,
            diagnostics: parsedSyntax?.diagnostics || [], diagnostic
          } : { status: "unsupported", scope: "sentence-parser",
            reason: "No supported sentence construction; this is a coverage gap, not proof of misunderstanding.",
            diagnostics: parsedSyntax?.diagnostics || [], diagnostic, resolution };
      return {parsedSyntax,parses,bestParses,contextualParseResolution,syntaxRoles,normalizedSemanticRoles,resolution,semanticAmbiguities,parsedStructure};
    }
    return Object.freeze({resolve});
  }
  root.SemanticSyntaxIntegration=Object.freeze({create:createSemanticSyntaxIntegration});
})();
