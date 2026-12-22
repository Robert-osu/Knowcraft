(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function createRussianGrammarUtterances({ node }) {
  function mkInterj(text) {
    if (!text) return null;
    return node("Interj", { text: String(text) });
  }
  function mkUtt(cat,value,extra={}) { return ["S","QS","Imp","IP","IAdv","NP","Adv","VP","CN","Card","AP","Interj"].includes(cat)&&value?.category===cat?node("Utt",{sourceCategory:cat,value,...extra}):null; }
  function mkUttS(x){return mkUtt("S",x)} function mkUttQS(x){return mkUtt("QS",x)}
  function mkUttImp(pol,imp,number="singular"){return imp?.category==="Imp"&&["singular","plural","polite"].includes(number)?node("Utt",{sourceCategory:"Imp",value:imp,polarity:pol?.polarity||pol||"positive",number}):null;}
  function mkUttIP(x){return mkUtt("IP",x)} function mkUttIAdv(x){return mkUtt("IAdv",x)} function mkUttNP(x){return mkUtt("NP",x)} function mkUttAdv(x){return mkUtt("Adv",x)} function mkUttVP(x){return mkUtt("VP",x)} function mkUttCN(x){return mkUtt("CN",x)} function mkUttCard(x){return mkUtt("Card",x)} function mkUttAP(x){return mkUtt("AP",x)} function mkUttInterj(x){return mkUtt("Interj",x)}
  function mkNoPConj(){return node("PConj",{text:""})} function mkPConjConj(x){const text=typeof x==="string"?x:x?.text||x?.s2;return text?node("PConj",{text}):null;}
  function mkNoVoc(){return node("Voc",{text:""})} function mkVocNP(x){return x?.category==="NP"?node("Voc",{phrase:x}):null;}
  function mkPhrUtt(p,u,v){return p?.category==="PConj"&&u?.category==="Utt"&&v?.category==="Voc"?node("Phr",{pconj:p,utterance:u,vocative:v}):null;}
  function mkImpPl1(predicate) {
    return predicate?.category === "VP" ? node("Utt", { sourceCategory: "Idiom", value: { kind: "imp-pl1", predicate } }) : null;
  }
  function mkImpP3(nounPhrase, predicate) {
    return nounPhrase?.category === "NP" && predicate?.category === "VP"
      ? node("Utt", { sourceCategory: "Idiom", value: { kind: "imp-p3", subject: nounPhrase, predicate } }) : null;
  }
  function mkSelfAdvVP(predicate) {
    return predicate?.category === "VP" ? node("VP", { ...predicate, selfEmphasis: "postverbal" }) : null;
  }
  function mkSelfAdVVP(predicate) {
    return predicate?.category === "VP" ? node("VP", { ...predicate, selfEmphasis: "preverbal" }) : null;
  }
  function mkSelfNP(nounPhrase) {
    return nounPhrase?.category === "NP" ? node("NP", { ...nounPhrase, selfEmphasis: true }) : null;
  }
  function mkTEmpty(){return node("Text",{kind:"empty"})} function mkTFullStop(p,t){return p?.category==="Phr"&&t?.category==="Text"?node("Text",{kind:"full-stop",phrase:p,rest:t}):null;}
  function mkTQuestMark(p,t){return p?.category==="Phr"&&t?.category==="Text"?node("Text",{kind:"question",phrase:p,rest:t}):null;}
  function mkTExclMark(p,t){return p?.category==="Phr"&&t?.category==="Text"?node("Text",{kind:"exclamation",phrase:p,rest:t}):null;}

    return Object.freeze({
      mkInterj, mkUttS, mkUttQS, mkUttImp, mkUttIP, mkUttIAdv, mkUttNP, mkUttAdv,
      mkUttVP, mkUttCN, mkUttCard, mkUttAP, mkUttInterj, mkNoPConj, mkPConjConj,
      mkNoVoc, mkVocNP, mkPhrUtt, mkTEmpty, mkTFullStop, mkTQuestMark, mkTExclMark,
      mkImpPl1, mkImpP3, mkSelfAdvVP, mkSelfAdVVP, mkSelfNP
    });
  }

  root.createRussianGrammarUtterances = createRussianGrammarUtterances;
})();
