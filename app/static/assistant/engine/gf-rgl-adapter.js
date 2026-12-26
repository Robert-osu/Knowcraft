(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VERSION = 155;
  const INVENTORY_URL = "/static/assistant/knowledge/gf-rgl-inventory.json?v=247";
  const IMPLEMENTED_CONSTRUCTORS = new Set(["AAnter","ASimul","AdAP","AdAdv","AdNum","AdVVP","AdVVPSlash","AddAdvQVP","AdjCN","AdjDAP","AdjLN","AdjOrd","AdnCAdv","AdvAP","AdvCN","AdvIAdv","AdvIP","AdvImp","AdvNP","AdvQVP","AdvS","AdvSlash","AdvVP","AdvVPSlash","ApposCN","CAdvAP","CleftAdv","CleftNP","CompAP","CompAdv","CompCN","CompIAdv","CompIP","CompNP","ComparA","ComparAdvAdj","ComparAdvAdjS","ComplA2","ComplN2","ComplN3","ComplSlash","ComplSlashIP","ComplVA","ComplVQ","ComplVS","ComplVV","ConjAP","ConjAdV","ConjAdv","ConjCN","ConjDet","ConjIAdv","ConjNP","ConjRS","ConjS","ConjVP","BaseVP","ConsVP","CountNP","D_0","D_1","D_2","D_3","D_4","D_5","D_6","D_7","D_8","D_9","DefArt","DetCN","DetDAP","DetNP","DetQuant","DetQuantOrd","EmbedQS","EmbedS","EmbedVP","ExistIP","ExistIPAdv","ExistNP","ExistNPAdv","ExtAdvNP","ExtAdvS","ExtAdvVP","FemaleSurname","FullName","FunRP","GenericCl","GivenName","IDig","IFrac","IIDig","IdRP","IdetCN","IdetIP","IdetQuant","ImpP3","ImpPl1","ImpVP","ImpersCl","InLN","IndefArt","MaleSurname","MassNP","NegDecimal","NoPConj","NoVoc","NumCard","NumDecimal","NumDigits","NumNumeral","NumPl","NumSg","OrdDigits","OrdNumeral","OrdNumeralSuperl","OrdSuperl","PConjConj","PNeg","PPartNP","PPos","PartNP","PassV2","PhrUtt","PlSurname","PlainLN","PosDecimal","PositA","PositAdAAdj","PositAdvAdj","PossNP","PossPron","PredSCVP","PredVP","PredetNP","PrepIP","PrepNP","ProgrVP","QuantityNP","QuestCl","QuestIAdv","QuestIComp","QuestQVP","QuestSlash","QuestVP","ReflA2","ReflVP","RelCN","RelCl","RelNP","RelS","RelSlash","RelVP","SSubjS","SelfAdVVP","SelfAdvVP","SelfNP","SentAP","SentCN","Slash2V3","Slash3V3","SlashPrep","SlashV2A","SlashV2Q","SlashV2S","SlashV2V","SlashV2VNP","SlashV2a","SlashVP","SlashVS","SlashVV","SubjS","TCond","TEmpty","TExclMark","TFullStop","TFut","TPast","TPres","TQuestMark","TTAnt","Use2N3","Use3N3","UseA2","UseCl","UseComp","UseComparA","UseCopula","UseLN","UseN","UseN2","UsePN","UsePron","UseQCl","UseRCl","UseSlash","UseV","UttAP","UttAdv","UttCN","UttCard","UttIAdv","UttIP","UttImpPl","UttImpPol","UttImpSg","UttInterj","UttNP","UttQS","UttS","UttVP","VPSlashPrep","VocNP","above_Prep","after_Prep","all_Predet","almost_AdA","almost_AdN","although_Subj","always_AdV","and_Conj","as_CAdv","at_least_AdN","at_most_AdN","because_Subj","before_Prep","behind_Prep","between_Prep","both7and_DConj","but_PConj","by8agent_Prep","by8means_Prep","can8know_VV","can_VV","during_Prep","either7or_DConj","every_Det","everybody_NP","everything_NP","everywhere_Adv","except_Prep","few_Det","for_Prep","from_Prep","have_V2","he_Pron","here7from_Adv","here7to_Adv","here_Adv","how8many_IDet","how8much_IAdv","how_IAdv","i_Pron","if_Subj","if_then_Conj","in8front_Prep","in_Prep","it_Pron","language_title_Utt","less_CAdv","many_Det","more_CAdv","most_Predet","much_Det","must_VV","n2","n3","n4","n5","n6","n7","n8","n9","no_Quant","no_Utt","nobody_NP","not_Predet","nothing_NP","num","on_Prep","only_Predet","or_Conj","otherwise_PConj","part_Prep","please_Voc","possess_Prep","pot0","pot01","pot0as1","pot1","pot110","pot111","pot1as2","pot1plus","pot1to19","pot2","pot21","pot2as3","pot2plus","pot3","pot31","pot3as4","pot3decimal","pot3plus","pot4","pot41","pot4as5","pot4decimal","pot4plus","pot5","pot51","pot5decimal","pot5plus","quite_Adv","she_Pron","so_AdA","somePl_Det","someSg_Det","somebody_NP","something_NP","somewhere_Adv","that_Quant","that_Subj","there7from_Adv","there7to_Adv","there_Adv","therefore_PConj","they_Pron","this_Quant","through_Prep","to_Prep","too_AdA","under_Prep","very_AdA","want_VV","we_Pron","whatPl_IP","whatSg_IP","when_IAdv","when_Subj","where_IAdv","which_IQuant","whoPl_IP","whoSg_IP","why_IAdv","with_Prep","without_Prep","yes_Utt","youPl_Pron","youPol_Pron","youSg_Pron"]);

  // Only mappings whose input/output shape is compatible are callable here.
  // Broader GF constructors remain inventoried until an explicit translator
  // is implemented; a similarly named API method is not enough.
  const CONSTRUCTOR_MAP = Object.freeze({
    CleftNP: "mkCleftNP",
    CleftAdv: "mkCleftAdv",
    ExistNP: "mkExistNP",
    ExistIP: "mkExistIP",
    ExistNPAdv: "mkExistNPAdv",
    ExistIPAdv: "mkExistIPAdv",
    ImpPl1: "mkImpPl1",
    ImpP3: "mkImpP3",
    SelfAdvVP: "mkSelfAdvVP",
    SelfAdVVP: "mkSelfAdVVP",
    SelfNP: "mkSelfNP",
    GivenName: "mkGivenName", MaleSurname: "mkMaleSurname", FemaleSurname: "mkFemaleSurname",
    PlSurname: "mkPlSurname", FullName: "mkFullName", UseLN: "mkUseLN", PlainLN: "mkPlainLN",
    InLN: "mkInLN", AdjLN: "mkAdjLN",

    BaseS: "mkCoordinationBase", ConsS: "mkCoordinationCons",
    BaseVP: "mkCoordinationBase", ConsVP: "mkCoordinationCons",
    BaseRS: "mkCoordinationBase", ConsRS: "mkCoordinationCons",
    BaseAdv: "mkCoordinationBase", ConsAdv: "mkCoordinationCons",
    BaseAdV: "mkCoordinationBase", ConsAdV: "mkCoordinationCons",
    BaseIAdv: "mkCoordinationBase", ConsIAdv: "mkCoordinationCons",
    BaseAP: "mkCoordinationBase", ConsAP: "mkCoordinationCons",
    BaseDAP: "mkCoordinationBase", ConsDAP: "mkCoordinationCons",
    BaseNP: "mkCoordinationBase", ConsNP: "mkCoordinationCons",
    BaseCN: "mkCoordinationBase", ConsCN: "mkCoordinationCons",

    num: "mkNumeralConstructor",
    n2: "mkNumeralConstructor",
    n3: "mkNumeralConstructor",
    n4: "mkNumeralConstructor",
    n5: "mkNumeralConstructor",
    n6: "mkNumeralConstructor",
    n7: "mkNumeralConstructor",
    n8: "mkNumeralConstructor",
    n9: "mkNumeralConstructor",
    pot01: "mkNumeralConstructor",
    pot0: "mkNumeralConstructor",
    pot0as1: "mkNumeralConstructor",
    pot110: "mkNumeralConstructor",
    pot111: "mkNumeralConstructor",
    pot1to19: "mkNumeralConstructor",
    pot1: "mkNumeralConstructor",
    pot1plus: "mkNumeralConstructor",
    pot1as2: "mkNumeralConstructor",
    pot21: "mkNumeralConstructor",
    pot2: "mkNumeralConstructor",
    pot2plus: "mkNumeralConstructor",
    pot2as3: "mkNumeralConstructor",
    pot31: "mkNumeralConstructor",
    pot3: "mkNumeralConstructor",
    pot3plus: "mkNumeralConstructor",
    pot3as4: "mkNumeralConstructor",
    pot3decimal: "mkNumeralConstructor",
    pot41: "mkNumeralConstructor",
    pot4: "mkNumeralConstructor",
    pot4plus: "mkNumeralConstructor",
    pot4as5: "mkNumeralConstructor",
    pot4decimal: "mkNumeralConstructor",
    pot51: "mkNumeralConstructor",
    pot5: "mkNumeralConstructor",
    pot5plus: "mkNumeralConstructor",
    pot5decimal: "mkNumeralConstructor",
    IDig: "mkNumeralConstructor",
    IIDig: "mkNumeralConstructor",
    D_0: "mkNumeralConstructor",
    D_1: "mkNumeralConstructor",
    D_2: "mkNumeralConstructor",
    D_3: "mkNumeralConstructor",
    D_4: "mkNumeralConstructor",
    D_5: "mkNumeralConstructor",
    D_6: "mkNumeralConstructor",
    D_7: "mkNumeralConstructor",
    D_8: "mkNumeralConstructor",
    D_9: "mkNumeralConstructor",
    PosDecimal: "mkNumeralConstructor",
    NegDecimal: "mkNumeralConstructor",
    IFrac: "mkNumeralConstructor",
    DetCN: "mkDetCNNP",
    UsePN: "mkUsePN",
    UsePron: "mkUsePron",
    PredetNP: "mkPredetNP",
    PPartNP: "mkPPartNP",
    AdvNP: "mkAdvNP",
    ExtAdvNP: "mkExtAdvNP",
    RelNP: "mkRelNP",
    DetNP: "mkDetNP",
    DetQuant: "mkDetQuant",
    DetQuantOrd: "mkDetQuantOrd",
    NumSg: "mkNumSg",
    NumPl: "mkNumPl",
    NumCard: "mkNumCard",
    NumDigits: "mkNumDigits",
    CoordinatePair: "mkCoordinatePair",
    AgentVP: "mkAgentVP",
    AgentName: "mkAgentName",
    NumDecimal: "mkNumDecimal",
    NumNumeral: "mkNumNumeral",
    AdNum: "mkAdNum",
    OrdDigits: "mkOrdDigits",
    OrdNumeral: "mkOrdNumeral",
    OrdSuperl: "mkOrdSuperl",
    OrdNumeralSuperl: "mkOrdNumeralSuperl",
    IndefArt: "mkIndefArt",
    DefArt: "mkDefArt",
    MassNP: "mkMassNP",
    PossPron: "mkPossPron",
    UseN: "mkCN",
    ComplN2: "mkComplN2",
    ComplN3: "mkComplN3",
    UseN2: "mkUseN2",
    Use2N3: "mkUse2N3",
    Use3N3: "mkUse3N3",
    AdjCN: "mkAdjCN",
    AdvCN: "mkAdvCN",
    SentCN: "mkSentCN",
    ApposCN: "mkApposCN",
    PossNP: "mkPossNP",
    PartNP: "mkPartNP",
    CountNP: "mkCountNP",
    AdjDAP: "mkAdjDAP",
    DetDAP: "mkDetDAP",
    QuantityNP: "mkQuantityNP",
    RelCN: "mkRelCN",
    PositA: "mkAP",
    PredVP: "mkCl",
    IdRP: "mkRP",
    UseV: "mkVP",
    ComplVV: "mkComplVV",
    ComplVS: "mkComplVS",
    ComplVQ: "mkComplVQ",
    ComplVA: "mkComplVA",
    SlashV2a: "mkSlashV2a",
    Slash2V3: "mkSlash2V3",
    Slash3V3: "mkSlash3V3",
    SlashV2V: "mkSlashV2V",
    SlashV2S: "mkSlashV2S",
    SlashV2Q: "mkSlashV2Q",
    SlashV2A: "mkSlashV2A",
    ComplSlash: "mkComplSlash",
    SlashVV: "mkSlashVV",
    SlashV2VNP: "mkSlashV2VNP",
    ReflVP: "mkReflVP",
    PassV2: "mkPassV2",
    AdvVP: "mkAdvVP",
    ExtAdvVP: "mkExtAdvVP",
    AdVVP: "mkAdVVP",
    AdvVPSlash: "mkAdvVPSlash",
    AdVVPSlash: "mkAdVVPSlash",
    VPSlashPrep: "mkVPSlashPrep",
    CompAP: "mkComp",
    CompNP: "mkComp",
    CompCN: "mkComp",
    CompAdv: "mkCompAdv",
    UseComp: "mkUseComp",
    UseCopula: "mkUseCopula",

    ComplA2: "mkComplA2",
    ReflA2: "mkReflA2",
    UseA2: "mkUseA2",
    ComparA: "mkComparA",
    UseComparA: "mkUseComparA",
    CAdvAP: "mkCAdvAP",
    AdjOrd: "mkAdjOrd",
    SentAP: "mkSentAP",
    AdAP: "mkAdAP",
    AdvAP: "mkAdvAP",
    PositAdvAdj: "mkPositAdvAdj",
    PrepNP: "mkPrepNP",
    ComparAdvAdj: "mkComparAdvAdj",
    ComparAdvAdjS: "mkComparAdvAdjS",
    AdAdv: "mkAdAdv",
    PositAdAAdj: "mkPositAdAAdj",
    SubjS: "mkSubjS",
    AdnCAdv: "mkAdnCAdv",
    EmbedS: "mkEmbedS",
    EmbedQS: "mkEmbedQS",
    EmbedVP: "mkEmbedVP",
    PredSCVP: "mkPredSCVP",
    SlashVP: "mkSlashVP",
    AdvSlash: "mkAdvSlash",
    SlashPrep: "mkSlashPrep",
    SlashVS: "mkSlashVS",
    UseCl: "mkUseCl",
    UseQCl: "mkUseQCl",
    UseRCl: "mkUseRCl",
    UseSlash: "mkUseSlash",
    AdvS: "mkAdvS",
    ExtAdvS: "mkExtAdvS",
    SSubjS: "mkSSubjS",
    RelS: "mkRelS",
    QuestCl: "mkQuestCl",
    QuestVP: "mkQuestVP",
    QuestSlash: "mkQuestSlash",
    QuestIAdv: "mkQuestIAdv",
    RelCl: "mkRelCl",
    RelVP: "mkRelVP",
    RelSlash: "mkRelSlash",
    FunRP: "mkFunRP",
    QuestIComp: "mkQuestIComp",
    IdetCN: "mkIdetCN",
    IdetIP: "mkIdetIP",
    AdvIP: "mkAdvIP",
    IdetQuant: "mkIDet",
    PrepIP: "mkPrepIP",
    AdvIAdv: "mkAdvIAdv",
    CompIAdv: "mkCompIAdv",
    CompIP: "mkCompIP",
    ComplSlashIP: "mkComplSlashIP",
    AdvQVP: "mkAdvQVP",
    AddAdvQVP: "mkAddAdvQVP",
    QuestQVP: "mkQuestQVP",
    ImpVP: "mkImpVP",
    AdvImp: "mkAdvImp",
    ConjS: "mkConjS",
    ConjVP: "mkConjVP",
    ConjAP: "mkConjAP",
    ConjNP: "mkConjNP",
    ConjRS: "mkConjRS",
    ConjAdv: "mkConjAdv",
    ConjAdV: "mkConjAdV",
    ConjIAdv: "mkConjIAdv",
    ConjCN: "mkConjCN",
    ConjDet: "mkConjDet",
    ConjRS: "mkConjRS",
    ConjAdv: "mkConjAdv",
    ConjAdV: "mkConjAdV",
    ConjIAdv: "mkConjIAdv",
    ConjCN: "mkConjCN",
    ConjDet: "mkConjDet",
    PhrUtt: "mkPhrUtt",
    UttS: "mkUttS",
    UttQS: "mkUttQS",
    UttImpSg: "mkUttImp",
    UttImpPl: "mkUttImp",
    UttImpPol: "mkUttImp",
    UttIP: "mkUttIP",
    UttIAdv: "mkUttIAdv",
    UttNP: "mkUttNP",
    UttAdv: "mkUttAdv",
    UttVP: "mkUttVP",
    UttCN: "mkUttCN",
    UttCard: "mkUttCard",
    UttAP: "mkUttAP",
    UttInterj: "mkUttInterj",
    NoPConj: "mkNoPConj",
    PConjConj: "mkPConjConj",
    NoVoc: "mkNoVoc",
    VocNP: "mkVocNP",
    TEmpty: "mkTEmpty",
    TFullStop: "mkTFullStop",
    TQuestMark: "mkTQuestMark",
    TExclMark: "mkTExclMark",
    TTAnt: "mkTTAnt",
    PPos: "mkPolarity",
    PNeg: "mkPolarity",
    TPres: "mkTense",
    TPast: "mkTense",
    TFut: "mkTense",
    TCond: "mkTense",
    ASimul: "mkAnteriority",
    AAnter: "mkAnteriority",
    ImpersCl: "mkImpersCl",
    GenericCl: "mkGenericCl",
    ProgrVP: "mkProgrVP",
    above_Prep: "mkStructuralWord",
    after_Prep: "mkStructuralWord",
    before_Prep: "mkStructuralWord",
    behind_Prep: "mkStructuralWord",
    between_Prep: "mkStructuralWord",
    by8agent_Prep: "mkStructuralWord",
    by8means_Prep: "mkStructuralWord",
    during_Prep: "mkStructuralWord",
    except_Prep: "mkStructuralWord",
    for_Prep: "mkStructuralWord",
    from_Prep: "mkStructuralWord",
    in8front_Prep: "mkStructuralWord",
    in_Prep: "mkStructuralWord",
    on_Prep: "mkStructuralWord",
    part_Prep: "mkStructuralWord",
    possess_Prep: "mkStructuralWord",
    through_Prep: "mkStructuralWord",
    to_Prep: "mkStructuralWord",
    under_Prep: "mkStructuralWord",
    with_Prep: "mkStructuralWord",
    without_Prep: "mkStructuralWord",
    everywhere_Adv: "mkStructuralWord",
    here_Adv: "mkStructuralWord",
    here7to_Adv: "mkStructuralWord",
    here7from_Adv: "mkStructuralWord",
    somewhere_Adv: "mkStructuralWord",
    there_Adv: "mkStructuralWord",
    there7to_Adv: "mkStructuralWord",
    there7from_Adv: "mkStructuralWord",
    almost_AdA: "mkStructuralWord",
    quite_AdA: "mkStructuralWord",
    so_AdA: "mkStructuralWord",
    too_AdA: "mkStructuralWord",
    very_AdA: "mkStructuralWord",
    almost_AdN: "mkStructuralWord",
    at_least_AdN: "mkStructuralWord",
    at_most_AdN: "mkStructuralWord",
    always_AdV: "mkStructuralWord",
    although_Subj: "mkStructuralWord",
    because_Subj: "mkStructuralWord",
    if_Subj: "mkStructuralWord",
    that_Subj: "mkStructuralWord",
    when_Subj: "mkStructuralWord",
    how_IAdv: "mkStructuralWord",
    how8much_IAdv: "mkStructuralWord",
    when_IAdv: "mkStructuralWord",
    where_IAdv: "mkStructuralWord",
    why_IAdv: "mkStructuralWord",
    but_PConj: "mkStructuralWord",
    otherwise_PConj: "mkStructuralWord",
    therefore_PConj: "mkStructuralWord",
    please_Voc: "mkStructuralWord",
    yes_Utt: "mkStructuralWord",
    no_Utt: "mkStructuralWord",
    language_title_Utt: "mkStructuralWord",
    all_Predet: "mkStructuralWord",
    and_Conj: "mkStructuralWord",
    both7and_DConj: "mkStructuralWord",
    can8know_VV: "mkStructuralWord",
    can_VV: "mkStructuralWord",
    either7or_DConj: "mkStructuralWord",
    every_Det: "mkStructuralWord",
    everybody_NP: "mkStructuralWord",
    everything_NP: "mkStructuralWord",
    few_Det: "mkStructuralWord",
    how8many_IDet: "mkStructuralWord",
    less_CAdv: "mkStructuralWord",
    many_Det: "mkStructuralWord",
    more_CAdv: "mkStructuralWord",
    most_Predet: "mkStructuralWord",
    much_Det: "mkStructuralWord",
    only_Predet: "mkStructuralWord",
    or_Conj: "mkStructuralWord",
    quite_Adv: "mkStructuralWord",
    someSg_Det: "mkStructuralWord",
    somePl_Det: "mkStructuralWord",
    somebody_NP: "mkStructuralWord",
    something_NP: "mkStructuralWord",
    that_Quant: "mkStructuralWord",
    this_Quant: "mkStructuralWord",
    which_IQuant: "mkStructuralWord",
    no_Quant: "mkStructuralWord",
    not_Predet: "mkStructuralWord",
    if_then_Conj: "mkStructuralWord",
    nobody_NP: "mkStructuralWord",
    nothing_NP: "mkStructuralWord",
    as_CAdv: "mkStructuralWord",
    have_V2: "mkStructuralWord",
    must_VV: "mkStructuralWord",
    want_VV: "mkStructuralWord",
    i_Pron: "mkStructuralWord",
    we_Pron: "mkStructuralWord",
    youSg_Pron: "mkStructuralWord",
    youPl_Pron: "mkStructuralWord",
    youPol_Pron: "mkStructuralWord",
    he_Pron: "mkStructuralWord",
    she_Pron: "mkStructuralWord",
    it_Pron: "mkStructuralWord",
    they_Pron: "mkStructuralWord",
    whatSg_IP: "mkStructuralWord",
    whatPl_IP: "mkStructuralWord",
    whoSg_IP: "mkStructuralWord",
    whoPl_IP: "mkStructuralWord",
  });

  const STRUCTURAL_CONSTRUCTORS = new Set(["above_Prep","after_Prep","before_Prep","behind_Prep","between_Prep","by8agent_Prep","by8means_Prep","during_Prep","except_Prep","for_Prep","from_Prep","in8front_Prep","in_Prep","on_Prep","part_Prep","possess_Prep","through_Prep","to_Prep","under_Prep","with_Prep","without_Prep","must_VV","everywhere_Adv","here_Adv","here7to_Adv","here7from_Adv","somewhere_Adv","there_Adv","there7to_Adv","there7from_Adv","almost_AdA","quite_AdA","so_AdA","too_AdA","very_AdA","almost_AdN","at_least_AdN","at_most_AdN","always_AdV","although_Subj","because_Subj","if_Subj","that_Subj","when_Subj","how_IAdv","how8much_IAdv","when_IAdv","where_IAdv","why_IAdv","but_PConj","otherwise_PConj","therefore_PConj","please_Voc","yes_Utt","no_Utt","language_title_Utt","i_Pron","we_Pron","youSg_Pron","youPl_Pron","youPol_Pron","he_Pron","she_Pron","it_Pron","they_Pron","whatSg_IP","whatPl_IP","whoSg_IP","whoPl_IP","all_Predet","and_Conj","both7and_DConj","can8know_VV","can_VV","either7or_DConj","every_Det","everybody_NP","everything_NP","few_Det","how8many_IDet","less_CAdv","many_Det","more_CAdv","most_Predet","much_Det","only_Predet","or_Conj","quite_Adv","someSg_Det","somePl_Det","somebody_NP","something_NP","that_Quant","this_Quant","which_IQuant","no_Quant","not_Predet","if_then_Conj","nobody_NP","nothing_NP","as_CAdv","have_V2","want_VV"]);

  const MODULES = Object.freeze({
    Noun: ["noun phrases", "determiners", "possessives", "relational nouns", "nominal modifiers"],
    Verb: ["valency frames", "complement types", "verb phrases", "passive", "reflexive", "slash complements"],
    Adjective: ["adjective phrases", "comparison", "adjective complements", "degree modifiers"],
    Adverb: ["adverbial phrases", "prepositional phrases", "comparative adverbs", "subordinate adverbials"],
    Numeral: ["cardinals", "ordinals", "digit strings", "decimals", "numeral agreement"],
    Sentence: ["clauses", "sentence forms", "imperatives", "embedded clauses", "slash constructions"],
    Question: ["polar questions", "wh questions", "interrogative pronouns", "interrogative adverbs", "multi-wh"],
    Relative: ["relative clauses", "relative pronouns", "relative complements"],
    Conjunction: ["coordination", "correlative coordination", "agreement in coordination"],
    Phrase: ["utterances", "vocatives", "polite imperatives"],
    Text: ["punctuation", "multi-sentence text"],
    Structural: ["closed-class lexicon", "pronouns", "prepositions", "subordinators"],
    Idiom: ["existentials", "impersonals", "clefts", "progressives", "self constructions"],
    Tense: ["tense", "aspectual anteriority", "polarity", "conditional mood"],
    Names: ["given names", "surnames", "geographical names"]
  });

  let inventoryPromise = null;

  function getApi() {
    const grammar = root.russianGrammar;
    if (!grammar) throw new Error("Knowcraft Russian grammar API is not loaded.");
    return grammar;
  }

  function resolveCategory(gfCategory) {
    const api = root.russianGrammar;
    const available = Array.isArray(api?.categories) && api.categories.includes(gfCategory);
    return {
      gfCategory,
      knowcraftCategory: available ? gfCategory : null,
      status: available ? "partial" : "missing"
    };
  }

  function resolveConstructor(gfConstructor) {
    const method = CONSTRUCTOR_MAP[gfConstructor] || null;
    const api = root.russianGrammar;
    const available = Boolean(method && typeof api?.[method] === "function");
    return {
      gfConstructor,
      method,
      status: !available ? "missing" : IMPLEMENTED_CONSTRUCTORS.has(gfConstructor) ? "implemented" : "partial",
      reason: !available ? "No native constructor mapping."
        : IMPLEMENTED_CONSTRUCTORS.has(gfConstructor)
          ? "Constructor bridge and downstream realization are implemented; lexical completeness and runtime confirmation are tracked separately."
          : "Native API bridge exists; full GF argument and semantic equivalence is not yet certified."
    };
  }

  function construct(gfConstructor, ...args) {
    const resolution = resolveConstructor(gfConstructor);
    if (!["partial", "implemented"].includes(resolution.status)) {
      return { ok: false, ...resolution, value: null };
    }
    const callArgs = ["num","n2","n3","n4","n5","n6","n7","n8","n9","pot01","pot0","pot0as1","pot110","pot111","pot1to19","pot1","pot1plus","pot1as2","pot21","pot2","pot2plus","pot2as3","pot31","pot3","pot3plus","pot3as4","pot3decimal","pot41","pot4","pot4plus","pot4as5","pot4decimal","pot51","pot5","pot5plus","pot5decimal","IDig","IIDig","D_0","D_1","D_2","D_3","D_4","D_5","D_6","D_7","D_8","D_9","PosDecimal","NegDecimal","IFrac"] .includes(gfConstructor) ? [gfConstructor, ...args] : /^(Base|Cons)(S|RS|Adv|AdV|IAdv|AP|DAP|NP|CN|VP)$/.test(gfConstructor) ? [gfConstructor.slice(4), ...args] : STRUCTURAL_CONSTRUCTORS.has(gfConstructor) ? [gfConstructor] : ["TPres","TPast","TFut","TCond","ASimul","AAnter","PPos","PNeg"].includes(gfConstructor) ? [gfConstructor]
      : ["ConjS","ConjRS","ConjAP","ConjNP","ConjVP","ConjAdv","ConjAdV","ConjIAdv","ConjCN","ConjDet"].includes(gfConstructor) ? [args[1], args[0] && typeof args[0] === "object" ? args[0] : typeof args[0] === "string" ? args[0] : "и"] : ["UttImpSg","UttImpPl","UttImpPol"].includes(gfConstructor) ? [args[0],args[1],gfConstructor==="UttImpSg"?"singular":gfConstructor==="UttImpPl"?"plural":"polite"] : args;
    const value = getApi()[resolution.method](...callArgs);
    return { ok: value != null, ...resolution, value: value ?? null };
  }

  async function loadInventory() {
    if (!inventoryPromise) {
      inventoryPromise = fetch(INVENTORY_URL, {
        credentials: "same-origin",
        cache: "no-cache"
      }).then(async response => {
        if (!response.ok) throw new Error("GF RGL inventory unavailable: " + response.status);
        const data = await response.json();
        if (data?.schema !== "knowcraft.gf-rgl-inventory" || !Array.isArray(data.modules)
          || !Array.isArray(data.categories) || !Array.isArray(data.mechanisms)) {
          throw new Error("Invalid GF RGL inventory.");
        }
        return data;
      }).catch(error => {
        inventoryPromise = null;
        throw error;
      });
    }
    return inventoryPromise;
  }

  async function loadCoverage() {
    const inventory = await loadInventory();
    const api = getApi();
    const declarations = [];
    for (const module of inventory.modules) {
      for (const item of module.declarations) declarations.push({ ...item, module: module.name });
    }
    const constructors = [];
    const categories = [];
    const localCategories = [];
    const scheduler = root.workScheduler;
    const mapInSlices = async (items, target, mapper) => {
      if (scheduler?.runChunked) {
        await scheduler.runChunked(items, item => { target.push(mapper(item)); }, { chunkSize: 24 });
      } else {
        for (const item of items) target.push(mapper(item));
      }
    };
    await mapInSlices(declarations, constructors, item => ({ ...item, ...resolveConstructor(item.name) }));
    await mapInSlices(inventory.categories, categories, item => ({ ...item, ...resolveCategory(item.name) }));
    await mapInSlices(inventory.localCategories, localCategories, item => ({ ...item, ...resolveCategory(item.name) }));
    const count = (items, status) => items.filter(item => item.status === status).length;
    const mechanisms = inventory.mechanisms;
    const weighted = (items, key = "status") => Number((
      (items.filter(item => item[key] === "implemented").length
        + items.filter(item => item[key] === "partial").length * 0.5)
      / Math.max(1, items.length) * 100
    ).toFixed(2));
    const moduleStatuses = inventory.modules.map(module => ({
      name: module.name,
      nativeStatus: module.nativeStatus,
      bridgeStatus: module.bridgeStatus,
      constructorCount: module.declarations.length
    }));
    return Object.freeze({
      schema: "knowcraft.gf-rgl-coverage-report",
      version: VERSION,
      upstream: inventory.upstream,
      counts: {
        constructors: { total: constructors.length, implemented: count(constructors, "implemented"), partial: count(constructors, "partial"), missing: count(constructors, "missing"), weightedPercent: weighted(constructors) },
        categories: { total: categories.length, implemented: count(categories, "implemented"), partial: count(categories, "partial"), missing: count(categories, "missing"), weightedPercent: weighted(categories) },
        localCategories: { total: localCategories.length, implemented: count(localCategories, "implemented"), partial: count(localCategories, "partial"), missing: count(localCategories, "missing"), weightedPercent: weighted(localCategories) },
        mechanisms: { total: mechanisms.length, implemented: count(mechanisms, "implemented"), partial: count(mechanisms, "partial"), missing: count(mechanisms, "missing"), weightedPercent: weighted(mechanisms) }
      },
      modules: moduleStatuses,
      constructors,
      categories,
      localCategories,
      mechanisms,
      nativeApiCategories: Array.isArray(api.categories) ? api.categories.slice() : []
    });
  }

  function inspect() {
    const availableConstructors = [...IMPLEMENTED_CONSTRUCTORS].filter(name =>
      resolveConstructor(name).status === "implemented");
    return Object.freeze({
      schema: "knowcraft.gf-rgl-adapter",
      version: VERSION,
      source: "GrammaticalFramework/gf-rgl",
      language: "Russian",
      runtime: "native-knowcraft",
      constructorMappings: Object.keys(CONSTRUCTOR_MAP).map(resolveConstructor),
      implementedConstructors: [...IMPLEMENTED_CONSTRUCTORS],
      availableConstructors,
      verifiedConstructors: [],
      verificationStatus: "not-runtime-exercised",
      modules: Object.keys(MODULES).map(name => ({ name, domains: MODULES[name] }))
    });
  }

  root.gfRglAdapter = Object.freeze({
    version: VERSION,
    source: "GrammaticalFramework/gf-rgl",
    resolveCategory,
    resolveConstructor,
    construct,
    loadInventory,
    loadCoverage,
    inspect
  });
})();