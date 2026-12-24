/*
 * Морфологический анализ отдельного слова.
 * Перебирает lexical entries, агрегирует совместимые грамматические признаки
 * и сохраняет альтернативы как морфологические, не семантические.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createMorphologyWordAnalysis({
    lexicon,entriesFor,norm,CASES,MINOR_CASES,noun,adjective,
    adjectiveComparative,verb,addDerivedVerbForms,deriveAdverbFromAdjective,getPrepositionCases
  }={}) {
    if(typeof lexicon!=="function"||typeof entriesFor!=="function"||typeof norm!=="function"
      ||!Array.isArray(CASES)||!Array.isArray(MINOR_CASES)||typeof noun!=="function"
      ||typeof adjective!=="function"||typeof adjectiveComparative!=="function"
      ||typeof verb!=="function"||typeof addDerivedVerbForms!=="function"
      ||typeof deriveAdverbFromAdjective!=="function"||typeof getPrepositionCases!=="function") {
      throw new Error("Morphology word analysis dependencies are incomplete.");
    }

      async function analyzeWord(word) {
        const data=await lexicon(), surface=norm(word), results=[];
        for(const entry of entriesFor(data)){
          // Preposition government is relevant only when this invariant lexical entry
          // can match the surface currently being analyzed. Do not validate every
          // dictionary preposition while analyzing an unrelated word.
          if(entry.partOfSpeech==="preposition"&&norm(entry.lemma)!==surface)continue;
          const analyses=new Map();
          const add=(form,features={})=>{
            if(!form)return;
            const key=norm(form);
            const current=analyses.get(key)||{}, merged={...current,...features};
            // Preserve each correlated feature bundle; aggregate fields below are
            // compatibility metadata and must not be used to infer feature pairings.
            const variant={...features};
            delete variant.variants;
            const variants=[...(current.variants||[]),variant]
              .filter((item,index,all)=>all.findIndex(candidate=>JSON.stringify(candidate)===JSON.stringify(item))===index);
            merged.variants=variants;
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
          if(entry.partOfSpeech==="preposition"){
            const cases=getPrepositionCases(entry.lemma);
            if(!Array.isArray(cases)||!cases.length)throw new Error("Grammar-owned preposition government is missing: "+entry.lemma);
            add(entry.lemma,{partOfSpeech:"preposition",form:"invariant",cases:[...cases]});
          }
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
    

    return Object.freeze({analyzeWord});
  }
  root.MorphologyWordAnalysis = Object.freeze({create:createMorphologyWordAnalysis});
})();
