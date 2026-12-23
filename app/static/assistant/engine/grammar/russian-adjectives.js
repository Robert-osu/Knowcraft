(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function createRussianGrammarAdjectives({ node, normalize, validCase, mkNP, matchesNounComplementFrame }) {
      function matchesNominalModifierAgreement(reading, grammaticalCase, number, gender, animate = null) {
        const variants = Array.isArray(reading?.features?.variants) && reading.features.variants.length
          ? reading.features.variants : [reading?.features || {}];
        return variants.some(features => {
          const cases = Array.isArray(features.cases) ? features.cases : features.case ? [features.case] : [];
          if (cases.length && !cases.includes(grammaticalCase)) return false;
          const numbers = Array.isArray(features.numbers) ? features.numbers : features.number ? [features.number] : [];
          if (numbers.length && !numbers.includes(number)) return false;
          const genders = Array.isArray(features.genders) ? features.genders : features.gender ? [features.gender] : [];
          if (genders.length && number !== "plural" && !genders.includes(gender)) return false;
          if (grammaticalCase === "accusative" && typeof animate === "boolean") {
            const animacies = Array.isArray(features.animacies) ? features.animacies
              : typeof features.animate === "boolean" ? [features.animate] : [];
            if (animacies.length && !animacies.includes(animate)) return false;
          }
          return true;
        });
      }
      function matchesAdjectiveAgreement(reading, grammaticalCase, number, gender, animate = null) {
        return matchesNominalModifierAgreement(reading, grammaticalCase, number, gender, animate);
      }
      function mkA(lemma, options = {}) {
      return lemma ? node("A", { lemma: normalize(lemma), features: options.features ? Object.freeze({ ...options.features }) : null }) : null;
    }
  
      function mkA2(lemma, complement = { case: "genitive" }) {
      if (!lemma || !complement?.case) return null;
      return node("A2", {
        lemma: normalize(lemma),
        complement: Object.freeze({
          role: complement.role || "complement",
          case: validCase(complement.case),
          preposition: complement.preposition || null
        })
      });
    }
  
      function mkComplA2(adjective, complementNP) {
      if (adjective?.category !== "A2" || typeof matchesNounComplementFrame !== "function"
        || !matchesNounComplementFrame(adjective.complement, complementNP)) return null;
      return node("AP", {
        members: Object.freeze([adjective]),
        complements: Object.freeze([{ frame: adjective.complement, phrase: complementNP }]),
        conjunction: null
      });
    }
  
      function mkAP(adjective) {
      if (!["A", "A2"].includes(adjective?.category)
        && !(adjective?.category === "Participle" && adjective.short)) return null;
      return node("AP", { members: Object.freeze([adjective]), conjunction: null });
    }
  
      function mkUseA2(adjective) {
      return adjective?.category === "A2" ? mkAP(adjective) : null;
    }
      function mkReflA2(adjective) {
      if (adjective?.category !== "A2") return null;
      return node("AP", { members: Object.freeze([adjective]), reflexive: true, complements: Object.freeze([]), conjunction: null });
    }
      function mkComparA(adjective, comparisonNP) {
      if (adjective?.category !== "A" || comparisonNP?.category !== "NP") return null;
      return node("AP", { members: Object.freeze([adjective]), degree: "comparative", comparisonNP, comparisonCase: "genitive", conjunction: null });
    }
      function mkUseComparA(adjective) {
      return adjective?.category === "A" ? node("AP", { members: Object.freeze([adjective]), degree: "comparative", conjunction: null }) : null;
    }
      function mkCAdv(text="более",preposition="чем",options={}) {
      const marker=String(text||"").trim(),link=String(preposition||"чем").trim();
      return marker&&link?node("CAdv",{text:marker,preposition:link,punctuation:options.punctuation!==false}):null;
    }
      function mkCAdvAP(comparative, adjectivePhrase, comparisonNP) {
      if (comparative?.category !== "CAdv" || adjectivePhrase?.category !== "AP" || comparisonNP?.category !== "NP") return null;
      return node("AP", { ...adjectivePhrase, comparative, comparisonNP, comparisonCase: "nominative" });
    }
      function mkAdjOrd(ordinal) {
      return ordinal?.category === "Ord" ? node("AP", { members: Object.freeze([ordinal]), degree: "superlative", conjunction: null }) : null;
    }
      function mkSentAP(adjectivePhrase, sentenceComplement) {
      if (adjectivePhrase?.category !== "AP" || sentenceComplement?.category !== "SC") return null;
      return node("AP", { ...adjectivePhrase, sententialComplement: sentenceComplement });
    }
      function mkAdA(text) {
      if (!text) return null;
      return node("AdA", { text: String(text) });
    }
      function mkAdAP(adAdjective, adjectivePhrase) {
      if (adAdjective?.category !== "AdA" || adjectivePhrase?.category !== "AP") return null;
      return node("AP", { ...adjectivePhrase, adAdjective });
    }
      function mkAdvAP(adjectivePhrase, adverb) {
      if (adjectivePhrase?.category !== "AP" || !["Adv", "PP"].includes(adverb?.category)) return null;
      return node("AP", { ...adjectivePhrase, postAdverb: adverb });
    }
      function mkPositAdvAdj(adjective) {
      return adjective?.category === "A" ? node("Adv", { sourceAdjective: adjective, derivation: "positive-adverb" }) : null;
    }
  
      function mkComparAdvAdj(comparative, adjective, nounPhrase) {
      if (comparative?.category !== "CAdv" || adjective?.category !== "A" || nounPhrase?.category !== "NP") return null;
      return node("Adv", { comparative, sourceAdjective: adjective, comparisonNP: nounPhrase, comparisonCase: "nominative" });
    }
      function mkComparAdvAdjS(comparative, adjective, sentence) {
      if (comparative?.category !== "CAdv" || adjective?.category !== "A" || sentence?.category !== "S") return null;
      return node("Adv", { comparative, sourceAdjective: adjective, comparisonSentence: sentence });
    }
      function mkAdAdv(adAdjective, adverb) {
      if (adAdjective?.category !== "AdA" || adverb?.category !== "Adv") return null;
      return node("Adv", { ...adverb, adAdjective });
    }
      function mkPositAdAAdj(adjective) {
      return adjective?.category === "A" ? node("AdA", { sourceAdjective: adjective }) : null;
    }
  
      function mkAdnCAdv(comparative) {
      return comparative?.category==="CAdv"?node("AdN",{comparative:Object.freeze({...comparative,punctuation:false})}):null;
    }
  
      function mkComp(complement, options = {}) {
      const normalized = complement?.category === "CN" ? mkNP(complement) : complement;
      if (!["NP", "AP"].includes(normalized?.category)) return null;
      return node("Comp", { complement: normalized, copula: options.copula || (normalized.category === "AP" ? "instrumental" : "dash") });
    }
  
                              
  

    return Object.freeze({
      matchesNominalModifierAgreement, matchesAdjectiveAgreement, mkA, mkA2, mkComplA2, mkAP, mkUseA2, mkReflA2, mkComparA, mkUseComparA,
      mkCAdv, mkCAdvAP, mkAdjOrd, mkSentAP, mkAdA, mkAdAP, mkAdvAP,
      mkPositAdvAdj, mkComparAdvAdj, mkComparAdvAdjS, mkAdAdv, mkPositAdAAdj,
      mkAdnCAdv, mkComp
    });
  }

  root.createRussianGrammarAdjectives = createRussianGrammarAdjectives;
})();
