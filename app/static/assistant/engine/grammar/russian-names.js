(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  // Proper names and named locations are a separate grammar domain.
  // Dependencies are injected by russian-grammar; no duplicate grammar state.
  root.createRussianGrammarNames = function createRussianGrammarNames({
    node, CASES, normalizeFeatures, mkPrep
  }) {
      function nameForms(text, forms) {
        if(forms!==undefined&&(!forms||typeof forms!=="object"||Array.isArray(forms)||Object.entries(forms).some(([grammaticalCase,value])=>!CASES.includes(grammaticalCase)||typeof value!=="string"||!value.trim())))return null;
        return Object.freeze({ ...(forms || {}), nominative: forms?.nominative || String(text) });
      }
      function inferGivenNameForms(text, sex) {
        const value=String(text||""),lower=value.toLocaleLowerCase("ru"),forms={};
        const put=(genitive,dative,accusative,instrumental,prepositional)=>Object.assign(forms,{genitive,dative,accusative,instrumental,prepositional});
        if(sex==="male"){
          const irregulars={
            "павел":{genitive:"Павла",dative:"Павлу",accusative:"Павла",instrumental:"Павлом",prepositional:"Павле"},
            "лев":{genitive:"Льва",dative:"Льву",accusative:"Льва",instrumental:"Львом",prepositional:"Льве"},
            "пётр":{genitive:"Петра",dative:"Петру",accusative:"Петра",instrumental:"Петром",prepositional:"Петре"}
          };
          if(irregulars[lower])return irregulars[lower];
          if(lower.endsWith("ий")){
            const stem=value.slice(0,-2);put(stem+"ия",stem+"ию",stem+"ия",stem+"ием",stem+"ии");
          }else if(/(?:ей|ай|яй)$/u.test(lower)){
            const stem=value.slice(0,-1);put(stem+"я",stem+"ю",stem+"я",stem+"ем",stem+"е");
          }else if(lower.endsWith("ь")){
            const stem=value.slice(0,-1);put(stem+"я",stem+"ю",stem+"я",stem+"ем",stem+"е");
          }else if(lower.endsWith("а")){
            const stem=value.slice(0,-1),soft=/[гкхжчшщ]$/iu.test(stem),ending=/[жчшщ]$/iu.test(stem)?"ей":"ой";
            put(stem+(soft?"и":"ы"),stem+"е",stem+"у",stem+ending,stem+"е");
          }else if(lower.endsWith("я")){
            const stem=value.slice(0,-1);put(stem+"и",stem+"е",stem+"ю",stem+"ёй",stem+"е");
          }else if(/(?:ич|ыч)$/u.test(lower)){
            put(value+"а",value+"у",value+"а",value+"ем",value+"е");
          }else if(/[бвгджзйклмнпрстфхцчшщ]$/iu.test(lower)){
            put(value+"а",value+"у",value+"а",value+"ом",value+"е");
          }
        }else{
          if(lower.endsWith("ия")){
            const stem=value.slice(0,-2);put(stem+"ии",stem+"ии",stem+"ию",stem+"ией",stem+"ии");
          }else if(lower.endsWith("я")){
            const stem=value.slice(0,-1);put(stem+"и",stem+"е",stem+"ю",stem+"ей",stem+"е");
          }else if(lower.endsWith("а")){
            const stem=value.slice(0,-1),soft=/[гкхжчшщ]$/iu.test(stem),ending=/[жчшщ]$/iu.test(stem)?"ей":"ой";
            put(stem+(soft?"и":"ы"),stem+"е",stem+"у",stem+ending,stem+"е");
          }else if(lower.endsWith("ь")){
            const stem=value.slice(0,-1);put(stem+"и",stem+"и",value,stem+"ью",stem+"и");
          }
        }
        return forms;
      }
      function surnameFormsForSuffix(stem, masculineSuffix, feminineSuffix, pluralSuffix, masculineCase, feminineCase) {
        const male={nominative:stem+masculineSuffix,genitive:masculineCase.genitive,dative:masculineCase.dative,accusative:masculineCase.accusative,instrumental:masculineCase.instrumental,prepositional:masculineCase.prepositional};
        const female={nominative:stem+feminineSuffix,genitive:feminineCase.genitive,dative:feminineCase.dative,accusative:feminineCase.accusative,instrumental:feminineCase.instrumental,prepositional:feminineCase.prepositional};
        const plural={nominative:stem+pluralSuffix,genitive:stem+"ых",dative:stem+"ым",accusative:stem+"ых",instrumental:stem+"ыми",prepositional:stem+"ых"};
        return{male,female,plural};
      }
      function inferSurnameForms(text) {
        const value=String(text||""),lower=value.toLocaleLowerCase("ru");
        if(/(?:ко|енко|их|ых)$/u.test(lower))return{male:{},female:{},plural:{}};
        if(/(?:ова|ева|ина|ына)$/u.test(lower)){
          const stem=value.slice(0,-1);
          const female={nominative:value,genitive:stem+"ой",dative:stem+"ой",accusative:stem+"у",instrumental:stem+"ой",prepositional:stem+"ой"};
          const plural={nominative:stem+"ы",genitive:stem+"ых",dative:stem+"ым",accusative:stem+"ых",instrumental:stem+"ыми",prepositional:stem+"ых"};
          return{male:{},female,plural};
        }
        if(/(?:ая|яя)$/u.test(lower)){
          const soft=lower.endsWith("яя"),stem=value.slice(0,-2);
          const female=soft
            ? {nominative:value,genitive:stem+"ей",dative:stem+"ей",accusative:stem+"юю",instrumental:stem+"ей",prepositional:stem+"ей"}
            : {nominative:value,genitive:stem+"ой",dative:stem+"ой",accusative:stem+"ую",instrumental:stem+"ой",prepositional:stem+"ой"};
          const plural={nominative:stem+(soft?"ие":"ые"),genitive:stem+(soft?"их":"ых"),dative:stem+(soft?"им":"ым"),accusative:stem+(soft?"их":"ых"),instrumental:stem+(soft?"ими":"ыми"),prepositional:stem+(soft?"их":"ых")};
          return{male:{},female,plural};
        }
        if(/(?:ов|ев|ин|ын)$/u.test(lower)){
          const maleCase={genitive:value+"а",dative:value+"у",accusative:value+"а",instrumental:value+"ым",prepositional:value+"е"};
          const femaleCase={genitive:value+"ой",dative:value+"ой",accusative:value+"у",instrumental:value+"ой",prepositional:value+"ой"};
          const plural={nominative:value+"ы",genitive:value+"ых",dative:value+"ым",accusative:value+"ых",instrumental:value+"ыми",prepositional:value+"ых"};
          return{male:{nominative:value,...maleCase},female:{nominative:value+"а",...femaleCase},plural};
        }
        if(lower.endsWith("ский")||lower.endsWith("цкий")){
          const stem=value.slice(0,-2),femaleStem=stem;
          return{male:{nominative:value,genitive:stem+"ого",dative:stem+"ому",accusative:stem+"ого",instrumental:stem+"им",prepositional:stem+"ом"},female:{nominative:femaleStem+"ая",genitive:femaleStem+"ой",dative:femaleStem+"ой",accusative:femaleStem+"ую",instrumental:femaleStem+"ой",prepositional:femaleStem+"ой"},plural:{nominative:stem+"ие",genitive:stem+"их",dative:stem+"им",accusative:stem+"их",instrumental:stem+"ими",prepositional:stem+"их"}};
        }
        if(lower.endsWith("ой")||lower.endsWith("ый")){
          const ending=lower.endsWith("ой")?"ой":"ый",stem=value.slice(0,-2),femaleStem=stem;
          return{male:{nominative:value,genitive:stem+"ого",dative:stem+"ому",accusative:stem+"ого",instrumental:stem+"ым",prepositional:stem+"ом"},female:{nominative:femaleStem+"ая",genitive:femaleStem+"ой",dative:femaleStem+"ой",accusative:femaleStem+"ую",instrumental:femaleStem+"ой",prepositional:femaleStem+"ой"},plural:{nominative:stem+"ые",genitive:stem+"ых",dative:stem+"ым",accusative:stem+"ых",instrumental:stem+"ыми",prepositional:stem+"ых"}};
        }
        if(lower.endsWith("ий")){
          const stem=value.slice(0,-2);
          return{male:{nominative:value,genitive:stem+"его",dative:stem+"ему",accusative:stem+"его",instrumental:stem+"им",prepositional:stem+"ем"},female:{nominative:stem+"яя",genitive:stem+"ей",dative:stem+"ей",accusative:stem+"юю",instrumental:stem+"ей",prepositional:stem+"ей"},plural:{nominative:stem+"ие",genitive:stem+"их",dative:stem+"им",accusative:stem+"их",instrumental:stem+"ими",prepositional:stem+"их"}};
        }
        return{male:{},female:{},plural:{}};
      }
      function mkGN(text, options = {}) {
        if (!text) return null;
        const sex = options.sex || (options.gender === "feminine" ? "female" : "male");
        if (!["male", "female"].includes(sex)) return null;
        const forms=nameForms(text,{...inferGivenNameForms(text,sex),...(options.forms||{})});
        return forms?node("GN",{text:String(text),sex,gender:sex==="female"?"feminine":"masculine",forms}):null;
      }
      function mkSN(text, options = {}) {
        if (!text) return null;
        const inferred=inferSurnameForms(text);
        const maleForms=nameForms(text,{...inferred.male,...(options.maleForms||options.forms?.male||{})});
        const femaleForms=nameForms(text,{...inferred.female,...(options.femaleForms||options.forms?.female||{})});
        const pluralForms=nameForms(text,{...inferred.plural,...(options.pluralForms||options.forms?.plural||{})});
        if(!maleForms||!femaleForms||!pluralForms)return null;
        return node("SN",{text:String(text),maleForms,femaleForms,pluralForms});
      }
      function inferLocationNameForms(text,declensionClass) {
        const value=String(text||""),stem=value;
        if(declensionClass==="indeclinable")return Object.fromEntries(["nominative","genitive","dative","accusative","instrumental","prepositional"].map(c=>[c,value]));
        if(declensionClass==="masculine-hard")return{nominative:value,genitive:stem+"а",dative:stem+"у",accusative:stem,instrumental:stem+"ом",prepositional:stem+"е"};
        if(declensionClass==="masculine-soft"){
          const base=value.replace(/[йь]$/u,"");
          return{nominative:value,genitive:base+"я",dative:base+"ю",accusative:base+"я",instrumental:base+"ем",prepositional:base+"е"};
        }
        if(declensionClass==="feminine-a"){
          const base=value.replace(/а$/u,""),i=/[гкхжчшщц]$/u.test(base);
          return{nominative:value,genitive:base+(i?"и":"ы"),dative:base+"е",accusative:base+"у",instrumental:base+"ой",prepositional:base+"е"};
        }
        if(declensionClass==="feminine-ia"){
          const base=value.replace(/ия$/u,"");
          return{nominative:value,genitive:base+"ии",dative:base+"ии",accusative:base+"ию",instrumental:base+"ией",prepositional:base+"ии"};
        }
        if(declensionClass==="feminine-ya"){
          const base=value.replace(/я$/u,"");
          return{nominative:value,genitive:base+"и",dative:base+"е",accusative:base+"ю",instrumental:base+"ей",prepositional:base+"е"};
        }
        if(declensionClass==="neuter-ovo"){
          const base=value.replace(/(?:ово|ево|ино|ыно)$/u,"");
          return{nominative:value,genitive:base+"ова",dative:base+"ову",accusative:value,instrumental:base+"овом",prepositional:base+"ове"};
        }
        return null;
      }
      function mkLN(text, options = {}) {
        if(!text)return null;
        const gender=options.gender||"masculine",number=options.number||"singular";
        if(!["masculine","feminine","neuter"].includes(gender)||!["singular","plural"].includes(number))return null;
        const inferred=options.declensionClass?inferLocationNameForms(text,options.declensionClass):{};
        if(options.declensionClass&&!inferred)return null;
        const forms=nameForms(text,{...inferred,...(options.forms||{})});
        if(!forms)return null;
        return node("LN",{text:String(text),forms,complementCase:options.complementCase||options.case||"prepositional",preposition:options.preposition||"в",gender,number,animate:Boolean(options.animate),...(options.declensionClass?{declensionClass:options.declensionClass}:{})});
      }
      function mkGivenName(givenName) {
        if (givenName?.category !== "GN") return null;
        return node("NP", {
          properName: { text: givenName.text, forms: givenName.forms },
          grammaticalCase: "nominative", caseExplicit: false,
          agreement: normalizeFeatures({ person: 3, number: "singular", gender: givenName.gender }),
          animate: true
        });
      }
      function mkSurnameNP(surname, sex, plural = false) {
        if (surname?.category !== "SN") return null;
        const forms = plural ? surname.pluralForms : sex === "female" ? surname.femaleForms : surname.maleForms;
        const gender = plural ? null : sex === "female" ? "feminine" : "masculine";
        return node("NP", {
          properName: { text: surname.text, forms },
          grammaticalCase: "nominative", caseExplicit: false,
          agreement: normalizeFeatures({ person: 3, number: plural ? "plural" : "singular", gender }),
          animate: true
        });
      }
      function mkMaleSurname(surname) { return mkSurnameNP(surname, "male"); }
      function mkFemaleSurname(surname) { return mkSurnameNP(surname, "female"); }
      function mkPlSurname(surname) { return mkSurnameNP(surname, null, true); }
      function mkFullName(givenName, surname) {
        if (givenName?.category !== "GN" || surname?.category !== "SN") return null;
        const surnameForms = givenName.sex === "female" ? surname.femaleForms : surname.maleForms;
        const forms = {};
        for (const grammaticalCase of ["nominative", "genitive", "dative", "accusative", "instrumental", "prepositional"]) {
          const first = givenName.forms?.[grammaticalCase], last = surnameForms?.[grammaticalCase];
          if (first && last) forms[grammaticalCase] = first + " " + last;
        }
        return node("NP", {
          properName: { text: givenName.text + " " + surname.text, forms: nameForms(givenName.text + " " + surname.text, forms) },
          grammaticalCase: "nominative", caseExplicit: false,
          agreement: normalizeFeatures({ person: 3, number: "singular", gender: givenName.gender }),
          animate: true
        });
      }
      function mkUseLN(locationName) {
        if (locationName?.category !== "LN") return null;
        return node("NP", {
          properName: { text: locationName.text, forms: locationName.forms, adjectivePhrase: locationName.adjectivePhrase },
          grammaticalCase: "nominative", caseExplicit: false,
          agreement: normalizeFeatures({ person: 3, number: locationName.number, gender: locationName.gender }),
          animate: locationName.animate
        });
      }
      function mkPlainLN(locationName) { return mkUseLN(locationName); }
      function mkInLN(locationName) {
        const phrase = mkUseLN(locationName);
        if (!phrase) return null;
        return node("Adv", {
          derivation: "prepositional-adverb",
          preposition: mkPrep(locationName.preposition || "в", locationName.complementCase || "prepositional"),
          phrase
        });
      }
      function mkAdjLN(adjectivePhrase, locationName) {
        if (adjectivePhrase?.category !== "AP" || locationName?.category !== "LN") return null;
        return node("LN", { ...locationName, adjectivePhrase });
      }
    
      function mkPN(text, options = {}) {
        if (!text) return null;
        const forms=options.forms?nameForms(text,options.forms):null;
        if(options.forms&&!forms)return null;
        return node("PN",{text:String(text),gender:options.gender||"masculine",number:options.number||"singular",animate:Boolean(options.animate),forms});
      }
      function mkUsePN(properName) {
        return properName?.category === "PN" ? node("NP", { properName, text: properName.text, grammaticalCase: "nominative", caseExplicit: false, agreement: normalizeFeatures({ person: 3, number: properName.number, gender: properName.gender }), animate: properName.animate }) : null;
      }

    return Object.freeze({
      mkGN, mkSN, mkLN, mkGivenName, mkMaleSurname, mkFemaleSurname,
      mkPlSurname, mkFullName, mkUseLN, mkPlainLN, mkInLN, mkAdjLN,
      mkPN, mkUsePN
    });
  };
})();
