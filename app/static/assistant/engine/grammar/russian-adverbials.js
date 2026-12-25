(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createRussianGrammarAdverbials({ node, normalize, validCase, realizeNP, interpretAdverbialClause }) {
      const PREPOSITION_RULES = Object.freeze([
        {lemma:"в",cases:["accusative","prepositional"],forms:["в","во"],variants:[{surface:"во",pattern:/^(?:мне|всех|всем|все|всё|вторник)(?:\s|$)/u}]},
        {lemma:"на",cases:["accusative","prepositional"],forms:["на"]},
        {lemma:"с",cases:["genitive","instrumental"],forms:["с","со"],variants:[{surface:"со",pattern:/^(?:мной|мною|всеми|всех|всей|всем|вторника|льдом|льда|рта|дня|сна)(?:\s|$)/u}]},
        {lemma:"за",cases:["accusative","instrumental"],forms:["за"]},
        {lemma:"под",cases:["accusative","instrumental"],forms:["под","подо"],variants:[{surface:"подо",pattern:/^(?:мной|мною|льдом|льда)(?:\s|$)/u}]},
        {lemma:"над",cases:["instrumental"],forms:["над","надо"],variants:[{surface:"надо",pattern:/^(?:мной|мною)(?:\s|$)/u}]},
        {lemma:"перед",cases:["instrumental"],forms:["перед","передо"],variants:[{surface:"передо",pattern:/^(?:мной|мною)(?:\s|$)/u}]},
        {lemma:"между",cases:["instrumental"],forms:["между"]},
        {lemma:"к",cases:["dative"],forms:["к","ко"],variants:[{surface:"ко",pattern:/^мне(?:\s|$)/u}]},
        {lemma:"благодаря",cases:["dative"],forms:["благодаря"]},
        {lemma:"согласно",cases:["dative"],forms:["согласно"]},
        {lemma:"вопреки",cases:["dative"],forms:["вопреки"]},
        {lemma:"навстречу",cases:["dative"],forms:["навстречу"]},
        {lemma:"из",cases:["genitive"],forms:["из","изо"],variants:[{surface:"изо",pattern:/^(?:всех|всего|всей)(?:\s|$)/u}]},
        {lemma:"от",cases:["genitive"],forms:["от","ото"],variants:[{surface:"ото",pattern:/^всех(?:\s|$)/u}]},
        {lemma:"до",cases:["genitive"],forms:["до"]},
        {lemma:"без",cases:["genitive"],forms:["без","безо"],variants:[{surface:"безо",pattern:/^всех(?:\s|$)/u}]},
        {lemma:"для",cases:["genitive"],forms:["для"]},
        {lemma:"у",cases:["genitive"],forms:["у"]},
        {lemma:"около",cases:["genitive"],forms:["около"]},
        {lemma:"возле",cases:["genitive"],forms:["возле"]},
        {lemma:"вокруг",cases:["genitive"],forms:["вокруг"]},
        {lemma:"вдоль",cases:["genitive"],forms:["вдоль"]},
        {lemma:"среди",cases:["genitive"],forms:["среди"]},
        {lemma:"после",cases:["genitive"],forms:["после"]},
        {lemma:"ради",cases:["genitive"],forms:["ради"]},
        {lemma:"в течение",cases:["genitive"],forms:["в течение"]},
        {lemma:"за исключением",cases:["genitive"],forms:["за исключением"]},
        {lemma:"с помощью",cases:["genitive"],forms:["с помощью"]},
        {lemma:"посредством",cases:["genitive"],forms:["посредством"]},
        {lemma:"ввиду",cases:["genitive"],forms:["ввиду"]},
        {lemma:"вследствие",cases:["genitive"],forms:["вследствие"]},
        {lemma:"вместо",cases:["genitive"],forms:["вместо"]},
        {lemma:"взамен",cases:["genitive"],forms:["взамен"]},
        {lemma:"из-за",cases:["genitive"],forms:["из-за"]},
        {lemma:"из-под",cases:["genitive"],forms:["из-под"]},
        {lemma:"поперёк",cases:["genitive"],forms:["поперёк"]},
        {lemma:"сверх",cases:["genitive"],forms:["сверх"]},
        {lemma:"вне",cases:["genitive"],forms:["вне"]},
        {lemma:"внутри",cases:["genitive"],forms:["внутри"]},
        {lemma:"через",cases:["accusative"],forms:["через"]},
        {lemma:"про",cases:["accusative"],forms:["про"]},
        {lemma:"несмотря на",cases:["accusative"],forms:["несмотря на"]},
        {lemma:"по",cases:["dative","prepositional"],forms:["по"]},
        {lemma:"при",cases:["prepositional"],forms:["при"]},
        {lemma:"о",cases:["prepositional"],forms:["о","об",{text:"обо",cases:["accusative","prepositional"]}],variants:[
          {surface:"обо",pattern:/^(?:мне|всем|всех)(?:\s|$)/u},
          {surface:"об",pattern:/^[аеёиоуыэюя]/u}
        ]}
      ]);
      const PREPOSITION_INDEX = new Map();
      for(const rule of PREPOSITION_RULES)for(const item of rule.forms){
        const form=typeof item==="string"?{text:item}:item;
        PREPOSITION_INDEX.set(normalize(form.text),{lemma:rule.lemma,cases:Object.freeze([...(form.cases||rule.cases)]),rule});
      }
      const PREPOSITION_FORMS=[...PREPOSITION_INDEX.keys()].map(text=>({text,words:text.split(/\s+/u)}))
        .sort((left,right)=>right.words.length-left.words.length||right.text.length-left.text.length);
      function getPrepositionCases(text) {
        const entry=PREPOSITION_INDEX.get(normalize(text));
        return entry?Object.freeze(entry.cases.slice()):null;
      }
      function canonicalPreposition(text) { return PREPOSITION_INDEX.get(normalize(text))?.lemma||normalize(text); }
      function matchesPreposition(text,grammaticalCase) {
        return Boolean(grammaticalCase&&getPrepositionCases(text)?.includes(grammaticalCase));
      }
      function matchesPrepositionForm(expected,actual) {
        const values=(Array.isArray(expected)?expected:[expected]).filter(Boolean);
        if(!values.length||!actual)return false;
        const actualLemma=canonicalPreposition(actual);
        return values.some(value=>canonicalPreposition(value)===actualLemma);
      }
      function matchPrepositionAt(tokens,start,grammaticalCase=null,expected=null) {
        if(!Array.isArray(tokens)||!Number.isInteger(start)||start<0)return null;
        for(const form of PREPOSITION_FORMS){
          if(start+form.words.length>tokens.length)continue;
          const words=tokens.slice(start,start+form.words.length).map(token=>normalize(token?.normalized||token?.surface));
          if(words.some((word,index)=>word!==form.words[index]))continue;
          const entry=PREPOSITION_INDEX.get(form.text);
          if(grammaticalCase&&!entry.cases.includes(grammaticalCase))continue;
          if(expected&&!matchesPrepositionForm(expected,form.text))continue;
          return {lemma:entry.lemma,text:tokens.slice(start,start+form.words.length).map(token=>String(token?.surface||token?.normalized||"")).join(" "),start,end:start+form.words.length-1,cases:entry.cases};
        }
        return null;
      }
      function matchPrepositionBefore(tokens,phraseStart,grammaticalCase=null,expected=null) {
        if(!Array.isArray(tokens)||!Number.isInteger(phraseStart)||phraseStart<1)return null;
        for(const form of PREPOSITION_FORMS){
          const start=phraseStart-form.words.length;
          if(start<0)continue;
          const words=tokens.slice(start,phraseStart).map(token=>normalize(token?.normalized||token?.surface));
          if(words.some((word,index)=>word!==form.words[index]))continue;
          const entry=PREPOSITION_INDEX.get(form.text);
          if(grammaticalCase&&!entry.cases.includes(grammaticalCase))continue;
          if(expected&&!matchesPrepositionForm(expected,form.text))continue;
          return {lemma:entry.lemma,text:tokens.slice(start,phraseStart).map(token=>String(token?.surface||token?.normalized||"")).join(" "),start,end:phraseStart-1,cases:entry.cases};
        }
        return null;
      }
      function mkPrep(text,grammaticalCase) {
        if(!text)return null;
        const normalized=normalize(text),entry=PREPOSITION_INDEX.get(normalized),allowed=entry?.cases||null;
        let selected=grammaticalCase;
        if(selected==null){if(!allowed||allowed.length!==1)return null;selected=allowed[0];}
        else selected=validCase(selected);
        if(allowed&&!allowed.includes(selected))return null;
        const lemma=entry?.lemma||normalized;
        const semanticRole=({
          "в":{prepositional:"location"},
          "на":{prepositional:"location"},
          "у":{genitive:"location"},
          "около":{genitive:"location"},
          "возле":{genitive:"location"},
          "вокруг":{genitive:"location"},
          "внутри":{genitive:"location"},
          "среди":{genitive:"location"},
          "при":{prepositional:"location"}
        })[lemma]?.[selected]||null;
        return node("Prep",{text:String(text),lemma,grammaticalCase:selected,
          semanticRole,allowedCases:allowed?Object.freeze(allowed.slice()):null});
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
      function selectPrepositionForm(preposition,governedPhrase,preferredSurface=null) {
        const entry=PREPOSITION_INDEX.get(normalize(preposition)),rule=entry?.rule;
        const selected=rule?.variants?.find(variant=>variant.pattern.test(normalize(governedPhrase)))?.surface;
        if(selected)return selected;
        const preferred=PREPOSITION_INDEX.get(normalize(preferredSurface));
        if(preferred&&entry&&preferred.lemma===entry.lemma)return normalize(preferredSurface);
        return entry?.lemma||normalize(preposition);
      }
      async function realizePP(pp) {
        if (pp?.category !== "PP") return null;
        const grammaticalCase = pp.preposition.grammaticalCase;
        const phrase = await realizeNP(pp.phrase, grammaticalCase);
        const governed = phrase ? inflectPronounAfterPreposition(pp.phrase, phrase, grammaticalCase) : null;
        if (!governed) return null;
        const preposition = selectPrepositionForm(pp.preposition.lemma||pp.preposition.text, governed, pp.preposition.text);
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
      getPrepositionCases, matchesPreposition, matchesPrepositionForm, matchPrepositionAt, matchPrepositionBefore, mkPrep, mkPP, realizePP, inflectPronounAfterPreposition, mkAdv, mkInstrumentalAdv, mkAdV,
      mkAdvVP, mkExtAdvVP, mkAdVVP, mkAdvVPSlash, mkAdVVPSlash, mkCompAdv,
      mkAdvImp, mkAdvS, mkExtAdvS, mkAdvSlash
    });
  }
  root.createRussianGrammarAdverbials = createRussianGrammarAdverbials;
})();
