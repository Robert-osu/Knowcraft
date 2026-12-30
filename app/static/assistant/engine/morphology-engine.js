// INVARIANT: Preserve lexical and morphological candidates as alternatives.
// They are not, by themselves, semantic ambiguity; semantic-core resolves them
// using syntax and dialogue context.

(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const morphologyLexicon = root.MorphologyLexicon?.create({
    fetcher: (...args) => fetch(...args),
    getPrepositionCases: lemma => root.russianGrammar?.getPrepositionCases?.(lemma) || null
  });
  if (!morphologyLexicon) throw new Error("Morphology lexicon module is unavailable.");
  const {
    CASES, MINOR_CASES, norm, lexicon, getEntry, entriesFor, getLexicalEntries,
    inferNounClass, validateLexicalEntry, createNounEntry, createPronounEntry,
    createAdjectiveEntry, createVerbEntry, registerLexicalEntry, unregisterLexicalEntry,
    NOUN_STRESS_FORMS
  } = morphologyLexicon;

  const morphologyNominal = root.MorphologyNominal?.create({
    CASES, MINOR_CASES, NOUN_STRESS_FORMS, norm
  });
  if (!morphologyNominal) throw new Error("Nominal morphology module is unavailable.");
  const { noun, adjective } = morphologyNominal;
  const morphologyVerbs = root.MorphologyVerbs?.create({ norm, CASES, adjective });
  if (!morphologyVerbs) throw new Error("Verb morphology module is unavailable.");
  const {
    verb, deriveVerbMorphology, inflectDerivedVerbForm, parseVerbStressSchema,
    entryVerbStressSchema, addDerivedVerbForms
  } = morphologyVerbs;
  const morphologyFormGenerator = root.MorphologyFormGenerator?.create({
    CASES, MINOR_CASES, norm, lexicon, getEntry, noun, adjective,
    nounStressIsEndingStressed: morphologyNominal.nounStressIsEndingStressed,
    adjectiveComparative: morphologyNominal.adjectiveComparative,
    verb, inflectDerivedVerbForm, entryVerbStressSchema, addDerivedVerbForms
  });
  if (!morphologyFormGenerator) throw new Error("Morphology form generator module is unavailable.");
  const {
    generateForms, featuresForForm, form, deriveAdverbFromAdjective, inflect
  } = morphologyFormGenerator;
  const morphologyWordAnalysis = root.MorphologyWordAnalysis?.create({
    lexicon, entriesFor, norm, CASES, MINOR_CASES, noun, adjective,
    adjectiveComparative: morphologyNominal.adjectiveComparative,
    verb, addDerivedVerbForms, deriveAdverbFromAdjective,
    getPrepositionCases: lemma => root.russianGrammar?.getPrepositionCases?.(lemma) || null
  });
  if (!morphologyWordAnalysis) throw new Error("Morphology word analysis module is unavailable.");
  const { analyzeWord } = morphologyWordAnalysis;
  const morphologyTextAnalysis = root.MorphologyTextAnalysis?.create({
    norm, lexicon, getEntry, analyzeWord, form, adjective, noun,
    getSyntaxParser: () => root.syntaxParser
  });
  if (!morphologyTextAnalysis) throw new Error("Morphology text analysis module is unavailable.");
  const {
    analyzeText, realizePhrase, countWords, realizeCountedNoun,
    tokenizeForAnalysis, analyzeSentence
  } = morphologyTextAnalysis;
  root.morphologyEngine=Object.freeze({loadLexicon:lexicon,inflect,form,generateForms,featuresForForm,parseVerbStressSchema,getVerbStressSchema:async lemma=>entryVerbStressSchema(getEntry(await lexicon(),lemma)),analyzeWord,analyzeText,tokenizeForAnalysis,analyzeSentence,realizePhrase,realizeCountedNoun,createNounEntry,createPronounEntry,createAdjectiveEntry,createVerbEntry,validateLexicalEntry,registerLexicalEntry,unregisterLexicalEntry,deriveVerbMorphology:async lemma=>deriveVerbMorphology(getEntry(await lexicon(),lemma)),inflectDerivedVerbForm:async(lemma,kind,features={})=>{const entry=getEntry(await lexicon(),lemma);return entry?inflectDerivedVerbForm(entry,kind,features):null;},getLexicalEntry:async (lemma,partOfSpeech=null)=>getEntry(await lexicon(),lemma,partOfSpeech),getLexicalEntries,deriveAdverbFromAdjective:async lemma=>deriveAdverbFromAdjective(getEntry(await lexicon(),lemma))});
})();