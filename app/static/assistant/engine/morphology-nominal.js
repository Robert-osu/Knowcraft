/*
 * Именное и адъективное словоизменение.
 * Содержит noun stem/stress rules, падежно-числовые парадигмы
 * и полные/краткие/сравнительные формы прилагательных.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createMorphologyNominal({CASES,MINOR_CASES,NOUN_STRESS_FORMS,norm}={}) {
    if(!Array.isArray(CASES)||!Array.isArray(MINOR_CASES)||!NOUN_STRESS_FORMS||typeof norm!=="function") {
      throw new Error("Nominal morphology dependencies are incomplete.");
    }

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

    return Object.freeze({noun,adjective,nounStressIsEndingStressed,adjectiveComparative});
  }
  root.MorphologyNominal = Object.freeze({create:createMorphologyNominal});
})();
