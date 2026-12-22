(() => {"use strict";const root=window.KnowcraftAssistant=window.KnowcraftAssistant||{};root.createRussianInterrogativeRelative=function(deps){const {node,normalize,validCase,insertSlashComplement,mkVP,buildEmbeddedSlashSentence,applyClauseAdverbials,sentenceFeatures,applyClauseFeatures,mergeFeatures}=deps;
  const INTERROGATIVE_FORMS = Object.freeze({
    кто: Object.freeze({ nominative: "кто", genitive: "кого", dative: "кому", accusative: "кого", instrumental: "кем", prepositional: "ком" }),
    что: Object.freeze({ nominative: "что", genitive: "чего", dative: "чему", accusative: "что", instrumental: "чем", prepositional: "чем" })
  });

  function mkIP(lemma, options = {}) {
    const normalized = normalize(lemma);
    if (!INTERROGATIVE_FORMS[normalized]) return null;
    const grammaticalCase = validCase(options.grammaticalCase || "nominative");
    return node("IP", { lemma: normalized, grammaticalCase, agreement: Object.freeze({ person: 3, number: "singular", gender: normalized === "что" ? "neuter" : "masculine" }), animate: normalized === "кто" });
  }

  const INTERROGATIVE_ADVERBS = new Set(["где", "куда", "откуда", "когда", "почему", "зачем", "как"]);

  function mkIAdv(text) {
    const value = normalize(text);
    return INTERROGATIVE_ADVERBS.has(value) ? node("IAdv", { text: value }) : null;
  }
function mkRelNP(nounPhrase, relativeClause) {
    if (nounPhrase?.category !== "NP" || !["RCl", "RS"].includes(relativeClause?.category)) return null;
    return node("NP", { ...nounPhrase, relativeClauses: Object.freeze([...(nounPhrase.relativeClauses || []), relativeClause]) });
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
    const relativeAdverbs = new Set(["где", "куда", "откуда", "когда", "почему", "зачем", "как"]);
    if (kind === "relative-adverbial" && !relativeAdverbs.has(adverb)) return null;
    const antecedentType = options.antecedentType || "entity";
    if (!["entity", "place", "time", "reason", "manner"].includes(antecedentType)) return null;
    return node("RCl", {
      kind,subject:subject||null,predicate,complementIndex,
      adverb:kind==="relative-adverbial"?adverb:null,
      preposition:kind==="relative-object"?(options.preposition||null):null,
      antecedentType,
      relativeMarker:kind==="relative-adverbial"?adverb:"который"
    });
  }


function mkRelCN(noun, relativeClause) {
    if (noun?.category !== "CN" || !["RCl", "RS"].includes(relativeClause?.category)) return null;
    return node("CN", { ...noun, relativeClauses: Object.freeze([...(noun.relativeClauses || []), relativeClause]) });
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

return Object.freeze({INTERROGATIVE_FORMS,INTERROGATIVE_ADVERBS,mkIP,mkIAdv,mkRelNP,mkRP,mkRCl,mkRelCN,mkEmbedQS,mkExistIP,mkExistIPAdv,mkUseQCl,mkRelS,mkQuestCl,mkQuestVP,mkQuestIAdv,mkQuestSlash,mkRelCl,mkRelVP,mkRelSlash,mkFunRP,mkUseRCl,mkQCl,mkQS,mkIQuant,mkIDet,mkIdetCN,mkIdetIP,mkAdvIP,mkPrepIP,mkAdvIAdv,mkCompIAdv,mkCompIP,mkQuestIComp,mkComplSlashIP,mkAdvQVP,mkAddAdvQVP,mkQuestQVP});};})();
