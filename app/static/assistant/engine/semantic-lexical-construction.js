/*
 * Построение GF/RGL-совместимых лексических и императивных структур.
 * Содержит только грамматические конструкторы; не определяет intent
 * и не исполняет полученные директивы.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSemanticLexicalConstruction({ russianGrammar, gfRglAdapter, morphologyEngine } = {}) {
    if (!russianGrammar || !gfRglAdapter || !morphologyEngine
      || typeof morphologyEngine.getLexicalEntry !== "function") {
      throw new Error("Semantic lexical construction dependencies are incomplete.");
    }

    // Build the semantic token lattice from the corrected-text morphological analysis.
    async function buildTokens(lexicalAnalysis) {
    const tokens = [];

    for (const token of lexicalAnalysis.tokens) {
      const candidates = [];
      for (const reading of token.readings) {
        const lexical = await root.morphologyEngine.getLexicalEntry(reading.lemma, reading.partOfSpeech);
        const grammarNode = buildLexicalNode(reading, lexical);
        candidates.push({
          lemma: reading.lemma,
          partOfSpeech: reading.partOfSpeech,
          lexicalCategory: lexical?.category || null,
          locationAttachment: lexical?.locationAttachment ? {
            acceptsPrepositions: [...(lexical.locationAttachment.acceptsPrepositions || [])]
          } : null,
          features: { ...reading.features },
          communicative: lexical?.communicative ? { ...lexical.communicative } : null,
          gf: grammarNode
            ? { category: grammarNode.gfCategory, value: grammarNode.value }
            : null,
          gfStatus: grammarNode ? "constructed" : "lexical-only"
        });
      }
      tokens.push({
        index: token.index,
        surface: token.surface,
        normalized: token.normalized,
        span: { start: token.start, end: token.end },
        unknown: token.unknown,
        ambiguous: token.ambiguous,
        candidates
      });
    }
    return tokens;
    }

      function buildLexicalNode(reading, lexical) {
        // Grammar modules may finish initialization after this factory is created.
        // Resolve the live canonical grammar instead of retaining an early placeholder.
        const grammar = root.russianGrammar || russianGrammar;
        const adapter = gfRglAdapter;
        if (!grammar || !adapter || !lexical) return null;
    
        switch (reading.partOfSpeech) {
          case "noun": {
            const head = grammar.mkN(reading.lemma, lexical);
            const phrase = head && adapter.construct("UseN", head);
            return phrase?.ok ? { gfCategory: "CN", value: phrase.value } : null;
          }
          case "adjective": {
            const adjective = grammar.mkA(reading.lemma);
            const phrase = adjective && adapter.construct("PositA", adjective);
            return phrase?.ok ? { gfCategory: "AP", value: phrase.value } : null;
          }
          case "verb": {
            const verb = grammar.mkV(reading.lemma, {
              aspect: lexical.aspect || "unknown",
              reflexive: Boolean(lexical.reflexive)
            });
            const phrase = verb && adapter.construct("UseV", verb);
            return phrase?.ok ? { gfCategory: "VP", value: phrase.value } : null;
          }
          case "pronoun": {
            const pronoun = grammar.mkPron(reading.lemma);
            const phrase = pronoun && adapter.construct("UsePron", pronoun);
            return phrase?.ok ? { gfCategory: "NP", value: phrase.value } : null;
          }
          case "interjection": {
            const interjection = grammar.mkInterj(reading.lemma);
            const utterance = interjection && adapter.construct("UttInterj", interjection);
            return utterance?.ok ? { gfCategory: "Utt", value: utterance.value } : null;
          }
          case "adverb": {
            const adverb = grammar.mkAdv(reading.lemma);
            return adverb ? { gfCategory: "Adv", value: adverb } : null;
          }
          case "preposition": {
            const grammaticalCase = lexical.paradigm?.preposition?.cases?.[0] || "genitive";
            const preposition = grammar.mkPrep(reading.lemma, grammaticalCase);
            return preposition ? { gfCategory: "Prep", value: preposition } : null;
          }
          default:
            return null;
        }
      }
    
      function hasCompatibleCase(candidate, grammaticalCase) {
      const variants=candidate?.features?.variants;
      if(Array.isArray(variants)&&variants.length)return variants.some(features=>
        (features.cases || (features.case?[features.case]:[])).includes(grammaticalCase));
      return (candidate?.features?.cases||[]).includes(grammaticalCase)
        || candidate?.features?.case===grammaticalCase;
    }
    async function buildImperativeObjectUtterance(tokens) {
        if (tokens.length !== 2) return null;
        const verbToken = tokens[0], objectToken = tokens[1];
        const verbReading = verbToken.candidates.find(candidate =>
          candidate.partOfSpeech === "verb" && candidate.features?.form === "imperative");
        if (!verbReading) return null;
        const lexicalVerb = await morphologyEngine.getLexicalEntry(verbReading.lemma, "verb");
        const grammar = root.russianGrammar || russianGrammar;
        if (typeof grammar?.getVerbValency !== "function") {
          throw new Error("Russian grammar valency API is unavailable after grammar initialization.");
        }
        const valency = await grammar.getVerbValency(verbReading.lemma);
        if (valency?.status !== "known" || valency.category !== "V2"
          || !Array.isArray(valency.complements) || valency.complements.length !== 1) return null;
        const objectReading = objectToken.candidates.find(candidate =>
          candidate.partOfSpeech === "noun"
          && candidate.gf?.category === "CN"
          && hasCompatibleCase(candidate,valency.complements[0].case));
        if (!objectReading) return null;
    
        const adapter = gfRglAdapter;
        const verb = grammar.mkV(verbReading.lemma, {
          aspect: lexicalVerb.aspect || lexicalVerb.paradigm?.verb?.aspect || "unknown",
          reflexive: Boolean(lexicalVerb.reflexive)
        });
        const transitiveVerb = verb && grammar.mkV2(verb, valency.complements[0]);
        const object = grammar.mkNP(objectReading.gf.value, {
          grammaticalCase: valency.complements[0].case
        });
        const phrase = transitiveVerb && object
          ? grammar.mkVP(transitiveVerb, [object], { features: { mood: "imperative" } })
          : null;
        const imperative = phrase && grammar.mkImpVP(phrase, { number: "singular" });
        const utterance = imperative
          ? adapter.construct("UttImpSg", "positive", imperative)
          : null;
        if (!utterance?.ok) return null;
        return {
          status: "built",
          scope: "transitive-imperative-with-direct-object",
          construction: "imperative.transitive.direct-object",
          category: "Utt",
          value: utterance.value,
          predicate: { lemma: verbReading.lemma, partOfSpeech: "verb", mood: "imperative" },
          object: {
            lemma: objectReading.lemma,
            surface: objectToken.surface,
            partOfSpeech: objectReading.partOfSpeech,
            grammaticalCase: valency.complements[0].case,
            span: { ...objectToken.span }
          },
          arguments: [{
            role: valency.complements[0].role || "object",
            value: {
              lemma: objectReading.lemma,
              surface: objectToken.surface,
              partOfSpeech: objectReading.partOfSpeech
            },
            grammaticalCase: valency.complements[0].case,
            sourceSpan: { ...objectToken.span }
          }],
          requiredArguments: [{
            role: valency.complements[0].role || "object",
            grammaticalCase: valency.complements[0].case,
            required: true
          }]
        };
      }

    return Object.freeze({ buildTokens, buildLexicalNode, buildImperativeObjectUtterance });
  }
  root.SemanticLexicalConstruction = Object.freeze({ create: createSemanticLexicalConstruction });
})();
