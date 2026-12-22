// TODO(audit 2026-12-21): Несколько морфологических разборов не равны смысловой
// неоднозначности. Сохранять кандидатов для контекстного разрешения в semantic-core.

(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const URL = "/static/assistant/knowledge/typo-dictionary-ru.json?v=95";
  const CASES = ["nominative","genitive","dative","accusative","instrumental","prepositional"];
  const MINOR_CASES = ["locative","partitive","vocative"];
  const norm = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g,"е").trim();
  let promise = null;
  const registeredEntries = new Map();

  async function lexicon() {
    if (!promise) promise = fetch(URL,{credentials:"same-origin",cache:"force-cache"})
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
      const cases=entry.paradigm?.preposition?.cases;
      if(!Array.isArray(cases)||!cases.length||cases.some(value=>!CASES.includes(value)))return{valid:false,reason:"preposition-cases-required"};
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

  function nounStem(entry) {
    return entry.nounClass==="masculine-hard" ? entry.lemma : entry.lemma.slice(0,-1);
  }

  function nounStressIsEndingStressed(schema, number, grammaticalCase) {
    return Boolean(NOUN_STRESS_FORMS[schema]?.includes(number+"."+grammaticalCase));
  }

  function applyNounStemAndEndingMetadata(entry, number, grammaticalCase, baseForm) {
    const metadata=entry.paradigm?.noun;
    const alternateStem=metadata?.stemAlternations?.[number]?.[grammaticalCase];
    const variants=metadata?.endingVariants?.[number]?.[grammaticalCase];
    const stressed=nounStressIsEndingStressed(metadata?.stressSchema,number,grammaticalCase);
    const selectedEnding=variants?.[stressed?"stressed":"unstressed"];
    if(alternateStem===undefined&&selectedEnding===undefined)return baseForm;
    const stem=nounStem(entry);
    if(typeof alternateStem==="string"){
      if(!baseForm.startsWith(stem))return null;
      return alternateStem+(selectedEnding===undefined?baseForm.slice(stem.length):selectedEnding);
    }
    if(typeof selectedEnding==="string"){
      if(!baseForm.startsWith(stem))return null;
      return stem+selectedEnding;
    }
    return baseForm;
  }

  function noun(entry, f) {
    const l=entry.lemma, c=f.case||"nominative", n=f.number||"singular", anim=f.animate??Boolean(entry.animate);
    const paradigm=entry.paradigm?.noun;
    if(entry.numberRestriction==="singular"&&n!=="singular"||entry.numberRestriction==="plural"&&n!=="plural")return null;
    const explicit=paradigm?.[n]?.[c] ?? paradigm?.[c]?.[n];
    if(explicit)return explicit;
    if(!CASES.includes(c)) {
      const minor=paradigm?.minor?.[c];
      const override=typeof minor==="string"?(n==="singular"?minor:null):minor?.[n];
      if(override)return override;
      const fallbackCase=c==="locative"?"prepositional":c==="partitive"?"genitive":"nominative";
      return noun(entry,{...f,case:fallbackCase,number:n});
    }
    if(entry.nounClass==="indeclinable")return l;
    if(entry.nounClass==="mya"){
      const stem=l.slice(0,-1), pluralStem=stem+"ен";
      const myaForms=n==="singular"
        ? {nominative:l,genitive:pluralStem+"и",dative:pluralStem+"и",accusative:l,instrumental:pluralStem+"ем",prepositional:pluralStem+"и"}
        : {nominative:pluralStem+"а",genitive:stem+(["сем","стрем"].includes(stem)?"ян":"ён"),dative:pluralStem+"ам",accusative:pluralStem+"а",instrumental:pluralStem+"ами",prepositional:pluralStem+"ах"};
      return myaForms[c]??null;
    }
    if (n==="singular") {
      const stem=l.slice(0,-1), sibilant=/[гкхжчшщц]$/u.test(l), genitiveSibilant=/[жчшщ]$/u.test(l);
      const tables={
        "masculine-hard":{nominative:l,genitive:l+"а",dative:l+"у",accusative:anim?l+"а":l,instrumental:l+"ом",prepositional:l+"е"},
        "masculine-soft":{nominative:l,genitive:stem+"я",dative:stem+"ю",accusative:anim?stem+"я":l,instrumental:stem+"ем",prepositional:stem+"е"},
        "feminine-a":{nominative:l,genitive:stem+(/[гкхжчшщц]$/u.test(stem)?"и":"ы"),dative:stem+"е",accusative:stem+"у",instrumental:stem+"ой",prepositional:stem+"е"},
        "feminine-ya":{nominative:l,genitive:stem+"и",dative:stem+(l.endsWith("ья")?"е":"и"),accusative:stem+"ю",instrumental:stem+"ей",prepositional:stem+(l.endsWith("ья")?"е":"и")},
        "feminine-soft":{nominative:l,genitive:stem+"и",dative:stem+"и",accusative:l,instrumental:stem+"ью",prepositional:stem+"и"},
        "neuter-e":{nominative:l,genitive:stem+"я",dative:stem+"ю",accusative:l,instrumental:stem+"ем",prepositional:stem+"е"},
        "neuter-o":{nominative:l,genitive:stem+"а",dative:stem+"у",accusative:l,instrumental:stem+"ом",prepositional:stem+"е"}
      };
      const baseForm=tables[entry.nounClass]?.[c] || (c==="nominative"?l:null);
      return baseForm?applyNounStemAndEndingMetadata(entry,n,c,baseForm):null;
    }
    if (n!=="plural") return null;
    const stem=l.slice(0,-1), sibilant=/[гкхжчшщц]$/u.test(l), genitiveSibilant=/[жчшщ]$/u.test(l);
    let genitivePlural=l+(genitiveSibilant?"ей":"ов");
    if(entry.nounClass==="masculine-soft"&&l.endsWith("й"))genitivePlural=stem+"ев";
    if(entry.nounClass==="feminine-ya"&&l.endsWith("ья"))genitivePlural=stem.replace(/ь$/u,"")+"ей";
    if(entry.nounClass==="feminine-ya"&&l.endsWith("ия"))genitivePlural=stem+"й";
    if(entry.nounClass==="neuter-e")genitivePlural=stem+"ей";
    if(entry.nounClass==="neuter-o"&&l==="окно")genitivePlural="окон";
    if(entry.nounClass==="neuter-o"&&paradigm?.genitivePlural)genitivePlural=paradigm.genitivePlural;
    const tables={
      "masculine-hard":{nominative:l+(sibilant?"и":"ы"),genitive:genitivePlural,dative:l+"ам",accusative:anim?genitivePlural:l+(sibilant?"и":"ы"),instrumental:l+"ами",prepositional:l+"ах"},
      "masculine-soft":{nominative:stem+"и",genitive:genitivePlural,dative:stem+"ям",accusative:anim?stem+"ей":stem+"и",instrumental:stem+"ями",prepositional:stem+"ях"},
      "feminine-a":{nominative:stem+(/[гкхжчшщц]$/u.test(stem)?"и":"ы"),genitive:stem,dative:stem+"ам",accusative:stem+(/[гкхжчшщц]$/u.test(stem)?"и":"ы"),instrumental:stem+"ами",prepositional:stem+"ах"},
      "feminine-ya":{nominative:stem+"и",genitive:genitivePlural,dative:stem+"ям",accusative:stem+"и",instrumental:stem+"ями",prepositional:stem+"ях"},
      "feminine-soft":{nominative:stem+"и",genitive:stem+"ей",dative:stem+"ям",accusative:stem+"и",instrumental:stem+"ями",prepositional:stem+"ях"},
      "neuter-e":{nominative:stem+"я",genitive:genitivePlural,dative:stem+"ям",accusative:stem+"я",instrumental:stem+"ями",prepositional:stem+"ях"},
      "neuter-o":{nominative:stem+"а",genitive:genitivePlural,dative:stem+"ам",accusative:stem+"а",instrumental:stem+"ами",prepositional:stem+"ах"}
    };
    const baseForm=tables[entry.nounClass]?.[c] || (c==="nominative"?l:null);
    return baseForm?applyNounStemAndEndingMetadata(entry,n,c,baseForm):null;
  }

  function adjectiveClass(lemma) {
    const word=norm(lemma), stem=word.replace(/(?:ый|ий|ой)$/u,"");
    if(stem===word)return null;
    if(word.endsWith("ий")){
      if(/[жшчщ]$/u.test(stem))return "mixed";
      if(/[кгх]$/u.test(stem))return "hard-i";
      return "soft";
    }
    return "hard";
  }

  function adjectiveComparative(entry) {
    const paradigm=entry?.paradigm?.adjective||{};
    const explicit=paradigm.comparative||entry?.comparative;
    if(explicit)return explicit;
    if((paradigm.comparisonClass||entry?.comparisonClass)==="regular-ee"){
      const lemma=norm(entry.lemma),stem=lemma.replace(/(?:ый|ий|ой)$/u,"");
      return stem===lemma?null:stem+"ее";
    }
    return null;
  }

  function adjective(l,f,entry=null) {
    const c=f.case||"nominative", n=f.number||"singular", g=f.gender||"masculine", anim=Boolean(f.animate);
    const paradigm=entry?.paradigm?.adjective;
    if(f.form==="comparative"||f.degree==="comparative")return adjectiveComparative(entry);
    if(f.form==="superlative"||f.degree==="superlative")return paradigm?.superlative||entry?.superlative||null;
    if(f.form==="short"||f.short===true){
      const short=paradigm?.short||entry?.shortForms;
      return short?.[n==="plural"?"plural":g]||null;
    }
    const fullForms=paradigm?.full?.[n==="plural"?"plural":g];
    const explicit=c==="accusative"
      ?fullForms?.[anim?"accusativeAnimate":"accusativeInanimate"]??fullForms?.accusative
      :fullForms?.[c]??paradigm?.[n==="plural"?"plural":g]?.[c];
    if(explicit)return explicit;
    if(!CASES.includes(c))return null;
    const word=norm(l), cls=adjectiveClass(word), stem=word.replace(/(?:ый|ий|ой)$/u,"");
    if(!cls)return null;
    const iOrthography=cls==="hard-i"||cls==="mixed"||/[гкхжшчщц]$/u.test(stem);
    if(n==="plural"){
      const ending=iOrthography
        ?{nominative:"ие",genitive:"их",dative:"им",accusative:anim?"их":"ие",instrumental:"ими",prepositional:"их"}
        :{nominative:"ые",genitive:"ых",dative:"ым",accusative:anim?"ых":"ые",instrumental:"ыми",prepositional:"ых"};
      return stem+ending[c];
    }
    const tables={
      hard:{
        masculine:{nominative:word.endsWith("ой")?"ой":"ый",genitive:"ого",dative:"ому",accusative:anim?"ого":word.endsWith("ой")?"ой":"ый",instrumental:iOrthography?"им":"ым",prepositional:"ом"},
        feminine:{nominative:"ая",genitive:"ой",dative:"ой",accusative:"ую",instrumental:"ой",prepositional:"ой"},
        neuter:{nominative:"ое",genitive:"ого",dative:"ому",accusative:"ое",instrumental:iOrthography?"им":"ым",prepositional:"ом"}
      },
      "hard-i":{
        masculine:{nominative:"ий",genitive:"ого",dative:"ому",accusative:anim?"ого":"ий",instrumental:"им",prepositional:"ом"},
        feminine:{nominative:"ая",genitive:"ой",dative:"ой",accusative:"ую",instrumental:"ой",prepositional:"ой"},
        neuter:{nominative:"ое",genitive:"ого",dative:"ому",accusative:"ое",instrumental:"им",prepositional:"ом"}
      },
      soft:{
        masculine:{nominative:"ий",genitive:"его",dative:"ему",accusative:anim?"его":"ий",instrumental:"им",prepositional:"ем"},
        feminine:{nominative:"яя",genitive:"ей",dative:"ей",accusative:"юю",instrumental:"ей",prepositional:"ей"},
        neuter:{nominative:"ее",genitive:"его",dative:"ему",accusative:"ее",instrumental:"им",prepositional:"ем"}
      },
      mixed:{
        masculine:{nominative:"ий",genitive:"его",dative:"ему",accusative:anim?"его":"ий",instrumental:"им",prepositional:"ем"},
        feminine:{nominative:"ая",genitive:"ой",dative:"ой",accusative:"ую",instrumental:"ой",prepositional:"ой"},
        neuter:{nominative:"ее",genitive:"его",dative:"ему",accusative:"ее",instrumental:"им",prepositional:"ем"}
      }
    };
    const ending=tables[cls]?.[g]?.[c];
    return ending?stem+ending:null;
  }
    function stripReflexiveVerbForm(value) {
    return String(value||"").toLocaleLowerCase("ru").trim().replace(/(?:ся|сь)$/u,"");
  }

  function gfPastStems(entry, pp) {
    const conjugationType=Number(pp.conjugationType||0);
    const infinitiveStem=pp.infinitiveStem||String(entry.lemma||"").toLocaleLowerCase("ru")
      .replace(/(?:ся|сь)$/u,"").replace(/(?:ть|ти|чь)$/u,"");
    const present1sg=stripReflexiveVerbForm(pp.present1sg||"");
    const sg1Stem=present1sg.replace(/[ую]$/u,"");
    let masculineStem=infinitiveStem, commonStem=infinitiveStem;
    if([7,8].includes(conjugationType)){
      if(/[тд]$/u.test(sg1Stem)){
        const stem=sg1Stem.slice(0,-1);
        masculineStem=stem+"л";commonStem=stem;
      } else {
        masculineStem=sg1Stem;commonStem=sg1Stem;
      }
    } else if(conjugationType===9&&/[её]$/u.test(infinitiveStem)){
      masculineStem=infinitiveStem.slice(0,-1);commonStem=masculineStem;
    } else if(conjugationType===3&&pp.pastAlternation==="Deg"&&infinitiveStem.endsWith("ну")){
      const stem=infinitiveStem.slice(0,-2);
      masculineStem=stem;commonStem=stem;
    } else if(/[бвгджзйклмнпрстфхцчшщ]$/u.test(infinitiveStem)){
      masculineStem=infinitiveStem;commonStem=infinitiveStem;
    } else {
      masculineStem=infinitiveStem+"л";commonStem=infinitiveStem;
    }
    return {masculine:masculineStem,common:commonStem};
  }

  function principalPartVerb(entry, features) {
    const pp=entry.paradigm?.verb?.principalParts;
    if(!pp?.present1sg||!pp?.present3sg)return null;
    const number=features.number||"singular", person=Number(features.person||3);
    const reflexive=Boolean(entry.reflexive||/ся$|сь$/u.test(entry.lemma));
    const aspect=entry.paradigm?.verb?.aspect||entry.aspect||"unknown";
    const p1=stripReflexiveVerbForm(pp.present1sg);
    const p3=stripReflexiveVerbForm(pp.present3sg);
    const conjugation=pp.conjugation||"I";
    const p3Stem=pp.present3sgStem||p3.replace(conjugation==="II"?/ит$/u:/(?:ет|ёт)$/u,"");
    const personKey=person+"-"+number;
    const tense=features.tense||"present";
    if(features.form==="imperative"||features.mood==="imperative"){
      const explicit=pp.imperative?.[number];
      if(explicit)return explicit;
      let base=null;
      const stress=pp.imperativeStress||entryVerbStressSchema(entry)?.present||"A";
      const infinitiveStem=pp.infinitiveStem||String(entry.lemma||"").toLocaleLowerCase("ru").replace(/(?:ся|сь)$/u,"").replace(/(?:ть|ти|чь)$/u,"");
      if(pp.imperativeBase){
        const stem=pp.imperativeBase;
        if(Number(pp.conjugationType)===4&&["B","C"].includes(stress)&&/[аеёиоуыэюя]$/u.test(stem))base=stem+"й";
        else if(Number(pp.conjugationType)===4&&stress==="A"&&/^вы/u.test(stem)&&/[аеёиоуыэюя]$/u.test(stem))base=stem+"и";
        else if(Number(pp.conjugationType)===11&&/ь$/u.test(p3Stem))base=p3Stem.slice(0,-1)+"ей";
        else if(/[аеёиоуыэюя]$/u.test(stem))base=stem+"й";
        else if(["B","C"].includes(stress)||stress==="A"&&(/^вы/u.test(stem)||/щ$/u.test(stem)||/[бвгджзклмнпрстфхцчшщ][бвгджзклмнпрстфхцчшщ]$/u.test(stem)))base=stem+"и";
        else base=stem+"ь";
      }else if(pp.imperativeStem){
        // Legacy metadata stores a complete singular imperative, sometimes including the reflexive particle.
        base=pp.imperativeStem;
      }else{
        const stem=Number(pp.conjugationType)===13?infinitiveStem:conjugation==="II"?p3Stem:p1;
        if(!stem)return null;
        if(Number(pp.conjugationType)===11&&/ь$/u.test(p3Stem))base=p3Stem.slice(0,-1)+"ей";
        else if(/[аеёиоуыэюя]$/u.test(stem))base=stem+"й";
        else if(["B","C"].includes(stress)||stress==="A"&&(/^вы/u.test(stem)||/щ$/u.test(stem)||/[бвгджзклмнпрстфхцчшщ][бвгджзклмнпрстфхцчшщ]$/u.test(stem)))base=stem+"и";
        else base=stem+"ь";
      }
      if(!base)return null;
      if(reflexive)base=stripReflexiveVerbForm(base);
      const value=base+(number==="plural"?"те":"");
      return value+(reflexive?(number==="plural"||/[и]$/u.test(base)?"сь":"ся"):"");
    }
    if(tense==="present"){
      const endings={
        "2-singular":conjugation==="II"?"ишь":conjugation==="I'"?"ёшь":"ешь",
        "1-plural":conjugation==="II"?"им":conjugation==="I'"?"ём":"ем",
        "2-plural":conjugation==="II"?"ите":conjugation==="I'"?"ёте":"ете"
      };
      const present={
        "1-singular":pp.present1sg,
        "3-singular":pp.present3sg,
        "2-singular":(pp.presentStems?.["2-singular"]||p3Stem)+endings["2-singular"],
        "1-plural":(pp.presentStems?.["1-plural"]||p3Stem)+endings["1-plural"],
        "2-plural":(pp.presentStems?.["2-plural"]||p3Stem)+endings["2-plural"],
        "3-plural":pp.presentStems?.["3-plural"]
          ? pp.presentStems["3-plural"]+(conjugation==="II"?(/[жшчщ]$/u.test(pp.presentStems["3-plural"])?"ат":"ят"):"т")
          : conjugation==="II"
            ? p3Stem+(/[жшчщ]$/u.test(p3Stem)?"ат":"ят")
            : p1+"т"
      };
      const value=pp.presentForms?.[personKey]||present[personKey];
      if(!value)return null;
      if(/(?:ся|сь)$/u.test(value))return value;
      return value+(reflexive?((person===1&&number==="singular")||(person===2&&number==="plural")?"сь":"ся"):"");
    }
    if(tense==="past"){
      const pastGender=number==="plural"?"plural":features.gender||"masculine";
      const explicit=pp.pastForms?.[pastGender]||pp.past?.[pastGender];
      if(explicit)return explicit;
      const stems=pp.pastStems
        ? {masculine:pp.pastStems.masculine||pp.pastStems.common,common:pp.pastStems.common||pp.pastStems.masculine}
        : pp.pastStem
          ? {masculine:pp.pastMasculineStem||pp.pastStem+"л",common:pp.pastStem}
          : gfPastStems(entry,pp);
      if(!stems)return null;
      const gender=number==="plural"?"plural":features.gender||"masculine";
      const value=gender==="masculine"?stems.masculine:stems.common+(gender==="feminine"?"ла":gender==="neuter"?"ло":"ли");
      return value+(reflexive?(gender==="masculine"?"ся":"сь"):"");
    }
    return null;
  }

  // Explicit GF special conjugation templates. They are opt-in lexical classes:
  // no verb is assigned a class from its spelling alone.
  function gfSpecialVerb(entry, features) {
    const pp=entry.paradigm?.verb?.principalParts;
    const special=pp?.specialClass;
    if(!special)return null;
    const n=features.number||"singular", person=Number(features.person||3);
    const key=person+"-"+n, reflexive=Boolean(entry.reflexive||/ся$|сь$/u.test(entry.lemma));
    const com=pp.specialStem;
    if(typeof com!=="string")return null;
    const tables={
      khotet6:{
        present:{"1-singular":"чу","2-singular":"чешь","3-singular":"чет","1-plural":"тим","2-plural":"тите","3-plural":"тят"},
        past:{masculine:"тел",feminine:"тела",neuter:"тело",plural:"тели"},
        imperative:"ти"
      },
      bezhat6:{
        present:{"1-singular":"гу","2-singular":"жишь","3-singular":"жит","1-plural":"жим","2-plural":"жите","3-plural":"гут"},
        past:{masculine:"жал",feminine:"жала",neuter:"жало",plural:"жали"},
        imperative:"ги"
      },
      est:{
        present:{"1-singular":"м","2-singular":"шь","3-singular":"ст","1-plural":"дим","2-plural":"дите","3-plural":"дят"},
        past:{masculine:"л",feminine:"ла",neuter:"ло",plural:"ли"},
        imperative:"шь"
      },
      dat6:{
        present:{"1-singular":"м","2-singular":"шь","3-singular":"ст","1-plural":"дим","2-plural":"дите","3-plural":"дут"},
        past:{masculine:"л",feminine:"ла",neuter:"ло",plural:"ли"},
        imperative:"й"
      },
      byt6:{
        present:{"1-singular":"уду","2-singular":"удешь","3-singular":"удет","1-plural":"удем","2-plural":"удете","3-plural":"удут"},
        past:{masculine:"ыл",feminine:"ыла",neuter:"ыло",plural:"ыли"},
        imperative:"удь"
      },
      jti:{
        present:{"1-singular":"ду","2-singular":"дёшь","3-singular":"дёт","1-plural":"дём","2-plural":"дёте","3-plural":"дут"},
        past:{masculine:"шёл",feminine:"шла",neuter:"шло",plural:"шли"},
        imperative:"иди"
      }
    };
    const rule=tables[special];
    if(!rule)return null;
    const tense=features.tense||"present";
    let value=null;
    if(features.form==="imperative"||features.mood==="imperative"){
      const base=pp.imperative?.[n]||(special==="jti"?"иди":com+rule.imperative)+(n==="plural"?"те":"");
      return base+(reflexive?(n==="plural"||/[и]$/u.test(base)?"сь":"ся"):"");
    }
    if(tense==="past"){
      const genderKey=n==="plural"?"plural":features.gender||"masculine";
      value=pp.past?.[genderKey]||(special==="jti"?rule.past[genderKey]:com+rule.past[genderKey]);
    } else if(tense==="present"||tense==="future"){
      value=pp.present?.[key]||com+rule.present[key];
    }
    if(!value)return null;
    if(reflexive&&!/(?:ся|сь)$/u.test(value)){
      const ending=/л$|ла$|ло$|ли$|м$|шь$|т$|дим$|дите$|дят$|дут$|гу$|жишь$|жит$|жим$|жите$|гут$|чу$|чешь$|чет$|тим$|тите$|тят$/u.test(value);
      if(ending)value+=/^(?:1-singular|2-plural)$/.test(key)?"сь":"ся";
    }
    return value;
  }


  function deriveVerbMorphology(entry) {
    if(entry?.partOfSpeech!=="verb")return null;
    const pp=entry.paradigm?.verb?.principalParts||{};
    const explicit=pp.derivatives||{};
    const reflexive=Boolean(entry.reflexive||/ся$|сь$/u.test(entry.lemma));
    const special=pp.specialClass;
    const aspect=entry.paradigm?.verb?.aspect||entry.paradigm?.aspect||entry.aspect||"unknown";
    const derived={activePresent:null,activePast:null,passivePresent:null,passivePast:null,gerund:{imperfective:null,perfective:null}};
    if(explicit.activePresentLemma){
      derived.activePresent={lemma:explicit.activePresentLemma,reflexive};
    } else if(explicit.activePresentStem){
      derived.activePresent={lemma:explicit.activePresentStem+"ий",reflexive};
    } else if(aspect!=="perfective"&&pp.present1sg&&pp.present3sg){
      const thirdPlural=stripReflexiveVerbForm(gfSpecialVerb(entry,{person:3,number:"plural",tense:"present"})||principalPartVerb(entry,{person:3,number:"plural",tense:"present"})||"");
      if(thirdPlural.length>1)derived.activePresent={lemma:thirdPlural.slice(0,-1)+"щий",reflexive};
    }
    if(explicit.activePastLemma)derived.activePast={lemma:explicit.activePastLemma,reflexive};
    if(explicit.passivePresentLemma)derived.passivePresent={lemma:explicit.passivePresentLemma,reflexive};
    if(explicit.passivePastLemma||explicit.passivePastFullStem){
      derived.passivePast={
        lemma:explicit.passivePastLemma||explicit.passivePastFullStem+"ый",
        shortForms:explicit.passivePastShortForms||(explicit.passivePastShortStem?{
          masculine:explicit.passivePastShortStem,
          feminine:explicit.passivePastShortStem+"а",
          neuter:explicit.passivePastShortStem+"о",
          plural:explicit.passivePastShortStem+"ы"
        }:null)
      };
    } else if(!special&&pp.transitivity==="transitive"&&Number.isInteger(Number(pp.conjugationType))){
      const ct=Number(pp.conjugationType), infs=pp.infinitiveStem||String(entry.lemma).replace(/(?:ся|сь)$/u,"").replace(/(?:ть|ти|чь)$/u,"");
      const sg1=stripReflexiveVerbForm(pp.present1sg||""), sg3=stripReflexiveVerbForm(pp.present3sg||"");
      const past=gfPastStems(entry,pp);
      if(past){
        const psgm=past.masculine;
        let fullStem,shortStem;
        if([9,11,12,14,15,16].includes(ct)){
          fullStem=psgm.endsWith("л")?psgm.slice(0,-1)+"т":psgm+"т";shortStem=fullStem;
        } else if(ct===4||(ct===5&&/[её]$/u.test(infs))){
          fullStem=sg1+"енн";shortStem=sg1+"ен";
        } else if([7,8].includes(ct)){
          const thirdStem=pp.present3sgStem||stripReflexiveVerbForm(pp.present3sg).replace((pp.conjugation||"I")==="II"?/ишь$|ит$/u:/(?:ешь|ет|ёшь|ёт)$/u,"");
          fullStem=thirdStem+"енн";shortStem=thirdStem+"ен";
        } else if([3,10].includes(ct)){
          fullStem=infs+"т";shortStem=fullStem;
        } else {
          fullStem=infs+"нн";shortStem=infs+"н";
        }
        if(fullStem)derived.passivePast={lemma:fullStem+"ый",shortForms:{
          masculine:shortStem,feminine:shortStem+"а",neuter:shortStem+"о",plural:shortStem+"ы"
        }};
      }
    }
    if(Object.prototype.hasOwnProperty.call(explicit,"gerundImperfective"))derived.gerund.imperfective=typeof explicit.gerundImperfective==="string"?explicit.gerundImperfective:null;
    else if(pp.present1sg&&pp.present3sg){
      const ct=Number(pp.conjugationType||0),infStem=pp.infinitiveStem||String(entry.lemma).replace(/(?:ся|сь)$/u,"").replace(/(?:ть|ти|чь)$/u,"");
      const conjugation=pp.conjugation||"I";
      const stem=conjugation==="II"
        ? stripReflexiveVerbForm(pp.present3sg).replace(/(?:ит|ет|ёт)$/u,"")
        : stripReflexiveVerbForm(pp.present1sg).replace(/[ую]$/u,"");
      const gerund=ct===13?infStem+"я":stem+(/[жшчщ]$/u.test(stem)?"а":"я");
      derived.gerund.imperfective=gerund+(reflexive?"сь":"");
    }
    if(Object.prototype.hasOwnProperty.call(explicit,"gerundPerfective"))derived.gerund.perfective=typeof explicit.gerundPerfective==="string"?explicit.gerundPerfective:null;
    else if(pp.present1sg&&pp.present3sg){
      const pastForm=pp.pastForms?.masculine||pp.past?.masculine||entry.paradigm?.verb?.past?.masculine;
      const pastStem=pastForm?stripReflexiveVerbForm(pastForm):(pp.pastStems?.masculine||gfPastStems(entry,pp)?.masculine);
      if(pastStem)derived.gerund.perfective=(pastStem.endsWith("л")?pastStem.slice(0,-1)+"вши":pastStem+"ши")+(reflexive?"сь":"");
    }
    return derived;
  }

  function inflectPresentActiveParticiple(lemma, features={}) {
    const stem=String(lemma||"").replace(/ий$/u,"");
    if(!stem||stem===lemma)return null;
    const c=features.case||"nominative",n=features.number||"singular",g=features.gender||"masculine",anim=Boolean(features.animate);
    const forms=n==="plural"
      ? {nominative:"ие",genitive:"их",dative:"им",accusative:anim?"их":"ие",instrumental:"ими",prepositional:"их"}
      : g==="feminine"
        ? {nominative:"ая",genitive:"ей",dative:"ей",accusative:"ую",instrumental:"ей",prepositional:"ей"}
        : g==="neuter"
          ? {nominative:"ее",genitive:"его",dative:"ему",accusative:"ее",instrumental:"им",prepositional:"ем"}
          : {nominative:"ий",genitive:"его",dative:"ему",accusative:anim?"его":"ий",instrumental:"им",prepositional:"ем"};
    return forms[c]?stem+forms[c]:null;
  }

  function inflectDerivedVerbForm(entry, kind, features={}) {
    const derived=deriveVerbMorphology(entry);
    if(!derived)return null;
    if(kind==="active-present"&&derived.activePresent){
      const form=inflectPresentActiveParticiple(derived.activePresent.lemma,features);
      return form?(derived.activePresent.reflexive?form+"ся":form):null;
    }
    if(kind==="active-past"&&derived.activePast){
      const form=adjective(derived.activePast.lemma,features);
      return form?(derived.activePast.reflexive?form+"ся":form):null;
    }
    if(kind==="passive-present"&&derived.passivePresent){
      const form=adjective(derived.passivePresent.lemma,features);
      return form?(derived.passivePresent.reflexive?form+"ся":form):null;
    }
    if(kind==="passive-past"&&derived.passivePast){
      if(features.form==="short"||features.short===true){
        const short=derived.passivePast.shortForms;
        return short?.[features.number==="plural"?"plural":features.gender||"masculine"]||null;
      }
      return adjective(derived.passivePast.lemma,features);
    }
    if(kind==="gerund-imperfective")return derived.gerund.imperfective;
    if(kind==="gerund-perfective")return derived.gerund.perfective;
    return null;
  }

  function addDerivedVerbForms(entry, add) {
    const derived=deriveVerbMorphology(entry);
    if(!derived)return;
    for(const [kind,part] of [["active-present",derived.activePresent],["active-past",derived.activePast],["passive-present",derived.passivePresent],["passive-past",derived.passivePast]]){
      if(!part)continue;
      for(const grammaticalCase of CASES)for(const number of ["singular","plural"]){
        const genders=number==="plural"?["masculine"]:["masculine","feminine","neuter"];
        const animacies=grammaticalCase==="accusative"?[false,true]:[false];
        for(const gender of genders)for(const animate of animacies){
          const features={case:grammaticalCase,number,gender,animate};
          const form=inflectDerivedVerbForm(entry,kind,features);
          if(form)add(form,{form:"participle",partOfSpeech:"participle",participleForm:kind,case:grammaticalCase,number,...(number==="singular"?{gender}:{}),...(grammaticalCase==="accusative"?{animate}:{})});
        }
      }
      if(kind==="passive-past")for(const gender of ["masculine","feminine","neuter","plural"]){
        const form=inflectDerivedVerbForm(entry,kind,{form:"short",gender,number:gender==="plural"?"plural":"singular"});
        if(form)add(form,{form:"participle",participleForm:kind,short:true,gender:gender==="plural"?null:gender,number:gender==="plural"?"plural":"singular"});
      }
    }
    for(const aspect of ["imperfective","perfective"]){
      const form=derived.gerund[aspect];
      if(form)add(form,{form:"gerund",partOfSpeech:"gerund",aspect});
    }
  }

  const VERB_STRESS_SCHEMAS = Object.freeze({
    "a/c'": ["A", "C'"], "b/c'": ["B", "C'"], "c/c'": ["B", "C'"],
    "a/b": ["A", "B"], "a/c": ["A", "C"], "b/b": ["B", "B"],
    "b/c": ["B", "C"], "c/b": ["B", "B"], "c/c": ["B", "C"],
    "a": ["A", "A"], "b": ["B", "A"], "c": ["C", "A"]
  });
  function parseVerbStressSchema(value) {
    if (value && typeof value === "object" && ["A", "B", "C"].includes(value.present)) {
      return Object.freeze({ source: value.source || null, present: value.present, past: value.past || "A" });
    }
    const source = String(value || "").toLowerCase().trim();
    const pair = VERB_STRESS_SCHEMAS[source];
    return pair ? Object.freeze({ source, present: pair[0], past: pair[1] }) : null;
  }
  function entryVerbStressSchema(entry) {
    const paradigm = entry?.paradigm || {};
    const verbParadigm = paradigm.verb || {};
    const principal = verbParadigm.principalParts || paradigm.principalParts || {};
    return parseVerbStressSchema(principal.stressSchema || verbParadigm.stressSchema || paradigm.stressSchema || entry?.stressSchema);
  }

  function verb(entry,f) {
    const paradigm=entry.paradigm?.verb;
    const number=f.number||"singular", tense=f.tense||"present";
    const person=Number(f.person||3), personKey=person+"-"+number;
    const lexicalAspect=paradigm?.aspect||paradigm?.principalParts?.aspect||entry.aspect;
    if(tense==="present"&&(entry.lemma==="быть"||paradigm?.principalParts?.specialClass==="byt6"))return person===3&&number==="singular"?"есть":null;
    if(tense==="present"&&lexicalAspect==="perfective"&&!f._futureForm&&f.form!=="imperative"&&f.mood!=="imperative")return null;
    const l=entry.lemma;
    let explicit=null;
    if(f.form==="infinitive"||tense==="infinitive")explicit=paradigm?.infinitive;
    else if(f.form==="imperative"||f.mood==="imperative")explicit=paradigm?.imperative?.[number];
    else if(tense==="past")explicit=paradigm?.past?.[number==="plural"?"plural":f.gender||"masculine"];
    else if(tense==="future")explicit=paradigm?.future?.[personKey];
    else if(tense==="present")explicit=paradigm?.present?.[personKey];
    if(explicit)return explicit;
    const exceptions=entry.exceptions||{};
    for(const [form,meta] of Object.entries(exceptions)){
      const target=meta.features||{};
      const matches=Object.entries(f).every(([key,value])=>{
        if(target[key]===value)return true;
        if(key==="number"&&target.form==="imperative")return (form.endsWith("те")?"plural":"singular")===value;
        return false;
      });
      if(Object.keys(f).length&&matches&&Object.entries(target).every(([key,value])=>f[key]===value))return form;
    }
    if(f.form==="infinitive"||tense==="infinitive")return paradigm?.infinitive||l;
    if(tense==="future"){
      const pp=paradigm?.principalParts||{};
      const aspect=paradigm?.aspect||pp.aspect||entry.aspect;
      if(!["imperfective","perfective"].includes(aspect))return null;
      if(aspect==="imperfective"&&pp.specialClass!=="byt6"){
        const auxiliary={"1-singular":"буду","2-singular":"будешь","3-singular":"будет","1-plural":"будем","2-plural":"будете","3-plural":"будут"}[personKey];
        const infinitive=paradigm?.infinitive||l;
        return auxiliary&&infinitive?auxiliary+" "+infinitive:null;
      }
      const presentFeatures={...f,tense:"present",_futureForm:true};
      const specialFuture=gfSpecialVerb(entry,presentFeatures);
      if(specialFuture)return specialFuture;
      return verb(entry,presentFeatures);
    }
    if(paradigm?.principalParts){
      const special=gfSpecialVerb(entry,f);
      if(special)return special;
      return principalPartVerb(entry,f);
    }
    const reflexive=Boolean(entry.reflexive||/ся$|сь$/u.test(l));
    const stem=norm(entry.presentStem||l.replace(/ся$|сь$|ть$/u,""));
    const past=norm(entry.pastStem||stem);
    if(f.form==="infinitive"||tense==="infinitive")return l;
    if(f.form==="imperative"||f.mood==="imperative"){
      const stressSchema=entryVerbStressSchema(entry);
      const suppliedBase=paradigm?.imperativeBase||entry.imperativeBase;
      const base=norm(suppliedBase||entry.imperativeStem||stem);
      let imperative;
      if(suppliedBase){
        const stress=stressSchema?.present||"A";
        imperative=/[аеёиоуыэюя]$/u.test(base) ? base+"й" : ["B","C"].includes(stress) ? base+"и" : base+"ь";
      } else {
        const ending=entry.verbClass==="ova"?"уй":/[и]$/u.test(base)?"":"й";
        imperative=base+ending;
      }
      imperative+=(number==="plural"?"те":"");
      const reflexiveEnding=number==="plural"||/[и]$/u.test(base)?"сь":"ся";
      return imperative+(reflexive?reflexiveEnding:"");
    }
    if(tense==="past"){
      const ending=number==="plural"?"ли":f.gender==="feminine"?"ла":f.gender==="neuter"?"ло":"л";
      return past+ending+(reflexive?(ending==="л"?"ся":"сь"):"");
    }
    if(tense!=="present"&&tense!=="future")return null;
    const table=entry.verbClass==="ova"
      ?{"1-singular":"ую","2-singular":"уешь","3-singular":"ует","1-plural":"уем","2-plural":"уете","3-plural":"уют"}
      :{"1-singular":"ю","2-singular":"ешь","3-singular":"ет","1-plural":"ем","2-plural":"ете","3-plural":"ют"};
    const ending=table[personKey];if(!ending)return null;
    return stem+ending+(reflexive?((person===1&&number==="singular")||(person===2&&number==="plural")?"сь":"ся"):"");
  }

  function generateForms(entry) {
    if (!entry) return [];
    const forms=new Set([norm(entry.lemma)]);
    if(entry.partOfSpeech==="noun"&&(entry.nounClass||entry.paradigm?.noun)){
      for(const grammaticalCase of CASES)for(const number of ["singular","plural"]){
        const value=noun(entry,{case:grammaticalCase,number});if(value)forms.add(value);
      }
      for(const grammaticalCase of MINOR_CASES)for(const number of ["singular","plural"]){
        const value=noun(entry,{case:grammaticalCase,number});if(value)forms.add(value);
      }
    } else if(entry.partOfSpeech==="pronoun"){
      for(const value of Object.values(entry.paradigm.pronoun))if(typeof value==="string")forms.add(norm(value));
      for(const value of Object.values(entry.paradigm.pronoun.afterPreposition||{}))if(typeof value==="string")forms.add(norm(value));
    } else if(entry.partOfSpeech==="adjective"){
      for(const number of ["singular","plural"]){
        for(const grammaticalCase of CASES){
          const genders=number==="plural"?["masculine"]:["masculine","feminine","neuter"];
          for(const gender of genders){
            const animacies=grammaticalCase==="accusative"?[false,true]:[false];
            for(const animate of animacies){
              const value=adjective(entry.lemma,{case:grammaticalCase,number,gender,animate},entry);
              if(value)forms.add(value);
            }
          }
        }
      }
      for(const form of [entry.paradigm?.adjective?.comparative,entry.paradigm?.adjective?.superlative,entry.comparative,entry.superlative])if(form)forms.add(norm(form));
      const short=entry.paradigm?.adjective?.short||entry.shortForms||{};
      for(const value of Object.values(short))if(typeof value==="string")forms.add(norm(value));
    } else if(entry.partOfSpeech==="adverb"){
      for(const form of entry.paradigm?.adverb?.forms||[entry.lemma])forms.add(norm(form));
    } else if(entry.partOfSpeech==="verb"){
      for(const person of [1,2,3])for(const number of ["singular","plural"]){
        const value=verb(entry,{person,number,tense:"present"});if(value)forms.add(value);
        const future=verb(entry,{person,number,tense:"future"});if(future&&!/\s/u.test(future))forms.add(future);
      }
      for(const gender of ["masculine","feminine","neuter"]){
        const value=verb(entry,{gender,number:"singular",tense:"past"});if(value)forms.add(value);
      }
      const pluralPast=verb(entry,{number:"plural",tense:"past"});if(pluralPast)forms.add(pluralPast);
      for(const number of ["singular","plural"]){
        const value=verb(entry,{number,form:"imperative"});if(value)forms.add(value);
      }
      addDerivedVerbForms(entry,(value)=>forms.add(norm(value)));
    }
    for(const value of Object.keys(entry.exceptions||{}))forms.add(norm(value));
    return [...forms].filter(Boolean);
  }

  function featuresForForm(word,entry) {
    const surface=norm(word), features=[];
    if(entry.partOfSpeech==="noun"&&(entry.nounClass||entry.paradigm?.noun)){
      const stressSchema=entry.paradigm?.noun?.stressSchema??entry.stressSchema;
      const stressFeatures=(grammaticalCase,number)=>stressSchema?{
        stressSchema,stressPosition:nounStressIsEndingStressed(stressSchema,number,grammaticalCase)?"ending":"stem"
      }:{};
      for(const grammaticalCase of CASES)for(const number of ["singular","plural"]){
        const forms=[noun(entry,{case:grammaticalCase,number}),...(entry.paradigm?.noun?.variants?.[number]?.[grammaticalCase]||[])];
        if(forms.some(form=>form&&norm(form)===surface))
          features.push({gender:entry.gender||"masculine",number,case:grammaticalCase,cases:[grammaticalCase],animate:Boolean(entry.animate),...stressFeatures(grammaticalCase,number)});
      }
      for(const grammaticalCase of MINOR_CASES)for(const number of ["singular","plural"]){
        if(noun(entry,{case:grammaticalCase,number})===surface)
          features.push({gender:entry.gender||"masculine",number,case:grammaticalCase,cases:[grammaticalCase],animate:Boolean(entry.animate),...(entry.paradigm?.noun?.minorStress?.[grammaticalCase]?.[number] ? {stressPosition:entry.paradigm.noun.minorStress[grammaticalCase][number]} : {})});
      }
    } else if(entry.partOfSpeech==="pronoun"){
      for(const [grammaticalCase,value] of Object.entries(entry.paradigm?.pronoun||{}))if(grammaticalCase!=="afterPreposition"&&norm(value)===surface)features.push({partOfSpeech:"pronoun",case:grammaticalCase,person:entry.person,number:entry.number,gender:entry.gender});
      for(const [grammaticalCase,value] of Object.entries(entry.paradigm?.pronoun?.afterPreposition||{}))if(norm(value)===surface)features.push({partOfSpeech:"pronoun",case:grammaticalCase,person:entry.person,number:entry.number,gender:entry.gender,afterPreposition:true});
    } else if(entry.partOfSpeech==="adjective"){
      for(const grammaticalCase of CASES){
        for(const number of ["singular","plural"]){
          const genders=number==="plural"?["masculine"]:["masculine","feminine","neuter"];
          for(const gender of genders){
            const animacies=grammaticalCase==="accusative"?[false,true]:[false];
            for(const animate of animacies){
              const candidate=adjective(entry.lemma,{case:grammaticalCase,number,gender,animate},entry);
              if(candidate===surface)features.push({case:grammaticalCase,number,gender:number==="plural"?null:gender,partOfSpeech:"adjective",...(grammaticalCase==="accusative"?{animate}:{})});
            }
          }
        }
      }
      const comparative=adjectiveComparative(entry);
      const superlative=entry.paradigm?.adjective?.superlative||entry.superlative;
      if(comparative&&norm(comparative)===surface)features.push({degree:"comparative",partOfSpeech:"adjective"});
      if(superlative&&norm(superlative)===surface)features.push({degree:"superlative",partOfSpeech:"adjective"});
      const short=entry.paradigm?.adjective?.short||entry.shortForms||{};
      for(const [gender,value] of Object.entries(short))if(norm(value)===surface)features.push({form:"short",gender:gender==="plural"?null:gender,number:gender==="plural"?"plural":"singular",partOfSpeech:"adjective"});
      const derivedAdverb=deriveAdverbFromAdjective(entry);
      if(derivedAdverb&&norm(derivedAdverb.lemma)===surface)features.push({partOfSpeech:"adverb",form:"positive",derivation:derivedAdverb.derivation,derivedFrom:entry.lemma});
    } else if(entry.partOfSpeech==="preposition"){
      if(surface===norm(entry.lemma))features.push({partOfSpeech:"preposition",form:"invariant",cases:[...(entry.paradigm?.preposition?.cases||[])]});
    } else if(entry.partOfSpeech==="verb"){
      const reflexive=Boolean(entry.reflexive||/(?:ся|сь)$/u.test(entry.lemma));
      for(const person of [1,2,3])for(const number of ["singular","plural"]){
        if(norm(verb(entry,{person,number,tense:"present",reflexive}))===surface)features.push({person,number,tense:"present"});
      }
      for(const gender of ["masculine","feminine","neuter"]){
        if(norm(verb(entry,{gender,number:"singular",tense:"past",reflexive}))===surface)features.push({gender,number:"singular",tense:"past"});
      }
      for(const person of [1,2,3])for(const number of ["singular","plural"]){
        if(norm(verb(entry,{person,number,tense:"future",reflexive}))===surface)features.push({person,number,tense:"future"});
      }
      if(norm(verb(entry,{number:"plural",tense:"past",reflexive}))===surface)features.push({number:"plural",tense:"past"});
      for(const number of ["singular","plural"]){
        if(norm(verb(entry,{number,form:"imperative",reflexive}))===surface)features.push({number,form:"imperative"});
      }
      if(surface===norm(entry.lemma))features.push({form:"infinitive",reflexive});
      addDerivedVerbForms(entry,(candidate,derivedFeatures)=>{if(norm(candidate)===surface)features.push(derivedFeatures);});
    }
    if(entry.partOfSpeech==="verb"){
      const stressSchema=entryVerbStressSchema(entry);
      if(stressSchema)for(const item of features)item.stressSchema=stressSchema;
    }
    const exception=entry.exceptions?.[surface];
    if(exception?.features){
      const exceptionFeatures={...exception.features};
      if(exceptionFeatures.form==="imperative"&&!exceptionFeatures.number)
        exceptionFeatures.number=surface.endsWith("те")?"plural":"singular";
      features.push(exceptionFeatures);
    }
    if(!features.length&&surface===norm(entry.lemma)&&entry.partOfSpeech==="noun")
      features.push({gender:entry.gender||"masculine",number:"singular",case:"nominative",cases:["nominative"]});
    if(!features.length)return {};
    const merged={};
    for(const item of features)Object.assign(merged,item);
    const cases=[...new Set(features.flatMap(item=>item.cases|| (item.case?[item.case]:[])))];
    const numbers=[...new Set(features.map(item=>item.number).filter(Boolean))];
    const genders=[...new Set(features.map(item=>item.gender).filter(Boolean))];
    const animacies=[...new Set(features.map(item=>item.animate).filter(value=>typeof value==="boolean"))];
    if(cases.length){merged.cases=cases;if(cases.length===1)merged.case=cases[0];else delete merged.case;}
    if(numbers.length>1){merged.numbers=numbers;delete merged.number;}
    if(genders.length>1){merged.genders=genders;delete merged.gender;}
    if(animacies.length>1){merged.animacies=animacies;delete merged.animate;}
    else if(animacies.length===1)merged.animate=animacies[0];
    if(features.length>1||animacies.length>1)merged.ambiguous=true;
    return merged;
  }

  function form(entry,features={}) {
    if(entry.partOfSpeech==="noun") return noun(entry,features);
    if(entry.partOfSpeech==="pronoun"){
      const p=entry.paradigm?.pronoun||{},c=features.case||"nominative";
      return (features.afterPreposition?p.afterPreposition?.[c]:null)||p[c]||(c==="nominative"?entry.lemma:null);
    }
    if(entry.partOfSpeech==="verb"){
      if(features.form==="participle"&&["active-present","active-past","passive-present","passive-past"].includes(features.participleForm))
        return inflectDerivedVerbForm(entry,features.participleForm,features);
      return verb(entry,features);
    }
    if(entry.partOfSpeech==="adjective") {
      if(features.partOfSpeech==="adverb"||features.form==="adverb")return deriveAdverbFromAdjective(entry)?.lemma||null;
      return adjective(entry.lemma,features,entry);
    }
    if(entry.partOfSpeech==="interjection"||entry.partOfSpeech==="preposition") return entry.lemma;
    return (features.case||"nominative")==="nominative"?entry.lemma:null;
  }

  function deriveAdverbFromAdjective(entry) {
    if(entry?.partOfSpeech!=="adjective"||entry.paradigm?.adjective?.adverbDerivable!==true)return null;
    const short=entry.paradigm?.adjective?.short||entry.shortForms||{};
    const form=short.neuter;
    return typeof form==="string"&&form.trim()?{lemma:norm(form),partOfSpeech:"adverb",sourceLemma:entry.lemma,derivation:"adjective-short-neuter"}:null;
  }

  async function inflect(lemma,features={}) {
    const data=await lexicon(), entry=getEntry(data,lemma);
    if(entry)return form(entry,features);
    if(features.partOfSpeech==="adjective")return adjective(norm(lemma),features);
    return null;
  }

  async function analyzeWord(word) {
    const data=await lexicon(), surface=norm(word), results=[];
    for(const entry of entriesFor(data)){
      const analyses=new Map();
      const add=(form,features={})=>{
        if(!form)return;
        const key=norm(form);
        const current=analyses.get(key)||{}, merged={...current,...features};
        const caseOrder=["genitive","dative","prepositional","nominative","accusative","instrumental"];
        const numberOrder=["singular","plural"];
        const cases=[...new Set([...(current.cases||[]),...(features.cases||[]),...(features.case?[features.case]:[])])].sort((a,b)=>caseOrder.indexOf(a)-caseOrder.indexOf(b));
        const numbers=[...new Set([...(current.numbers||[]),...(current.number?[current.number]:[]),...(features.numbers||[]),...(features.number?[features.number]:[])])].sort((a,b)=>numberOrder.indexOf(a)-numberOrder.indexOf(b));
        if(cases.length){merged.cases=cases;if(cases.length===1)merged.case=cases[0];else delete merged.case;}
        if(numbers.length>1){merged.numbers=numbers;delete merged.number;merged.ambiguous=true;}
        else if(numbers.length===1)merged.number=numbers[0];
        const genders=[...new Set([...(current.genders||[]),...(current.gender?[current.gender]:[]),...(features.genders||[]),...(features.gender?[features.gender]:[])])];
        if(genders.length>1){merged.genders=genders;delete merged.gender;merged.ambiguous=true;}
        else if(genders.length===1)merged.gender=genders[0];
        const animacies=[...new Set([...(current.animacies||[]),...(typeof current.animate==="boolean"?[current.animate]:[]),...(features.animacies||[]),...(typeof features.animate==="boolean"?[features.animate]:[])])];
        if(animacies.length>1){merged.animacies=animacies;delete merged.animate;merged.ambiguous=true;}
        else if(animacies.length===1)merged.animate=animacies[0];
        if(cases.length>1||numbers.length>1||genders.length>1||animacies.length>1)merged.ambiguous=true;
        analyses.set(key,merged);
      };
      add(entry.lemma,entry.partOfSpeech==="noun"?{gender:entry.gender||"masculine",number:"singular",case:"nominative",cases:["nominative"],animate:Boolean(entry.animate)}:{});
      if(entry.partOfSpeech==="preposition")add(entry.lemma,{partOfSpeech:"preposition",form:"invariant",cases:[...(entry.paradigm?.preposition?.cases||[])]});
      if(entry.partOfSpeech==="noun"&&(entry.nounClass||entry.paradigm?.noun)){
        for(const grammaticalCase of CASES)for(const number of ["singular","plural"]){
          const form=noun(entry,{case:grammaticalCase,number});
          add(form,{gender:entry.gender||"masculine",number,case:grammaticalCase,cases:[grammaticalCase],animate:Boolean(entry.animate)});
        }
        for(const grammaticalCase of MINOR_CASES)for(const number of ["singular","plural"]){
          const form=noun(entry,{case:grammaticalCase,number});
          add(form,{gender:entry.gender||"masculine",number,case:grammaticalCase,cases:[grammaticalCase],animate:Boolean(entry.animate)});
        }
      }
      if(entry.partOfSpeech==="pronoun"){
        for(const [grammaticalCase,value] of Object.entries(entry.paradigm?.pronoun||{}))if(grammaticalCase!=="afterPreposition")add(value,{partOfSpeech:"pronoun",case:grammaticalCase,person:entry.person,number:entry.number,gender:entry.gender});
        for(const [grammaticalCase,value] of Object.entries(entry.paradigm?.pronoun?.afterPreposition||{}))add(value,{partOfSpeech:"pronoun",case:grammaticalCase,person:entry.person,number:entry.number,gender:entry.gender,afterPreposition:true});
      }
      if(entry.partOfSpeech==="adjective"){
        for(const grammaticalCase of CASES){
          for(const number of ["singular","plural"]){
            const genders=number==="plural"?["masculine"]:["masculine","feminine","neuter"];
            for(const gender of genders){
              const animacies=grammaticalCase==="accusative"?[false,true]:[false];
              for(const animate of animacies){
                const form=adjective(entry.lemma,{case:grammaticalCase,number,gender,animate},entry);
                add(form,{partOfSpeech:"adjective",case:grammaticalCase,number,...(number==="singular"?{gender}:{}),...(grammaticalCase==="accusative"?{animate}:{})});
              }
            }
          }
        }
        const comparative=adjectiveComparative(entry);
        const superlative=entry.paradigm?.adjective?.superlative||entry.superlative;
        if(comparative)add(comparative,{partOfSpeech:"adjective",degree:"comparative"});
        if(superlative)add(superlative,{partOfSpeech:"adjective",degree:"superlative"});
        const short=entry.paradigm?.adjective?.short||entry.shortForms||{};
        for(const [gender,value] of Object.entries(short))add(value,{partOfSpeech:"adjective",form:"short",...(gender==="plural"?{number:"plural"}:{number:"singular",gender})});
      }
      if(entry.partOfSpeech==="interjection"){
        for(const form of entry.paradigm?.interjection?.forms||[entry.lemma]){
          add(form,{partOfSpeech:"interjection",form:"invariant"});
        }
      }
      if(entry.partOfSpeech==="adverb"){
        for(const form of entry.paradigm?.adverb?.forms||[entry.lemma]){
          add(form,{partOfSpeech:"adverb",form:"invariant"});
        }
      }
      if(entry.partOfSpeech==="verb"){
        const reflexive=Boolean(entry.reflexive||/(?:ся|сь)$/u.test(entry.lemma));
        for(const person of [1,2,3])for(const number of ["singular","plural"]){
          const form=verb(entry,{person,number,tense:"present",reflexive});
          add(form,{person,number,tense:"present"});
          const future=verb(entry,{person,number,tense:"future",reflexive});
          if(future&&!/\s/u.test(future))add(future,{person,number,tense:"future"});
        }
        for(const gender of ["masculine","feminine","neuter"]){
          const form=verb(entry,{gender,number:"singular",tense:"past",reflexive});
          add(form,{gender,number:"singular",tense:"past"});
        }
        const pluralPast=verb(entry,{number:"plural",tense:"past",reflexive});
        add(pluralPast,{number:"plural",tense:"past"});
        for(const number of ["singular","plural"]){
          const form=verb(entry,{number,form:"imperative",reflexive});
          add(form,{number,form:"imperative"});
        }
        add(entry.lemma,{form:"infinitive",reflexive});
        addDerivedVerbForms(entry,add);
      }
      for(const [exceptionForm,meta] of Object.entries(entry.exceptions||{})){
        add(exceptionForm,meta.features||{});
      }
      if(!analyses.has(surface))continue;
      results.push({
        word:surface,lemma:entry.lemma,partOfSpeech:entry.partOfSpeech,
        category:entry.category||"general",features:analyses.get(surface)
      });
      if(entry.partOfSpeech==="adjective"){
        const derivedAdverb=deriveAdverbFromAdjective(entry);
        if(derivedAdverb&&norm(derivedAdverb.lemma)===surface)results.push({
          word:surface,lemma:entry.lemma,partOfSpeech:"adverb",category:"derived-adverb",
          features:{partOfSpeech:"adverb",form:"positive",derivation:derivedAdverb.derivation,derivedFrom:entry.lemma}
        });
      }
    }
    return results;
  }

  async function analyzeText(value){
    const source=String(value||""), matches=[...source.matchAll(/[а-яёa-z0-9-]+/giu)];
    const tokens=await Promise.all(matches.map(async match=>{
      const surface=norm(match[0]),analyses=await analyzeWord(surface),lemmas=[...new Set(analyses.map(x=>x.lemma))];
      const lemma=lemmas.length===1?lemmas[0]:surface;
      return {surface,lemma,normalized:lemma,analyses,ambiguous:lemmas.length>1};
    }));
    let normalizedText="",cursor=0;
    for(let i=0;i<matches.length;i++){const m=matches[i];normalizedText+=source.slice(cursor,m.index)+tokens[i].lemma;cursor=m.index+m[0].length;}
    return {originalText:source,normalizedText:normalizedText+source.slice(cursor),tokens};
  }

  async function realizePhrase(parts=[]){
    const data=await lexicon(),items=parts.map(x=>({...x,lemma:norm(x.lemma)}));
    return items.map(part=>{
      const entry=getEntry(data,part.lemma);
      let f={...(part.features||{})};
      if(!entry&&part.partOfSpeech!=="adjective")return part.lemma;
      const target=part.agreeWith!==undefined
        ? items[Number(part.agreeWith)]
        : (part.partOfSpeech==="adjective"||part.partOfSpeech==="participle")
          ? items.find(x=>x.partOfSpeech==="noun")
          : null;
      if(target)f={...(target.features||{}),...f};
      if(target&&target.partOfSpeech==="noun"&&(part.partOfSpeech==="adjective"||part.partOfSpeech==="participle")){
        const nounEntry=getEntry(data,target.lemma);
        f={gender:nounEntry?.gender||target.features?.gender||"masculine",number:target.features?.number||"singular",case:target.features?.case||"nominative",animate:Boolean(nounEntry?.animate),...(target.features||{}),...f};
      }
      if(part.partOfSpeech==="participle"){
        if(!entry||entry.partOfSpeech!=="verb")return part.lemma;
        f={...f,form:"participle",participleForm:part.participleForm||f.participleForm};
      }
      return (entry?form(entry,f):adjective(part.lemma,f))||part.lemma;
    }).join(" ");
  }


  const COUNT_ONES = {
    masculine:["","один","два","три","четыре","пять","шесть","семь","восемь","девять"],
    feminine:["","одна","две","три","четыре","пять","шесть","семь","восемь","девять"],
    neuter:["","одно","два","три","четыре","пять","шесть","семь","восемь","девять"]
  };
  const COUNT_TEENS=["десять","одиннадцать","двенадцать","тринадцать","четырнадцать","пятнадцать","шестнадцать","семнадцать","восемнадцать","девятнадцать"];
  const COUNT_TENS=["","","двадцать","тридцать","сорок","пятьдесят","шестьдесят","семьдесят","восемьдесят","девяносто"];
  const COUNT_HUNDREDS=["","сто","двести","триста","четыреста","пятьсот","шестьсот","семьсот","восемьсот","девятьсот"];

  function countWords(value, gender) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 999) return null;
    if (value === 0) return "ноль";
    const words=[];
    const hundreds=Math.floor(value/100), rest=value%100;
    if(hundreds)words.push(COUNT_HUNDREDS[hundreds]);
    if(rest>=10&&rest<=19) words.push(COUNT_TEENS[rest-10]);
    else {
      const tens=Math.floor(rest/10), ones=rest%10;
      if(tens)words.push(COUNT_TENS[tens]);
      if(ones)words.push(COUNT_ONES[gender]?.[ones]||COUNT_ONES.masculine[ones]);
    }
    return words.join(" ");
  }

  async function realizeCountedNoun(lemma, count, options={}) {
    const data=await lexicon(), entry=getEntry(data,lemma);
    if(!entry||entry.partOfSpeech!=="noun"||(!entry.nounClass&&!entry.paradigm?.noun)) return null;
    const numeric=Number(count);
    if(!Number.isSafeInteger(numeric)||numeric<0||numeric>999)return null;
    const gender=entry.gender||"masculine";
    const lastTwo=numeric%100, lastOne=numeric%10;
    const singular=lastOne===1&&lastTwo!==11;
    const genitiveSingular=!singular&&lastOne>=2&&lastOne<=4&&!(lastTwo>=12&&lastTwo<=14);
    const nounNumber=singular?"singular":genitiveSingular?"singular":"plural";
    const nounCase=singular?"nominative":"genitive";
    const nounForm=noun(entry,{number:nounNumber,case:nounCase});
    if(!nounForm)return null;
    const numeral=countWords(numeric,gender);
    if(!numeral)return null;
    const parts=[numeral];
    if(options.adjective){
      const adjectiveLemma=norm(options.adjective);
      const adjectiveCase=singular?"nominative":genitiveSingular&&gender==="feminine"?"nominative":"genitive";
      const adjectiveFeatures=singular
        ? {number:"singular",case:"nominative",gender,animate:Boolean(entry.animate)}
        : {number:"plural",case:adjectiveCase,gender,animate:Boolean(entry.animate)};
      const adjectiveForm=adjective(adjectiveLemma,adjectiveFeatures);
      if(!adjectiveForm)return null;
      parts.push(adjectiveForm);
    }
    parts.push(nounForm);
    return parts.join(" ");
  }


  // Shared input contract for the active sentence parser. This stage supplies
  // token boundaries and lexical readings; syntaxParser owns sentence parsing.
  function tokenizeForAnalysis(value) {
    const source=String(value||"");
    const pattern=/[а-яёa-z0-9]+(?:[-'][а-яёa-z0-9]+)*|,/giu;
    const tokens=[];
    let match;
    while((match=pattern.exec(source))){
      const surface=match[0];
      tokens.push({
        index:tokens.length,
        surface,
        normalized:norm(surface),
        start:match.index,
        end:match.index+surface.length,
        precedingText:source.slice(tokens.length?tokens[tokens.length-1].end:0,match.index)
      });
    }
    return {source,tokens};
  }

  async function analyzeSentence(value,options={}) {
    const {source,tokens}=tokenizeForAnalysis(value);
    const analyzed=await Promise.all(tokens.map(async token=>{
      // Digit sequences are numeric literals, not missing dictionary words.
      // Preserve their exact surface (including leading zeroes) for coordinate parsing.
      const readings=/^\d+$/u.test(token.surface)
        ? [{word:token.surface,lemma:token.surface,partOfSpeech:"numeral",category:"numeric-literal",
            features:{literal:token.surface}}]
        : token.surface===","?[]:await analyzeWord(token.normalized);
      return {
        ...token,
        readings,
        unknown:token.surface!==","&&readings.length===0,
        ambiguous:readings.length>1
      };
    }));
    const lattice={
      type:"LexicalLattice",
      version:1,
      source,
      tokens:analyzed.map(token=>({
        index:token.index,
        span:{start:token.start,end:token.end},
        surface:token.surface,
        normalized:token.normalized,
        candidates:token.readings.map((reading,index)=>({
          id:token.index+":"+index,
          lemma:reading.lemma,
          partOfSpeech:reading.partOfSpeech,
          category:reading.category,
          features:{...reading.features}
        }))
      }))
    };
    // Parsing is explicit when requested; never silently downgrade to lexical-only.
    const parser=root.syntaxParser;
    let syntax=null;
    if(options.parse===true){
      syntax=typeof parser?.parse==="function"
        ? await parser.parse(lattice,options)
        : {type:"SyntaxParse",version:1,status:"unparsed",parses:[],
            diagnostics:["syntax-parser-unavailable"],latticeVersion:lattice.version};
    }
    return {
      type:"SentenceAnalysis",
      version:1,
      source,
      tokens:analyzed,
      lattice,
      syntax,
      status:syntax?.status==="parsed"?"parsed":syntax?"syntax-"+syntax.status:"lexical-analysis-only"
    };
  }
  root.morphologyEngine=Object.freeze({loadLexicon:lexicon,inflect,generateForms,featuresForForm,parseVerbStressSchema,getVerbStressSchema:async lemma=>entryVerbStressSchema(getEntry(await lexicon(),lemma)),analyzeWord,analyzeText,tokenizeForAnalysis,analyzeSentence,realizePhrase,realizeCountedNoun,createNounEntry,createPronounEntry,createAdjectiveEntry,createVerbEntry,validateLexicalEntry,registerLexicalEntry,unregisterLexicalEntry,deriveVerbMorphology:async lemma=>deriveVerbMorphology(getEntry(await lexicon(),lemma)),inflectDerivedVerbForm:async(lemma,kind,features={})=>{const entry=getEntry(await lexicon(),lemma);return entry?inflectDerivedVerbForm(entry,kind,features):null;},getLexicalEntry:async (lemma,partOfSpeech=null)=>getEntry(await lexicon(),lemma,partOfSpeech),getLexicalEntries,deriveAdverbFromAdjective:async lemma=>deriveAdverbFromAdjective(getEntry(await lexicon(),lemma))});
})();