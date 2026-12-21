(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function clean(value) {
    return String(value ?? "").trim().replace(/[.!?]+$/u, "");
  }

  function capitalize(value) {
    const text = String(value || "");
    return text ? text[0].toLocaleUpperCase("ru") + text.slice(1) : text;
  }

  async function realizePart(part) {
    if (typeof part === "string") return clean(part);
    if (!part || typeof part !== "object") return "";
    if (typeof part.text === "string") return clean(part.text);
    if (part.category === "Adv" || part.category === "AdV" || part.category === "AdN" || part.category === "IAdv") return part.category === "IAdv" ? root.russianGrammar.realizeIAdv(part) : realizeAdverb(part);
    if (part.category === "Participle") return realizeParticiple(part);
    if (part.category === "Gerund") return realizeGerund(part);
    if (Array.isArray(part.parts)) {
      const morphology = root.morphologyEngine;
      if (typeof morphology?.realizePhrase !== "function") return "";
      return clean(await morphology.realizePhrase(part.parts));
    }
    if (part.lemma && part.partOfSpeech) {
      const morphology = root.morphologyEngine;
      if (typeof morphology?.realizePhrase !== "function") return clean(part.lemma);
      return clean(await morphology.realizePhrase([part]));
    }
    return "";
  }

  function coordinate(parts, conjunction) {
    if (!parts.length || parts.some(part => !part)) return null;
    if (parts.length === 1) return parts[0];
    if (conjunction && typeof conjunction === "object" && conjunction.correlative) {
      return parts.map((part,index)=>index===0?[conjunction.first,part].filter(Boolean).join(" "):index===parts.length-1?[conjunction.second,part].filter(Boolean).join(" "):part).join(", ");
    }
    const label=typeof conjunction==="string"?conjunction:conjunction?.text||"и";
    return parts.slice(0,-1).join(", ")+" "+label+" "+parts[parts.length-1];
  }

  function appendReflexiveParticle(form) {
    const value = String(form || "");
    const match = value.match(/\S+$/u);
    if (!match) return null;
    const word = match[0];
    const particle = /[аеёиоуыэюя]$/iu.test(word) ? "сь" : "ся";
    return value.slice(0, -word.length) + word + particle;
  }

  function selfAdjectiveForm(agreement = {}, grammaticalCase = "nominative", animate = false) {
    const number = agreement.number || "singular", gender = agreement.gender || "masculine";
    const forms = {
      singular: {
        masculine: { nominative: "сам", genitive: "самого", dative: "самому", accusative: animate ? "самого" : "сам", instrumental: "самим", prepositional: "самом" },
        feminine: { nominative: "сама", genitive: "самой", dative: "самой", accusative: "саму", instrumental: "самой", prepositional: "самой" },
        neuter: { nominative: "само", genitive: "самого", dative: "самому", accusative: "само", instrumental: "самим", prepositional: "самом" }
      },
      plural: { all: { nominative: "сами", genitive: "самих", dative: "самим", accusative: animate ? "самих" : "сами", instrumental: "самими", prepositional: "самих" } }
    };
    return forms[number]?.[number === "plural" ? "all" : gender]?.[grammaticalCase] || null;
  }

  function modalAdjectiveForm(lemma, agreement = {}) {
    if (lemma !== "должный") return null;
    if (agreement.number === "plural") return "должны";
    return ({ masculine: "должен", feminine: "должна", neuter: "должно" })[agreement.gender || "masculine"] || null;
  }

  async function realizeVerbPhrase(vp, agreement = { person: 3, number: "singular", gender: "masculine" }) {
    if (vp?.category === "ConjVP") {
      const parts = [];
      for (const member of vp.members) parts.push(await realizeVerbPhrase(member, agreement));
      return coordinate(parts, vp.conjunction);
    }
    const grammar = root.russianGrammar;
    const morphology = root.morphologyEngine;
    if(vp?.category!=="VP"||typeof morphology?.inflect!=="function")return null;
    if (vp.impersonalModal) {
      // Only present indicative is supported; never silently discard tense or polarity.
      const f = vp.features || {};
      if (f.tense !== "present" || f.mood !== "indicative" || f.polarity !== "positive" || f.anteriority === "anterior") return null;
      const complement = vp.complements?.[0];
      if (complement?.category !== "VP" || !["можно", "нельзя"].includes(vp.impersonalModal)) return null;
      const infinitive = await realizeVerbPhrase({
        ...complement, features: { ...(complement.features || {}), mood: "infinitive" }
      }, agreement);
      if (!infinitive) return null;
      const adverbials = [];
      for (const adverbial of vp.adverbials || []) {
        const realized = adverbial?.category === "PP"
          ? await grammar.realizePP(adverbial)
          : await realizeAdverb(adverbial);
        if (!realized) return null;
        adverbials.push(realized);
      }
      return [...adverbials, vp.impersonalModal, infinitive].join(" ");
    }
    const requestedAnteriority=vp.features?.anteriority==="anterior";
    if(vp.copulaOnly){
      const tense=vp.features?.tense||"present",mood=vp.features?.mood||"indicative",negative=vp.features?.polarity==="negative";
      const anteriority=vp.features?.anteriority==="anterior",number=agreement.number||"singular",person=Number(agreement.person||3);
      if(mood==="imperative"||mood==="infinitive"){
        if(anteriority)return null;
        const form=await morphology.inflect("быть",{form:mood==="imperative"?"imperative":"infinitive",...(mood==="imperative"?{number}:{})});
        return form?(negative?"не ":"")+form:null;
      }
      const realizationTense=anteriority&&tense==="present"?"past":tense;
      if(realizationTense==="present")return negative?"нет":"есть";
      const verbFeatures=realizationTense==="future"
        ? {tense:"future",person,number}
        : {tense:"past",number,...(number!=="plural"?{gender:agreement.gender||"masculine"}:{})};
      let finite=await morphology.inflect("быть",verbFeatures);
      if(!finite)return null;
      if(anteriority)finite=(negative?"ещё не ":"уже ")+finite;
      else if(negative)finite="не "+finite;
      if(mood==="conditional")finite+=" бы";
      return finite;
    }
    if (vp.modalLemma) {
      const complement = vp.complements?.[0];
      if (complement?.category !== "VP") return null;
      const infinitiveFeatures = grammar.mergeFeatures
        ? grammar.mergeFeatures(complement.features, { mood: "infinitive" })
        : { ...(complement.features || {}), mood: "infinitive" };
      const infinitive = infinitiveFeatures
        ? await realizeVerbPhrase({ ...complement, features: infinitiveFeatures }, agreement)
        : null;
      const modal = modalAdjectiveForm(vp.modalLemma, agreement);
      if (!infinitive || !modal) return null;
      const tense=vp.features?.tense||"present",mood=vp.features?.mood||"indicative",negative=vp.features?.polarity==="negative";
      const anteriority=vp.features?.anteriority==="anterior";
      if(anteriority&&["imperative","infinitive"].includes(mood))return null;
      const realizationTense=anteriority&&tense==="present"?"past":tense;
      let auxiliary="";
      if(realizationTense==="past"){
        auxiliary=await morphology.inflect("быть",{tense:"past",number:agreement.number||"singular",...(agreement.number!=="plural"?{gender:agreement.gender||"masculine"}:{})})||"";
      }else if(realizationTense==="future"){
        auxiliary=await morphology.inflect("быть",{tense:"future",person:agreement.person||3,number:agreement.number||"singular"})||"";
      }
      if(["past","future"].includes(realizationTense)&&!auxiliary)return null;
      const prefix=anteriority?(negative?"ещё не":"уже"):negative?"не":"";
      return [prefix,modal,auxiliary,mood==="conditional"?"бы":"",infinitive].filter(Boolean).join(" ");
    }
    if (vp.copularComplement) {
      const complement = vp.complements?.[0];
      const copulaType = vp.copula || "dash";
      let complementText = null;
      if (complement?.category === "AP") {
        const fullCopula = copulaType === "instrumental";
        complementText = await realizeAP(complement, agreement, fullCopula ? "instrumental" : "nominative");
      } else if (complement?.category === "NP") {
        complementText = await grammar.realizeNP(complement, "nominative");
      } else if (complement?.category === "Adv") {
        complementText = await realizeAdverb(complement);
      }
      if (!complementText) return null;
      const tense=vp.features?.tense||"present",mood=vp.features?.mood||"indicative",polarity=vp.features?.polarity||"positive";
      const anteriority=vp.features?.anteriority==="anterior",realizationTense=anteriority&&tense==="present"?"past":tense;
      if(anteriority&&["imperative","infinitive"].includes(mood))return null;
      let copula="";
      if(realizationTense==="present"&&mood!=="conditional"){
        if(copulaType==="explicit")copula="есть";
        else if(copulaType==="instrumental"){
          const forms={"1-singular":"являюсь","2-singular":"являешься","3-singular":"является","1-plural":"являемся","2-plural":"являетесь","3-plural":"являются"};
          copula=forms[(agreement.person||3)+"-"+(agreement.number||"singular")]||"";
        }
      }else{
        const copulaFeatures=realizationTense==="future"
          ? {tense:"future",person:agreement.person||3,number:agreement.number||"singular"}
          : {tense:"past",number:agreement.number||"singular",...(agreement.number!=="plural"?{gender:agreement.gender||"masculine"}:{})};
        copula=await morphology.inflect("быть",copulaFeatures);
        if(!copula)return null;
      }
      const polarityPrefix=anteriority?(polarity==="negative"?"ещё не":"уже"):polarity==="negative"?"не":"";
      return [polarityPrefix,copula,mood==="conditional"?"бы":"",complementText].filter(Boolean).join(" ");
    }
    const lexicalVerb = vp.verb.category === "V" ? vp.verb : vp.verb.verb;
    if (!lexicalVerb?.lemma) return null;

    const inherited = grammar.mergeFeatures
      ? grammar.mergeFeatures(agreement, vp.verb.features, vp.features)
      : { ...agreement, ...(vp.features || {}) };
    if (!inherited) return null;
    const features = grammar.normalizeFeatures
      ? grammar.normalizeFeatures(inherited)
      : inherited;
    if (!features) return null;
    const number=features.number||"singular";
    const person=Number(features.person||3);
    const anteriority=features.anteriority==="anterior";
    if(anteriority&&["imperative","infinitive"].includes(features.mood))return null;
    const realizationTense=anteriority&&features.tense==="present"?"past":features.tense;
    let finiteVerb=null;
    let auxiliary="";

    if (features.mood === "infinitive") {
      finiteVerb = await morphology.inflect(lexicalVerb.lemma, { form: "infinitive" });
    } else if (features.mood === "imperative") {
      finiteVerb = await morphology.inflect(lexicalVerb.lemma, {
        form: "imperative", number
      });
    } else if (features.mood === "conditional") {
      finiteVerb = await morphology.inflect(lexicalVerb.lemma, {
        tense: "past", number,
        ...(number === "singular" ? { gender: features.gender || agreement.gender || "masculine" } : {})
      });
    } else if (realizationTense === "past") {
      finiteVerb = await morphology.inflect(lexicalVerb.lemma, {
        tense: "past", number,
        ...(number === "singular" ? { gender: features.gender || agreement.gender || "masculine" } : {})
      });
    } else if (realizationTense === "future") {
      if (features.aspect === "perfective") {
        finiteVerb = await morphology.inflect(lexicalVerb.lemma, { tense: "present", person, number });
      } else if (features.aspect === "imperfective") {
        const forms = {
          "1-singular": "буду", "2-singular": "будешь", "3-singular": "будет",
          "1-plural": "будем", "2-plural": "будете", "3-plural": "будут"
        };
        auxiliary = forms[person + "-" + number] || "";
        finiteVerb = await morphology.inflect(lexicalVerb.lemma, { form: "infinitive" });
      }
    } else if (realizationTense === "present") {
      finiteVerb = await morphology.inflect(lexicalVerb.lemma, { tense: "present", person, number });
    }

    if (!finiteVerb) return null;
    if (vp.passiveConstruction === "reflexive") {
      finiteVerb = appendReflexiveParticle(finiteVerb);
      if (!finiteVerb) return null;
    }
    const preverbalAdverbials = [];
    const adverbials = [];
    for (const adverbial of vp.adverbials) {
      if (adverbial?.category === "AdvCl") {
        const clauseText = await realizeAdverbialClause(adverbial);
        if (!clauseText) return null;
        adverbials.push(", " + clauseText);
        continue;
      }
      if (adverbial?.category === "Gerund") {
        const gerund = await realizeGerund(adverbial);
        if (!gerund) return null;
        adverbials.push(", " + gerund);
        continue;
      }
      const text = adverbial?.category === "PP"
        ? await grammar.realizePP(adverbial)
        : adverbial?.text || await realizePart(adverbial);
      if (!text) return null;
      if (adverbial.scope === "preverbal") preverbalAdverbials.push(clean(text));
      else if (adverbial.extended) adverbials.push(", " + clean(text));
      else adverbials.push(clean(text));
    }

    const verbParts=[];
    if(anteriority)verbParts.push(features.polarity==="negative"?"ещё":"уже");
    if(features.polarity==="negative")verbParts.push("не");
    if (auxiliary) verbParts.push(auxiliary);
    else if (features.mood === "conditional") verbParts.push(finiteVerb, "бы");
    else verbParts.push(finiteVerb);

    const complementTexts = [];
    for (let index = 0; index < vp.complements.length; index += 1) {
      const frame = vp.verb.complements[index];
      const complement = vp.complements[index];
      if (!complement) continue;
      let text = null;
      if (frame.category === "VP") {
        const infinitiveFeatures = grammar.mergeFeatures
          ? grammar.mergeFeatures(complement.features, { mood: "infinitive" })
          : { ...(complement.features || {}), mood: "infinitive" };
        text = infinitiveFeatures
          ? await realizeVerbPhrase({ ...complement, features: infinitiveFeatures }, agreement)
          : null;
      } else if (frame.category === "S") {
        const clause = await realizeStructure(complement, true);
        text = clause ? ", " + (frame.conjunction || "что") + " " + clause : null;
      } else if (frame.category === "QS") {
        const question = await realizeStructure(complement, true);
        text = question ? ", " + question.replace(/[?]+$/u, "") : null;
      } else if (frame.category === "AP") {
        text = await realizeAP(complement, agreement, frame.case || "nominative");
      } else if (complement.category === "IP") {
        text = await grammar.realizeIP(complement, frame.case);
      } else if (complement.category === "RP") {
        text = await morphology.inflect?.(complement.lemma || "который", {
          partOfSpeech: "adjective", case: frame.case || complement.grammaticalCase || "nominative",
          number: agreement.number || "singular", gender: agreement.gender || "masculine",
          animate: agreement.animacy === "animate"
        });
      } else {
        text = await grammar.realizeNP(complement, frame.case);
      }
      if (text && frame.preposition) text = frame.preposition + " " + text;
      if (!text) return null;
      complementTexts.push(text);
    }

    const postModifiers = [];
    for (const modifier of vp.postModifiers || []) {
      const text = await realizePart(modifier);
      if (text) postModifiers.push(text);
    }
    if(vp.passiveAgent){
      const agent=await grammar.realizeNP(vp.passiveAgent,"instrumental");
      if(!agent)return null;
      postModifiers.push(agent);
    }
    const pieces = [...preverbalAdverbials, ...verbParts, ...complementTexts, ...adverbials, ...postModifiers];
    if (vp.selfEmphasis === "preverbal") {
      const self = selfAdjectiveForm(agreement, "nominative", true);
      if (!self) return null;
      pieces.unshift(self);
    } else if (vp.selfEmphasis === "postverbal") {
      const self = selfAdjectiveForm(agreement, "nominative", true);
      if (!self) return null;
      pieces.push(self);
    }
    return pieces.join(" ").replace(/\s+([,;:])/gu, "$1").trim() || null;
  }

  async function realizeEmbeddedComplement(complement) {
    if (complement?.category !== "SC" || !complement.source) return null;
    const source = complement.source;
    if (source.category === "S") {
      const sentence = await realizeStructure(source, true);
      return sentence ? (complement.marker ? complement.marker + " " : "") + sentence : null;
    }
    if (source.category === "QS") return realizeStructure(source, true);
    if (source.category === "VP") {
      const verb = source.verb?.category === "V" ? source.verb : source.verb?.verb;
      if (!verb?.lemma) return null;
      const infinitive = await root.morphologyEngine?.inflect?.(verb.lemma, {
        partOfSpeech: "verb", form: "infinitive", tense: "infinitive"
      });
      if (!infinitive) return null;
      const complements = [];
      for (const item of source.complements || []) {
        if (!item) continue;
        if (item.category === "NP") {
          const text = await root.russianGrammar?.realizeNP?.(item, item.grammaticalCase);
          if (!text) return null;
          complements.push(text);
        } else if (item.category === "PP") {
          const text = await root.russianGrammar?.realizePP?.(item);
          if (!text) return null;
          complements.push(text);
        }
      }
      return [infinitive, ...complements].join(" ");
    }
    return null;
  }

  async function realizeAP(ap, agreement = {}, grammaticalCase = "nominative") {
    if (ap?.category !== "AP") return null;
    const morphology = root.morphologyEngine;
    const grammar = root.russianGrammar;
    const features = {
      case: grammaticalCase,
      number: agreement.number || "singular",
      gender: agreement.gender || "masculine",
      animate: agreement.animacy === "animate"
    };
    const parts = [];
    for (const member of ap.members || []) {
      if (member.category === "AP") {
        parts.push(await realizeAP(member, agreement, grammaticalCase));
      } else if (member.category === "Ord") {
        let form = member.surface || null;
        if(!form&&member.kind==="superlative"){
          const entry=await morphology?.getLexicalEntry?.(String(member.value));
          const licensed=entry?.paradigm?.adjective?.comparisonClass==="regular-ee"||entry?.paradigm?.adjective?.comparative||entry?.comparative||entry?.paradigm?.adjective?.superlative||entry?.superlative;
          if(licensed){
            const most=await morphology?.inflect?.("самый",{partOfSpeech:"adjective",...features});
            const adjective=await morphology?.inflect?.(String(member.value),{partOfSpeech:"adjective",...features});
            form=most&&adjective?most+" "+adjective:null;
          }
        }else if(!form&&member.kind==="numeral-superlative"){
          const parts=member.numeral?.ordinalParts,forms=member.numeral?.ordinalForms;
          const ordinalRaw=parts?.lemma?await morphology?.inflect?.(parts.lemma,{partOfSpeech:"adjective",...features}):forms?.[features.number==="plural"?"plural":features.gender]?.[grammaticalCase]||forms?.[grammaticalCase]||null;
          const ordinal=ordinalRaw?(parts?.compoundPrefix||"")+ordinalRaw:null;
          const entry=await morphology?.getLexicalEntry?.(String(member.value));
          const licensed=entry?.paradigm?.adjective?.comparisonClass==="regular-ee"||entry?.paradigm?.adjective?.comparative||entry?.comparative||entry?.paradigm?.adjective?.superlative||entry?.superlative;
          const most=licensed?await morphology?.inflect?.("самый",{partOfSpeech:"adjective",...features}):null;
          const adjective=licensed?await morphology?.inflect?.(String(member.value),{partOfSpeech:"adjective",...features}):null;
          form=ordinal&&most&&adjective?[parts?.prefix,ordinal,most,adjective].filter(Boolean).join(" "):null;
        }else if(!form&&(member.kind==="digits"||member.kind==="numeral")){
          const parts=member.ordinalParts;
          const raw=parts?.lemma?await morphology?.inflect?.(parts.lemma,{partOfSpeech:"adjective",...features}):null;
          const ordinal=raw?(parts?.compoundPrefix||"")+raw:null;
          form=ordinal?[parts?.prefix,ordinal].filter(Boolean).join(" "):null;
        }
        if (!form) return null;
        parts.push(form);
      } else if (["A", "A2"].includes(member.category)) {
        let form=await morphology?.inflect?.(member.lemma,{
          partOfSpeech:"adjective",...features,
          ...(ap.degree==="comparative"?{degree:"comparative"}:{}),
          ...(ap.degree==="superlative"?{degree:"superlative"}:{})
        });
        if(!form&&ap.degree==="superlative"){
          const entry=await morphology?.getLexicalEntry?.(member.lemma);
          const licensed=entry?.paradigm?.adjective?.comparisonClass==="regular-ee"||entry?.paradigm?.adjective?.comparative||entry?.comparative;
          if(licensed){
            const most=await morphology?.inflect?.("самый",{partOfSpeech:"adjective",...features});
            const positive=await morphology?.inflect?.(member.lemma,{partOfSpeech:"adjective",...features});
            if(most&&positive)form=most+" "+positive;
          }
        }
        if(!form)return null;
        parts.push(form);
      } else return null;
    }
    if (parts.some(part => !part)) return null;
    let realized = ap.members?.length > 1
      ? coordinate(parts, ap.conjunction || "и")
      : parts.join(" ");
    if (!realized) return null;
    if (ap.adAdjective) {
      const modifier = await realizeAdAdjective(ap.adAdjective);
      if (!modifier) return null;
      realized = modifier + " " + realized;
    }
    if (ap.comparative) realized = ap.comparative.text + " " + realized;
    for (const item of ap.complements || []) {
      const phrase = await grammar?.realizeNP?.(item.phrase, item.frame.case);
      if (!phrase) return null;
      realized += " " + [item.frame.preposition, phrase].filter(Boolean).join(" ");
    }
    if (ap.reflexive) {
      const frame = ap.members?.[0]?.complement;
      const reflexive = await grammar?.realizeNP?.({
        category: "NP", reflexivePronoun: true,
        agreement: { number: "singular", gender: "masculine", person: 3 },
        animate: true
      }, frame?.case || "instrumental");
      if (!reflexive) return null;
      realized += " " + [frame?.preposition, reflexive].filter(Boolean).join(" ");
    }
    if (ap.comparisonNP) {
      const phrase = await grammar?.realizeNP?.(ap.comparisonNP, ap.comparisonCase || "genitive");
      if (!phrase) return null;
      realized+=ap.comparative
        ?(ap.comparative.punctuation===false?" ":", ")+ap.comparative.preposition+" "+phrase
        :" "+phrase;
    }
    if (ap.postAdverb) {
      const adverb = ap.postAdverb.category === "PP"
        ? await grammar?.realizePP?.(ap.postAdverb)
        : await realizeAdverb(ap.postAdverb);
      if (!adverb) return null;
      realized += " " + adverb;
    }
    if (ap.sententialComplement) {
      const sentence = await realizeEmbeddedComplement(ap.sententialComplement);
      if (!sentence) return null;
      realized += " " + sentence;
    }
    return realized.trim() || null;
  }

  async function realizeAdAdjective(adjective) {
    if (adjective?.text) return adjective.text;
    if (adjective?.sourceAdjective) {
      return root.morphologyEngine?.inflect?.(adjective.sourceAdjective.lemma, {
        partOfSpeech: "adverb"
      }) || null;
    }
    return null;
  }

  async function realizeAdverb(adverb) {
    if (Array.isArray(adverb?.members)) { const parts=[]; for(const item of adverb.members){const part=await realizeAdverb(item);if(!part)return null;parts.push(part);} return coordinate(parts,adverb.conjunction||"и"); }
    if (adverb?.adAdjective) {
      const modifier = await realizeAdAdjective(adverb.adAdjective);
      if (!modifier) return null;
      const base = adverb.text || (adverb.sourceAdjective
        ? await root.morphologyEngine?.inflect?.(adverb.sourceAdjective.lemma, {
          partOfSpeech: "adverb"
        }) : null);
      return base ? modifier + " " + base : null;
    }
    if ((adverb?.category === "Adv" || adverb?.category === "AdV" || adverb?.category === "AdA" || adverb?.category === "AdN" || adverb?.category === "Subj") && adverb.text) return adverb.text;
    const morphology = root.morphologyEngine;
    const grammar = root.russianGrammar;
    if (adverb?.sourceAdjective && !adverb?.comparative) {
      return morphology?.inflect?.(adverb.sourceAdjective.lemma, {
        partOfSpeech: "adverb"
      }) || null;
    }
    if (adverb?.derivation === "prepositional-adverb") {
      return grammar?.realizePP?.({ category: "PP", preposition: adverb.preposition, phrase: adverb.phrase }) || null;
    }
    if (adverb?.derivation === "subordinate-adverbial") {
      const sentence = await realizeStructure(adverb.sentence, true);
      return sentence ? adverb.subordinator.text + " " + sentence : null;
    }
    if (adverb?.comparative && adverb?.sourceAdjective) {
      const adjective = await morphology?.inflect?.(adverb.sourceAdjective.lemma, {
        partOfSpeech: "adverb"
      });
      if (!adjective) return null;
      let comparison = "";
      if (adverb.comparisonNP) comparison = await grammar?.realizeNP?.(adverb.comparisonNP, "nominative");
      else if (adverb.comparisonSentence) comparison = await realizeStructure(adverb.comparisonSentence, true);
      if (!comparison) return null;
      const separator=adverb.comparative.punctuation===false?" ":", ";
      return [adverb.comparative.text,adjective].filter(Boolean).join(" ")+separator+[adverb.comparative.preposition,comparison].filter(Boolean).join(" ");
    }
    if (adverb?.category === "AdN" && adverb.comparative) {
      return [adverb.comparative.text, adverb.comparative.preposition].filter(Boolean).join(" ");
    }
    return null;
  }

  async function realizeGerund(gerund) {
    if (gerund?.category !== "Gerund") return null;
    const morphology=root.morphologyEngine,grammar=root.russianGrammar;
    let base=gerund.lemma||null;
    if(!base){
      if(typeof morphology?.inflectDerivedVerbForm!=="function"||!gerund.sourceVerb)return null;
      base=await morphology.inflectDerivedVerbForm(gerund.sourceVerb,gerund.aspect==="perfective"?"gerund-perfective":"gerund-imperfective");
    }
    if(!base)return null;
    const dependents=[];
    for(const item of gerund.dependents||[]){
      let text=null;
      if(item.category==="NP")text=await grammar?.realizeNP?.(item,item.grammaticalCase||"nominative");
      else if(item.category==="PP")text=await grammar?.realizePP?.(item);
      else if(item.category==="Adv")text=await realizeAdverb(item);
      if(!text)return null;
      dependents.push(text);
    }
    for(const item of gerund.adverbials||[]){
      const text=item.category==="PP"?await grammar?.realizePP?.(item):await realizeAdverb(item);
      if(!text)return null;
      dependents.push(text);
    }
    return [base,...dependents].join(" ");
  }

  async function realizeParticiple(participle, agreement = {}, grammaticalCase = "nominative") {
    if (participle?.category !== "Participle") return null;
    const features={case:grammaticalCase,number:agreement.number||"singular",gender:agreement.gender||"masculine",animate:agreement.animacy==="animate"};
    const morphology=root.morphologyEngine;
    let base=null;
    if(participle.short){
      if(participle.sourceVerb&&typeof morphology?.inflectDerivedVerbForm==="function"){
        base=await morphology.inflectDerivedVerbForm(participle.sourceVerb,participle.form,{...features,form:"short",short:true});
      }
      if(!base&&participle.lemma&&typeof morphology?.inflect==="function"){
        base=await morphology.inflect(participle.lemma,{partOfSpeech:"adjective",...features,form:"short",short:true});
      }
    }else if(participle.lemma){
      if(typeof morphology?.inflect!=="function")return null;
      base=await morphology.inflect(participle.lemma,{partOfSpeech:"adjective",...features});
    }else{
      if(typeof morphology?.inflectDerivedVerbForm!=="function"||!participle.sourceVerb)return null;
      base=await morphology.inflectDerivedVerbForm(participle.sourceVerb,participle.form,features);
    }
    if(!base)return null;
    const grammar=root.russianGrammar,dependents=[];
    for(const item of participle.dependents||[]){
      let text=null;
      if(item.category==="NP")text=await grammar?.realizeNP?.(item,item.grammaticalCase||"nominative");
      else if(item.category==="PP")text=await grammar?.realizePP?.(item);
      else if(item.category==="Adv")text=await realizeAdverb(item);
      if(!text)return null;
      dependents.push(text);
    }
    for(const item of participle.adverbials||[]){
      const text=item.category==="PP"?await grammar?.realizePP?.(item):await realizeAdverb(item);
      if(!text)return null;
      dependents.push(text);
    }
    return [base,...dependents].join(" ");
  }

  async function realizeRelativeClause(relativeClause, antecedentAgreement = {}) {
    if (relativeClause?.category === "ConjRS") {
      const parts = [];
      for (const member of relativeClause.members || []) {
        const text = await realizeRelativeClause(member, antecedentAgreement);
        if (!text) return null;
        parts.push(text);
      }
      return coordinate(parts, relativeClause.conjunction);
    }
    if (relativeClause?.category === "RS") relativeClause = relativeClause.relativeClause;
    if (relativeClause?.category !== "RCl") return null;
    const grammar = root.russianGrammar;
    if (relativeClause.kind === "relative-clause") {
      const such = await root.morphologyEngine?.inflect?.("такой", {
        partOfSpeech: "adjective",
        case: antecedentAgreement.case || "nominative",
        number: antecedentAgreement.number || "singular",
        gender: antecedentAgreement.gender || "masculine",
        animate: antecedentAgreement.animacy === "animate" || antecedentAgreement.animate === true
      });
      const clause = await realizeStructure(relativeClause.sourceClause, true);
      return such && clause ? such + ", что " + clause : null;
    }
    const objectFrame = relativeClause.kind === "relative-object" && relativeClause.complementIndex >= 0
      ? relativeClause.predicate.verb.complements[relativeClause.complementIndex] : null;
    const rp = relativeClause.relativePronoun;
    const lemma = rp?.lemma || "который";
    const relativeCase = rp?.preposition?.grammaticalCase || objectFrame?.case || relativeClause.relativeCase || "nominative";
    const sentenceRelativeForms={nominative:"что",genitive:"чего",dative:"чему",accusative:"что",instrumental:"чем",prepositional:"чём"};
    const antecedentNumber=antecedentAgreement.number||"singular";
    const antecedentGender=antecedentNumber==="plural"?"plural":antecedentAgreement.gender||"masculine";
    const antecedentAnimate=antecedentAgreement.animacy==="animate"||antecedentAgreement.animate===true;
    const relativeForms={
      masculine:{nominative:"который",genitive:"которого",dative:"которому",accusative:antecedentAnimate?"которого":"который",instrumental:"которым",prepositional:"котором"},
      feminine:{nominative:"которая",genitive:"которой",dative:"которой",accusative:"которую",instrumental:"которой",prepositional:"которой"},
      neuter:{nominative:"которое",genitive:"которого",dative:"которому",accusative:"которое",instrumental:"которым",prepositional:"котором"},
      plural:{nominative:"которые",genitive:"которых",dative:"которым",accusative:antecedentAnimate?"которых":"которые",instrumental:"которыми",prepositional:"которых"}
    };
    const pronoun=relativeClause.kind==="relative-adverbial"
      ? relativeClause.adverb
      : antecedentAgreement.antecedentType==="sentence"
        ? sentenceRelativeForms[relativeCase]||null
        : await root.morphologyEngine?.inflect?.(lemma,{
          partOfSpeech:"adjective",case:relativeCase,number:antecedentNumber,
          gender:antecedentAgreement.gender||"masculine",animate:antecedentAnimate
        })||relativeForms[antecedentGender]?.[relativeCase]||null;
    if (!pronoun) return null;
    let relativePrefix = "";
    if (rp?.prefix && rp?.preposition) {
      const prefix = await grammar.realizeNP(rp.prefix, antecedentAgreement.case || "nominative");
      if (!prefix) return null;
      relativePrefix = [prefix, rp.preposition.text, pronoun].join(" ");
    } else if (relativeClause.preposition) {
      relativePrefix = relativeClause.preposition + " " + pronoun;
    } else {
      relativePrefix = pronoun;
    }
    const subject = relativeClause.kind === "relative-subject"
      ? relativePrefix : await grammar.realizeNP(relativeClause.subject, "nominative");
    if (!subject) return null;
    const agreement = relativeClause.kind === "relative-subject" ? antecedentAgreement : relativeClause.subject.agreement;
    const predicateStructure = relativeClause.kind === "relative-object" && relativeClause.complementIndex >= 0
      ? { ...relativeClause.predicate, complements: relativeClause.predicate.complements.map((item, index) => index === relativeClause.complementIndex ? null : item) }
      : relativeClause.predicate;
    const predicate = await realizeVerbPhrase(predicateStructure, agreement);
    if (!predicate) return null;
    if (relativeClause.kind === "relative-subject") return [relativePrefix, predicate].filter(Boolean).join(" ");
    return [relativePrefix, subject, predicate].filter(Boolean).join(" ");
  }

  function inheritClauseFeatures(predicate, clauseFeatures, grammar) {
    if (!clauseFeatures) return predicate;
    if (predicate?.category === "VP") {
      const features = grammar.mergeFeatures
        ? grammar.mergeFeatures(predicate.features, clauseFeatures)
        : { ...(predicate.features || {}), ...clauseFeatures };
      return features ? { ...predicate, features } : null;
    }
    if (predicate?.category === "ConjVP") {
      const members = predicate.members.map(member => inheritClauseFeatures(member, clauseFeatures, grammar));
      return members.some(member => !member) ? null : { ...predicate, members };
    }
    return predicate;
  }

  function prepareAdverbialClause(adverbial) {
    const subordinate = adverbial?.sentence;
    if (!subordinate || adverbial.conjunction !== "если бы") return subordinate;
    const clause = subordinate.clause;
    if (!clause) return null;
    const grammar = root.russianGrammar;
    const features = grammar.mergeFeatures ? grammar.mergeFeatures(clause.features, { mood: "indicative", tense: "past" }) : { ...(clause.features || {}), mood: "indicative", tense: "past" };
    if (!features) return null;
    const predicate = clause.predicate?.category === "VP"
      ? { ...clause.predicate, features: grammar.mergeFeatures ? grammar.mergeFeatures(clause.predicate.features, { mood: "indicative", tense: "past" }) : { ...(clause.predicate.features || {}), mood: "indicative", tense: "past" } }
      : clause.predicate;
    if (clause.predicate?.category === "VP" && !predicate.features) return null;
    return { ...subordinate, clause: { ...clause, features, predicate } };
  }
  async function realizeAdverbialClause(adverbial) {
    const sentence = await realizeStructure(prepareAdverbialClause(adverbial), true);
    return sentence ? [adverbial.conjunction, sentence].filter(Boolean).join(" ") : null;
  }


  async function realizePhr(phrase,embedded=true){
    if(phrase?.category!=="Phr"||phrase.utterance?.category!=="Utt"||phrase.vocative?.category!=="Voc")return null;
    const utt=await realizeStructure(phrase.utterance,true);
    if(utt==null)return null;
    const voc=phrase.vocative.phrase
      ? await root.russianGrammar.realizeNP(phrase.vocative.phrase,"vocative")
      : phrase.vocative.text||"";
    if(voc==null)return null;
    const text=[phrase.pconj?.text,utt,voc?", "+voc:""].filter(Boolean).join(" ").replace(/\\s+([,!?])/gu,"$1");
    return embedded?text:capitalize(text);
  }

  async function realizeUtt(u){
    if(u?.category!=="Utt")return null;
    const g=root.russianGrammar,v=u.value;
    if(u.sourceCategory==="Idiom"){
      if(v?.kind==="imp-pl1"){
        const features=g.mergeFeatures(v.predicate.features,{mood:"infinitive"});
        const predicate=features?await realizeVerbPhrase({...v.predicate,features},{person:1,number:"plural",gender:"masculine"}):null;
        return predicate?"давайте "+predicate:null;
      }
      if(v?.kind==="imp-p3"){
        const subject=await g.realizeNP(v.subject,"nominative");
        const predicate=await realizeVerbPhrase(v.predicate,v.subject.agreement);
        return subject&&predicate?"пусть "+subject+" "+predicate:null;
      }
      return null;
    }
    switch(u.sourceCategory){case "S":case "QS":return realizeStructure(v,true);case "Imp":return realizeStructure({...v,number:u.number,polarity:u.polarity},true);case "IP":return g.realizeIP(v);case "IAdv":return g.realizeIAdv(v);case "NP":return g.realizeNP(v,"nominative");case "Adv":return realizeAdverb(v);case "VP":return realizeVerbPhrase(v,{person:3,number:"singular",gender:"neuter",mood:"infinitive"});case "AP":return realizeAP(v,{number:"singular",gender:"masculine"});case "Card":return v.surface||v.text||null;case "Interj":return v.text||v.lemma||null;default:return null;}
  }
  async function realizeText(t){if(t?.category!=="Text")return null;if(t.kind==="empty")return "";const p=await realizePhr(t.phrase,true),rest=await realizeText(t.rest);if(p==null||rest==null)return null;const mark=t.kind==="question"?"?":t.kind==="exclamation"?"!":".";return capitalize(p.replace(/[.!?]+$/u,""))+mark+(rest?" "+rest:"");}

  async function realizeExistentialCopula(features={},agreement={}) {
    const anteriority=features.anteriority==="anterior";
    const tense=features.tense||"present",mood=features.mood||"indicative",negative=features.polarity==="negative";
    const realizationTense=anteriority&&tense==="present"?"past":tense;
    if(realizationTense==="present")return negative?"нет":"есть";
    const number=negative?"singular":agreement.number||"singular";
    const person=negative?3:Number(agreement.person||3);
    const gender=negative?"neuter":agreement.gender||"neuter";
    const verbFeatures=realizationTense==="future"
      ? {tense:"future",person,number}
      : {tense:"past",number,...(number!=="plural"?{gender}:{})};
    let form=await root.morphologyEngine?.inflect?.("быть",verbFeatures);
    if(!form)return null;
    if(negative)form=(anteriority?"ещё не ":"не ")+form;
    else if(anteriority)form="уже "+form;
    if(mood==="conditional")form+=" бы";
    return form;
  }

  async function realizeStructure(structure, embedded = false) {
    const grammar = root.russianGrammar;
    if (!grammar) return null;
    if (structure?.category === "Text") return realizeText(structure);
    if (structure?.category === "Phr") return realizePhr(structure, embedded);
    if (structure?.category === "Utt") return realizeUtt(structure);
    if (structure?.category === "ConjRS") { const parts=[]; for(const x of structure.members||[]){const p=await realizeRelativeClause(x,{gender:"masculine",number:"singular"});if(!p)return null;parts.push(p);}return coordinate(parts,structure.conjunction); }
    if (structure?.coordination) {
      const first = await realizeStructure(structure.coordination.first, true);
      const second = await realizeStructure(structure.coordination.second, true);
      if (!first || !second) return null;
      const text = first.replace(/[.!?]+$/u, "") + ", " + structure.coordination.conjunction + " " + second.replace(/[.!?]+$/u, "");
      return embedded ? text : capitalize(text) + ".";
    }
    if (structure?.category === "ConjS") {
      const parts = [];
      for (const member of structure.members) {
        const sentence = await realizeStructure(member, true);
        if (!sentence) return null;
        parts.push(sentence.replace(/[.!?]+$/u, ""));
      }
      const text = coordinate(parts, structure.conjunction);
      return text ? (embedded ? text : capitalize(text) + ".") : null;
    }
    if (structure?.category === "RS") {
      const relative = await realizeRelativeClause(structure.relativeClause, { gender: "neuter", number: "singular" });
      return relative ? (embedded ? relative : capitalize(relative) + ".") : null;
    }
    if (structure?.category === "Imp") {
      if (!grammar.validateGerundControl(structure.predicate, null, { idiom: "imperative" })) return null;
      const predicate = await realizeVerbPhrase(structure.predicate, { person: 2, number: structure.number || "singular", gender: "masculine" });
      if (!predicate) return null;
      const adverb = structure.adverb?.category === "PP" ? await root.russianGrammar.realizePP(structure.adverb)
        : structure.adverb ? await realizeAdverb(structure.adverb) : "";
      const text = [adverb, predicate].filter(Boolean).join(" ");
      return embedded ? text : capitalize(text) + "!";
    }
    if (structure?.category === "QS" || structure?.category === "QCl") {
      const question = structure.category === "QS" ? structure.clause : structure;
      if (question?.category !== "QCl") return null;
      if (question.kind === "existential-wh" || question.kind === "existential-wh-adverbial") {
        const negative = question.features?.polarity === "negative";
        const interrogative = await grammar.realizeIP(question.question, negative ? "genitive" : "nominative");
        if (!interrogative) return null;
        const adverb = question.adverb
          ? question.adverb.category === "PP" ? await grammar.realizePP(question.adverb) : await realizeAdverb(question.adverb)
          : "";
        if (question.adverb && !adverb) return null;
        const copula = await realizeExistentialCopula(question.features, question.question.agreement || {});
        if (!copula) return null;
        const text = [interrogative, adverb, copula].filter(Boolean).join(" ");
        return embedded ? text : capitalize(text) + "?";
      }
      if (question.kind === "wh-complement") {
        const interrogative = question.question.interrogativeAdverb
          ? await grammar.realizeIAdv(question.question.interrogativeAdverb)
          : await grammar.realizeIP(question.question.interrogative);
        const subject = await grammar.realizeNP(question.subject, "nominative");
        if (!interrogative || !subject) return null;
        const text = interrogative + " " + subject;
        return embedded ? text : capitalize(text) + "?";
      }
      if (question.kind === "multi-wh") {
        const questionVP = question.predicate;
        const subject = await grammar.realizeIP(question.question, "nominative");
        if (!subject || questionVP?.category !== "QVP") return null;
        const frame = questionVP.question && questionVP.complementIndex >= 0
          ? questionVP.predicate.verb.complements[questionVP.complementIndex] : null;
        const secondary = questionVP.question
          ? await grammar.realizeIP(questionVP.question, frame?.case || questionVP.question.grammaticalCase)
          : null;
        if (questionVP.question && !secondary) return null;
        const predicateStructure = questionVP.question && questionVP.complementIndex >= 0
          ? { ...questionVP.predicate, complements: questionVP.predicate.complements.map((item, index) => index === questionVP.complementIndex ? null : item) }
          : questionVP.predicate;
        const predicate = await realizeVerbPhrase(predicateStructure, question.question.agreement);
        if (!predicate) return null;
        const adverbials = [];
        for (const item of questionVP.adverbials || []) {
          const text = await grammar.realizeIAdv(item);
          if (!text) return null;
          adverbials.push(text);
        }
        const text = [subject, secondary, predicate, ...adverbials].filter(Boolean).join(" ");
        return embedded ? text : capitalize(text) + "?";
      }
      const objectFrame = question.kind === "wh-object" && question.complementIndex >= 0
        ? question.predicate.verb.complements[question.complementIndex] : null;
      const questionWord = question.kind === "wh-subject" || question.kind === "wh-object"
        ? await grammar.realizeIP(question.question, objectFrame?.case || question.question.grammaticalCase)
        : question.kind === "wh-adverb" ? await grammar.realizeIAdv(question.question) : null;
      const subject = question.kind === "wh-subject"
        ? questionWord
        : question.kind === "polar" && question.implicitSubject
          ? ""
          : await grammar.realizeNP(question.subject, "nominative");
      if (!subject || (question.kind !== "polar" && !questionWord)) return null;
      const agreement = question.kind === "wh-subject"
        ? question.question.agreement
        : question.subject.agreement;
      const predicateStructure = question.kind === "wh-object" && question.complementIndex >= 0
        ? { ...question.predicate, complements: question.predicate.complements.map((item, index) => index === question.complementIndex ? null : item) }
        : question.predicate;
      const predicate = await realizeVerbPhrase(predicateStructure, agreement);
      if (!predicate) return null;
      const questionText = [question.preposition || "", questionWord, subject === questionWord ? "" : subject, predicate].filter(Boolean).join(" ");
      return embedded ? questionText : capitalize(questionText) + "?";
    }

    const clause = structure?.category === "S" ? structure.clause
      : structure?.category === "Cl" ? structure : null;
    if (!clause) return null;
    if (!["cleft-np", "cleft-adv", "existential", "existential-adverbial"].includes(clause.idiom)
      && !grammar.validateGerundControl(clause.predicate, clause.subject, { idiom: clause.idiom, mood: clause.features?.mood })) return null;
    if (clause.idiom === "cleft-np") {
      const subjectText = await grammar.realizeNP(clause.subject, "nominative");
      const relative = await realizeRelativeClause(clause.relativeClause, clause.subject.agreement || {});
      const text = subjectText && relative ? "это " + subjectText + ", " + relative : null;
      return text ? (embedded ? text : capitalize(text) + (clause.punctuation || ".")) : null;
    }
    if (clause.idiom === "cleft-adv") {
      const adverb = clause.adverb.category === "PP" ? await grammar.realizePP(clause.adverb) : await realizeAdverb(clause.adverb);
      const sentence = await realizeStructure(clause.sentence, true);
      const text = adverb && sentence ? "это " + adverb + ", " + sentence : null;
      return text ? (embedded ? text : capitalize(text) + (clause.punctuation || ".")) : null;
    }
    if (clause.idiom === "existential") {
      const negative = clause.features?.polarity === "negative";
      const grammaticalCase = negative ? "genitive" : "nominative";
      const noun = await grammar.realizeNP(clause.subject, grammaticalCase);
      if (!noun) return null;
      const agreement = clause.subject.agreement || { number: "singular", gender: "masculine" };
      const copula = await realizeExistentialCopula(clause.features, agreement);
      const text = copula ? copula + " " + noun : null;
      return text ? (embedded ? text : capitalize(text) + (clause.punctuation || ".")) : null;
    }
    if (clause.idiom === "existential-adverbial") {
      const negative = clause.features?.polarity === "negative";
      const noun = await grammar.realizeNP(clause.subject, negative ? "genitive" : "nominative");
      const adverb = clause.adverb.category === "PP" ? await grammar.realizePP(clause.adverb) : await realizeAdverb(clause.adverb);
      const copula = await realizeExistentialCopula(clause.features, clause.subject.agreement || {});
      const text = noun && adverb && copula ? [adverb, copula, noun].join(" ") : null;
      return text ? (embedded ? text : capitalize(text) + (clause.punctuation || ".")) : null;
    }
    if (clause.idiom === "impersonal" || clause.idiom === "generic") {
      const agreement = clause.idiom === "impersonal"
        ? { person: 3, number: "singular", gender: "neuter" }
        : { person: 2, number: "singular", gender: "masculine" };
      const predicateStructure = inheritClauseFeatures(clause.predicate, clause.features, grammar);
      if (!predicateStructure) return null;
      const predicate = await realizeVerbPhrase(predicateStructure, agreement);
      if (!predicate) return null;
      return embedded ? predicate : capitalize(predicate) + (clause.punctuation || ".");
    }

    let subject = "";
    if (clause.subject?.category === "SC") subject = await realizeEmbeddedComplement(clause.subject);
    else if (clause.subject) subject = await grammar.realizeNP(clause.subject, "nominative");
    if (clause.subject && !subject) return null;

    let predicate = "";
    if (clause.predicate.category === "Comp") {
      const complement = clause.predicate.complement.category === "AP"
        ? await realizeAP(clause.predicate.complement, clause.subject?.agreement)
        : await grammar.realizeNP(clause.predicate.complement, "nominative");
      if (!complement) return null;
      predicate = clause.predicate.copula === "dash" ? "— " + complement : complement;
    } else if (["VP", "ConjVP"].includes(clause.predicate.category)) {
      const agreement = clause.subject?.agreement || (clause.subject?.category === "SC"
        ? { person: 3, number: "singular", gender: "neuter" }
        : { person: 2, number: "singular", gender: "masculine" });
      const predicateStructure = inheritClauseFeatures(clause.predicate, clause.features, grammar);
      if (!predicateStructure) return null;
      predicate = await realizeVerbPhrase(predicateStructure, agreement);
      if (!predicate) return null;
    } else {
      return null;
    }

    let sentence = [subject, predicate].filter(Boolean).join(" ").trim();
    if (!sentence) return null;
    if (structure?.category === "S") {
      const initialModifiers = [], finalModifiers = [];
      for (const modifier of structure.sentenceModifiers || []) {
        const adverb = modifier.adverb;
        const text = adverb.category === "PP" ? await grammar.realizePP(adverb)
          : adverb.category === "AdvCl" ? await realizeAdverbialClause(adverb)
            : await realizeAdverb(adverb);
        if (!text) return null;
        (modifier.position === "final" ? finalModifiers : initialModifiers).push({
          text, comma: adverb.category === "AdvCl" || Boolean(modifier.extended)
        });
      }
      for (const modifier of initialModifiers) sentence = modifier.text + (modifier.comma ? ", " : " ") + sentence;
      for (const modifier of finalModifiers) sentence += (modifier.comma ? ", " : " ") + modifier.text;
      if(structure.relativeSentence){
        const relative=await realizeRelativeClause(structure.relativeSentence.relativeClause,{gender:"neuter",number:"singular",antecedentType:"sentence"});
        if(!relative)return null;
        sentence+=", "+relative;
      }
      if(structure.subordinateClause){
        const subordinate=await realizeStructure(structure.subordinateClause.sentence,true);
        if(!subordinate)return null;
        sentence+=", "+structure.subordinateClause.subordinator+" "+subordinate;
      }
    }
    if (embedded) return sentence;
    sentence = capitalize(sentence);
    const punctuation = [".", "?", "!"].includes(clause.punctuation) ? clause.punctuation : ".";
    return sentence + punctuation;
  }

  async function realizeSentence(plan = {}) {
    if (!plan || typeof plan !== "object") return null;
    const subject = await realizePart(plan.subject);
    if (!subject) return null;

    let predicateText = "";
    if (plan.verb?.lemma) {
      const morphology = root.morphologyEngine;
      if (typeof morphology?.inflect !== "function") return null;
      const agreement = plan.subject?.agreement || plan.subject?.features || {};
      const features = {
        person: plan.verb.person ?? agreement.person ?? 3,
        number: plan.verb.number ?? agreement.number ?? "singular",
        tense: plan.verb.tense || "present",
        ...(plan.verb.features || {})
      };
      if (features.tense === "past" && !features.gender && agreement.gender) {
        features.gender = agreement.gender;
      }
      const finiteVerb = await morphology.inflect(plan.verb.lemma, features);
      if (!finiteVerb) return null;
      predicateText = finiteVerb;
    } else {
      predicateText = await realizePart(plan.predicate);
      if (!predicateText) return null;
    }

    const predicateParts = [plan.negation ? "не" : "", predicateText];
    if (plan.object) {
      const objectText = await realizePart(plan.object);
      if (!objectText) return null;
      if (plan.object?.preposition) predicateParts.push(clean(plan.object.preposition));
      predicateParts.push(objectText);
    }
    for (const complement of plan.complements || []) {
      const text = await realizePart(complement);
      if (!text) continue;
      if (complement?.preposition) predicateParts.push(clean(complement.preposition), text);
      else predicateParts.push(text);
    }

    const separator = plan.copula === "dash" ? " — " : " ";
    let sentence = subject + separator + predicateParts.filter(Boolean).join(" ");
    sentence = clean(sentence);
    if (!sentence) return null;
    sentence = capitalize(sentence);
    const punctuation = [".", "?", "!"].includes(plan.punctuation) ? plan.punctuation : ".";
    return sentence + punctuation;
  }

  root.syntaxGenerator = Object.freeze({ realizeSentence, realizeStructure, realizeVerbPhrase, realizePart, realizeAP, realizeAdverb, realizeParticiple, realizeGerund, realizeRelativeClause, realizePhr, realizeUtt, realizeText });
})();