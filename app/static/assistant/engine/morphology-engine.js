// TODO(audit 2026-12-21): Несколько морфологических разборов не равны смысловой
// неоднозначности. Сохранять кандидатов для контекстного разрешения в semantic-core.

(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const morphologyLexicon = root.MorphologyLexicon?.create({
    fetcher: (...args) => fetch(...args)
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
    verb, addDerivedVerbForms, deriveAdverbFromAdjective
  });
  if (!morphologyWordAnalysis) throw new Error("Morphology word analysis module is unavailable.");
  const { analyzeWord } = morphologyWordAnalysis;
  async function analyzeText(value){
    const source=String(value||""), matches=[...source.matchAll(/[а-яёa-z0-9-]+/giu)];
    const tokens=await Promise.all(matches.map(async match=>{
      const surface=norm(match[0]),analyses=await analyzeWord(surface),lemmas=[...new Set(analyses.map(x=>x.lemma))];
      const lemma=lemmas.length===1?lemmas[0]:surface;
      return {surface,lemma,normalized:lemma,analyses,ambiguous:lemmas.length>1};
    }));
    let normalizedText="",cursor=0;
    for(let i=0;i<matches.length;i++){const m=matches[i];normalizedText+=source.slice(cursor,m.index)+tokens[i].lemma;cursor=m.index+m[0].length;}
    return {originalText:source,normalizedText:normalizedText+source.slice(cursor),tokens};
  }

  async function realizePhrase(parts=[]){
    const data=await lexicon(),items=parts.map(x=>({...x,lemma:norm(x.lemma)}));
    return items.map(part=>{
      const entry=getEntry(data,part.lemma);
      let f={...(part.features||{})};
      if(!entry&&part.partOfSpeech!=="adjective")return part.lemma;
      const target=part.agreeWith!==undefined
        ? items[Number(part.agreeWith)]
        : (part.partOfSpeech==="adjective"||part.partOfSpeech==="participle")
          ? items.find(x=>x.partOfSpeech==="noun")
          : null;
      if(target)f={...(target.features||{}),...f};
      if(target&&target.partOfSpeech==="noun"&&(part.partOfSpeech==="adjective"||part.partOfSpeech==="participle")){
        const nounEntry=getEntry(data,target.lemma);
        f={gender:nounEntry?.gender||target.features?.gender||"masculine",number:target.features?.number||"singular",case:target.features?.case||"nominative",animate:Boolean(nounEntry?.animate),...(target.features||{}),...f};
      }
      if(part.partOfSpeech==="participle"){
        if(!entry||entry.partOfSpeech!=="verb")return part.lemma;
        f={...f,form:"participle",participleForm:part.participleForm||f.participleForm};
      }
      return (entry?form(entry,f):adjective(part.lemma,f))||part.lemma;
    }).join(" ");
  }


  const COUNT_ONES = {
    masculine:["","один","два","три","четыре","пять","шесть","семь","восемь","девять"],
    feminine:["","одна","две","три","четыре","пять","шесть","семь","восемь","девять"],
    neuter:["","одно","два","три","четыре","пять","шесть","семь","восемь","девять"]
  };
  const COUNT_TEENS=["десять","одиннадцать","двенадцать","тринадцать","четырнадцать","пятнадцать","шестнадцать","семнадцать","восемнадцать","девятнадцать"];
  const COUNT_TENS=["","","двадцать","тридцать","сорок","пятьдесят","шестьдесят","семьдесят","восемьдесят","девяносто"];
  const COUNT_HUNDREDS=["","сто","двести","триста","четыреста","пятьсот","шестьсот","семьсот","восемьсот","девятьсот"];

  function countWords(value, gender) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 999) return null;
    if (value === 0) return "ноль";
    const words=[];
    const hundreds=Math.floor(value/100), rest=value%100;
    if(hundreds)words.push(COUNT_HUNDREDS[hundreds]);
    if(rest>=10&&rest<=19) words.push(COUNT_TEENS[rest-10]);
    else {
      const tens=Math.floor(rest/10), ones=rest%10;
      if(tens)words.push(COUNT_TENS[tens]);
      if(ones)words.push(COUNT_ONES[gender]?.[ones]||COUNT_ONES.masculine[ones]);
    }
    return words.join(" ");
  }

  async function realizeCountedNoun(lemma, count, options={}) {
    const data=await lexicon(), entry=getEntry(data,lemma);
    if(!entry||entry.partOfSpeech!=="noun"||(!entry.nounClass&&!entry.paradigm?.noun)) return null;
    const numeric=Number(count);
    if(!Number.isSafeInteger(numeric)||numeric<0||numeric>999)return null;
    const gender=entry.gender||"masculine";
    const lastTwo=numeric%100, lastOne=numeric%10;
    const singular=lastOne===1&&lastTwo!==11;
    const genitiveSingular=!singular&&lastOne>=2&&lastOne<=4&&!(lastTwo>=12&&lastTwo<=14);
    const nounNumber=singular?"singular":genitiveSingular?"singular":"plural";
    const nounCase=singular?"nominative":"genitive";
    const nounForm=noun(entry,{number:nounNumber,case:nounCase});
    if(!nounForm)return null;
    const numeral=countWords(numeric,gender);
    if(!numeral)return null;
    const parts=[numeral];
    if(options.adjective){
      const adjectiveLemma=norm(options.adjective);
      const adjectiveCase=singular?"nominative":genitiveSingular&&gender==="feminine"?"nominative":"genitive";
      const adjectiveFeatures=singular
        ? {number:"singular",case:"nominative",gender,animate:Boolean(entry.animate)}
        : {number:"plural",case:adjectiveCase,gender,animate:Boolean(entry.animate)};
      const adjectiveForm=adjective(adjectiveLemma,adjectiveFeatures);
      if(!adjectiveForm)return null;
      parts.push(adjectiveForm);
    }
    parts.push(nounForm);
    return parts.join(" ");
  }


  // Shared input contract for the active sentence parser. This stage supplies
  // token boundaries and lexical readings; syntaxParser owns sentence parsing.
  function tokenizeForAnalysis(value) {
    const source=String(value||"");
    const pattern=/[а-яёa-z0-9]+(?:[-'][а-яёa-z0-9]+)*|,/giu;
    const tokens=[];
    let match;
    while((match=pattern.exec(source))){
      const surface=match[0];
      tokens.push({
        index:tokens.length,
        surface,
        normalized:norm(surface),
        start:match.index,
        end:match.index+surface.length,
        precedingText:source.slice(tokens.length?tokens[tokens.length-1].end:0,match.index)
      });
    }
    return {source,tokens};
  }

  async function analyzeSentence(value,options={}) {
    const {source,tokens}=tokenizeForAnalysis(value);
    const analyzed=await Promise.all(tokens.map(async token=>{
      // Digit sequences are numeric literals, not missing dictionary words.
      // Preserve their exact surface (including leading zeroes) for coordinate parsing.
      const readings=/^\d+$/u.test(token.surface)
        ? [{word:token.surface,lemma:token.surface,partOfSpeech:"numeral",category:"numeric-literal",
            features:{literal:token.surface}}]
        : token.surface===","?[]:await analyzeWord(token.normalized);
      return {
        ...token,
        readings,
        unknown:token.surface!==","&&readings.length===0,
        ambiguous:readings.length>1
      };
    }));
    const lattice={
      type:"LexicalLattice",
      version:1,
      source,
      tokens:analyzed.map(token=>({
        index:token.index,
        span:{start:token.start,end:token.end},
        surface:token.surface,
        normalized:token.normalized,
        candidates:token.readings.map((reading,index)=>({
          id:token.index+":"+index,
          lemma:reading.lemma,
          partOfSpeech:reading.partOfSpeech,
          category:reading.category,
          features:{...reading.features}
        }))
      }))
    };
    // Parsing is explicit when requested; never silently downgrade to lexical-only.
    const parser=root.syntaxParser;
    let syntax=null;
    if(options.parse===true){
      syntax=typeof parser?.parse==="function"
        ? await parser.parse(lattice,options)
        : {type:"SyntaxParse",version:1,status:"unparsed",parses:[],
            diagnostics:["syntax-parser-unavailable"],latticeVersion:lattice.version};
    }
    return {
      type:"SentenceAnalysis",
      version:1,
      source,
      tokens:analyzed,
      lattice,
      syntax,
      status:syntax?.status==="parsed"?"parsed":syntax?"syntax-"+syntax.status:"lexical-analysis-only"
    };
  }
  root.morphologyEngine=Object.freeze({loadLexicon:lexicon,inflect,generateForms,featuresForForm,parseVerbStressSchema,getVerbStressSchema:async lemma=>entryVerbStressSchema(getEntry(await lexicon(),lemma)),analyzeWord,analyzeText,tokenizeForAnalysis,analyzeSentence,realizePhrase,realizeCountedNoun,createNounEntry,createPronounEntry,createAdjectiveEntry,createVerbEntry,validateLexicalEntry,registerLexicalEntry,unregisterLexicalEntry,deriveVerbMorphology:async lemma=>deriveVerbMorphology(getEntry(await lexicon(),lemma)),inflectDerivedVerbForm:async(lemma,kind,features={})=>{const entry=getEntry(await lexicon(),lemma);return entry?inflectDerivedVerbForm(entry,kind,features):null;},getLexicalEntry:async (lemma,partOfSpeech=null)=>getEntry(await lexicon(),lemma,partOfSpeech),getLexicalEntries,deriveAdverbFromAdjective:async lemma=>deriveAdverbFromAdjective(getEntry(await lexicon(),lemma))});
})();