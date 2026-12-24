/*
 * Лексикон, регистрация записей и проверка морфологических данных.
 * Владеет кешем базового словаря, runtime entries и валидацией парадигм.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createMorphologyLexicon({fetcher,getPrepositionCases}={}) {
    if(typeof fetcher!=="function") throw new Error("Morphology lexicon fetcher is required.");
      const URL = "/static/assistant/knowledge/typo-dictionary-ru.json?v=101";
      const CASES = ["nominative","genitive","dative","accusative","instrumental","prepositional"];
      const MINOR_CASES = ["locative","partitive","vocative"];
      const norm = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g,"е").trim();
      let promise = null;
      const registeredEntries = new Map();
    
      async function lexicon() {
        if (!promise) promise = fetcher(URL,{credentials:"same-origin",cache:"force-cache"})
          .then(async response => {
            if (!response.ok) throw new Error("Не удалось загрузить морфологический лексикон.");
            const data = await response.json(), entries = Array.isArray(data.entries) ? data.entries : [];
            return { entries, byLemma:new Map(entries.map(entry => [norm(entry.lemma),{...entry,lemma:norm(entry.lemma)}])) };
          }).catch(error => { promise=null; throw error; });
        return promise;
      }
    
      function getEntry(data, lemma, partOfSpeech = null) {
        const key = norm(lemma);
        const registered = registeredEntries.get(key);
        if (registered && (!partOfSpeech || registered.partOfSpeech === partOfSpeech)) return registered;
        const matches = data.entries.filter(entry => norm(entry.lemma) === key
          && (!partOfSpeech || entry.partOfSpeech === partOfSpeech));
        return matches[matches.length - 1] || null;
      }
      function entriesFor(data) {
        const entries = data.entries.slice();
        for (const [lemma, entry] of registeredEntries) {
          const index = entries.findIndex(item => norm(item.lemma) === lemma && item.partOfSpeech === entry.partOfSpeech);
          if (index >= 0) entries[index] = entry;
          else entries.push(entry);
        }
        return entries;
      }
      async function getLexicalEntries(filter = {}) {
        const data = await lexicon();
        return entriesFor(data).filter(entry =>
          (!filter.partOfSpeech || entry.partOfSpeech === filter.partOfSpeech)
          && (!filter.category || entry.category === filter.category)
          && (!filter.responseAct || entry.communicative?.responseActs?.includes(filter.responseAct))
          && (!filter.register || entry.communicative?.register === filter.register)
        );
      }
      function inferNounClass(lemma, gender) {
        const word=norm(lemma);
        if(/мя$/u.test(word))return gender&&gender!=="neuter"?null:"mya";
        if(/а$/u.test(word))return gender&&gender!=="feminine"?null:"feminine-a";
        if(/я$/u.test(word))return gender&&gender!=="feminine"?null:"feminine-ya";
        if(/о$/u.test(word))return gender&&gender!=="neuter"?null:"neuter-o";
        if(/е$/u.test(word))return gender&&gender!=="neuter"?null:"neuter-e";
        if(/й$/u.test(word))return gender&&gender!=="masculine"?null:"masculine-soft";
        if(/ь$/u.test(word))return gender==="feminine"?"feminine-soft":gender==="masculine"?"masculine-soft":null;
        if(/[бвгджзйклмнпрстфхцчшщ]$/u.test(word))return gender&&gender!=="masculine"?null:"masculine-hard";
        return null;
      }
      function validateLexicalEntry(entry) {
        if(!entry||typeof entry!=="object"||!norm(entry.lemma))return{valid:false,reason:"lemma-required"};
        if(!["noun","adjective","verb","pronoun","interjection","adverb","preposition"].includes(entry.partOfSpeech))return{valid:false,reason:"unsupported-part-of-speech"};
        if(entry.partOfSpeech==="preposition"){
          if(typeof getPrepositionCases!=="function")return{valid:false,reason:"preposition-government-unavailable"};
          const cases=getPrepositionCases(entry.lemma);
          if(!Array.isArray(cases)||!cases.length||cases.some(value=>!CASES.includes(value)))return{valid:false,reason:"preposition-government-required"};
        }
        if(entry.partOfSpeech==="interjection"){
          const forms=entry.paradigm?.interjection?.forms;
          if(forms!==undefined&&(!Array.isArray(forms)||forms.some(value=>typeof value!=="string"||!value.trim())))return{valid:false,reason:"invalid-interjection-forms"};
        }
        if(entry.communicative!==undefined){
          const metadata=entry.communicative;
          if(!metadata||typeof metadata!=="object"||Array.isArray(metadata))return{valid:false,reason:"invalid-communicative-metadata"};
          if(metadata.register!==undefined&&!["informal","neutral","polite","formal"].includes(metadata.register))return{valid:false,reason:"invalid-communicative-register"};
          if(metadata.responseActs!==undefined&&(!Array.isArray(metadata.responseActs)||metadata.responseActs.some(value=>typeof value!=="string"||!value.trim())))return{valid:false,reason:"invalid-communicative-response-acts"};
        }
        if(entry.partOfSpeech==="noun"){
          if(entry.gender&&!["masculine","feminine","neuter"].includes(entry.gender))return{valid:false,reason:"invalid-gender"};
          if(entry.nounClass==="mya"&&entry.gender&&entry.gender!=="neuter")return{valid:false,reason:"mya-nouns-must-be-neuter"};
          if(entry.numberRestriction&&!["singular","plural"].includes(entry.numberRestriction))return{valid:false,reason:"invalid-number-restriction"};
          if(entry.nounClass&&!["masculine-hard","masculine-soft","feminine-a","feminine-ya","feminine-soft","neuter-e","neuter-o","mya","indeclinable"].includes(entry.nounClass))return{valid:false,reason:"invalid-noun-class"};
          if(!entry.nounClass&&!entry.paradigm?.noun)return{valid:false,reason:"noun-paradigm-required"};
          if(!["masculine","feminine","neuter"].includes(entry.gender))return{valid:false,reason:"noun-gender-required"};
          if(entry.animate!==undefined&&typeof entry.animate!=="boolean")return{valid:false,reason:"invalid-noun-animacy"};
          if(entry.numberRestriction!==undefined&&!["singular","plural"].includes(entry.numberRestriction))return{valid:false,reason:"invalid-noun-number-restriction"};
    
          const nounParadigm=entry.paradigm?.noun;
          if(nounParadigm!==undefined&&(!nounParadigm||typeof nounParadigm!=="object"||Array.isArray(nounParadigm)))return{valid:false,reason:"invalid-noun-paradigm"};
          const stressSchema=nounParadigm?.stressSchema??entry.stressSchema;
          if(stressSchema!==undefined&&!Object.prototype.hasOwnProperty.call(NOUN_STRESS_FORMS,stressSchema))return{valid:false,reason:"invalid-noun-stress-schema"};
          const validStressMap=(map,kind)=>{
            if(map===undefined)return true;
            if(!map||typeof map!=="object"||Array.isArray(map))return false;
            for(const [number,forms] of Object.entries(map)){
              if(!["singular","plural"].includes(number)||!forms||typeof forms!=="object"||Array.isArray(forms))return false;
              for(const [grammaticalCase,value] of Object.entries(forms)){
                if(!CASES.includes(grammaticalCase))return false;
                if(kind==="stem"){
                  if(typeof value!=="string"||!value.trim())return false;
                }else if(!value||typeof value!=="object"||Array.isArray(value)
                  ||Object.keys(value).some(key=>!["stressed","unstressed"].includes(key))
                  ||Object.values(value).some(form=>typeof form!=="string"||!form.trim()))return false;
              }
            }
            return true;
          };
          if(!validStressMap(nounParadigm?.stemAlternations,"stem")||!validStressMap(nounParadigm?.endingVariants,"ending"))return{valid:false,reason:"invalid-noun-stress-variants"};
          if(nounParadigm){
            const minorStress=nounParadigm.minorStress;
            if(minorStress!==undefined&&(!minorStress||typeof minorStress!=="object"||Array.isArray(minorStress)||Object.entries(minorStress).some(([grammaticalCase,forms])=>!MINOR_CASES.includes(grammaticalCase)||!forms||typeof forms!=="object"||Array.isArray(forms)||Object.entries(forms).some(([number,position])=>!["singular","plural"].includes(number)||!["stem","ending"].includes(position)))))return{valid:false,reason:"invalid-noun-minor-stress"};
            const minor=nounParadigm.minor;
            if(minor!==undefined&&(!minor||typeof minor!=="object"||Array.isArray(minor)||Object.entries(minor).some(([grammaticalCase,value])=>!MINOR_CASES.includes(grammaticalCase)||!(typeof value==="string"&&value.trim())&&(!value||typeof value!=="object"||Array.isArray(value)||Object.entries(value).some(([number,form])=>!["singular","plural"].includes(number)||typeof form!=="string"||!form.trim())))))return{valid:false,reason:"invalid-noun-minor-cases"};
            const alternations=nounParadigm.stemAlternations;
            if(alternations!==undefined&&(!alternations||typeof alternations!=="object"||Array.isArray(alternations)||Object.entries(alternations).some(([number,forms])=>!["singular","plural"].includes(number)||!forms||typeof forms!=="object"||Array.isArray(forms)||Object.entries(forms).some(([grammaticalCase,stem])=>!CASES.includes(grammaticalCase)||typeof stem!=="string"||!stem.trim()))))return{valid:false,reason:"invalid-noun-stem-alternations"};
            const variants=nounParadigm.endingVariants;
            if(variants!==undefined&&(!variants||typeof variants!=="object"||Array.isArray(variants)||Object.entries(variants).some(([number,forms])=>!["singular","plural"].includes(number)||!forms||typeof forms!=="object"||Array.isArray(forms)||Object.entries(forms).some(([grammaticalCase,variant])=>!CASES.includes(grammaticalCase)||!variant||typeof variant!=="object"||Array.isArray(variant)||Object.entries(variant).some(([stress,ending])=>!["stressed","unstressed"].includes(stress)||typeof ending!=="string"||!ending.trim())))))return{valid:false,reason:"invalid-noun-ending-variants"};
            if(nounParadigm.stressSchema!==undefined&&(!Object.hasOwn(NOUN_STRESS_FORMS,nounParadigm.stressSchema)))return{valid:false,reason:"unsupported-noun-stress-schema"};
          }
        }
        if(entry.partOfSpeech==="verb"&&!entry.paradigm?.verb?.principalParts&&!entry.paradigm?.verb?.present&&!entry.paradigm?.verb?.past&&!entry.paradigm?.verb?.infinitive)return{valid:false,reason:"verb-principal-parts-required"};
        if(entry.partOfSpeech==="verb"){
          if(entry.reflexive!==undefined&&typeof entry.reflexive!=="boolean")return{valid:false,reason:"invalid-verb-reflexivity"};
          if(/(?:ся|сь)$/u.test(entry.lemma)&&entry.reflexive===false)return{valid:false,reason:"reflexive-lemma-contradiction"};
          const pp=entry.paradigm?.verb?.principalParts||{};
          if(pp.conjugation!==undefined&& !["I","I'","II"].includes(pp.conjugation))return{valid:false,reason:"invalid-verb-conjugation"};
          if(pp.conjugationType!==undefined&&(!Number.isInteger(Number(pp.conjugationType))||Number(pp.conjugationType)<1||Number(pp.conjugationType)>16))return{valid:false,reason:"invalid-verb-conjugation-type"};
          if(pp.pastAlternation!==undefined&&!["No","Ast","Deg"].includes(pp.pastAlternation))return{valid:false,reason:"invalid-verb-past-alternation"};
          if(pp.imperativeStress!==undefined&&!["A","B","C","C'","C''"].includes(pp.imperativeStress))return{valid:false,reason:"invalid-verb-imperative-stress"};
          const validKeys=["1-singular","2-singular","3-singular","1-plural","2-plural","3-plural"];
          for(const field of ["presentForms","presentStems"]){
            const values=pp[field];
            if(values!==undefined&&(!values||typeof values!=="object"||Array.isArray(values)))return{valid:false,reason:"invalid-"+field};
            if(values&&Object.entries(values).some(([key,value])=>!validKeys.includes(key)||typeof value!=="string"||!value.trim()))return{valid:false,reason:"invalid-"+field};
          }
          const pastForms=pp.pastForms;
          if(pastForms!==undefined&&(!pastForms||typeof pastForms!=="object"||Array.isArray(pastForms)))return{valid:false,reason:"invalid-pastForms"};
          if(pastForms&&Object.entries(pastForms).some(([key,value])=>!["masculine","feminine","neuter","plural"].includes(key)||typeof value!=="string"||!value.trim()))return{valid:false,reason:"invalid-pastForms"};
          const pastStems=pp.pastStems;
          if(pastStems!==undefined&&(!pastStems||typeof pastStems!=="object"||Array.isArray(pastStems)))return{valid:false,reason:"invalid-pastStems"};
          if(pastStems&&Object.entries(pastStems).some(([key,value])=>!["masculine","common"].includes(key)||typeof value!=="string"||!value.trim()))return{valid:false,reason:"invalid-pastStems"};
          const verbParadigm=entry.paradigm?.verb||{};
          const tableKeys={present:validKeys,future:validKeys,imperative:["singular","plural"],past:["masculine","feminine","neuter","plural"]};
          for(const [field,keys] of Object.entries(tableKeys)){
            const values=verbParadigm[field];
            if(values!==undefined&&(!values||typeof values!=="object"||Array.isArray(values)||Object.entries(values).some(([key,value])=>!keys.includes(key)||typeof value!=="string"||!value.trim())||(field==="imperative"&&keys.some(key=>typeof values[key]!=="string"||!values[key].trim()))))return{valid:false,reason:"invalid-verb-"+field};
          }
          for(const field of ["present1sg","present3sg","present3sgStem","infinitiveStem","pastStem","pastMasculineStem","imperativeBase","imperativeStem","specialStem"]){
            if(pp[field]!==undefined&&(typeof pp[field]!=="string"||!pp[field].trim()))return{valid:false,reason:"invalid-principal-part-"+field};
          }
          if(pp.specialClass!==undefined&&!["khotet6","bezhat6","est","dat6","byt6","jti"].includes(pp.specialClass))return{valid:false,reason:"invalid-verb-special-class"};
          if(pp.imperative!==undefined&&(!pp.imperative||typeof pp.imperative!=="object"||Array.isArray(pp.imperative)||Object.entries(pp.imperative).some(([number,value])=>!["singular","plural"].includes(number)||typeof value!=="string"||!value.trim())))return{valid:false,reason:"invalid-principal-part-imperative"};
          if(pp.past!==undefined&&(!pp.past||typeof pp.past!=="object"||Array.isArray(pp.past)||Object.entries(pp.past).some(([gender,value])=>!["masculine","feminine","neuter","plural"].includes(gender)||typeof value!=="string"||!value.trim())))return{valid:false,reason:"invalid-principal-part-past"};
          if(pp.imperativeStress!==undefined&&!["A","B","C"].includes(pp.imperativeStress))return{valid:false,reason:"invalid-imperative-stress"};
          const derivatives=pp.derivatives;
          if(derivatives!==undefined&&(!derivatives||typeof derivatives!=="object"||Array.isArray(derivatives)))return{valid:false,reason:"invalid-derivatives"};
          if(derivatives){
            const allowed=["activePresentStem","activePresentLemma","activePastLemma","passivePresentLemma","passivePastFullStem","passivePastShortStem","passivePastLemma","passivePastShortForms","gerundImperfective","gerundPerfective"];
            for(const [key,value] of Object.entries(derivatives)){
              if(!allowed.includes(key))return{valid:false,reason:"invalid-derivatives"};
              if(key==="passivePastShortForms"){
                if(!value||typeof value!=="object"||Array.isArray(value)||Object.entries(value).some(([gender,form])=>!["masculine","feminine","neuter","plural"].includes(gender)||typeof form!=="string"||!form.trim()))return{valid:false,reason:"invalid-derivatives"};
              } else if(value!==null&&(typeof value!=="string"||!value.trim()))return{valid:false,reason:"invalid-derivatives"};
            }
          }
        }
        const verbAspect=entry.paradigm?.verb?.aspect||entry.paradigm?.verb?.principalParts?.aspect||entry.aspect;
        if(entry.partOfSpeech==="verb"&&verbAspect!==undefined&&!["imperfective","perfective"].includes(verbAspect))return{valid:false,reason:"invalid-verb-aspect"};
        if(entry.partOfSpeech==="pronoun"){
          const pronoun=entry.paradigm?.pronoun;
          if(!pronoun||typeof pronoun!=="object"||Array.isArray(pronoun))return{valid:false,reason:"pronoun-paradigm-required"};
          const forms=Object.fromEntries(Object.entries(pronoun).filter(([key])=>key!=="afterPreposition"));
          if(!forms.nominative||Object.entries(forms).some(([grammaticalCase,value])=>!CASES.includes(grammaticalCase)||typeof value!=="string"||!value.trim()))return{valid:false,reason:"invalid-pronoun-forms"};
          const after=pronoun.afterPreposition;
          if(after!==undefined&&(!after||typeof after!=="object"||Array.isArray(after)||Object.entries(after).some(([grammaticalCase,value])=>!CASES.includes(grammaticalCase)||typeof value!=="string"||!value.trim())))return{valid:false,reason:"invalid-pronoun-prepositional-forms"};
          if(![1,2,3].includes(Number(entry.person))||!["singular","plural"].includes(entry.number)||entry.gender!=null&&!["masculine","feminine","neuter"].includes(entry.gender))return{valid:false,reason:"invalid-pronoun-features"};
        }
        if(entry.partOfSpeech==="adjective"){
          const adjective=entry.paradigm?.adjective||{};
          const comparisonClass=adjective.comparisonClass??entry.comparisonClass;
          if(entry.adjectiveClass!==undefined&&!["hard","hard-i","soft","mixed"].includes(entry.adjectiveClass))return{valid:false,reason:"invalid-adjective-class"};
          if(comparisonClass!==undefined&&comparisonClass!=="regular-ee")return{valid:false,reason:"invalid-adjective-comparison-class"};
          if(adjective.adverbDerivable!==undefined&&typeof adjective.adverbDerivable!=="boolean")return{valid:false,reason:"invalid-adjective-adverb-derivation"};
          for(const field of ["comparative","superlative"]){
            const value=adjective[field]??entry[field];
            if(value!==undefined&&(typeof value!=="string"||!value.trim()))return{valid:false,reason:"invalid-adjective-"+field};
          }
          const short=adjective.short??entry.shortForms;
          if(short!==undefined&&(!short||typeof short!=="object"||Array.isArray(short)||Object.keys(short).length!==4||["masculine","feminine","neuter","plural"].some(key=>typeof short[key]!=="string"||!short[key].trim())||Object.keys(short).some(key=>!["masculine","feminine","neuter","plural"].includes(key))))return{valid:false,reason:"invalid-adjective-short-forms"};
          const full=adjective.full;
          if(full!==undefined&&(!full||typeof full!=="object"||Array.isArray(full)||Object.entries(full).some(([gender,forms])=>!["masculine","feminine","neuter","plural"].includes(gender)||!forms||typeof forms!=="object"||Array.isArray(forms)||Object.entries(forms).some(([grammaticalCase,value])=>!(CASES.includes(grammaticalCase)||["accusativeAnimate","accusativeInanimate"].includes(grammaticalCase))||typeof value!=="string"||!value.trim()))))return{valid:false,reason:"invalid-adjective-full-forms"};
        }
        if(entry.partOfSpeech==="adjective"&&!/(?:ый|ий|ой)$/u.test(norm(entry.lemma))&&!entry.paradigm?.adjective?.full&&!entry.paradigm?.adjective?.comparative)return{valid:false,reason:"adjective-paradigm-required"};
        return{valid:true};
      }
      function createNounEntry(lemma,options={}) {
        const gender=options.gender||null,nounClass=options.nounClass||inferNounClass(lemma,gender);
        const entry={lemma:norm(lemma),partOfSpeech:"noun",gender,animate:Boolean(options.animate),nounClass,category:options.category||"general"};
        const forms=options.forms||null,minor=options.minorCases||null;
        if(forms||minor)entry.paradigm={noun:{...(forms||{}),...(minor?{minor}:{})}};
        if(options.stressSchema||options.stemAlternations||options.endingVariants)entry.paradigm={...(entry.paradigm||{}),noun:{...(entry.paradigm?.noun||{}),...(options.stressSchema?{stressSchema:options.stressSchema}:{}),...(options.stemAlternations?{stemAlternations:options.stemAlternations}:{}),...(options.endingVariants?{endingVariants:options.endingVariants}:{})}};
        if(options.numberRestriction)entry.numberRestriction=options.numberRestriction;
        return validateLexicalEntry(entry).valid?entry:null;
      }
      function createPronounEntry(lemma,options={}) {
        const entry={lemma:norm(lemma),partOfSpeech:"pronoun",person:Number(options.person),number:options.number||"singular",gender:options.gender||null,category:"personal-pronoun",paradigm:{pronoun:{...(options.forms||{}),...(options.afterPreposition?{afterPreposition:{...options.afterPreposition}}:{})}}};
        return validateLexicalEntry(entry).valid?entry:null;
      }
      function createAdjectiveEntry(lemma,options={}) {
        const adjective={...(options.forms?{full:options.forms}:{}),...(options.shortForms?{short:options.shortForms}:{}),...(options.comparative?{comparative:norm(options.comparative)}:{}),...(options.superlative?{superlative:norm(options.superlative)}:{})};
        const entry={lemma:norm(lemma),partOfSpeech:"adjective",comparative:options.comparative?norm(options.comparative):undefined,superlative:options.superlative?norm(options.superlative):undefined,shortForms:options.shortForms||undefined,paradigm:{adjective},category:options.category||"general"};
        return validateLexicalEntry(entry).valid?entry:null;
      }
      function createVerbEntry(lemma,options={}) {
        const principalParts=options.principalParts?{...options.principalParts}:null;
        if(principalParts&&options.presentForms)principalParts.presentForms={...options.presentForms};
        if(principalParts&&options.presentStems)principalParts.presentStems={...options.presentStems};
        if(principalParts&&options.pastForms)principalParts.pastForms={...options.pastForms};
        if(principalParts&&options.pastStems)principalParts.pastStems={...options.pastStems};
        if(principalParts&&options.derivatives)principalParts.derivatives={...options.derivatives,...(options.derivatives.passivePastShortForms?{passivePastShortForms:{...options.derivatives.passivePastShortForms}}:{})};
        const paradigm={...(options.forms||{}),...(principalParts?{principalParts}:{}),...(options.aspect?{aspect:options.aspect}:{})};
        const entry={lemma:norm(lemma),partOfSpeech:"verb",reflexive:Boolean(options.reflexive||/(?:ся|сь)$/u.test(norm(lemma))),paradigm:{verb:paradigm},category:options.category||"general"};
        return validateLexicalEntry(entry).valid?entry:null;
      }
      function registerLexicalEntry(entry) {
        const validation=validateLexicalEntry(entry);if(!validation.valid)return{registered:false,reason:validation.reason};
        const normalized=JSON.parse(JSON.stringify(entry));normalized.lemma=norm(normalized.lemma);registeredEntries.set(normalized.lemma,normalized);
        return{registered:true,lemma:normalized.lemma,partOfSpeech:normalized.partOfSpeech};
      }
      function unregisterLexicalEntry(lemma){return registeredEntries.delete(norm(lemma));}
    
      // GF InflectionRus stress schemas select which ending variant is stressed.
      // Stress is metadata: ordinary Russian output does not add accent marks.
      const NOUN_STRESS_FORMS = Object.freeze({
        A:[],
        "A'":[],
        "C'":[],
        "C''":[],
        B:["singular.nominative","singular.genitive","singular.dative","singular.accusative","singular.instrumental","singular.prepositional","plural.nominative","plural.genitive","plural.dative","plural.instrumental","plural.prepositional"],
        C:["plural.nominative","plural.genitive","plural.dative","plural.instrumental","plural.prepositional"],
        D:["singular.nominative","singular.genitive","singular.dative","singular.accusative","singular.instrumental","singular.prepositional"],
        E:["plural.genitive","plural.dative","plural.instrumental","plural.prepositional"],
        F:["singular.nominative","singular.genitive","singular.dative","singular.accusative","singular.instrumental","singular.prepositional","plural.genitive","plural.dative","plural.instrumental","plural.prepositional"],
        "B'":["singular.nominative","singular.genitive","singular.dative","singular.accusative","singular.prepositional","plural.nominative","plural.genitive","plural.dative","plural.instrumental","plural.prepositional"],
        "D'":["singular.nominative","singular.genitive","singular.dative","singular.instrumental","singular.prepositional"],
        "F'":["singular.nominative","singular.genitive","singular.dative","singular.instrumental","singular.prepositional","plural.genitive","plural.dative","plural.instrumental","plural.prepositional"],
        "F''":["singular.nominative","singular.genitive","singular.dative","singular.accusative","singular.prepositional","plural.genitive","plural.dative","plural.instrumental","plural.prepositional"]
      });
    return Object.freeze({
      CASES,MINOR_CASES,norm,lexicon,getEntry,entriesFor,getLexicalEntries,
      inferNounClass,validateLexicalEntry,createNounEntry,createPronounEntry,
      createAdjectiveEntry,createVerbEntry,registerLexicalEntry,unregisterLexicalEntry,
      NOUN_STRESS_FORMS
    });
  }
  root.MorphologyLexicon = Object.freeze({create:createMorphologyLexicon});
})();
