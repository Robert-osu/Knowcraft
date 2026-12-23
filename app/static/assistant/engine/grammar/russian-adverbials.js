(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createRussianGrammarAdverbials({ node, normalize, validCase, realizeNP, interpretAdverbialClause }) {
      const PREPOSITION_GOVERNMENT = Object.freeze({
        "в":["accusative","prepositional"],"во":["accusative","prepositional"],
        "на":["accusative","prepositional"],
        "с":["genitive","instrumental"],"со":["genitive","instrumental"],
        "за":["accusative","instrumental"],"под":["accusative","instrumental"],
        "над":["instrumental"],"перед":["instrumental"],"передо":["instrumental"],"между":["instrumental"],
        "к":["dative"],"ко":["dative"],"благодаря":["dative"],"согласно":["dative"],"вопреки":["dative"],"навстречу":["dative"],
        "из":["genitive"],"изо":["genitive"],"от":["genitive"],"ото":["genitive"],"до":["genitive"],"без":["genitive"],"безо":["genitive"],"для":["genitive"],"у":["genitive"],"около":["genitive"],"вокруг":["genitive"],"вдоль":["genitive"],"среди":["genitive"],"после":["genitive"],"ради":["genitive"],"в течение":["genitive"],"за исключением":["genitive"],"с помощью":["genitive"],"посредством":["genitive"],"ввиду":["genitive"],"вследствие":["genitive"],"вместо":["genitive"],"взамен":["genitive"],"из-за":["genitive"],"из-под":["genitive"],"поперёк":["genitive"],"сверх":["genitive"],"вне":["genitive"],"внутри":["genitive"],
        "через":["accusative"],"про":["accusative"],"несмотря на":["accusative"],
        "по":["dative","prepositional"],"при":["prepositional"],"о":["prepositional"],"об":["prepositional"],"обо":["accusative","prepositional"]
      });
      function getPrepositionCases(text) {
        const cases=PREPOSITION_GOVERNMENT[normalize(text)];
        return cases?Object.freeze(cases.slice()):null;
      }
      function matchesPreposition(text, grammaticalCase) {
        return Boolean(grammaticalCase && PREPOSITION_GOVERNMENT[normalize(text)]?.includes(grammaticalCase));
      }
      function matchesPrepositionForm(expected, actual) {
        const expectedForms=(Array.isArray(expected)?expected:[expected]).filter(Boolean).map(normalize);
        const actualForm=normalize(actual);
        if(!expectedForms.length||!actualForm)return false;
        if(expectedForms.includes(actualForm))return true;
        return expectedForms.includes("в")&&actualForm==="во"
          ||expectedForms.includes("с")&&actualForm==="со"
          ||expectedForms.includes("о")&&actualForm==="об";
      }
    
      function mkPrep(text, grammaticalCase) {
        if (!text) return null;
        const normalized=normalize(text), allowed=PREPOSITION_GOVERNMENT[normalized]||null;
        let selected=grammaticalCase;
        if(selected==null){
          if(!allowed||allowed.length!==1)return null;
          selected=allowed[0];
        } else selected=validCase(selected);
        if(allowed&&!allowed.includes(selected))return null;
        return node("Prep", { text: String(text), grammaticalCase:selected, allowedCases:allowed?Object.freeze(allowed.slice()):null });
      }
    
      function mkPP(preposition, phrase) {
        if (preposition?.category !== "Prep" || phrase?.category !== "NP") return null;
        if (phrase.caseExplicit && phrase.grammaticalCase !== preposition.grammaticalCase) return null;
        return node("PP", { preposition, phrase });
      }
    
      function inflectPronounAfterPreposition(np, phrase, grammaticalCase) {
        const lemma = np?.pronoun?.lemma;
        const forms = {
          он: { genitive: "него", accusative: "него", dative: "нему", instrumental: "ним", prepositional: "нём" },
          она: { genitive: "неё", accusative: "неё", dative: "ней", instrumental: "нею", prepositional: "ней" },
          оно: { genitive: "него", accusative: "него", dative: "нему", instrumental: "ним", prepositional: "нём" },
          они: { genitive: "них", accusative: "них", dative: "ним", instrumental: "ними", prepositional: "них" }
        };
        return forms[lemma]?.[grammaticalCase] || phrase;
      }
      function selectPrepositionForm(preposition, governedPhrase) {
        const variants = {
          "с": [/^(?:мной|мною|всеми|всех|всей|всем|вторника|льдом|льда|рта|дня|сна)(?:\s|$)/u, "со"],
          "к": [/^мне(?:\s|$)/u, "ко"],
          "в": [/^(?:мне|всех|всем|всё|вторник)(?:\s|$)/u, "во"],
          "из": [/^(?:всех|всего|всей)(?:\s|$)/u, "изо"],
          "под": [/^(?:мной|мною|льдом|льда)(?:\s|$)/u, "подо"],
          "над": [/^(?:мной|мною)(?:\s|$)/u, "надо"],
          "от": [/^всех(?:\s|$)/u, "ото"],
          "перед": [/^(?:мной|мною)(?:\s|$)/u, "передо"],
          "без": [/^всех(?:\s|$)/u, "безо"]
        };
        const rule = variants[preposition];
        if(rule&&rule[0].test(governedPhrase))return rule[1];
        if(preposition==="о"){
          if(/^(?:мне|всём|всех)(?:\s|$)/u.test(governedPhrase))return "обо";
          if(/^[аеёиоуыэюя]/u.test(normalize(governedPhrase)))return "об";
        }
        return preposition;
      }
      async function realizePP(pp) {
        if (pp?.category !== "PP") return null;
        const grammaticalCase = pp.preposition.grammaticalCase;
        const phrase = await realizeNP(pp.phrase, grammaticalCase);
        const governed = phrase ? inflectPronounAfterPreposition(pp.phrase, phrase, grammaticalCase) : null;
        if (!governed) return null;
        const preposition = selectPrepositionForm(pp.preposition.text, governed);
        return [pp.phrase?.negativePolarity ? "ни" : "", preposition, governed].filter(Boolean).join(" ");
      }
    
    
      function mkAdv(text) {
        if (!text) return null;
        return node("Adv", { text: String(text) });
      }
      function mkInstrumentalAdv(phrase) {
        if(phrase?.category!=="NP"||phrase.caseExplicit!==true
          ||phrase.grammaticalCase!=="instrumental"||phrase.animate===true)return null;
        return node("Adv",{derivation:"instrumental-means",phrase});
      }
    
      function mkAdV(text) {
        if (!text) return null;
        return node("AdV", { text: String(text) });
      }
    
    
      function mkAdvVP(vp, adverb, options = {}) {
        if (vp?.category !== "VP" || !["Adv", "PP", "AdvCl", "Gerund"].includes(adverb?.category)) return null;
        const item = adverb.category === "AdvCl" ? interpretAdverbialClause(adverb, vp.features) : adverb;
        return node("VP", { ...vp, adverbials: Object.freeze([...(vp.adverbials || []), item]) });
      }
      function mkExtAdvVP(vp, adverb) {
        if (vp?.category !== "VP" || !["Adv", "PP", "AdvCl"].includes(adverb?.category)) return null;
        const interpreted = adverb.category === "AdvCl" ? interpretAdverbialClause(adverb, vp.features) : adverb;
        return node("VP", { ...vp, adverbials: Object.freeze([...(vp.adverbials || []), Object.freeze({ ...interpreted, extended: true })]) });
      }
      function mkAdVVP(adverb, vp) {
        if (adverb?.category !== "AdV" || vp?.category !== "VP") return null;
        return node("VP", { ...vp, adverbials: Object.freeze([Object.freeze({ category: "Adv", text: adverb.text, scope: "preverbal" }), ...(vp.adverbials || [])]) });
      }
      function mkAdvVPSlash(slash, adverb) {
        if (slash?.category !== "VPSlash" || !["Adv", "PP"].includes(adverb?.category)) return null;
        return node("VPSlash", { ...slash, adverbials: Object.freeze([...(slash.adverbials || []), adverb]) });
      }
      function mkAdVVPSlash(adverb, slash) {
        if (adverb?.category !== "AdV" || slash?.category !== "VPSlash") return null;
        return node("VPSlash", { ...slash, adverbials: Object.freeze([Object.freeze({ category: "Adv", text: adverb.text, scope: "preverbal" }), ...(slash.adverbials || [])]) });
      }
      function mkCompAdv(adverb) {
        return adverb?.category === "Adv"
          ? node("Comp", { complement: adverb, copula: "explicit", complementKind: "adverb" })
          : null;
      }
    
      function mkAdvImp(adverb, imperative) {
        if (!["Adv", "PP"].includes(adverb?.category) || imperative?.category !== "Imp") return null;
        return node("Imp", { ...imperative, adverb });
      }
    
    
      function mkAdvS(adverb, sentence, options = false) {
        if (!["Adv", "PP", "AdvCl"].includes(adverb?.category) || sentence?.category !== "S") return null;
        const config = typeof options === "boolean" ? { extended: options } : options || {};
        const position = config.position || "initial";
        if (!["initial", "final"].includes(position)) return null;
        const matrixFeatures=sentence.clause?.features||{};
        const interpreted=adverb.category==="AdvCl"?interpretAdverbialClause(adverb,matrixFeatures):adverb;
        const condition=interpreted.conditionalInterpretation;
        if(condition){
          const protasis=interpreted.sentence?.clause?.features||{};
          if(!condition.expectedApodosis.includes(matrixFeatures.mood)||protasis.mood!=="indicative"
            ||(condition.expectedProtasis.tense!=="context-dependent"&&protasis.tense!==condition.expectedProtasis.tense))return null;
        }
        return node("S",{...sentence,sentenceModifiers:Object.freeze([...(sentence.sentenceModifiers||[]),{
          adverb:interpreted,extended:interpreted.category==="AdvCl"||Boolean(config.extended),position
        }])});
      }
      function mkExtAdvS(adverb, sentence) { return mkAdvS(adverb, sentence, { extended: true }); }
    
    
      function mkAdvSlash(clauseSlash, adverb) {
        if (clauseSlash?.category !== "ClSlash" || !["Adv", "PP"].includes(adverb?.category)) return null;
        return node("ClSlash", { ...clauseSlash, adverbials: Object.freeze([...(clauseSlash.adverbials || []), adverb]) });
      }
    
    return Object.freeze({
      getPrepositionCases, matchesPreposition, matchesPrepositionForm, mkPrep, mkPP, realizePP, inflectPronounAfterPreposition, mkAdv, mkInstrumentalAdv, mkAdV,
      mkAdvVP, mkExtAdvVP, mkAdVVP, mkAdvVPSlash, mkAdVVPSlash, mkCompAdv,
      mkAdvImp, mkAdvS, mkExtAdvS, mkAdvSlash
    });
  }
  root.createRussianGrammarAdverbials = createRussianGrammarAdverbials;
})();
