/*
 * Генерация форм и морфологическая инфлексия.
 * Объединяет paradigms разных частей речи, feature extraction
 * и публичный inflect pipeline; анализ отдельного слова остаётся отдельно.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createMorphologyFormGenerator({
    CASES,MINOR_CASES,norm,lexicon,getEntry,noun,adjective,
    nounStressIsEndingStressed,adjectiveComparative,verb,
    inflectDerivedVerbForm,entryVerbStressSchema,addDerivedVerbForms
  }={}) {
    if(!Array.isArray(CASES)||!Array.isArray(MINOR_CASES)||typeof norm!=="function"
      ||typeof lexicon!=="function"||typeof getEntry!=="function"
      ||typeof noun!=="function"||typeof adjective!=="function"
      ||typeof nounStressIsEndingStressed!=="function"||typeof adjectiveComparative!=="function"
      ||typeof verb!=="function"||typeof inflectDerivedVerbForm!=="function"
      ||typeof entryVerbStressSchema!=="function"||typeof addDerivedVerbForms!=="function") {
      throw new Error("Morphology form generator dependencies are incomplete.");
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
        merged.variants=features.filter((item,index,all)=>
          all.findIndex(candidate=>JSON.stringify(candidate)===JSON.stringify(item))===index
        ).map(item=>({...item}));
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
    

    return Object.freeze({generateForms,featuresForForm,form,deriveAdverbFromAdjective,inflect});
  }
  root.MorphologyFormGenerator = Object.freeze({create:createMorphologyFormGenerator});
})();
