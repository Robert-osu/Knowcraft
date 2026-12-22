(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createRussianSentenceConstructions = ({ node, normalizeFeatures, mergeFeatures, validateGerundControl, mkV }) => {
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
  function mkProgrVP(vp) { return vp?.category==="VP" ? node("VP",{...vp,progressive:true,progressiveStrategy:"russian-imperfective-present"}) : null; }
    return Object.freeze({
      mkTense, mkAnteriority, mkTTAnt, mkPolarity,
      mkImpersCl, mkGenericCl, mkCleftNP, mkCleftAdv,
      mkExistNP, mkExistNPAdv, mkProgrVP
    });
  };
})();
