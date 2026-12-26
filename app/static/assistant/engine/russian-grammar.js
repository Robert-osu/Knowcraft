(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const grammarCore = root.createRussianGrammarCore();
  const {
    CASES, CATEGORIES, normalize, node, validCase,
    FEATURE_VALUES, FEATURE_KEYS, normalizeFeatures, mergeFeatures,
    matchesRelativeAgreement
  } = grammarCore;

  const grammarNumerals = root.createRussianGrammarNumerals({ node });
  const {
    numeralAgreement, renderRussianCardinal, renderRussianCardinalInflected, renderRussianOrdinalParts,
    mkNum, mkNumeralConstructor, mkNumCN, realizeNumeralCN,
    mkNumSg, mkNumPl, mkNumCard, mkACard, mkCard, mkNumDigits, mkNumDecimal, mkNumNumeral, mkNumeral, mkCoordinatePair, mkMU, mkAdNum, mkOrd, mkOrdDigits, mkOrdNumeral, mkOrdSuperl, mkOrdNumeralSuperl
  } = grammarNumerals;
  const grammarVerbDerivatives = root.createRussianGrammarVerbDerivatives({
    node, normalize, normalizeFeatures,
    matchesVerbComplementFrame: (...args) => root.russianGrammar?.matchesVerbComplementFrame?.(...args)
  });
  const { mkParticiple, matchesParticipleAgent, matchesShortParticipleAgreement, mkGerund } = grammarVerbDerivatives;

  const grammarNames = root.createRussianGrammarNames({
    node, CASES, normalizeFeatures,
    mkPrep: (...args) => mkPrep(...args)
  });
  const {
    mkGN, mkSN, mkLN, mkGivenName, mkMaleSurname, mkFemaleSurname,
    mkPlSurname, mkFullName, mkUseLN, mkPlainLN, mkInLN, mkAdjLN,
    mkPN, mkUsePN
  } = grammarNames;

  const grammarNominals = root.createRussianGrammarNominals({
    node, normalize, validCase, normalizeFeatures, mergeFeatures, matchesRelativeAgreement, mkUsePN, mkParticiple, CASES,
    getPrepositionCases: (...args) => root.russianGrammar?.getPrepositionCases?.(...args),
    matchesPrepositionForm: (...args) => root.russianGrammar?.matchesPrepositionForm?.(...args),
    matchesNominalModifierAgreement: (...args) => root.russianGrammar?.matchesNominalModifierAgreement?.(...args)
  });
  const {
    getPersonalPronounForm, loadNounValencyLexicon, getRelationalNoun,
    mkN, mkPron, mkCN, mkDet, mkDetCN, mkQuant, mkPredet, mkDetQuant, mkDetQuantOrd, mkIndefArt, mkDefArt, mkPossPron, mkUsePron, mkDetNP, mkDetCNNP, mkN2, mkN3, mkComplN3, mkUseN2, mkUse2N3, mkUse3N3, mkAdjCN, mkAdvCN, mkSentCN, mkApposCN, mkPossNP, mkPartNP, mkMassNP, mkPredetNP, mkAdvNP, mkExtAdvNP, mkPPartNP, mkCountNP, mkAdjDAP, mkDetDAP, mkQuantityNP, mkComplN2, mkModCN, mkNP
  } = grammarNominals;

  const grammarAdjectives = root.createRussianGrammarAdjectives({
    node, normalize, validCase, mkNP,
    matchesNounComplementFrame: (...args) => grammarNominals.matchesNounComplementFrame(...args)
  });
  const {
    matchesNominalModifierAgreement, matchesAdjectiveAgreement, mkA, mkA2, mkComplA2, mkAP, mkUseA2, mkReflA2, mkComparA, mkUseComparA,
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
  const grammarUtterances = root.createRussianGrammarUtterances({ node });
  const {
    mkInterj, mkUttS, mkUttQS, mkUttImp, mkUttIP, mkUttIAdv, mkUttNP, mkUttAdv,
    mkUttVP, mkUttCN, mkUttCard, mkUttAP, mkUttInterj, mkNoPConj, mkPConjConj,
    mkNoVoc, mkVocNP, mkPhrUtt, mkTEmpty, mkTFullStop, mkTQuestMark, mkTExclMark,
    mkImpPl1, mkImpP3, mkSelfAdvVP, mkSelfAdVVP, mkSelfNP
  } = grammarUtterances;

  const grammarAdverbials = root.createRussianGrammarAdverbials({
    node, normalize, validCase, realizeNP, interpretAdverbialClause
  });
  const {
    getPrepositionCases, matchesPreposition, matchesPrepositionForm, matchPrepositionAt, matchPrepositionBefore, mkPrep, mkPP, realizePP, inflectPronounAfterPreposition, mkAdv, mkInstrumentalAdv, mkAdV,
    mkAdvVP, mkExtAdvVP, mkAdVVP, mkAdvVPSlash, mkAdVVPSlash, mkCompAdv,
    mkAdvImp, mkAdvS, mkExtAdvS, mkAdvSlash
  } = grammarAdverbials;





  const grammarVerbPhrases = root.createRussianGrammarVerbPhrases({
    node, mergeFeatures, interpretAdverbialClause
  });
  const { mkVP, mkAgentVP, mkAgentName } = grammarVerbPhrases;

  const grammarVerbs = root.createRussianGrammarVerbs({
    node, normalize, normalizeFeatures, validCase, resolveClauseRelation, mkVP, CASES
  });
  const {
    loadValencyLexicon, getVerbValency, matchesVerbComplementFrame, mkV, mkVV, mkVS, mkVerbComplementType, mkModalVP, mkComplVV, mkComplVS, mkComplVQ, mkComplVA, mkVQ, mkV2Q, insertSlashComplement, mkSlashV2a, mkSlash2V3, mkSlash3V3, mkSlashV2V, mkSlashV2S, mkSlashV2Q, mkSlashV2A, mkSlashVV, mkVPSlashPrep, mkComplSlash, mkSlashV2VNP, mkVA, mkV2V, mkV2S, mkV2A, mkV2, mkV3, getVerb
  } = grammarVerbs;

  const russianSentenceConstructions = root.createRussianSentenceConstructions({
    node, normalizeFeatures, mergeFeatures, mkPron, mkNP, mkV, mkVP, mkVPSlashPrep,
    mkSlashV2a, mkComplSlash, interpretAdverbialClause, matchesShortParticipleAgreement
  });
  const {
    mkTense, mkAnteriority, mkTTAnt, mkPolarity,
    mkImpersCl, mkGenericCl, mkImplicitSubject, mkCleftNP, mkCleftAdv,
    mkExistNP, mkExistNPAdv, mkProgrVP,
    mkPassV2, mkReflVP, mkUseCopula, mkUseComp,
    mkPrepNP, mkSubj, mkSubjS, mkEmbedS, mkEmbedVP, sentenceFeatures, applyClauseFeatures, applyClauseAdverbials, mkImpVP, mkPredSCVP, mkUseCl, mkSSubjS, mkSlashVP, mkSlashPrep, buildEmbeddedSlashSentence, mkSlashVS, mkUseSlash, gerundsInPredicate, sameSyntacticSubject, validateGerundControl, scoreSubjectPredicateAgreement, mkCl, mkS
  } = russianSentenceConstructions;

  const russianInterrogativeRelative = root.createRussianInterrogativeRelative({
    node, normalize, validCase, matchesRelativeAgreement, insertSlashComplement, mkVP, buildEmbeddedSlashSentence,
    applyClauseAdverbials, sentenceFeatures, applyClauseFeatures, mergeFeatures,
    mkNP, realizeNP, realizePP, renderRussianCardinal, renderRussianCardinalInflected
  });
  const {
    INTERROGATIVE_ADVERBS, isRelativeAdverb, getRelativeAdverbType, realizeIP, realizeIAdv,
    mkIP, mkIAdv, mkRelNP, mkRP, mkRCl, mkRelCN, mkEmbedQS, mkExistIP, mkExistIPAdv, mkUseQCl, mkRelS, mkQuestCl, mkQuestVP, mkQuestIAdv, mkQuestSlash, mkRelCl, mkRelVP, mkRelSlash, mkFunRP, mkUseRCl, mkQCl, mkQS, mkIQuant, mkIDet, mkIdetCN, mkIdetIP, mkAdvIP, mkPrepIP, mkAdvIAdv, mkCompIAdv, mkCompIP, mkQuestIComp, mkComplSlashIP, mkAdvQVP, mkAddAdvQVP, mkQuestQVP
  } = russianInterrogativeRelative;





  async function realizeNP(np, grammaticalCase = null) {
    return russianNPRealization ? russianNPRealization.realizeNP(np, grammaticalCase) : null;
  }

  let russianNPRealization = null;

  russianNPRealization = root.createRussianNPRealization({
    node, validCase, formatCoordination, getPersonalPronounForm, mkNP,
    realizeNumeralCN, realizePP, renderRussianCardinal, renderRussianCardinalInflected,
    selfAdjectiveForm: (...args) => selfAdjectiveForm(...args),
    inflectPronounAfterPreposition
  });

  const russianStructuralGrammar = root.createRussianGrammarStructural({
    node, mkPron, mkPrep, mkAdv, mkAdV, mkPredet, mkDet, mkQuant,
    mkIQuant, mkNumPl, mkV, mkVV, mkV2
  });
  const { mkStructuralWord } = russianStructuralGrammar;

  root.russianGrammar = Object.freeze({
    categories: Object.freeze([...CATEGORIES]),
    isRelativeAdverb,
    getRelativeAdverbType,
    featureValues: Object.freeze(Object.fromEntries(Object.entries(FEATURE_VALUES).map(([key, values]) => [key, Object.freeze([...values])]))),
    normalizeFeatures,
    mergeFeatures,
    matchesRelativeAgreement,
    loadValencyLexicon,
    loadNounValencyLexicon,
    getVerbValency: grammarVerbs.getVerbValency,
    getVerb,
    getRelationalNoun,
    mkN, mkPron, mkACard, mkPN, mkGN, mkSN, mkLN, mkGivenName, mkMaleSurname, mkFemaleSurname, mkPlSurname, mkFullName, mkUseLN, mkPlainLN, mkInLN, mkAdjLN, mkUsePN, mkUsePron, mkDet, mkDetCN, mkDetNP, mkDetCNNP, mkQuant, mkPredet, mkDetQuant, mkDetQuantOrd, mkIndefArt, mkDefArt, mkPossPron, mkPredetNP, mkNum, mkNumeralConstructor, mkNumSg, mkNumPl, mkNumCard, mkNumDigits, mkNumDecimal, mkNumNumeral, mkNumeral, mkCoordinatePair, mkMU, mkAdNum, mkOrdDigits, mkOrdNumeral, mkOrdSuperl, mkOrdNumeralSuperl, mkCard, mkOrd, mkNumCN, mkN2, mkN3, mkUseN2, mkUse2N3, mkUse3N3, mkCN, mkComplN2, mkComplN3, mkAdjCN, mkAdvCN, mkSentCN, mkApposCN, mkPossNP, mkPartNP, mkMassNP, mkAdvNP, mkExtAdvNP, mkPPartNP, mkRelNP, mkCountNP, mkAdjDAP, mkDetDAP, mkQuantityNP, mkModCN, mkParticiple, mkRP, mkRCl, mkRelCN, mkRelCl, mkRelVP, mkRelSlash, mkFunRP, mkUseRCl, mkNP, mkConjNP, mkConjRS, mkConjAdv, mkConjAdV, mkConjIAdv, mkConjCN, mkConjDet, matchesNominalModifierAgreement, matchesAdjectiveAgreement, mkA, mkA2, mkComplA2, mkAP, mkUseA2, mkReflA2, mkComparA, mkUseComparA, mkCAdv, mkCAdvAP, mkAdjOrd, mkSentAP, mkAdA, mkAdAP, mkAdvAP, mkPositAdvAdj, mkComparAdvAdj, mkComparAdvAdjS, mkAdAdv, mkPositAdAAdj, mkAdnCAdv, mkComp,
    getPrepositionCases, mkPrep, mkPP, matchesPreposition, matchesPrepositionForm, matchPrepositionAt, matchPrepositionBefore, matchesVerbComplementFrame, realizePP, mkAdv, mkInstrumentalAdv, mkAdV, mkAdvVP, mkExtAdvVP, mkAdVVP, mkAdvVPSlash, mkAdVVPSlash, mkCompAdv, mkAdvImp, mkAdvS, mkExtAdvS, mkAdvSlash, mkStructuralWord, mkPrepNP, mkSubj, mkSubjS, mkEmbedS, mkEmbedQS, mkEmbedVP, mkGerund, mkV, mkV2, mkV3, mkVV, mkModalVP, mkVS, mkVQ, mkVA, mkComplVV, mkComplVS, mkComplVQ, mkComplVA, mkV2V, mkV2S, mkV2Q, mkV2A, mkSlashV2a, mkSlash2V3, mkSlash3V3, mkSlashV2V, mkSlashV2S, mkSlashV2Q, mkSlashV2A, mkSlashVV, mkVPSlashPrep, mkComplSlash, mkSlashV2VNP, mkPassV2, mkReflVP, mkUseComp, mkUseCopula, mkVP, mkAgentVP, mkAgentName, mkCoordinationBase, mkCoordinationCons, mkConjVP, mkConjS, mkConjRS, mkConjAdv, mkConjAdV, mkConjIAdv, mkConjNP, mkConjCN, mkConjDet, mkConjAP, mkCl, mkS, mkImpVP, mkPredSCVP, mkUseCl, mkUseQCl, mkSSubjS, mkRelS, mkSlashVP, mkSlashPrep, mkImplicitSubject, mkSlashVS, mkUseSlash, mkIP, realizeIP, mkIAdv, realizeIAdv, mkIQuant, mkIDet, mkIdetCN, mkIdetIP, mkAdvIP, mkPrepIP, mkAdvIAdv, mkCompIAdv, mkCompIP, mkQuestIComp, mkComplSlashIP, mkAdvQVP, mkAddAdvQVP, mkQuestQVP, mkQCl, mkQS, mkQuestCl, mkQuestVP, mkQuestIAdv, mkQuestSlash, mkAdvCl,
    validateGerundControl, scoreSubjectPredicateAgreement, matchesParticipleAgent, matchesShortParticipleAgreement,
    resolveTemporalRelation, resolveConditionalType, resolveDiscourseRelation, resolveClauseRelation, interpretAdverbialClause,
    resolveComparisonRelation, resolveResultRelation,
    mkTense, mkAnteriority, mkTTAnt, mkPolarity, mkImpersCl, mkGenericCl, mkCleftNP, mkCleftAdv, mkExistNP, mkExistIP, mkExistNPAdv, mkExistIPAdv, mkProgrVP, mkImpPl1, mkImpP3, mkSelfAdvVP, mkSelfAdVVP, mkSelfNP,
    mkInterj, mkUttS, mkUttQS, mkUttImp, mkUttIP, mkUttIAdv, mkUttNP, mkUttAdv, mkUttVP, mkUttCN, mkUttCard, mkUttAP, mkUttInterj, mkNoPConj, mkPConjConj, mkNoVoc, mkVocNP, mkPhrUtt, mkTEmpty, mkTFullStop, mkTQuestMark, mkTExclMark,
    realizeNP, realizePP, 
  });
  window.dispatchEvent(new Event("knowcraft:russian-grammar-ready"));
})();