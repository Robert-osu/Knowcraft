(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VERSION = 1;

  // GF is treated as an external grammar contract. This adapter translates
  // constructor/category names into the existing Knowcraft grammar API;
  // it deliberately does not implement morphology or syntax itself.
  const CATEGORY_MAP = Object.freeze({
    N: "N", A: "A", A2: "A2", Pron: "Pron", Det: "Det", Num: "Num",
    N2: "N2", N3: "N3", CN: "CN", NP: "NP", Prep: "Prep", PP: "PP",
    Adv: "Adv", V: "V", V2: "V2", V3: "V3", VV: "VV", VS: "VS",
    VA: "VA", V2V: "V2V", V2S: "V2S", V2A: "V2A", VP: "VP",
    Comp: "Comp", Cl: "Cl", S: "S", IP: "IP", IAdv: "IAdv",
    RP: "RP", RCl: "RCl", QCl: "QCl", QS: "QS", AP: "AP",
    AdvCl: "AdvCl", Participle: "Participle", Gerund: "Gerund",
    // GF categories with no first-class Knowcraft equivalent yet.
    Predet: null, Quant: null, Card: null, Ord: null, DAP: null,
    Numeral: null, Digits: null, Decimal: null, Conj: null, Subj: null,
    IDet: null, IQuant: null, IComp: null, ClSlash: null, SSlash: null,
    VPSlash: null, RS: null, Imp: null, Utt: null, Phr: null, Text: null
  });

  const CONSTRUCTOR_MAP = Object.freeze({
    UseN: "mkCN", UseA: "mkAP", PositA: "mkAP",
    DetCN: "mkNP", UsePron: "mkNP", UsePN: "mkNP",
    ComplN2: "mkComplN2", ComplN3: "mkComplN3",
    RelCN: "mkRelCN", AdjCN: "mkCN", AdvCN: "mkModCN",
    PredVP: "mkCl", UseCl: "mkS", QuestCl: "mkQCl",
    RelVP: "mkRCl", RelSlash: "mkRCl", IdRP: "mkRP",
    ComplVV: "mkVV", ComplVS: "mkVS", ComplVA: "mkVA",
    ComplSlash: "mkVP", UseV: "mkVP",
    ComplA2: "mkComplA2", ComparA: "mkAP",
    PrepNP: "mkPP", SubjS: "mkAdvCl",
    ConjNP: "mkConjNP", ConjAP: "mkConjAP",
    ConjS: "mkConjS", ConjVP: "mkConjVP"
  });

  const MODULES = Object.freeze({
    Noun: ["nominal-phrases", "determiners", "possessives", "relational-nouns", "nominal-modifiers"],
    Verb: ["valency-frames", "complement-types", "verb-phrases", "passive", "reflexive", "slash-complements"],
    Adjective: ["adjective-phrases", "comparison", "adjective-complements", "degree-modifiers"],
    Adverb: ["adverbial-phrases", "prepositional-phrases", "comparative-adverbs", "subordinate-adverbials"],
    Numeral: ["cardinals", "ordinals", "digit-strings", "decimals", "numeral-agreement"],
    Sentence: ["clauses", "sentence-forms", "imperatives", "embedded-clauses", "ellipsis-and-slash"],
    Question: ["polar-questions", "wh-questions", "interrogative-pronouns", "interrogative-adverbs", "multi-wh"],
    Relative: ["relative-clauses", "relative-pronouns", "relative-complements"],
    Conjunction: ["coordination", "correlative-coordination", "agreement-in-coordination"],
    Phrase: ["utterances", "vocatives", "polite-imperatives"],
    Text: ["punctuation", "multi-sentence-text"],
    Structural: ["closed-class-lexicon", "pronouns", "prepositions", "subordinators"],
    Idiom: ["existentials", "impersonals", "clefts", "progressives", "self-constructions"],
    Tense: ["tense", "aspectual-anteriority", "polarity", "conditional-mood"]
  });

  function getApi() {
    const grammar = root.russianGrammar;
    if (!grammar) throw new Error("Knowcraft Russian grammar API is not loaded.");
    return grammar;
  }

  function resolveCategory(gfCategory) {
    if (!Object.prototype.hasOwnProperty.call(CATEGORY_MAP, gfCategory)) {
      return { status: "unknown", gfCategory, knowcraftCategory: null };
    }
    const knowcraftCategory = CATEGORY_MAP[gfCategory];
    return {
      status: knowcraftCategory ? "mapped" : "not-implemented",
      gfCategory,
      knowcraftCategory
    };
  }

  function resolveConstructor(gfConstructor) {
    const method = CONSTRUCTOR_MAP[gfConstructor] || null;
    const api = root.russianGrammar;
    return {
      gfConstructor,
      method,
      status: !method ? "not-mapped" : typeof api?.[method] === "function" ? "available" : "api-unavailable"
    };
  }

  function construct(gfConstructor, ...args) {
    const resolution = resolveConstructor(gfConstructor);
    if (resolution.status !== "available") {
      return { ok: false, ...resolution, value: null };
    }
    return {
      ok: true,
      ...resolution,
      value: getApi()[resolution.method](...args)
    };
  }

  function inspect() {
    const api = root.russianGrammar;
    const categories = Object.keys(CATEGORY_MAP).map(resolveCategory);
    const constructors = Object.keys(CONSTRUCTOR_MAP).map(resolveConstructor);
    return Object.freeze({
      schema: "knowcraft.gf-rgl-adapter",
      version: VERSION,
      source: "GrammaticalFramework/gf-rgl",
      language: "Russian",
      runtime: "native-knowcraft",
      categories,
      constructors,
      modules: Object.keys(MODULES).map(name => ({
        name,
        domains: MODULES[name],
        status: api ? "inventory-in-progress" : "api-unavailable"
      }))
    });
  }

  root.gfRglAdapter = Object.freeze({
    version: VERSION,
    source: "GrammaticalFramework/gf-rgl",
    resolveCategory,
    resolveConstructor,
    construct,
    inspect
  });
})();