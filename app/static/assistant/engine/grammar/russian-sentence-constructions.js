(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createRussianSentenceConstructions = ({ node, normalizeFeatures, mergeFeatures, mkPron, mkNP, mkV, mkVP, mkVPSlashPrep, mkSlashV2a, mkComplSlash, interpretAdverbialClause, matchesShortParticipleAgreement }) => {
  const GF_TENSES = Object.freeze({ TPres: "present", TPast: "past", TFut: "future", TCond: "conditional" });
  function mkTense(name) { return Object.prototype.hasOwnProperty.call(GF_TENSES,name) ? node("Tense",{name,tense:GF_TENSES[name]}) : null; }
  function mkAnteriority(name) { return ["ASimul","AAnter"].includes(name) ? node("Ant",{name,anteriority:name==="AAnter"?"anterior":"simultaneous"}) : null; }
  function mkTTAnt(tense, anteriority) {
    if (tense?.category!=="Tense" || anteriority?.category!=="Ant") return null;
    return node("Temp",{tense:tense.tense,tenseName:tense.name,anteriority:anteriority.anteriority,anteriorityName:anteriority.name,
      features:normalizeFeatures({tense:tense.tense==="conditional"?"past":tense.tense,mood:tense.tense==="conditional"?"conditional":"indicative",anteriority:anteriority.anteriority})});
  }
  function mkPolarity(name) { return name==="PPos" ? node("Pol",{polarity:"positive",name}) : name==="PNeg" ? node("Pol",{polarity:"negative",name}) : null; }
  function mkCleftNP(nounPhrase, relativeSentence) {
    if (nounPhrase?.category !== "NP" || relativeSentence?.category !== "RS") return null;
    return node("Cl", { idiom: "cleft-np", subject: nounPhrase, relativeClause: relativeSentence,
      features: normalizeFeatures({ person: 3, number: "singular", gender: "neuter" }) });
  }
  function mkCleftAdv(adverb, sentence) {
    if (!["Adv", "PP"].includes(adverb?.category) || sentence?.category !== "S") return null;
    return node("Cl", { idiom: "cleft-adv", adverb, sentence,
      features: normalizeFeatures({ person: 3, number: "singular", gender: "neuter" }) });
  }
  function mkExistNP(nounPhrase) {
    if (nounPhrase?.category !== "NP") return null;
    return node("Cl", { idiom: "existential", subject: nounPhrase,
      features: normalizeFeatures(nounPhrase.agreement || { person: 3, number: "singular", gender: "masculine" }) });
  }
  function mkExistNPAdv(nounPhrase, adverb) {
    if (nounPhrase?.category !== "NP" || !["Adv", "PP"].includes(adverb?.category)) return null;
    return node("Cl", { idiom: "existential-adverbial", subject: nounPhrase, adverb,
      features: normalizeFeatures(nounPhrase.agreement || { person: 3, number: "singular", gender: "masculine" }) });
  }
    
  function mkImpersCl(vp) { return vp?.category==="VP"&&validateGerundControl(vp,null,{idiom:"impersonal"}) ? node("Cl",{idiom:"impersonal",subject:null,predicate:vp,features:mergeFeatures(vp.features,{person:3,number:"singular",gender:"neuter"})}) : null; }
  function mkGenericCl(vp) { return vp?.category==="VP"&&validateGerundControl(vp,null,{idiom:"generic"}) ? node("Cl",{idiom:"generic",subject:null,predicate:vp,features:mergeFeatures(vp.features,{person:2,number:"singular",gender:"masculine"})}) : null; }
  function mkImplicitSubject(features = {}) {
    const person = Number(features.person || 3);
    const number = features.number || "singular";
    const gender = features.gender || "masculine";
    const lemma = number === "plural"
      ? (person === 1 ? "мы" : person === 2 ? "вы" : "они")
      : person === 1 ? "я" : person === 2 ? "ты"
        : gender === "feminine" ? "она" : gender === "neuter" ? "оно" : "он";
    const pronoun = mkPron(lemma);
    const subject = pronoun && mkNP(pronoun, { grammaticalCase: "nominative" });
    return subject ? node("NP", {
      ...subject,
      implicitSubject: true,
      implicitSubjectSource: "finite-verb-agreement"
    }) : null;
  }
  function mkProgrVP(vp) { return vp?.category==="VP" ? node("VP",{...vp,progressive:true,progressiveStrategy:"russian-imperfective-present"}) : null; }
  function mkPrepNP(preposition, nounPhrase) {
    if (preposition?.category !== "Prep" || nounPhrase?.category !== "NP") return null;
    if (nounPhrase.caseExplicit && nounPhrase.grammaticalCase !== preposition.grammaticalCase) return null;
    return node("Adv", { preposition, phrase: nounPhrase, derivation: "prepositional-adverb" });
  }
  function mkSubj(text) {
    return text ? node("Subj", { text: String(text) }) : null;
  }
  function mkSubjS(subordinator, sentence) {
    if (subordinator?.category !== "Subj" || sentence?.category !== "S") return null;
    return node("Adv", { subordinator, sentence, derivation: "subordinate-adverbial" });
  }
  function mkEmbedS(sentence) {
    return sentence?.category === "S" ? node("SC", { source: sentence, marker: "что" }) : null;
  }
    function mkEmbedVP(phrase) {
    return phrase?.category === "VP" ? node("SC", { source: phrase, marker: null }) : null;
  }


  
  

  function sentenceFeatures(temp, polarity) {
    const source=typeof temp==="object"?(temp.features||temp):{};
    const tense=typeof temp==="string"?temp:temp?.tense||source.tense;
    const mood=source.mood||temp?.mood||null;
    const anteriority=source.anteriority||temp?.anteriority||null;
    const polarityValue=typeof polarity==="string"?polarity:polarity?.polarity;
    const normalizedTense=({Pres:"present",Past:"past",Fut:"future",Cond:"past"})[tense]||tense;
    const normalizedPolarity=({Pos:"positive",Neg:"negative"})[polarityValue]||polarityValue;
    return mergeFeatures({
      ...(normalizedTense?{tense:normalizedTense}:{}),
      ...(mood?{mood}:{}),
      ...(anteriority?{anteriority}:{}),
      ...(normalizedPolarity?{polarity:normalizedPolarity}:{})
    });
  }

  function applyClauseFeatures(predicate, features) {
    if(!predicate)return null;
    if(predicate.category==="VP"){
      const merged=mergeFeatures(predicate.features||{},features);
      return merged?{...predicate,features:merged}:null;
    }
    if(predicate.category==="ConjVP"){
      const members=(predicate.members||[]).map(member=>applyClauseFeatures(member,features));
      if(!members.length||members.some(member=>!member))return null;
      const wrapperFeatures=mergeFeatures(predicate.features||{},features);
      return {...predicate,members:Object.freeze(members),...(wrapperFeatures?{features:wrapperFeatures}:{})};
    }
    return predicate;
  }

  function applyClauseAdverbials(predicate, adverbials) {
    if(predicate?.category==="VP")return {...predicate,adverbials:Object.freeze([...(predicate.adverbials||[]),...adverbials])};
    if(predicate?.category==="ConjVP"){
      const members=(predicate.members||[]).map(member=>applyClauseAdverbials(member,adverbials));
      return {...predicate,members:Object.freeze(members)};
    }
    return predicate;
  }

  function mkImpVP(predicate, options = {}) {
    if (![ "VP", "ConjVP" ].includes(predicate?.category)) return null;
    const features = mergeFeatures(predicate.features, { mood: "imperative", polarity: options.polarity || "positive" });
    const imperativePredicate = features
      ? predicate.category === "ConjVP"
        ? { ...predicate, members: Object.freeze((predicate.members || []).map(member => {
            const memberFeatures = mergeFeatures(member.features || {}, {
              mood: "imperative", polarity: options.polarity || "positive"
            });
            return memberFeatures ? { ...member, features: memberFeatures } : null;
          })), features }
        : { ...predicate, features }
      : null;
    if (!imperativePredicate || imperativePredicate.members?.some(member => !member)) return null;
    return node("Imp", { predicate: imperativePredicate, number: options.number || "singular" });
  }
  function mkPredSCVP(sentenceComplement, predicate) {
    if (sentenceComplement?.category !== "SC" || predicate?.category !== "VP") return null;
    return mkCl(sentenceComplement, predicate);
  }

  function mkUseCl(temp, polarity, clause) {
    if(clause?.category!=="Cl")return null;
    const features=sentenceFeatures(temp,polarity);
    if(!features)return null;
    const predicate=applyClauseFeatures(clause.predicate,features);
    if(["VP","ConjVP"].includes(clause.predicate?.category)&&!predicate)return null;
    const clauseFeatures=mergeFeatures(clause.features||{},features);
    if(!clauseFeatures)return null;
    return node("S",{clause:{...clause,predicate,features:clauseFeatures}});
  }

  
  function mkSSubjS(first,subordinator,second) {
    if(first?.category!=="S"||subordinator?.category!=="Subj"||second?.category!=="S"||!String(subordinator.text||"").trim())return null;
    return node("S",{...first,subordinateClause:Object.freeze({sentence:second,subordinator:subordinator.text})});
  }

  
  function mkSlashVP(subject, slash) {
    if (subject?.category !== "NP" || slash?.category !== "VPSlash") return null;
    return node("ClSlash", { subject, slash, predicate: null });
  }
  function mkSlashPrep(clause, preposition) {
    if (clause?.category !== "Cl" || preposition?.category !== "Prep" || clause.subject?.category !== "NP" || clause.predicate?.category !== "VP") return null;
    const slash = mkVPSlashPrep(clause.predicate, preposition);
    return slash ? node("ClSlash", { subject: clause.subject, slash, features: clause.features, slashKind: "prepositional" }) : null;
  }
  function buildEmbeddedSlashSentence(sentenceSlash,gapFill=null) {
    const source=sentenceSlash?.source;
    if(source?.category!=="ClSlash")return null;
    if(source.baseClause?.category==="Cl"){
      const base=source.baseClause,predicate=base.predicate,features=sentenceSlash.features||{};
      let nextPredicate=predicate;
      if(source.embeddedSentenceSlash){
        const embedded=buildEmbeddedSlashSentence(source.embeddedSentenceSlash,gapFill);
        if(!embedded||predicate?.category!=="VP")return null;
        const index=Number.isInteger(source.embeddedComplementIndex)?source.embeddedComplementIndex:0;
        const complements=(predicate.complements||[]).slice();
        if(index<0||index>=complements.length)return null;
        complements[index]=embedded;
        nextPredicate={...predicate,complements:Object.freeze(complements)};
      }
      if(["VP","ConjVP"].includes(nextPredicate?.category))nextPredicate=applyClauseFeatures(nextPredicate,features);
      if(["VP","ConjVP"].includes(predicate?.category)&&!nextPredicate)return null;
      if(["VP","ConjVP"].includes(nextPredicate?.category))nextPredicate=applyClauseAdverbials(nextPredicate,source.adverbials||[]);
      const clauseFeatures=mergeFeatures(base.features||{},features);
      if(!clauseFeatures)return null;
      return node("S",{clause:{...base,predicate:nextPredicate,features:clauseFeatures},features:clauseFeatures});
    }
    const slash=source.slash;
    if(!source.subject||!slash?.verb)return null;
    const frames=slash.verb.complements||[];
    const gapIndex=Number.isInteger(slash.gapIndex)?slash.gapIndex:0;
    if(gapIndex<0||gapIndex>=frames.length)return null;
    const complements=Array.from({length:frames.length},(_,index)=>slash.complements?.[index]||null);
    if(gapFill){
      const expected=slash.gap?.category||"NP";
      if(expected==="NP"?!["NP","IP","RP"].includes(gapFill.category):gapFill.category!==expected)return null;
      complements[gapIndex]=gapFill;
    }else complements[gapIndex]=null;
    const features=sentenceSlash.features||slash.features||{};
    const predicate=node("VP",{
      verb:slash.verb,complements:Object.freeze(complements),
      adverbials:Object.freeze([...(slash.adverbials||[]),...(source.adverbials||[])]),features
    });
    const clause=node("Cl",{subject:source.subject,predicate,features});
    return node("S",{clause,features});
  }
  function mkSlashVS(subject, verb, sentenceSlash) {
    if (subject?.category !== "NP" || verb?.category !== "VS" || sentenceSlash?.category !== "SSlash") return null;
    const embedded = buildEmbeddedSlashSentence(sentenceSlash);
    if (!embedded) return null;
    const predicate = mkVP(verb, [embedded]);
    if (!predicate) return null;
    const innerGap = sentenceSlash.source?.gap || sentenceSlash.source?.slash?.gap || {};
    const baseClause = node("Cl", { subject, predicate });
    return node("ClSlash",{
      baseClause,
      gap:Object.freeze({category:innerGap.category||"NP",case:innerGap.case||"accusative",preposition:innerGap.preposition||null}),
      slashKind:"sentence-complement",embeddedSentenceSlash:sentenceSlash,embeddedComplementIndex:0
    });
  }

        
          
  function mkUseSlash(temp, polarity, clauseSlash) {
    if (clauseSlash?.category !== "ClSlash") return null;
    const features = sentenceFeatures(temp, polarity);
    return features ? node("SSlash", { source: clauseSlash, features }) : null;
  }

  
    function gerundsInPredicate(predicate, result = []) {
    if (predicate?.category === "ConjVP") {
      for (const member of predicate.members || []) gerundsInPredicate(member, result);
    } else if (predicate?.category === "VP") {
      for (const item of predicate.adverbials || []) if (item?.category === "Gerund") result.push(item);
    }
    return result;
  }
  function sameSyntacticSubject(left, right) {
    if (left === right) return true;
    if (!left || !right) return false;
    return Boolean(left.referentId && right.referentId && left.referentId === right.referentId);
  }
  function validateGerundControl(predicate, subject, options = {}) {
    const gerunds = gerundsInPredicate(predicate);
    if (!gerunds.length) return true;
    if (options.idiom === "impersonal") return false;
    for (const gerund of gerunds) {
      if (gerund.subjectControl !== "matrix-subject") return false;
      if (gerund.controllerSubject && (!subject || !sameSyntacticSubject(gerund.controllerSubject, subject))) return false;
      if (!subject && !["generic", "imperative"].includes(options.idiom) && options.mood !== "imperative") return false;
    }
    return true;
  }

  function scoreSubjectPredicateAgreement(subject, predicateFeatures) {
    const agreement = subject?.agreement || {};
    const features = predicateFeatures || {};
    if (features.number && agreement.number && features.number !== agreement.number) return -100;
    if (features.person && agreement.person && Number(features.person) !== Number(agreement.person)) return -100;
    if (features.tense === "past" && features.gender && agreement.gender && features.gender !== agreement.gender) return -100;
    return (features.number && agreement.number ? 1 : 0)
      + (features.person && agreement.person ? 0.8 : 0)
      + (features.gender && agreement.gender && features.tense === "past" ? 0.5 : 0);
  }

  function mkCl(subject, predicate, options = {}) {
    if (subject !== null && !["NP", "SC"].includes(subject?.category)) return null;
    if (!["VP", "ConjVP", "Comp"].includes(predicate?.category)) return null;
    if (predicate.category === "ConjVP" && !subject) return null;
    if (predicate.category === "VP" && !subject && predicate.mood !== "imperative") return null;
    if (subject?.category === "NP" && scoreSubjectPredicateAgreement(subject, { ...(predicate?.features || {}), ...(options.features || {}) }) <= -1) return null;
    const predicativeComplement = predicate.category === "Comp" ? predicate.complement
      : predicate.category === "VP" && predicate.copularComplement ? predicate.complements?.[0] : null;
    const predicativeParticiple = predicativeComplement?.category === "AP"
      ? (predicativeComplement.members || []).find(item => item?.category === "Participle" && item.short)
      : null;
    if (predicativeParticiple && (typeof matchesShortParticipleAgreement !== "function"
      || !matchesShortParticipleAgreement(predicativeParticiple, subject?.agreement || {}))) return null;
    const features = mergeFeatures(
      predicate?.features,
      options.features,
      { polarity: options.polarity, tense: options.tense, mood: options.mood },
      subject?.agreement
    );
    if (!features || !validateGerundControl(predicate, subject, { idiom: options.idiom, mood: features.mood })) return null;
    return node("Cl", {
      subject,
      predicate,
      features,
      punctuation: options.punctuation || "."
    });
  }

  function mkS(clause) {
    return clause?.category === "Cl" ? node("S", { clause }) : null;
  }

  function mkPassV2(transitiveVerb, options = {}) {
    if(transitiveVerb?.category!=="V2")return null;
    const lexicalVerb=transitiveVerb.verb;
    if(!lexicalVerb||lexicalVerb.reflexive)return null;
    if(options.agent!=null&&options.agent.category!=="NP")return null;
    const features=mergeFeatures(
      {tense:"present",mood:"indicative",polarity:"positive",voice:"passive"},
      lexicalVerb.features,options.features,
      {tense:options.tense,mood:options.mood,polarity:options.polarity,voice:"passive"}
    );
    if(!features)return null;
    return node("VP",{
      verb:transitiveVerb,complements:Object.freeze([]),
      adverbials:Object.freeze((options.adverbials||[]).filter(item=>["Adv","PP","AdvCl","Gerund"].includes(item?.category))
        .map(item=>item?.category==="AdvCl"?interpretAdverbialClause(item,features):item)),
      postModifiers:Object.freeze([]),tense:features.tense,mood:features.mood,polarity:features.polarity,
      voice:"passive",features,passiveConstruction:"reflexive",
      ...(options.agent?{passiveAgent:options.agent}:{})
    });
  }

  function mkReflVP(transitiveVerb, options = {}) {
    const slash = transitiveVerb?.category === "VPSlash" ? transitiveVerb
      : transitiveVerb?.category === "V2" ? mkSlashV2a(transitiveVerb) : null;
    if (!slash) return null;
    const reflexiveObject = node("NP", { reflexivePronoun: true, grammaticalCase: slash.gap.case, caseExplicit: true, agreement: Object.freeze({ person: 3, number: "singular" }), animate: true });
    return mkComplSlash(slash, reflexiveObject);
  }

  function mkUseCopula() {
    return node("VP", {
      verb: mkV("быть"),
      complements: Object.freeze([]),
      adverbials: Object.freeze([]),
      postModifiers: Object.freeze([]),
      features: normalizeFeatures({ tense: "present", voice: "active" }),
      copulaOnly: true
    });
  }
  function mkUseComp(comp) {
    if (comp?.category !== "Comp" || !comp.complement) return null;
    return node("VP", {
      verb: mkV("быть"),
      complements: Object.freeze([comp.complement]),
      adverbials: Object.freeze([]),
      postModifiers: Object.freeze([]),
      features: normalizeFeatures({ tense: "present", voice: "active" }),
      copularComplement: true,
      copula: comp.copula || "dash",
      complementKind: comp.complementKind || comp.complement.category
    });
  }

    return Object.freeze({
      mkTense, mkAnteriority, mkTTAnt, mkPolarity,
      mkImpersCl, mkGenericCl, mkImplicitSubject, mkCleftNP, mkCleftAdv,
      mkExistNP, mkExistNPAdv, mkProgrVP,
      mkPassV2, mkReflVP, mkUseCopula, mkUseComp,
      mkPrepNP, mkSubj, mkSubjS, mkEmbedS, mkEmbedVP, sentenceFeatures, applyClauseFeatures, applyClauseAdverbials, mkImpVP, mkPredSCVP, mkUseCl, mkSSubjS, mkSlashVP, mkSlashPrep, buildEmbeddedSlashSentence, mkSlashVS, mkUseSlash, gerundsInPredicate, sameSyntacticSubject, validateGerundControl, scoreSubjectPredicateAgreement, mkCl, mkS
    });
  };
})();
