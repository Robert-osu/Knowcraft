// TODO(audit 2026-12-21): Несколько морфологических разборов не равны смысловой
// неоднозначности. Сохранять кандидатов для контекстного разрешения в semantic-core.

(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const morphologyLexicon = root.MorphologyLexicon?.create({
    fetcher: (...args) => fetch(...args)
  });
  if (!morphologyLexicon) throw new Error("Morphology lexicon module is unavailable.");
  const {
    CASES, MINOR_CASES, norm, lexicon, getEntry, entriesFor, getLexicalEntries,
    inferNounClass, validateLexicalEntry, createNounEntry, createPronounEntry,
    createAdjectiveEntry, createVerbEntry, registerLexicalEntry, unregisterLexicalEntry,
    NOUN_STRESS_FORMS
  } = morphologyLexicon;

  const morphologyNominal = root.MorphologyNominal?.create({
    CASES, MINOR_CASES, NOUN_STRESS_FORMS, norm
  });
  if (!morphologyNominal) throw new Error("Nominal morphology module is unavailable.");
  const { noun, adjective } = morphologyNominal;
  const morphologyVerbs = root.MorphologyVerbs?.create({ norm, CASES, adjective });
  if (!morphologyVerbs) throw new Error("Verb morphology module is unavailable.");
  const {
    verb, deriveVerbMorphology, inflectDerivedVerbForm, parseVerbStressSchema,
    entryVerbStressSchema, addDerivedVerbForms
  } = morphologyVerbs;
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