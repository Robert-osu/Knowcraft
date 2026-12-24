(() => {"use strict";const root=window.KnowcraftAssistant=window.KnowcraftAssistant||{};root.createRussianInterrogativeRelative=function(deps){const {node,normalize,validCase,matchesRelativeAgreement,insertSlashComplement,mkVP,buildEmbeddedSlashSentence,applyClauseAdverbials,sentenceFeatures,applyClauseFeatures,mergeFeatures,mkNP,realizeNP,realizePP,renderRussianCardinal,renderRussianCardinalInflected}=deps;
  // Lexical forms belong to the morphology dictionary; this set only
  // restricts which interrogative lemmas this GF category accepts.
  const INTERROGATIVE_LEMMAS = new Set(["кто", "что"]);

  function mkIP(lemma, options = {}) {
    const normalized = normalize(lemma);
    if (!INTERROGATIVE_LEMMAS.has(normalized)) return null;
    const grammaticalCase = validCase(options.grammaticalCase || "nominative");
    return node("IP", { lemma: normalized, grammaticalCase, agreement: Object.freeze({ person: 3, number: "singular", gender: normalized === "что" ? "neuter" : "masculine" }), animate: normalized === "кто" });
  }

  const RELATIVE_ADVERB_TYPES = Object.freeze({
    где: "place",
    куда: "place",
    откуда: "place",
    когда: "time",
    почему: "reason",
    зачем: "reason",
    как: "manner"
  });
  const INTERROGATIVE_ADVERBS = new Set(Object.keys(RELATIVE_ADVERB_TYPES));
  const isRelativeAdverb = value => RELATIVE_ADVERB_TYPES[normalize(value)] !== undefined;
  const getRelativeAdverbType = value => RELATIVE_ADVERB_TYPES[normalize(value)] || null;

  function mkIAdv(text) {
    const value = normalize(text);
    return INTERROGATIVE_ADVERBS.has(value) ? node("IAdv", { text: value }) : null;
  }
function createRelativeClauseModifier(relativeClause) {
    return Object.freeze({ category: "RelativeClauseModifier", clause: relativeClause, extended: true });
  }

  function mkRelNP(nounPhrase, relativeClause) {
    if (nounPhrase?.category !== "NP" || !["RCl", "RS"].includes(relativeClause?.category)) return null;
    const expected = relativeClause.relativeAgreement || null;
    if (expected && !matchesRelativeAgreement(
      nounPhrase.agreement || {},
      nounPhrase.animate,
      { ...expected, grammaticalCase: relativeClause.relativeCase, animate: relativeClause.relativeAnimate }
    )) return null;
    const modifier = createRelativeClauseModifier(relativeClause);
    if (nounPhrase.cn?.category === "CN") {
      const cn = Object.freeze({
        ...nounPhrase.cn,
        postModifiers: Object.freeze([...(nounPhrase.cn.postModifiers || []), modifier])
      });
      return node("NP", { ...nounPhrase, cn });
    }
    return node("NP", { ...nounPhrase, postModifiers: Object.freeze([...(nounPhrase.postModifiers || []), modifier]) });
  }


function mkRP() { return node("RP", { lemma: "который" }); }


function mkRCl(subject, predicate, options = {}) {
    const kind = options.kind || "relative-subject";
    if (!["relative-subject", "relative-object", "relative-adverbial"].includes(kind) || predicate?.category !== "VP") return null;
    if (kind === "relative-subject" && subject !== null) return null;
    if (kind !== "relative-subject" && subject?.category !== "NP") return null;
    const complementIndex = Number.isInteger(options.complementIndex) ? options.complementIndex : -1;
    const gap=Number.isInteger(complementIndex)?predicate.complements[complementIndex]:null;
    const validRelativeGap=gap?.category==="RP"||(gap?.category==="PP"&&gap.phrase?.category==="RP");
    if(kind==="relative-object"&&(complementIndex<0||!validRelativeGap))return null;
    const adverb = normalize(options.adverb || "");
    if (kind === "relative-adverbial" && !isRelativeAdverb(adverb)) return null;
    const antecedentType = options.antecedentType || "entity";
    if (!["entity", "place", "time", "reason", "manner"].includes(antecedentType)) return null;
    return node("RCl", {
      kind,subject:subject||null,predicate,complementIndex,
      adverb:kind==="relative-adverbial"?adverb:null,
      preposition:kind==="relative-object"?(options.preposition||null):null,
      antecedentType,
      relativeAgreement:kind==="relative-object"?(options.relativeAgreement||null):null,
      relativeCase:kind==="relative-object"?(options.relativeCase||null):null,
      relativeAnimate:kind==="relative-object"?(options.relativeAnimate??null):null,
      relativeMarker:kind==="relative-adverbial"?adverb:"который"
    });
  }


function mkRelCN(noun, relativeClause) {
    if (noun?.category !== "CN" || !["RCl", "RS"].includes(relativeClause?.category)) return null;
    const modifier = createRelativeClauseModifier(relativeClause);
    return node("CN", { ...noun, postModifiers: Object.freeze([...(noun.postModifiers || []), modifier]) });
  }


function mkEmbedQS(question) {
    return question?.category === "QS" ? node("SC", { source: question, marker: null }) : null;
  }


function mkExistIP(interrogative) {
    return interrogative?.category === "IP" ? node("QCl", { kind: "existential-wh", question: interrogative }) : null;
  }


function mkExistIPAdv(interrogative, adverb) {
    return interrogative?.category === "IP" && ["Adv", "PP"].includes(adverb?.category)
      ? node("QCl", { kind: "existential-wh-adverbial", question: interrogative, adverb }) : null;
  }


function mkUseQCl(temp, polarity, questionClause) {
    if(questionClause?.category!=="QCl")return null;
    const features=sentenceFeatures(temp,polarity);
    if(!features)return null;
    let predicate=questionClause.predicate||null;
    if(predicate?.category==="QVP"){
      const inner=applyClauseFeatures(predicate.predicate,features);
      if(!inner)return null;
      const wrapperFeatures=mergeFeatures(predicate.features||{},features);
      predicate={...predicate,...(wrapperFeatures?{features:wrapperFeatures}:{}),predicate:inner};
    }else if(predicate?.category==="VP"||predicate?.category==="ConjVP"){
      predicate=applyClauseFeatures(predicate,features);
      if(!predicate)return null;
    }
    return node("QS",{clause:{...questionClause,predicate,features}});
  }


function mkRelS(sentence,relativeSentence) {
    if(sentence?.category!=="S"||relativeSentence?.category!=="RS")return null;
    return node("S",{...sentence,relativeSentence:Object.freeze({...relativeSentence,antecedentType:"sentence"})});
  }


function mkQuestCl(clause) {
    if (clause?.category !== "Cl" || clause.subject?.category !== "NP" || clause.predicate?.category !== "VP") return null;
    return node("QCl", { kind: "polar", question: null, subject: clause.subject, predicate: clause.predicate, features: clause.features });
  }


function mkQuestVP(interrogative, predicate) {
    if (interrogative?.category !== "IP" || predicate?.category !== "VP") return null;
    return node("QCl", { kind: "wh-subject", question: interrogative, subject: null, predicate });
  }


function mkQuestIAdv(interrogativeAdverb, clause) {
    if (interrogativeAdverb?.category !== "IAdv" || clause?.category !== "Cl" || clause.subject?.category !== "NP" || clause.predicate?.category !== "VP") return null;
    return node("QCl", { kind: "wh-adverb", question: interrogativeAdverb, subject: clause.subject, predicate: clause.predicate, features: clause.features });
  }


function mkQuestSlash(interrogative, clauseSlash) {
    if (interrogative?.category !== "IP" || clauseSlash?.category !== "ClSlash") return null;
    if(clauseSlash.baseClause){
      const gap=clauseSlash.gap||{},question=node("IP",{...interrogative,grammaticalCase:gap.case||"accusative"});
      let predicate=clauseSlash.baseClause.predicate;
      if(clauseSlash.embeddedSentenceSlash){
        const embedded=buildEmbeddedSlashSentence(clauseSlash.embeddedSentenceSlash,question);
        if(!embedded||predicate?.category!=="VP")return null;
        const complements=(predicate.complements||[]).slice(),index=clauseSlash.embeddedComplementIndex??0;
        if(index<0||index>=complements.length)return null;
        complements[index]=embedded;predicate={...predicate,complements:Object.freeze(complements)};
      }
      if(clauseSlash.adverbials?.length)predicate=applyClauseAdverbials(predicate,clauseSlash.adverbials);
      return node("QCl",{kind:"wh-object",question,subject:clauseSlash.baseClause.subject,predicate,complementIndex:-1,preposition:gap.preposition||null});
    }
    if (!clauseSlash.subject || !clauseSlash.slash) return null;
    const slash = clauseSlash.slash;
    const placeholder = node("IP", { ...interrogative, grammaticalCase: slash.gap.case || "accusative" });
    const inserted = insertSlashComplement(slash, placeholder);
    const predicate = inserted && mkVP(slash.verb, inserted.complements, {
      adverbials: [...(slash.adverbials || []), ...(clauseSlash.adverbials || [])],
      features: slash.features || clauseSlash.features || {}
    });
    if (!predicate) return null;
    return node("QCl", { kind: "wh-object", question: placeholder, subject: clauseSlash.subject, predicate, complementIndex: inserted.index, preposition: slash.gap.preposition || null });
  }


function mkRelCl(clause) {
    return clause?.category === "Cl" ? node("RCl", { kind: "relative-clause", sourceClause: clause }) : null;
  }


function mkRelVP(relativePronoun, predicate) {
    if (relativePronoun?.category !== "RP" || predicate?.category !== "VP") return null;
    return node("RCl", { kind: "relative-subject", subject: null, predicate, relativePronoun });
  }


function mkRelSlash(relativePronoun, clauseSlash) {
    if (relativePronoun?.category !== "RP" || clauseSlash?.category !== "ClSlash") return null;
    if(clauseSlash.baseClause){
      const gap=clauseSlash.gap||{},placeholder=node("RP",{...relativePronoun,grammaticalCase:gap.case||"accusative"});
      let predicate=clauseSlash.baseClause.predicate;
      if(clauseSlash.embeddedSentenceSlash){
        const embedded=buildEmbeddedSlashSentence(clauseSlash.embeddedSentenceSlash,placeholder);
        if(!embedded||predicate?.category!=="VP")return null;
        const complements=(predicate.complements||[]).slice(),index=clauseSlash.embeddedComplementIndex??0;
        if(index<0||index>=complements.length)return null;
        complements[index]=embedded;predicate={...predicate,complements:Object.freeze(complements)};
      }
      if(clauseSlash.adverbials?.length)predicate=applyClauseAdverbials(predicate,clauseSlash.adverbials);
      return node("RCl",{kind:"relative-object",subject:clauseSlash.baseClause.subject,predicate,complementIndex:-1,relativePronoun:placeholder,relativeCase:gap.case||"accusative",preposition:gap.preposition||null});
    }
    if (!clauseSlash.subject || !clauseSlash.slash) return null;
    const slash = clauseSlash.slash;
    const placeholder = node("RP", { ...relativePronoun, grammaticalCase: slash.gap.case || "accusative" });
    const inserted = insertSlashComplement(slash, placeholder);
    const predicate = inserted && mkVP(slash.verb, inserted.complements, {
      adverbials: [...(slash.adverbials || []), ...(clauseSlash.adverbials || [])],
      features: slash.features || clauseSlash.features || {}
    });
    return predicate ? node("RCl", { kind: "relative-object", subject: clauseSlash.subject, predicate, complementIndex: inserted.index, relativePronoun: placeholder, relativeCase: slash.gap.case || "accusative", preposition: slash.gap.preposition || null }) : null;
  }


function mkFunRP(preposition, nounPhrase, relativePronoun) {
    if (preposition?.category !== "Prep" || nounPhrase?.category !== "NP" || relativePronoun?.category !== "RP") return null;
    return node("RP", { prefix: nounPhrase, preposition, relativePronoun });
  }


function mkUseRCl(temp, polarity, relativeClause) {
    if(relativeClause?.category!=="RCl")return null;
    const features=sentenceFeatures(temp,polarity);
    if(!features)return null;
    let normalized=relativeClause;
    if(relativeClause.kind==="relative-clause"&&relativeClause.sourceClause?.category==="Cl"){
      const source=relativeClause.sourceClause,predicate=applyClauseFeatures(source.predicate,features);
      if(["VP","ConjVP"].includes(source.predicate?.category)&&!predicate)return null;
      const sourceFeatures=mergeFeatures(source.features||{},features);
      if(!sourceFeatures)return null;
      normalized={...relativeClause,sourceClause:{...source,predicate,features:sourceFeatures}};
    }else{
      const predicate=applyClauseFeatures(relativeClause.predicate,features);
      if(["VP","ConjVP"].includes(relativeClause.predicate?.category)&&!predicate)return null;
      normalized={...relativeClause,predicate};
    }
    return node("RS",{relativeClause:normalized,features});
  }


function mkQCl(question, subject, predicate, options = {}) {
    const kind = options.kind || (question ? "wh-subject" : "polar");
    if (!["polar", "wh-subject", "wh-adverb", "wh-object"].includes(kind) || predicate?.category !== "VP") return null;
    if (kind === "polar" && subject?.category !== "NP") return null;
    if (kind === "wh-subject" && (question?.category !== "IP" || subject !== null)) return null;
    if (kind === "wh-adverb" && (question?.category !== "IAdv" || subject?.category !== "NP")) return null;
    const complementIndex = Number.isInteger(options.complementIndex) ? options.complementIndex : -1;
    if (kind === "wh-object" && (question?.category !== "IP" || subject?.category !== "NP"
      || complementIndex < 0 || predicate.complements[complementIndex]?.category !== "IP")) return null;
    return node("QCl", { kind, question: question || null, subject: subject || null, predicate, complementIndex });
  }


function mkQS(questionClause) {
    return questionClause?.category === "QCl" ? node("QS", { clause: questionClause }) : null;
  }


function mkIQuant(lemma = "какой", options = {}) {
    const value=normalize(lemma),gender=options.gender||"masculine",number=options.number||"singular";
    if(!["какой","который","сколько"].includes(value)||!["masculine","feminine","neuter"].includes(gender)||!["singular","plural"].includes(number))return null;
    return node("IQuant",{lemma:value,gender,number});
  }


function mkIDet(quantifier, numeral) {
    if (quantifier?.category !== "IQuant" || numeral?.category !== "Num") return null;
    return node("IDet", { quantifier, numeral });
  }


function mkIdetCN(determiner, commonNoun) {
    if (determiner?.category !== "IDet" || commonNoun?.category !== "CN") return null;
    return node("IP", { lemma: determiner.quantifier.lemma, interrogativeDeterminer: determiner, cn: commonNoun,
      grammaticalCase: "nominative", agreement: Object.freeze({ person: 3, number: determiner.numeral.number || (determiner.numeral.value === 1 ? "singular" : "plural"), gender: commonNoun.head.gender || "masculine" }),
      animate: commonNoun.head.animacy === "animate" });
  }


function mkIdetIP(determiner) {
    if (determiner?.category !== "IDet") return null;
    return node("IP", { lemma: determiner.quantifier.lemma, interrogativeDeterminer: determiner,
      grammaticalCase: "nominative", agreement: Object.freeze({ person: 3, number: determiner.numeral.number || (determiner.numeral.value === 1 ? "singular" : "plural"), gender: determiner.quantifier.gender || "masculine" }), animate: false });
  }


function mkAdvIP(interrogative, adverb) {
    if (interrogative?.category !== "IP" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("IP", { ...interrogative, adverbModifier: adverb });
  }


function mkPrepIP(preposition, interrogative) {
    if (preposition?.category !== "Prep" || interrogative?.category !== "IP") return null;
    return node("IAdv", { preposition, phrase: interrogative });
  }


function mkAdvIAdv(interrogativeAdverb, adverb) {
    if (interrogativeAdverb?.category !== "IAdv" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("IAdv", { ...interrogativeAdverb, modifiers: Object.freeze([...(interrogativeAdverb.modifiers || []), adverb]) });
  }


function mkCompIAdv(interrogativeAdverb) {
    return interrogativeAdverb?.category === "IAdv" ? node("IComp", { interrogativeAdverb }) : null;
  }


function mkCompIP(interrogative) {
    return interrogative?.category === "IP" ? node("IComp", { interrogative }) : null;
  }


function mkQuestIComp(interrogativeComplement, nounPhrase) {
    if (interrogativeComplement?.category !== "IComp" || nounPhrase?.category !== "NP") return null;
    return node("QCl", { kind: "wh-complement", question: interrogativeComplement, subject: nounPhrase, predicate: null });
  }


function mkComplSlashIP(slash, interrogative) {
    if (slash?.category !== "VPSlash" || interrogative?.category !== "IP" || (slash.gap?.category || "NP") !== "NP") return null;
    const placeholder = node("IP", { ...interrogative, grammaticalCase: slash.gap.case || "accusative" });
    const inserted = insertSlashComplement(slash, placeholder);
    const predicate = inserted ? mkVP(slash.verb, inserted.complements, {
      adverbials: slash.adverbials || [],
      features: slash.features || {}
    }) : null;
    return predicate ? node("QVP", { predicate, question: placeholder, complementIndex: inserted.index, adverbials: Object.freeze([]) }) : null;
  }


function mkAdvQVP(predicate, interrogativeAdverb) {
    if (predicate?.category !== "VP" || interrogativeAdverb?.category !== "IAdv") return null;
    return node("QVP", { predicate, question: null, complementIndex: -1, adverbials: Object.freeze([interrogativeAdverb]) });
  }


function mkAddAdvQVP(questionVP, interrogativeAdverb) {
    if (questionVP?.category !== "QVP" || interrogativeAdverb?.category !== "IAdv") return null;
    return node("QVP", { ...questionVP, adverbials: Object.freeze([...(questionVP.adverbials || []), interrogativeAdverb]) });
  }


function mkQuestQVP(interrogative, questionVP) {
    if (interrogative?.category !== "IP" || questionVP?.category !== "QVP") return null;
    return node("QCl", { kind: "multi-wh", question: interrogative, subject: null, predicate: questionVP });
  }

async function realizeIP(phrase, grammaticalCase = null) {
    if (phrase?.category !== "IP") return null;
    const targetCase = validCase(grammaticalCase || phrase.grammaticalCase);
    const lexicalEntry = await root.morphologyEngine?.getLexicalEntry?.(phrase.lemma, "pronoun");
    let result = lexicalEntry?.category === "interrogative"
      ? root.morphologyEngine?.form?.(lexicalEntry, { case: targetCase }) || null
      : null;
    if (phrase.interrogativeDeterminer) {
      const quantifier = phrase.interrogativeDeterminer.quantifier;
      const agreement = phrase.agreement || {};
      const numeral = phrase.interrogativeDeterminer.numeral;
      const howMany = quantifier.lemma === "сколько";
      const adjective = howMany
        ? ({ nominative: "сколько", genitive: "скольких", dative: "скольким", accusative: phrase.animate ? "скольких" : "сколько", instrumental: "сколькими", prepositional: "скольких" })[targetCase]
        : await root.morphologyEngine?.inflect?.(quantifier.lemma, {
          partOfSpeech: "adjective", case: targetCase,
          number: agreement.number || "singular", gender: agreement.gender || "masculine",
          animate: phrase.animate
        });
      if (!adjective) return null;
      if (phrase.cn) {
        const nounCase=howMany&&["nominative","accusative"].includes(targetCase)?"genitive":targetCase;
        const nounNumber=howMany?"plural":agreement.number;
        const nounPhrase = mkNP(phrase.cn, { grammaticalCase: nounCase, number: nounNumber, gender: agreement.gender });
        const noun = nounPhrase ? await realizeNP(nounPhrase, nounCase) : null;
        if (!noun) return null;
        const hasNumericValue=numeral?.value!=null;
        const generated=hasNumericValue?renderRussianCardinal(Number(numeral.value),agreement.gender||"masculine"):null;
        const masculineGenerated=hasNumericValue?renderRussianCardinal(Number(numeral.value),"masculine"):null;
        const custom=hasNumericValue&&numeral.surface&&numeral.surface!==generated&&numeral.surface!==masculineGenerated?numeral.surface:null;
        const numberForm=howMany||!hasNumericValue?"":numeral.forms?.[targetCase]||(custom&&/^\d+(?:[.,]\d+)?$/u.test(custom)?custom:custom&&["nominative","accusative"].includes(targetCase)?custom:custom?null:renderRussianCardinalInflected(Number(numeral.value),agreement.gender||"masculine",targetCase,phrase.animate&&targetCase==="accusative"));
        if(!howMany&&hasNumericValue&&!numberForm)return null;
        const number=numberForm&&Number(numeral.value)!==1?numberForm:"";
        result = [adjective,number,noun].filter(Boolean).join(" ");
      } else {
        const hasNumericValue=numeral?.value!=null;
        const generated=hasNumericValue?renderRussianCardinal(Number(numeral.value),agreement.gender||"masculine"):null;
        const masculineGenerated=hasNumericValue?renderRussianCardinal(Number(numeral.value),"masculine"):null;
        const custom=hasNumericValue&&numeral.surface&&numeral.surface!==generated&&numeral.surface!==masculineGenerated?numeral.surface:null;
        const numberForm=howMany||!hasNumericValue?"":numeral.forms?.[targetCase]||(custom&&/^\d+(?:[.,]\d+)?$/u.test(custom)?custom:custom&&["nominative","accusative"].includes(targetCase)?custom:custom?null:renderRussianCardinalInflected(Number(numeral.value),agreement.gender||"masculine",targetCase,phrase.animate&&targetCase==="accusative"));
        if(!howMany&&hasNumericValue&&!numberForm)return null;
        const number=numberForm&&Number(numeral.value)!==1?numberForm:"";
        result = [adjective,number].filter(Boolean).join(" ");
      }
    }
    if (!result) return null;
    if (phrase.adverbModifier) {
      const modifier = phrase.adverbModifier.category === "PP"
        ? await realizePP(phrase.adverbModifier)
        : await root.syntaxGenerator?.realizeAdverb?.(phrase.adverbModifier);
      if (!modifier) return null;
      result += " " + modifier;
    }
    return result;
  }

  async function realizeIAdv(adverb) {
    if (adverb?.category !== "IAdv") return null;
    if (Array.isArray(adverb.members)) {
      const parts = [];
      for (const member of adverb.members) {
        const part = await realizeIAdv(member);
        if (!part) return null;
        parts.push(part);
      }
      return parts.length > 1
        ? parts.slice(0, -1).join(", ") + " " + (adverb.conjunction || "и") + " " + parts[parts.length - 1]
        : parts[0] || null;
    }
    let result = adverb.text || "";
    if (adverb.preposition && adverb.phrase) {
      const phrase = await realizeIP(adverb.phrase, adverb.preposition.grammaticalCase);
      if (!phrase) return null;
      result = adverb.preposition.text + " " + phrase;
    }
    if (!result) return null;
    for (const modifier of adverb.modifiers || []) {
      const text = modifier.category === "PP" ? await realizePP(modifier) : await root.syntaxGenerator?.realizeAdverb?.(modifier);
      if (!text) return null;
      result += " " + text;
    }
    return result;
  }

  
return Object.freeze({realizeIP,realizeIAdv,INTERROGATIVE_ADVERBS,RELATIVE_ADVERB_TYPES,isRelativeAdverb,getRelativeAdverbType,mkIP,mkIAdv,mkRelNP,mkRP,mkRCl,mkRelCN,mkEmbedQS,mkExistIP,mkExistIPAdv,mkUseQCl,mkRelS,mkQuestCl,mkQuestVP,mkQuestIAdv,mkQuestSlash,mkRelCl,mkRelVP,mkRelSlash,mkFunRP,mkUseRCl,mkQCl,mkQS,mkIQuant,mkIDet,mkIdetCN,mkIdetIP,mkAdvIP,mkPrepIP,mkAdvIAdv,mkCompIAdv,mkCompIP,mkQuestIComp,mkComplSlashIP,mkAdvQVP,mkAddAdvQVP,mkQuestQVP});};})();
