(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VALENCY_URL = "/static/assistant/knowledge/russian-verb-valency.json?v=10";
  const NOUN_VALENCY_URL = "/static/assistant/knowledge/russian-noun-valency.json?v=1";
  const CASES = new Set(["nominative", "genitive", "dative", "accusative", "instrumental", "prepositional", "vocative"]);
  const CATEGORIES = new Set(["N", "A", "A2", "Pron", "PN", "GN", "SN", "LN", "Det", "Quant", "Predet", "Num", "Card", "ACard", "Ord", "DAP", "Numeral", "Digits", "Decimal", "Digit", "Sub10", "Sub100", "Sub1000", "Sub1000000", "Sub1000000000", "Sub1000000000000", "Dig", "MU", "SC", "RS", "N2", "N3", "CN", "NP", "Prep", "PP", "Adv", "AdV", "V", "V2", "V3", "VV", "VS", "VQ", "VA", "V2V", "V2S", "V2Q", "V2A", "VPSlash", "VP", "Comp", "Cl", "ClSlash", "SSlash", "Imp", "S", "IP", "IAdv", "IComp", "IDet", "IQuant", "QVP", "RP", "RCl", "QCl", "QS", "Conj", "DConj", "ConjVP", "ConjS", "ConjRS", "ListS", "ListRS", "ListAdv", "ListAdV", "ListIAdv", "ListNP", "ListAP", "ListCN", "ListDAP", "Tense", "Ant", "Temp", "Pol", "Utt", "PConj", "Voc", "Phr", "Text", "AP", "AdvCl", "Participle", "Gerund", "AdA", "AdN", "CAdv", "Subj", "Interj"]);
  const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  let valencyPromise = null;
  let nounValencyPromise = null;

  function node(category, fields = {}) {
    if (!CATEGORIES.has(category)) throw new TypeError("Unknown Russian grammar category: " + category);
    return Object.freeze({ category, ...fields });
  }

  function validCase(value, fallback = "nominative") {
    const result = value || fallback;
    if (!CASES.has(result)) throw new TypeError("Unsupported Russian grammatical case: " + result);
    return result;
  }

  const FEATURE_VALUES = Object.freeze({
    number: new Set(["singular", "plural"]),
    gender: new Set(["masculine", "feminine", "neuter"]),
    tense: new Set(["present", "past", "future"]),
    aspect: new Set(["perfective", "imperfective", "unknown"]),
    mood: new Set(["indicative", "imperative", "conditional", "infinitive"]),
    polarity: new Set(["positive", "negative"]),
    anteriority: new Set(["anterior", "simultaneous"]),
    voice: new Set(["active", "passive"]),
    animacy: new Set(["animate", "inanimate"])
  });
  const FEATURE_KEYS = new Set([...Object.keys(FEATURE_VALUES), "person", "case"]);

  function normalizeFeatures(source = {}, options = {}) {
    if (!source || typeof source !== "object" || Array.isArray(source)) return null;
    const result = {};
    for (const [key, raw] of Object.entries(source)) {
      if (raw == null || !FEATURE_KEYS.has(key)) continue;
      let value = raw;
      if (key === "person") {
        value = Number(raw);
        if (![1, 2, 3].includes(value)) return null;
      } else if (key === "case") {
        if (!CASES.has(value)) return null;
      } else if (FEATURE_VALUES[key] && !FEATURE_VALUES[key].has(value)) {
        return null;
      }
      result[key] = value;
    }
    if (source.animate != null && result.animacy == null) {
      if (typeof source.animate !== "boolean") return null;
      result.animacy = source.animate ? "animate" : "inanimate";
    }
    if (options.freeze === false) return result;
    return Object.freeze(result);
  }

  function mergeFeatures(...sources) {
    const merged = {};
    for (const source of sources) {
      if (!source) continue;
      const normalized = normalizeFeatures(source, { freeze: false });
      if (!normalized) return null;
      Object.assign(merged, normalized);
    }
    return Object.freeze(merged);
  }

  async function loadValencyLexicon() {
    if (!valencyPromise) {
      valencyPromise = fetch(VALENCY_URL, { credentials: "same-origin", cache: "force-cache" })
        .then(async response => {
          if (!response.ok) throw new Error("Russian verb valency lexicon unavailable: " + response.status);
          const data = await response.json();
          if (data?.schema !== "knowcraft.russian-verb-valency" || !Array.isArray(data.verbs)) {
            throw new Error("Invalid Russian verb valency lexicon.");
          }
          const verbs = new Map();
          for (const entry of data.verbs) {
            const frameTypes = { V: [], V2: ["NP"], V3: ["NP", "NP"], VV: ["VP"], VS: ["S"], VQ: ["QS"], VA: ["AP"], V2V: ["NP", "VP"], V2S: ["NP", "S"], V2Q: ["NP", "QS"], V2A: ["NP", "AP"] };
            if (!entry?.lemma || !Object.prototype.hasOwnProperty.call(frameTypes, entry.category)
              || !["imperfective","perfective"].includes(entry.aspect)) continue;
            const expectedTypes = frameTypes[entry.category];
            const complements = Array.isArray(entry.complements) ? entry.complements : [];
            if (complements.length !== expectedTypes.length) continue;
            const invalidFrame = complements.some((item, index) => {
              const expectedType = expectedTypes[index];
              if (expectedType === "NP") return !CASES.has(item.case)
                || (item.preposition && typeof item.preposition !== "string");
              if (item.category !== expectedType) return true;
              if (item.preposition && typeof item.preposition !== "string") return true;
              return item.case != null && !CASES.has(item.case);
            });
            if (invalidFrame) continue;
            const key = normalize(entry.lemma);
            if (!verbs.has(key)) verbs.set(key, Object.freeze({
              ...entry,
              lemma: key,
              complements: Object.freeze(complements.map((item, index) => Object.freeze({
                ...item, category: item.category || expectedTypes[index]
              })))
            }));
          }
          return { data, verbs };
        })
        .catch(error => {
          valencyPromise = null;
          throw error;
        });
    }
    return valencyPromise;
  }

  async function loadNounValencyLexicon() {
    if(!nounValencyPromise){
      nounValencyPromise=fetch(NOUN_VALENCY_URL,{credentials:"same-origin",cache:"force-cache"})
        .then(async response=>{
          if(!response.ok)throw new Error("Russian noun valency lexicon unavailable: "+response.status);
          const data=await response.json();
          if(data?.schema!=="knowcraft.russian-noun-valency"||!Array.isArray(data.entries))throw new Error("Invalid Russian noun valency lexicon.");
          const nouns=new Map();
          for(const entry of data.entries){
            if(!entry?.lemma||!["N2","N3"].includes(entry.category))continue;
            const expected=entry.category==="N2"?1:2,complements=Array.isArray(entry.complements)?entry.complements:[];
            if(complements.length!==expected)continue;
            const invalid=complements.some(item=>!item||!CASES.has(item.case)||(item.preposition!=null&&typeof item.preposition!=="string"));
            if(invalid)continue;
            const key=normalize(entry.lemma);
            if(!nouns.has(key))nouns.set(key,Object.freeze({...entry,lemma:key,complements:Object.freeze(complements.map(item=>Object.freeze({...item})))}));
          }
          return{data,nouns};
        }).catch(error=>{nounValencyPromise=null;throw error;});
    }
    return nounValencyPromise;
  }

  async function getRelationalNoun(lemma) {
    const {nouns}=await loadNounValencyLexicon();
    const entry=nouns.get(normalize(lemma));
    if(!entry)return null;
    const lexical=await root.morphologyEngine?.getLexicalEntry?.(entry.lemma);
    if(lexical?.partOfSpeech!=="noun")return null;
    const head=mkN(entry.lemma,lexical);
    if(entry.category==="N2")return mkN2(head,entry.complements[0]);
    return mkN3(head,entry.complements[0],entry.complements[1]);
  }




  const CARDINALS = Object.freeze({
    1: { masculine: "один", feminine: "одна", neuter: "одно", plural: "одни" },
    2: { masculine: "два", feminine: "две", neuter: "два", plural: "два" },
    3: { masculine: "три", feminine: "три", neuter: "три", plural: "три" },
    4: { masculine: "четыре", feminine: "четыре", neuter: "четыре", plural: "четыре" },
    5: { masculine: "пять", feminine: "пять", neuter: "пять", plural: "пять" },
    6: { masculine: "шесть", feminine: "шесть", neuter: "шесть", plural: "шесть" },
    7: { masculine: "семь", feminine: "семь", neuter: "семь", plural: "семь" },
    8: { masculine: "восемь", feminine: "восемь", neuter: "восемь", plural: "восемь" },
    9: { masculine: "девять", feminine: "девять", neuter: "девять", plural: "девять" },
    10: { masculine: "десять", feminine: "десять", neuter: "десять", plural: "десять" }
  });

  const grammarNumerals = root.createRussianGrammarNumerals({ node });
  const {
    numeralAgreement, renderRussianCardinal, renderRussianCardinalInflected, renderRussianOrdinalParts, mkNum, mkNumeralConstructor, mkNumCN, realizeNumeralCN
  } = grammarNumerals;
  const grammarVerbDerivatives = root.createRussianGrammarVerbDerivatives({ node, normalize, normalizeFeatures });
  const { mkParticiple, mkGerund } = grammarVerbDerivatives;

  function mkNumSg() { return node("Num", { number: "singular", size: "one", surface: "" }); }
  function mkNumPl() { return node("Num", { number: "plural", size: "all", surface: "" }); }
  function mkNumCard(card) {
    if (card?.category !== "Card" || card.value == null) return null;
    return node("Num", { value: card.value, surface: card.surface || renderRussianCardinal(card.value), number: numeralAgreement(card.value), card });
  }
  function mkACard(text) {
    return text == null || String(text).trim() === "" ? null : node("ACard", { text: String(text).trim() });
  }
  function mkCard(kind, value, surface = null) {
    if (!["digits", "decimal", "numeral"].includes(kind) || value == null) return null;
    const numericSource = kind === "decimal" ? String(value).replace(",", ".") : value;
    const numeric = Number(numericSource);
    return node("Card", { kind, value: Number.isFinite(numeric) ? numeric : null, surface: surface == null ? String(value) : String(surface) });
  }
  function mkNumDigits(value) { return mkCard("digits", value); }
  function mkNumDecimal(value) { return mkCard("decimal", value); }
  function mkNumNumeral(value) { return mkCard("numeral", value?.category === "Numeral" ? value.value : value, value?.surface || value?.text || null); }
  function mkNumeral(value, surface = null) {
    if (value == null && !surface) return null;
    return node("Numeral", { value: Number.isFinite(Number(value)) ? Number(value) : value, surface: surface || String(value) });
  }
  function mkMU(text, options = {}) {
    if (!text) return null;
    return node("MU", { text: String(text), gender: options.gender || "masculine" });
  }
  function mkAdNum(adverb,card) {
    if(!adverb||card?.category!=="Card"||!card.surface)return null;
    if(adverb.category==="AdN"&&adverb.comparative){
      const comparative=Object.freeze({...adverb.comparative,punctuation:false});
      const surface=[comparative.text,comparative.preposition,card.surface].filter(Boolean).join(" ");
      return node("Card",{...card,surface,modifier:comparative.text,comparative});
    }
    const modifier=normalize(typeof adverb==="string"?adverb:adverb.text||adverb.lemma||adverb.surface);
    return modifier?node("Card",{...card,surface:modifier+" "+card.surface,modifier}):null;
  }
  function mkOrd(kind,value,surface=null) {
    if(!["digits","numeral","superlative","numeral-superlative"].includes(kind)||value==null)return null;
    const raw=value?.value??value,valueText=value?.lemma||raw;
    const ordinalParts=value?.ordinalParts||(kind==="digits"||kind==="numeral"?renderRussianOrdinalParts(raw):null);
    return node("Ord",{kind,value:valueText,...(surface?{surface:String(surface)}:{}),ordinalParts:ordinalParts||null});
  }
  function mkOrdDigits(value) { return mkOrd("digits", value); }
  function mkOrdNumeral(value) { return mkOrd("numeral", value); }
  function mkOrdSuperl(adjective) { return adjective?.category === "A" ? mkOrd("superlative", adjective) : null; }
  function mkOrdNumeralSuperl(numeral, adjective) {
    if (numeral?.category !== "Numeral" || adjective?.category !== "A" || !numeral.ordinalParts) return null;
    return node("Ord", {
      kind: "numeral-superlative",
      value: adjective.lemma,
      numeral: Object.freeze({
        value: numeral.value,
        surface: numeral.surface || numeral.text || null,
        ordinalParts: numeral.ordinalParts
      })
    });
  }
  const grammarNames = root.createRussianGrammarNames({ node, CASES, normalizeFeatures, mkPrep });
  const {
    mkGN, mkSN, mkLN, mkGivenName, mkMaleSurname, mkFemaleSurname,
    mkPlSurname, mkFullName, mkUseLN, mkPlainLN, mkInLN, mkAdjLN,
    mkPN, mkUsePN
  } = grammarNames;

  const grammarNominals = root.createRussianGrammarNominals({
    node, normalize, validCase, normalizeFeatures, mergeFeatures, mkUsePN, mkParticiple
  });
  const {
    getPersonalPronounForm,
    mkN, mkPron, mkCN, mkDet, mkDetCN, mkQuant, mkPredet, mkDetQuant, mkDetQuantOrd, mkIndefArt, mkDefArt, mkPossPron, mkUsePron, mkDetNP, mkDetCNNP, mkN2, mkN3, mkComplN3, mkUseN2, mkUse2N3, mkUse3N3, mkAdjCN, mkAdvCN, mkSentCN, mkApposCN, mkPossNP, mkPartNP, mkMassNP, mkPredetNP, mkAdvNP, mkExtAdvNP, mkPPartNP, mkCountNP, mkAdjDAP, mkDetDAP, mkQuantityNP, mkComplN2, mkModCN, mkNP
  } = grammarNominals;

  const grammarAdjectives = root.createRussianGrammarAdjectives({ node, normalize, validCase, mkNP });
  const {
    mkA, mkA2, mkComplA2, mkAP, mkUseA2, mkReflA2, mkComparA, mkUseComparA,
    mkCAdv, mkCAdvAP, mkAdjOrd, mkSentAP, mkAdA, mkAdAP, mkAdvAP,
    mkPositAdvAdj, mkComparAdvAdj, mkComparAdvAdjS, mkAdAdv, mkPositAdAAdj,
    mkAdnCAdv, mkComp
  } = grammarAdjectives;



  async function realizeDeterminer(determiner, agreement, grammaticalCase, animate) {
    return russianNPRealization
      ? russianNPRealization.realizeDeterminer(determiner, agreement, grammaticalCase, animate)
      : null;
  }

  
  



  const russianCoordination = root.createRussianCoordination({ node, mergeFeatures });
  const { coordinationMembers, mkCoordinationBase, mkCoordinationCons, normalizeCoordinationConjunction, validCoordination, formatCoordination, mkConjNP, mkConjVP, mkConjS, mkConjRS, mkConjAdv, mkConjAdV, mkConjIAdv, mkConjCN, mkConjDet, mkConjAP } = russianCoordination;



  const grammarClauses = root.createRussianGrammarClauses({ node, normalize });
  const { mkAdvCl, resolveTemporalRelation, resolveConditionalType, resolveDiscourseRelation, resolveClauseRelation, resolveComparisonRelation, resolveResultRelation, interpretAdverbialClause } = grammarClauses;
  const grammarAdverbials = root.createRussianGrammarAdverbials({
    node, normalize, validCase, realizeNP, interpretAdverbialClause
  });
  const {
    getPrepositionCases, mkPrep, mkPP, realizePP, mkAdv, mkAdV,
    mkAdvVP, mkExtAdvVP, mkAdVVP, mkAdvVPSlash, mkAdVVPSlash, mkCompAdv,
    mkAdvImp, mkAdvS, mkExtAdvS, mkAdvSlash
  } = grammarAdverbials;

  const grammarUtterances = root.createRussianGrammarUtterances({ node });
  const {
    mkInterj, mkUttS, mkUttQS, mkUttImp, mkUttIP, mkUttIAdv, mkUttNP, mkUttAdv,
    mkUttVP, mkUttCN, mkUttCard, mkUttAP, mkUttInterj, mkNoPConj, mkPConjConj,
    mkNoVoc, mkVocNP, mkPhrUtt, mkTEmpty, mkTFullStop, mkTQuestMark, mkTExclMark,
    mkImpPl1, mkImpP3, mkSelfAdvVP, mkSelfAdVVP, mkSelfNP
  } = grammarUtterances;





  const grammarVerbs = root.createRussianGrammarVerbs({
    node, normalize, normalizeFeatures, validCase, resolveClauseRelation,
    loadValencyLexicon, mkVP
  });
  const {
    mkV, mkVV, mkVS, mkVerbComplementType, mkModalVP, mkComplVV, mkComplVS, mkComplVQ, mkComplVA, mkVQ, mkV2Q, insertSlashComplement, mkSlashV2a, mkSlash2V3, mkSlash3V3, mkSlashV2V, mkSlashV2S, mkSlashV2Q, mkSlashV2A, mkSlashVV, mkVPSlashPrep, mkComplSlash, mkSlashV2VNP, mkVA, mkV2V, mkV2S, mkV2A, mkV2, mkV3, getVerb
  } = grammarVerbs;

  const russianInterrogativeRelative = root.createRussianInterrogativeRelative({
    node, normalize, validCase, insertSlashComplement, mkVP, buildEmbeddedSlashSentence,
    applyClauseAdverbials, sentenceFeatures, applyClauseFeatures, mergeFeatures
  });
  const {
    INTERROGATIVE_FORMS, INTERROGATIVE_ADVERBS,
    mkIP, mkIAdv, mkRelNP, mkRP, mkRCl, mkRelCN, mkEmbedQS, mkExistIP, mkExistIPAdv, mkUseQCl, mkRelS, mkQuestCl, mkQuestVP, mkQuestIAdv, mkQuestSlash, mkRelCl, mkRelVP, mkRelSlash, mkFunRP, mkUseRCl, mkQCl, mkQS, mkIQuant, mkIDet, mkIdetCN, mkIdetIP, mkAdvIP, mkPrepIP, mkAdvIAdv, mkCompIAdv, mkCompIP, mkQuestIComp, mkComplSlashIP, mkAdvQVP, mkAddAdvQVP, mkQuestQVP
  } = russianInterrogativeRelative;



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
  function mkVP(verb, complements = [], options = {}) {
    if (!verb || !["V", "V2", "V3", "VV", "VS", "VQ", "VA", "V2V", "V2S", "V2Q", "V2A"].includes(verb.category)) return null;
    const frames = verb.category === "V" ? [] : verb.complements;
    if (!Array.isArray(complements) || complements.length !== frames.length) return null;
    if (complements.some((item, index) => {
      const frame = frames[index], expected = frame.category || "NP";
      if (item?.category !== expected && !(["IP", "RP"].includes(item?.category) && expected === "NP")) return true;
      if (expected === "NP" && item?.caseExplicit && item.grammaticalCase !== frame.case) return true;
      return false;
    })) return null;
    const lexicalVerb = verb.category === "V" ? verb : verb.verb;
    const features = mergeFeatures(
      { tense: "present", mood: "indicative", polarity: "positive", voice: lexicalVerb?.voice || "active" },
      lexicalVerb?.features,
      options.features,
      { tense: options.tense, mood: options.mood, polarity: options.polarity }
    );
    if (!features) return null;
    const adverbials = (options.adverbials || [])
      .filter(item => ["Adv", "PP", "AdvCl", "Gerund"].includes(item?.category))
      .map(item => item?.category === "AdvCl" ? interpretAdverbialClause(item, features) : item);
    return node("VP", {
      verb,
      complements: Object.freeze(complements.slice()),
      adverbials: Object.freeze(adverbials),
      postModifiers: Object.freeze((options.postModifiers || []).slice()),
      tense: features.tense,
      mood: features.mood,
      polarity: features.polarity,
      voice: features.voice,
      features
    });
  }



  const russianSentenceConstructions = root.createRussianSentenceConstructions({
    node, normalizeFeatures, mergeFeatures, validateGerundControl, mkV
  });
  const {
    mkTense, mkAnteriority, mkTTAnt, mkPolarity,
    mkImpersCl, mkGenericCl, mkCleftNP, mkCleftAdv,
    mkExistNP, mkExistNPAdv, mkProgrVP
  } = russianSentenceConstructions;

  function mkPrepNP(preposition, nounPhrase) {
    if (preposition?.category !== "Prep" || nounPhrase?.category !== "NP") return null;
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
      const text = modifier.category === "PP" ? await realizePP(modifier) : await realizeAdverb(modifier);
      if (!text) return null;
      result += " " + text;
    }
    return result;
  }
  async function realizeIP(phrase, grammaticalCase = null) {
    if (phrase?.category !== "IP") return null;
    const targetCase = validCase(grammaticalCase || phrase.grammaticalCase);
    let result = INTERROGATIVE_FORMS[phrase.lemma]?.[targetCase] || null;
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
    if (predicate?.category !== "VP") return null;
    const features = mergeFeatures(predicate.features, { mood: "imperative", polarity: options.polarity || "positive" });
    return features ? node("Imp", { predicate: { ...predicate, features }, number: options.number || "singular" }) : null;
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

  function mkCl(subject, predicate, options = {}) {
    if (subject !== null && !["NP", "SC"].includes(subject?.category)) return null;
    if (!["VP", "ConjVP", "Comp"].includes(predicate?.category)) return null;
    if (predicate.category === "ConjVP" && !subject) return null;
    if (predicate.category === "VP" && !subject && predicate.mood !== "imperative") return null;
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

  async function realizeNP(np, grammaticalCase = null) {
    return russianNPRealization ? russianNPRealization.realizeNP(np, grammaticalCase) : null;
  }

  let russianNPRealization = null;

  russianNPRealization = root.createRussianNPRealization({
    node, validCase, formatCoordination, getPersonalPronounForm, mkNP,
    realizeNumeralCN, realizePP, renderRussianCardinal, renderRussianCardinalInflected,
    selfAdjectiveForm: (...args) => selfAdjectiveForm(...args),
    inflectPronounAfterPreposition: (...args) => inflectPronounAfterPreposition(...args)
  });

  const russianStructuralGrammar = root.createRussianGrammarStructural({
    node, mkPron, mkPrep, mkAdv, mkAdV, mkPredet, mkDet, mkQuant,
    mkIQuant, mkNumPl, mkV, mkVV, mkV2
  });
  const { mkStructuralWord } = russianStructuralGrammar;

  root.russianGrammar = Object.freeze({
    categories: Object.freeze([...CATEGORIES]),
    featureValues: Object.freeze(Object.fromEntries(Object.entries(FEATURE_VALUES).map(([key, values]) => [key, Object.freeze([...values])]))),
    normalizeFeatures,
    mergeFeatures,
    loadValencyLexicon,
    loadNounValencyLexicon,
    getVerb,
    getRelationalNoun,
    mkN, mkPron, mkACard, mkPN, mkGN, mkSN, mkLN, mkGivenName, mkMaleSurname, mkFemaleSurname, mkPlSurname, mkFullName, mkUseLN, mkPlainLN, mkInLN, mkAdjLN, mkUsePN, mkUsePron, mkDet, mkDetCN, mkDetNP, mkDetCNNP, mkQuant, mkPredet, mkDetQuant, mkDetQuantOrd, mkIndefArt, mkDefArt, mkPossPron, mkPredetNP, mkNum, mkNumeralConstructor, mkNumSg, mkNumPl, mkNumCard, mkNumDigits, mkNumDecimal, mkNumNumeral, mkNumeral, mkMU, mkAdNum, mkOrdDigits, mkOrdNumeral, mkOrdSuperl, mkOrdNumeralSuperl, mkCard, mkOrd, mkNumCN, mkN2, mkN3, mkUseN2, mkUse2N3, mkUse3N3, mkCN, mkComplN2, mkComplN3, mkAdjCN, mkAdvCN, mkSentCN, mkApposCN, mkPossNP, mkPartNP, mkMassNP, mkAdvNP, mkExtAdvNP, mkPPartNP, mkRelNP, mkCountNP, mkAdjDAP, mkDetDAP, mkQuantityNP, mkModCN, mkParticiple, mkRP, mkRCl, mkRelCN, mkRelCl, mkRelVP, mkRelSlash, mkFunRP, mkUseRCl, mkNP, mkConjNP, mkConjRS, mkConjAdv, mkConjAdV, mkConjIAdv, mkConjCN, mkConjDet, mkA, mkA2, mkComplA2, mkAP, mkUseA2, mkReflA2, mkComparA, mkUseComparA, mkCAdv, mkCAdvAP, mkAdjOrd, mkSentAP, mkAdA, mkAdAP, mkAdvAP, mkPositAdvAdj, mkComparAdvAdj, mkComparAdvAdjS, mkAdAdv, mkPositAdAAdj, mkAdnCAdv, mkComp,
    mkPrep, mkPP, realizePP, mkAdv, mkAdV, mkAdvVP, mkExtAdvVP, mkAdVVP, mkAdvVPSlash, mkAdVVPSlash, mkCompAdv, mkAdvImp, mkAdvS, mkExtAdvS, mkAdvSlash, mkStructuralWord, mkPrepNP, mkSubj, mkSubjS, mkEmbedS, mkEmbedQS, mkEmbedVP, mkGerund, mkV, mkV2, mkV3, mkVV, mkModalVP, mkVS, mkVQ, mkVA, mkComplVV, mkComplVS, mkComplVQ, mkComplVA, mkV2V, mkV2S, mkV2Q, mkV2A, mkSlashV2a, mkSlash2V3, mkSlash3V3, mkSlashV2V, mkSlashV2S, mkSlashV2Q, mkSlashV2A, mkSlashVV, mkVPSlashPrep, mkComplSlash, mkSlashV2VNP, mkPassV2, mkReflVP, mkUseComp, mkUseCopula, mkVP, mkCoordinationBase, mkCoordinationCons, mkConjVP, mkConjS, mkConjRS, mkConjAdv, mkConjAdV, mkConjIAdv, mkConjNP, mkConjCN, mkConjDet, mkConjAP, mkCl, mkS, mkImpVP, mkPredSCVP, mkUseCl, mkUseQCl, mkSSubjS, mkRelS, mkSlashVP, mkSlashPrep, mkSlashVS, mkUseSlash, mkIP, realizeIP, mkIAdv, realizeIAdv, mkIQuant, mkIDet, mkIdetCN, mkIdetIP, mkAdvIP, mkPrepIP, mkAdvIAdv, mkCompIAdv, mkCompIP, mkQuestIComp, mkComplSlashIP, mkAdvQVP, mkAddAdvQVP, mkQuestQVP, mkQCl, mkQS, mkQuestCl, mkQuestVP, mkQuestIAdv, mkQuestSlash, mkAdvCl,
    validateGerundControl,
    resolveTemporalRelation, resolveConditionalType, resolveDiscourseRelation, resolveClauseRelation, interpretAdverbialClause,
    resolveComparisonRelation, resolveResultRelation,
    mkTense, mkAnteriority, mkTTAnt, mkPolarity, mkImpersCl, mkGenericCl, mkCleftNP, mkCleftAdv, mkExistNP, mkExistIP, mkExistNPAdv, mkExistIPAdv, mkProgrVP, mkImpPl1, mkImpP3, mkSelfAdvVP, mkSelfAdVVP, mkSelfNP,
    mkInterj, mkUttS, mkUttQS, mkUttImp, mkUttIP, mkUttIAdv, mkUttNP, mkUttAdv, mkUttVP, mkUttCN, mkUttCard, mkUttAP, mkUttInterj, mkNoPConj, mkPConjConj, mkNoVoc, mkVocNP, mkPhrUtt, mkTEmpty, mkTFullStop, mkTQuestMark, mkTExclMark,
    realizeNP, realizePP, 
  });
  window.dispatchEvent(new Event("knowcraft:russian-grammar-ready"));
})();