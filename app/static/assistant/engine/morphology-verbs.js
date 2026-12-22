/*
 * Русская глагольная морфология.
 * Владеет principal parts, специальными классами спряжения,
 * стрессовыми схемами, производными формами и participles.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createMorphologyVerbs({norm,CASES,adjective}={}) {
    if(typeof norm!=="function"||!Array.isArray(CASES)||typeof adjective!=="function") {
      throw new Error("Verb morphology dependencies are incomplete.");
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
    

    return Object.freeze({
      verb,deriveVerbMorphology,inflectDerivedVerbForm,parseVerbStressSchema,
      entryVerbStressSchema,addDerivedVerbForms
    });
  }
  root.MorphologyVerbs = Object.freeze({create:createMorphologyVerbs});
})();
