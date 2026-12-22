/*
 * Active Knowcraft sentence parser.
 * Единственный маршрут: corrected text -> morphologyEngine LexicalLattice
 * -> syntaxParser.parse() -> semantic-core -> SemanticMessage.
 * Парсер строит синтаксические структуры и альтернативы; он не определяет
 * намерение, не выбирает игровые объекты и не исполняет команды.
 * Статусы parsed/partial/unparsed и diagnostics должны сохраняться потребителями.
 * Зависимости: syntaxPhraseBuilder, syntaxQuestionParser, morphologyEngine, russianGrammar; для surface — syntaxGenerator.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const CASES = ["nominative", "genitive", "dative", "accusative", "instrumental", "prepositional"];
  const PRONOUN_FORMS = Object.freeze({
    "я": ["я", ["nominative"]], "меня": ["я", ["genitive", "accusative"]], "мне": ["я", ["dative", "prepositional"]], "мной": ["я", ["instrumental"]],
    "ты": ["ты", ["nominative"]], "тебя": ["ты", ["genitive", "accusative"]], "тебе": ["ты", ["dative", "prepositional"]], "тобой": ["ты", ["instrumental"]],
    "он": ["он", ["nominative"]], "его": ["он", ["genitive", "accusative"]], "ему": ["он", ["dative"]], "им": ["он", ["instrumental"]], "нем": ["он", ["prepositional"]],
    "она": ["она", ["nominative"]], "ее": ["она", ["genitive", "accusative"]], "ей": ["она", ["dative", "instrumental", "prepositional"]],
    "оно": ["оно", ["nominative"]], "мы": ["мы", ["nominative"]], "нас": ["мы", ["genitive", "accusative"]], "нам": ["мы", ["dative"]], "нами": ["мы", ["instrumental"]],
    "вы": ["вы", ["nominative"]], "вас": ["вы", ["genitive", "accusative"]], "вам": ["вы", ["dative"]], "вами": ["вы", ["instrumental"]],
    "они": ["они", ["nominative"]], "их": ["они", ["genitive", "accusative"]], "им": ["они", ["dative"]], "ими": ["они", ["instrumental"]]
  });
  const PREPOSITIONS = Object.freeze({
    "в": ["accusative", "prepositional"], "во": ["accusative", "prepositional"],
    "на": ["accusative", "prepositional"], "к": ["dative"], "ко": ["dative"],
    "с": ["genitive", "instrumental"], "со": ["genitive", "instrumental"],
    "из": ["genitive"], "изо": ["genitive"], "от": ["genitive"], "до": ["genitive"],
    "у": ["genitive"], "для": ["genitive"], "без": ["genitive"], "около": ["genitive"],
    "о": ["prepositional"], "об": ["prepositional"], "обо": ["accusative", "prepositional"], "за": ["accusative", "instrumental"],
    "при": ["prepositional"], "по": ["dative", "prepositional"], "над": ["instrumental"],
    "под": ["instrumental", "accusative"], "перед": ["instrumental"], "между": ["instrumental"]
  });
  const ADVERBS = new Set(["сегодня", "вчера", "завтра", "здесь", "там", "туда", "оттуда", "сейчас", "теперь", "потом", "быстро", "медленно", "хорошо", "плохо", "вместе", "дома", "снова", "уже", "еще", "очень", "почти", "часто", "редко", "всегда", "никогда", "тоже", "также"]);
  const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();

  const syntaxPhraseBuilder = root.SyntaxPhraseBuilder?.create({
    normalize, CASES, PRONOUN_FORMS, PREPOSITIONS, ADVERBS
  });
  if (!syntaxPhraseBuilder) throw new Error("Syntax phrase builder module is unavailable.");
  const {
    tokenCandidates, possibleCases, possibleNumbers, matchesAgreement,
    nounPhrases, finiteVerbReading, buildVerb, agreementScore, overlaps,
    buildInfinitiveVPs, parseVerbFrames, parseVerbFrame, selectTenseName
  } = syntaxPhraseBuilder;

  const WH_PRONOUNS = Object.freeze({
    "кто": { lemma: "кто", grammaticalCase: "nominative", role: "subject" },
    "кого": { lemma: "кто", grammaticalCase: "accusative", role: "object" },
    "кому": { lemma: "кто", grammaticalCase: "dative", role: "object" },
    "кем": { lemma: "кто", grammaticalCase: "instrumental", role: "object" },
    "что": { lemma: "что", grammaticalCase: "accusative", role: "object", allowSubject: true },
    "чего": { lemma: "что", grammaticalCase: "genitive", role: "object" },
    "чему": { lemma: "что", grammaticalCase: "dative", role: "object" },
    "чем": { lemma: "что", grammaticalCase: "instrumental", role: "object" }
  });
  const WH_ADVERBS = new Set(["где", "куда", "откуда", "когда", "почему", "зачем", "как", "насколько", "докуда"]);
  const PREPOSITIONAL_WH = Object.freeze({
    "с кем": ["с", "кто", "instrumental"], "с чем": ["с", "что", "instrumental"],
    "с кого": ["с", "кто", "genitive"], "с чего": ["с", "что", "genitive"],
    "о ком": ["о", "кто", "prepositional"], "о чем": ["о", "что", "prepositional"],
    "обо что": ["обо", "что", "accusative"],
    "к кому": ["к", "кто", "dative"], "к чему": ["к", "что", "dative"],
    "для кого": ["для", "кто", "genitive"], "для чего": ["для", "что", "genitive"],
    "в кого": ["в", "кто", "accusative"], "в ком": ["в", "кто", "prepositional"],
    "в чем": ["в", "что", "prepositional"], "во что": ["во", "что", "accusative"],
    "на кого": ["на", "кто", "accusative"], "на ком": ["на", "кто", "prepositional"],
    "на чем": ["на", "что", "prepositional"], "на что": ["на", "что", "accusative"],
    "из кого": ["из", "кто", "genitive"], "из чего": ["из", "что", "genitive"],
    "от кого": ["от", "кто", "genitive"], "от чего": ["от", "что", "genitive"],
    "у кого": ["у", "кто", "genitive"], "у чего": ["у", "что", "genitive"],
    "без кого": ["без", "кто", "genitive"], "без чего": ["без", "что", "genitive"],
    "по кому": ["по", "кто", "dative"], "по чему": ["по", "что", "dative"],
    "за кого": ["за", "кто", "accusative"], "за что": ["за", "что", "accusative"],
    "за кем": ["за", "кто", "instrumental"], "за чем": ["за", "что", "instrumental"],
    "под кого": ["под", "кто", "accusative"], "под что": ["под", "что", "accusative"],
    "под кем": ["под", "кто", "instrumental"], "под чем": ["под", "что", "instrumental"],
    "над кем": ["над", "кто", "instrumental"], "над чем": ["над", "что", "instrumental"],
    "перед кем": ["перед", "кто", "instrumental"], "перед чем": ["перед", "что", "instrumental"],
    "между кем": ["между", "кто", "instrumental"], "между чем": ["между", "что", "instrumental"]
  });
  const syntaxQuestionParser = root.SyntaxQuestionParser?.create({
    normalize, PREPOSITIONAL_WH, WH_ADVERBS, WH_PRONOUNS,
    finiteVerbReading, parseVerbFrames, agreementScore, buildVerb,
    selectTenseName, overlaps,
    realizeStructure: tree => root.syntaxGenerator?.realizeStructure?.(tree)
  });
  if (!syntaxQuestionParser) throw new Error("Syntax question parser module is unavailable.");
  const { parseWhQuestion } = syntaxQuestionParser;

  async function parseSingle(lattice, options = {}) {
    if (lattice?.type !== "LexicalLattice" || !Array.isArray(lattice.tokens)) {
      return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["invalid-lexical-lattice"] };
    }
    const grammar = root.russianGrammar, morphology = root.morphologyEngine;
    if (!grammar || !morphology) {
      return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["grammar-engine-unavailable"] };
    }
    const tokens = lattice.tokens;
    if (!tokens.length) return { type: "SyntaxParse", version: 1, status: "unparsed", parses: [], diagnostics: ["empty-token-sequence"] };
    const candidateSets = tokens.map(tokenCandidates);
    const nps=await nounPhrases(tokens,candidateSets,grammar,morphology,options);
    if(options.syntheticSubject?.tree?.category==="NP")nps.push(options.syntheticSubject);
    const whParse=await parseWhQuestion(lattice,candidateSets,nps,grammar,morphology,options);
    if (whParse) return whParse;
    const parses = [];
    for (let verbIndex = 0; verbIndex < tokens.length; verbIndex++) {
      for (const reading of candidateSets[verbIndex]) {
        if (!finiteVerbReading(reading)) continue;
        const subjects = nps.filter(np => np.grammaticalCase === "nominative"
          && (np.end < verbIndex || np.start > verbIndex))
          .map(np => ({ ...np, agreement: agreementScore(np, reading.features),
            positionScore: np.end < verbIndex ? 0.15 : 0 }))
          .filter(np => np.agreement > -1)
          .sort((left, right) => right.agreement + right.positionScore - left.agreement - left.positionScore
            || Math.abs(left.start - verbIndex) - Math.abs(right.start - verbIndex)
            || right.score - left.score);
        const subjectLimit = Math.max(1, Math.min(24, Number(options.maxSubjectCandidates) || 12));
        for (const subject of subjects.slice(0, subjectLimit)) {
          const vpResults = await parseVerbFrames(reading, verbIndex, lattice, tokens, candidateSets, nps, subject, grammar, morphology, options);
          for (let complementIndex = 0; complementIndex < vpResults.length; complementIndex++) {
            const vpResult = vpResults[complementIndex];
            const subjectTree = reading.features?.tense !== "past"
              && ["я", "ты"].includes(subject.tree.pronoun?.lemma)
              ? { ...subject.tree, agreement: { ...subject.tree.agreement, gender: null },
                  features: { ...subject.tree.features, gender: null }, animate: true }
              : subject.tree;
            const clause = grammar.mkCl(subjectTree, vpResult.tree, { punctuation: /[?？]\s*$/u.test(lattice.source) ? "?" : "." });
            if (!clause) continue;
            const tense = grammar.mkTense(selectTenseName(reading.features?.tense));
            const anteriority = grammar.mkAnteriority("ASimul");
            const temp = tense && anteriority && grammar.mkTTAnt(tense, anteriority);
            const polarity = grammar.mkPolarity("PPos");
            let tree = temp && polarity ? grammar.mkUseCl(temp, polarity, clause) : null;
            if (!tree) continue;
            if (/[?？]\s*$/u.test(lattice.source)) {
              const question = grammar.mkQuestCl(clause);
              tree = question && temp && polarity ? grammar.mkUseQCl(temp, polarity, question) : null;
              if (!tree) continue;
            }
            const consumed = new Set(vpResult.consumed);
            const surface = await root.syntaxGenerator?.realizeStructure?.(tree);
            const coverage = consumed.size / tokens.length;
            const score = Math.round((coverage * 0.75 + Math.min(1, subject.agreement / 2.3) * 0.25) * 1000) / 1000;
            parses.push({
              id: "parse-" + verbIndex + "-" + reading.lemma + "-" + subject.start + "-" + subject.end + "-c" + complementIndex,
              score, tree, surface: surface || null,
              roles: [
                { role: "subject", tokenStart: subject.start, tokenEnd: subject.end, lemma: subject.tree.cn?.head?.lemma || subject.tree.pronoun?.lemma || null },
                { role: "predicate", tokenStart: verbIndex, tokenEnd: verbIndex, lemma: reading.lemma },
                ...[...vpResult.consumed].filter(index => index !== verbIndex).map(index => ({ role: "complement-or-adverbial", tokenStart: index, tokenEnd: index }))
              ],
              consumedTokenIndexes: [...consumed].sort((x, y) => x - y),
              unconsumedTokenIndexes: tokens.map((_, index) => index).filter(index => !consumed.has(index))
            });
          }
        }
      }
    }
    parses.sort((left, right) => right.score - left.score);
    const best = parses.slice(0, Math.max(1, Math.min(5, Number(options.maxParses) || 3)));
    const chosen = best[0];
    const status = !chosen ? "unparsed" : chosen.unconsumedTokenIndexes.length ? "partial" : "parsed";
    return {
      type: "SyntaxParse", version: 1, status,
      parses: best,
      diagnostics: chosen ? (status === "parsed" ? [] : ["some-tokens-unattached"]) : ["no-supported-subject-predicate-frame"],
      latticeVersion: lattice.version
    };
  }

  function sliceLattice(lattice, start, end) {
    const tokens = lattice.tokens.slice(start, end);
    return {
      type: "LexicalLattice", version: lattice.version,
      source: tokens.length ? String(lattice.source || "").slice(
        tokenSpans(lattice)[start]?.start ?? 0,
        end >= lattice.tokens.length ? undefined : (tokenSpans(lattice)[end]?.start ?? String(lattice.source || "").length)
      ).trim() : "",
      tokens
    };
  }
  function hasFiniteVerb(tokens) {
    return tokens.some(token => tokenCandidates(token).some(finiteVerbReading));
  }
  function offsetParse(parseResult, offset) {
    const item = parseResult?.parses?.[0];
    if (!item) return null;
    return {
      ...item,
      consumedTokenIndexes: item.consumedTokenIndexes.map(index => index + offset),
      unconsumedTokenIndexes: item.unconsumedTokenIndexes.map(index => index + offset),
      roles: item.roles.map(role => ({ ...role, tokenStart: role.tokenStart + offset, tokenEnd: role.tokenEnd + offset }))
    };
  }
  function tokenSpans(lattice) {
    const source = String(lattice.source || "");
    let cursor = 0;
    return lattice.tokens.map(token => {
      const surface = String(token.surface || "");
      let start = source.toLocaleLowerCase("ru").indexOf(surface.toLocaleLowerCase("ru"), cursor);
      if (start < 0) start = cursor;
      const end = start + surface.length;
      cursor = end;
      return { start, end };
    });
  }
  async function parse(lattice, options = {}) {
    if (lattice?.type !== "LexicalLattice" || !Array.isArray(lattice.tokens)) return parseSingle(lattice, options);
    const clauseDepth = Math.max(0, Number(options._clauseDepth) || 0);
    if (clauseDepth >= 3) return parseSingle(lattice, options);
    const nestedOptions = { ...options, _clauseDepth: clauseDepth + 1 };
    const tokens = lattice.tokens;
    const words=tokens.map(token=>normalize(token.normalized||token.surface));
    const grammar=root.russianGrammar;
    // Russian discourse particles may precede a fronted wh-phrase ("А где робот?").
    // Parse the interrogative clause without the particle, then restore its source span.
    if(/[?？]\s*$/u.test(lattice.source||"")){
      const discourseParticles=new Set(["а","ну","вот","тогда"]);
      let prefixLength=0;
      while(prefixLength<tokens.length&&discourseParticles.has(words[prefixLength])){
        prefixLength++;
        if(words[prefixLength]===",")prefixLength++;
      }
      const nextWord=words[prefixLength];
      const nextPair=nextWord+" "+words[prefixLength+1];
      const startsWh=Boolean(WH_PRONOUNS[nextWord]||WH_ADVERBS.has(nextWord)||PREPOSITIONAL_WH[nextPair]);
      if(prefixLength>0&&startsWh&&prefixLength<tokens.length){
        const tail= sliceLattice(lattice,prefixLength,tokens.length);
        const parsed=await parse(tail,nestedOptions);
        if(parsed?.parses?.length){
          const parses=parsed.parses.map(item=>{
            const consumed=[...new Set([...(item.consumedTokenIndexes||[]).map(index=>index+prefixLength),
              ...Array.from({length:prefixLength},(_,index)=>index)])].sort((a,b)=>a-b);
            const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.includes(index));
            return {...item,
              id:"discourse-prefixed-"+item.id,
              roles:[...(prefixLength?[{role:"discourse-particle",tokenStart:0,tokenEnd:prefixLength-1}]:[]),
                ...(item.roles||[]).map(role=>({...role,tokenStart:role.tokenStart<0?role.tokenStart:role.tokenStart+prefixLength,
                  tokenEnd:role.tokenEnd<0?role.tokenEnd:role.tokenEnd+prefixLength}))],
              consumedTokenIndexes:consumed,unconsumedTokenIndexes:unconsumed};
          });
          const complete=parses.some(item=>!item.unconsumedTokenIndexes.length);
          return {type:"SyntaxParse",version:1,status:complete?"parsed":"partial",parses,
            diagnostics:complete?[]:[...(parsed.diagnostics||[]),"discourse-prefix-partial"],
            latticeVersion:lattice.version};
        }
      }
    }
    const commaIndex=tokens.findIndex(token=>String(token.surface||token.normalized||"").trim()===",");
    const relativeMarkerWords=new Set([
      "который","которая","которое","которые","которого","которой","которому","которую","которым","которых","котором","которыми","которою",
      "где","куда","откуда","когда","почему","зачем","как"
    ]);
    const relativeCommaIndex=tokens.findIndex((token,index)=>String(token.surface||token.normalized||"").trim()===","
      &&relativeMarkerWords.has(words[index+1]));
    const relativeForms={
      "который":{gender:"masculine",number:"singular",case:"nominative"},
      "которая":{gender:"feminine",number:"singular",case:"nominative"},
      "которое":{gender:"neuter",number:"singular",case:"nominative"},
      "которые":{number:"plural",case:"nominative"},
      "которого":{genders:["masculine","neuter"],number:"singular",case:"oblique"},
      "которой":{gender:"feminine",number:"singular",case:"oblique"},
      "которому":{genders:["masculine","neuter"],number:"singular",case:"oblique"},
      "которую":{gender:"feminine",number:"singular",case:"oblique"},
      "которым":{genders:["masculine","neuter"],number:"singular",case:"oblique"},
      "которых":{number:"plural",case:"oblique"},
      "котором":{genders:["masculine","neuter"],number:"singular",case:"oblique"},
      "которыми":{number:"plural",case:"oblique"},
      "которою":{gender:"feminine",number:"singular",case:"oblique"}
    };
    const relativeObjectForms=new Set(Object.keys(relativeForms));
    // A chain containing an adverbial must use the mixed-chain parser.
    // The older pronoun-only paths otherwise return a partial result before it runs.
    const hasRelativeAdverbialSegment=tokens.some((token,index)=>index>=relativeCommaIndex
      &&String(token.surface||token.normalized||"").trim()===","
      &&["где","куда","откуда","когда","почему","зачем","как"].includes(words[index+1]));

    if(!hasRelativeAdverbialSegment&&relativeCommaIndex>0&&relativeCommaIndex+2<tokens.length&&relativeForms[words[relativeCommaIndex+1]]?.case==="nominative"){
      const mainLattice=sliceLattice(lattice,0,relativeCommaIndex);
      const mainResult=await parse(mainLattice,nestedOptions);
      const firstRelativeForm=relativeForms[words[relativeCommaIndex+1]];
      const matches=np=>np?.category==="NP"&&(np.agreement?.number||"singular")===firstRelativeForm.number
        &&(firstRelativeForm.number==="plural"||np.agreement?.gender===firstRelativeForm.gender);
      const findTarget=mainTree=>{
        const mainVP=mainTree?.clause?.predicate;
        if(mainVP?.category==="VP"){
          for(let i=(mainVP.complements||[]).length-1;i>=0;i--){
            const np=mainVP.complements[i];if(matches(np))return{kind:"complement",index:i,np};
          }
          for(let i=(mainVP.adverbials||[]).length-1;i>=0;i--){
            const pp=mainVP.adverbials[i],np=pp?.category==="PP"?pp.phrase:null;
            if(matches(np))return{kind:"adverbial",index:i,np,pp};
          }
        }
        if(matches(mainTree?.clause?.subject))return{kind:"subject",index:-1,np:mainTree.clause.subject};
        return null;
      };
      const mainParse=(mainResult.parses||[]).filter(candidate=>findTarget(candidate.tree))
        .sort((left,right)=>Number(!(right.unconsumedTokenIndexes||[]).length)-Number(!(left.unconsumedTokenIndexes||[]).length)
          ||(right.score||0)-(left.score||0)
          ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
      const mainTree=mainParse?.tree,mainVP=mainTree?.clause?.predicate,target=findTarget(mainTree);
      if(target){
        const segments=[];
        let pronounIndex=relativeCommaIndex+1,segmentStart=relativeCommaIndex+2,commaBefore=relativeCommaIndex;
        for(let index=segmentStart;index<tokens.length-1;index++){
          if(String(tokens[index].surface||tokens[index].normalized||"").trim()===","
            &&relativeObjectForms.has(words[index+1])){
            segments.push({pronounIndex,segmentStart,segmentEnd:index,commaBefore});
            pronounIndex=index+1;segmentStart=index+2;commaBefore=index;index++;
          }
        }
        segments.push({pronounIndex,segmentStart,segmentEnd:tokens.length,commaBefore});
        const maxRelativeClauses=Math.max(1,Math.min(4,Number(options.maxRelativeClauses)||3));
        let enriched=target.np,attached=0;
        const consumed=[...(mainParse.consumedTokenIndexes||[])],roles=[...(mainParse.roles||[])];
        for(const segment of segments.slice(0,maxRelativeClauses)){
          const relativeForm=relativeForms[words[segment.pronounIndex]];
          const genders=relativeForm?.genders||(relativeForm?.gender?[relativeForm.gender]:[]);
          const targetGender=target.np.agreement?.gender;
          if(!relativeForm||(relativeForm.number||"singular")!==(firstRelativeForm.number||"singular")
            ||(genders.length&&targetGender&&!genders.includes(targetGender)))break;
          const relativeLattice=sliceLattice(lattice,segment.segmentStart,segment.segmentEnd);
          let relativeParse,relativeTree,relativeClause,relativeConsumed=[],relativeRoles=[];
          if(relativeForm.case==="nominative"){
            const pronounLemma=relativeForm.number==="plural"?"они":relativeForm.gender==="feminine"?"она":relativeForm.gender==="neuter"?"оно":"он";
            const syntheticTree=grammar.mkNP(grammar.mkPron(pronounLemma),{grammaticalCase:"nominative"});
            const syntheticSubject=syntheticTree?{
              category:"NP",start:-1,end:-1,grammaticalCase:"nominative",
              number:relativeForm.number,gender:relativeForm.gender||targetGender||"masculine",
              animate:Boolean(target.np.animate),tree:{...syntheticTree,syntheticRelativeSubject:true},score:3
            }:null;
            if(!syntheticSubject)break;
            const relativeResult=await parseSingle(relativeLattice,{...options,syntheticSubject});
            relativeParse=(relativeResult?.parses||[]).filter(candidate=>candidate.tree?.category==="S"
              &&candidate.tree.clause?.subject?.syntheticRelativeSubject
              &&!(candidate.unconsumedTokenIndexes||[]).length)
              .sort((left,right)=>(right.score||0)-(left.score||0)
                ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
            relativeTree=relativeParse?.tree;
            if(relativeTree)relativeClause=grammar.mkRCl(null,relativeTree.clause.predicate,{kind:"relative-subject"});
            relativeConsumed=relativeParse?.consumedTokenIndexes||[];
            relativeRoles=(relativeParse?.roles||[]).filter(role=>role.role!=="subject");
          }else{
            const relativeResult=await parse(relativeLattice,{...options,_clauseDepth:(Number(options._clauseDepth)||0)+1});
            relativeParse=(relativeResult?.parses||[]).filter(candidate=>{
              const tree=candidate.tree,vp=tree?.clause?.predicate;
              return tree?.category==="S"&&vp?.category==="VP"&&tree.clause?.subject?.category==="NP"
                &&(vp.complements||[]).some(item=>item?.relativePronoun||(item?.category==="PP"&&item.phrase?.relativePronoun))
                &&!(candidate.unconsumedTokenIndexes||[]).length;
            }).sort((left,right)=>(right.score||0)-(left.score||0)
              ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
            relativeTree=relativeParse?.tree;
            const relativeVP=relativeTree?.clause?.predicate;
            const relativeIndex=(relativeVP?.complements||[]).findIndex(item=>item?.relativePronoun
              ||(item?.category==="PP"&&item.phrase?.relativePronoun));
            const relativeGap=relativeIndex>=0?relativeVP.complements[relativeIndex]:null;
            if(relativeGap){
              const complements=(relativeVP.complements||[]).slice();
              if(relativeGap.category==="PP")complements[relativeIndex]={...relativeGap,phrase:grammar.mkRP()};
              else complements[relativeIndex]=grammar.mkRP();
              const relativePreposition=relativeGap.category==="PP"?relativeGap.preposition?.text||null:null;
              const predicate={...relativeVP,complements:Object.freeze(complements)};
              relativeClause=grammar.mkRCl(relativeTree.clause.subject,predicate,{
                kind:"relative-object",complementIndex:relativeIndex,preposition:relativePreposition
              });
            }
            relativeConsumed=relativeParse?.consumedTokenIndexes||[];
            relativeRoles=relativeParse?.roles||[];
          }
          if(!relativeParse||!relativeClause)break;
          const features=relativeTree.features||{};
          const tenseName=features.mood==="conditional"?"TCond":features.tense==="past"?"TPast":features.tense==="future"?"TFut":"TPres";
          const temp=grammar.mkTTAnt(grammar.mkTense(tenseName),grammar.mkAnteriority(features.anteriority==="anterior"?"AAnter":"ASimul"));
          const polarity=grammar.mkPolarity(features.polarity==="negative"?"PNeg":"PPos");
          const relativeSentence=temp&&polarity?grammar.mkUseRCl(temp,polarity,relativeClause):null;
          const nextEnriched=relativeSentence?grammar.mkRelNP(enriched,relativeSentence):null;
          if(!nextEnriched)break;
          enriched=nextEnriched;attached++;
          consumed.push(segment.commaBefore,segment.pronounIndex,
            ...relativeConsumed.map(index=>index+segment.segmentStart));
          roles.push({role:relativeForm.case==="nominative"?"relative-subject":"relative-object",
            tokenStart:segment.pronounIndex,tokenEnd:segment.pronounIndex,lemma:"который"},
            ...relativeRoles.map(role=>({...role,tokenStart:role.tokenStart+segment.segmentStart,
              tokenEnd:role.tokenEnd+segment.segmentStart})));
        }
        if(attached){
          let tree;
          if(target.kind==="subject")tree={...mainTree,clause:{...mainTree.clause,subject:enriched}};
          else if(target.kind==="adverbial"){
            const adverbials=(mainVP.adverbials||[]).slice();adverbials[target.index]={...target.pp,phrase:enriched};
            tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,adverbials:Object.freeze(adverbials)}}};
          }else{
            const mainComplements=(mainVP.complements||[]).slice();mainComplements[target.index]=enriched;
            tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,complements:Object.freeze(mainComplements)}}};
          }
          const uniqueConsumed=[...new Set(consumed)].sort((a,b)=>a-b);
          const unconsumed=tokens.map((_,index)=>index).filter(index=>!uniqueConsumed.includes(index));
          const surface=await root.syntaxGenerator?.realizeStructure?.(tree);
          const status=unconsumed.length||(mainParse.unconsumedTokenIndexes||[]).length||attached<segments.length?"partial":"parsed";
          return{type:"SyntaxParse",version:1,status,parses:[{
            id:"relative-chain-"+relativeCommaIndex,score:Math.round(((mainParse.score||0)+attached)/(attached+1)*1000)/1000,
            tree,surface:surface||null,roles,consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed
          }],diagnostics:status==="parsed"?[]:["relative-clause-partial"],latticeVersion:lattice.version};
        }else{
          // Preserve the valid matrix clause if the first relative segment is unsupported.
          const consumed=[...new Set(mainParse.consumedTokenIndexes||[])].sort((a,b)=>a-b);
          const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.includes(index));
          const surface=await root.syntaxGenerator?.realizeStructure?.(mainTree);
          return{type:"SyntaxParse",version:1,status:"partial",parses:[{
            id:"relative-chain-unresolved-"+relativeCommaIndex,score:mainParse.score||0,
            tree:mainTree,surface:surface||null,roles:[...(mainParse.roles||[])],
            consumedTokenIndexes:consumed,unconsumedTokenIndexes:unconsumed
          }],diagnostics:["relative-clause-unresolved"],latticeVersion:lattice.version};
        }
      }
    }
        const relativeAdverbTypes={
      "где":"place","куда":"place","откуда":"place",
      "когда":"time","почему":"reason","зачем":"reason","как":"manner"
    };
    const isRelativeChainMarker=word=>Boolean(relativeAdverbTypes[word]||relativeObjectForms.has(word));
    const relativeSegments=[];
    if(relativeCommaIndex>0&&isRelativeChainMarker(words[relativeCommaIndex+1])){
      let markerIndex=relativeCommaIndex+1,segmentStart=markerIndex+1,commaBefore=relativeCommaIndex;
      for(let index=segmentStart;index<tokens.length-1;index++){
        if(String(tokens[index].surface||tokens[index].normalized||"").trim()===","
          &&isRelativeChainMarker(words[index+1])){
          relativeSegments.push({markerIndex,segmentStart,segmentEnd:index,commaBefore});
          markerIndex=index+1;segmentStart=index+2;commaBefore=index;index++;
        }
      }
      relativeSegments.push({markerIndex,segmentStart,segmentEnd:tokens.length,commaBefore});
    }
    if(relativeSegments.length&&(relativeAdverbTypes[words[relativeCommaIndex+1]]||hasRelativeAdverbialSegment)){
      const mainLattice=sliceLattice(lattice,0,relativeCommaIndex);
      const mainResult=await parse(mainLattice,nestedOptions);
      const mainParses=(mainResult.parses||[]).filter(candidate=>candidate.tree?.category==="S");
      const placeHeads=new Set(["город","страна","место","дом","деревня","улица","район","здание","комната","лес","область","регион","точка","база"]);
      const timeHeads=new Set(["день","год","месяц","неделя","час","момент","время","период","эпоха","вечер","утро","ночь","дата"]);
      const reasonHeads=new Set(["причина","повод","основание"]);
      const mannerHeads=new Set(["способ","метод","манера"]);
      const expectedHeadsByType={place:placeHeads,time:timeHeads,reason:reasonHeads,manner:mannerHeads};
      const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
      const maxRelativeClauses=Math.max(1,Math.min(6,Number(options.maxRelativeClauses)||4));
      const alternatives=[];
      const relativeInfos=[];
      for(const segment of relativeSegments.slice(0,maxRelativeClauses)){
        const marker=words[segment.markerIndex];
        const relativeLattice=sliceLattice(lattice,segment.segmentStart,segment.segmentEnd);
        let relativeParse=null,relativeTree=null,relativeClause=null,relativeNP=null,relativeKind=null;
        if(relativeAdverbTypes[marker]){
          const relativeResult=await parse(relativeLattice,nestedOptions);
          relativeParse=(relativeResult.parses||[]).filter(candidate=>candidate.tree?.category==="S"
            &&candidate.tree.clause?.subject?.category==="NP"
            &&candidate.tree.clause?.predicate?.category==="VP"
            &&!(candidate.unconsumedTokenIndexes||[]).length)
            .sort((left,right)=>(right.score||0)-(left.score||0)
              ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
          relativeTree=relativeParse?.tree;
          if(relativeTree)relativeClause=grammar.mkRCl(relativeTree.clause.subject,relativeTree.clause.predicate,{
            kind:"relative-adverbial",adverb:marker,antecedentType:relativeAdverbTypes[marker]
          });
          relativeKind="adverbial";
        }else{
          const form=relativeForms[marker];
          if(!form)break;
          if(form.case==="nominative"){
            const pronounLemma=form.number==="plural"?"они":form.gender==="feminine"?"она":form.gender==="neuter"?"оно":"он";
            const syntheticTree=grammar.mkNP(grammar.mkPron(pronounLemma),{grammaticalCase:"nominative"});
            const syntheticSubject=syntheticTree?{
              category:"NP",start:-1,end:-1,grammaticalCase:"nominative",
              number:form.number,gender:form.gender||"masculine",
              tree:{...syntheticTree,syntheticRelativeSubject:true},score:3
            }:null;
            if(!syntheticSubject)break;
            const result=await parseSingle(relativeLattice,{...options,syntheticSubject});
            relativeParse=(result?.parses||[]).filter(candidate=>candidate.tree?.category==="S"
              &&candidate.tree.clause?.subject?.syntheticRelativeSubject
              &&!(candidate.unconsumedTokenIndexes||[]).length)
              .sort((left,right)=>(right.score||0)-(left.score||0))[0];
            relativeTree=relativeParse?.tree;
            if(relativeTree)relativeClause=grammar.mkRCl(null,relativeTree.clause.predicate,{kind:"relative-subject"});
            relativeKind="subject";
          }else{
            const objectRelativeLattice=sliceLattice(lattice,segment.markerIndex,segment.segmentEnd);
            const result=await parse(objectRelativeLattice,{...options,_clauseDepth:(Number(options._clauseDepth)||0)+1});
            relativeParse=(result.parses||[]).filter(candidate=>{
              const tree=candidate.tree,vp=tree?.clause?.predicate;
              return tree?.category==="S"&&vp?.category==="VP"&&tree.clause?.subject?.category==="NP"
                &&(vp.complements||[]).some(item=>item?.relativePronoun||(item?.category==="PP"&&item.phrase?.relativePronoun))
                &&!(candidate.unconsumedTokenIndexes||[]).length;
            }).sort((left,right)=>(right.score||0)-(left.score||0)
              ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
            relativeTree=relativeParse?.tree;
            const vp=relativeTree?.clause?.predicate;
            const gapIndex=(vp?.complements||[]).findIndex(item=>item?.relativePronoun
              ||(item?.category==="PP"&&item.phrase?.relativePronoun));
            const gap=gapIndex>=0?vp.complements[gapIndex]:null;
            relativeNP=gap?.relativePronoun?gap:gap?.category==="PP"?gap.phrase:null;
            if(gap){
              const complements=(vp.complements||[]).slice();
              if(gap.category==="PP")complements[gapIndex]={...gap,phrase:grammar.mkRP()};
              else complements[gapIndex]=grammar.mkRP();
              relativeClause=grammar.mkRCl(relativeTree.clause.subject,{...vp,complements:Object.freeze(complements)},{
                kind:"relative-object",complementIndex:gapIndex,
                preposition:gap.category==="PP"?gap.preposition?.text||null:null
              });
            }
            relativeKind="object";
          }
        }
        if(!relativeParse||!relativeClause)break;
        const features=relativeTree.features||{};
        const tenseName=features.mood==="conditional"?"TCond":features.tense==="past"?"TPast":features.tense==="future"?"TFut":"TPres";
        const temp=grammar.mkTTAnt(grammar.mkTense(tenseName),grammar.mkAnteriority(features.anteriority==="anterior"?"AAnter":"ASimul"));
        const polarity=grammar.mkPolarity(features.polarity==="negative"?"PNeg":"PPos");
        const rs=temp&&polarity?grammar.mkUseRCl(temp,polarity,relativeClause):null;
        if(!rs)break;
        relativeInfos.push({segment,marker,relativeParse,relativeTree,relativeNP,relativeKind,rs});
      }
      if(relativeInfos.length>0){
        for(const mainParse of mainParses){
          const mainTree=mainParse.tree,mainVP=mainTree.clause.predicate,targets=[];
          if(mainVP?.category==="VP"){
            for(let i=(mainVP.complements||[]).length-1;i>=0;i--){
              const np=mainVP.complements[i];if(np?.category==="NP")targets.push({kind:"complement",index:i,np});
            }
            for(let i=(mainVP.adverbials||[]).length-1;i>=0;i--){
              const pp=mainVP.adverbials[i],np=pp?.category==="PP"?pp.phrase:null;
              if(np?.category==="NP")targets.push({kind:"adverbial",index:i,np,pp});
            }
          }
          if(mainTree.clause.subject?.category==="NP")targets.push({kind:"subject",index:-1,np:mainTree.clause.subject});
          const compatible=target=>relativeInfos.every(info=>{
            const np=target.np,rel=info.relativeNP;
            if(rel){
              const agreement=rel.agreement||{},targetAgreement=np.agreement||{};
              return (targetAgreement.number||"singular")===(agreement.number||"singular")
                &&((agreement.number||"singular")==="plural"||!agreement.gender||targetAgreement.gender===agreement.gender)
                &&(rel.grammaticalCase!=="accusative"||Boolean(np.animate)===Boolean(rel.animate));
            }
            if(info.relativeKind==="subject"){
              const form=relativeForms[info.marker],genders=form?.genders||(form?.gender?[form.gender]:[]);
              return (np.agreement?.number||"singular")===(form?.number||"singular")
                &&(!genders.length||!np.agreement?.gender||genders.includes(np.agreement.gender));
            }
            const expected=expectedHeadsByType[relativeAdverbTypes[info.marker]];
            return true; // Lexical head lists rank preferred antecedents; they must not veto grammatically possible attachments.
          });
          targets.sort((left,right)=>{
            const score=target=>relativeInfos.reduce((sum,info)=>{
              const expected=expectedHeadsByType[relativeAdverbTypes[info.marker]];
              return sum+(expected?.has(target.np.cn?.head?.lemma)?1:0);
            },0);
            return score(right)-score(left);
          });
          for(const target of targets.filter(compatible)){
            let enriched=target.np,attached=0,score=mainParse.score||0;
            const consumed=[...(mainParse.consumedTokenIndexes||[])],roles=[...(mainParse.roles||[])];
            for(const info of relativeInfos){
              const next=grammar.mkRelNP(enriched,info.rs);
              if(!next)break;
              enriched=next;attached++;score+=info.relativeParse.score||0;
              consumed.push(info.segment.commaBefore,info.segment.markerIndex,
                ...(info.relativeParse.consumedTokenIndexes||[]).map(index=>index+(info.relativeKind==="object"?info.segment.markerIndex:info.segment.segmentStart)));
              const role=info.relativeKind==="adverbial"?"relative-adverbial":info.relativeKind==="subject"?"relative-subject":"relative-object";
              roles.push({role,tokenStart:info.segment.markerIndex,tokenEnd:info.segment.markerIndex,
                lemma:info.relativeKind==="adverbial"?info.marker:"который"},
                ...(info.relativeKind==="subject"?info.relativeParse.roles||[]:(info.relativeParse.roles||[]))
                  .filter(item=>info.relativeKind!=="subject"||item.role!=="subject")
                  .map(item=>({...item,tokenStart:item.tokenStart+(info.relativeKind==="object"?info.segment.markerIndex:info.segment.segmentStart),tokenEnd:item.tokenEnd+(info.relativeKind==="object"?info.segment.markerIndex:info.segment.segmentStart)})));
            }
            if(attached!==relativeInfos.length)continue;
            let tree;
            if(target.kind==="subject")tree={...mainTree,clause:{...mainTree.clause,subject:enriched}};
            else if(target.kind==="adverbial"){
              const adverbials=(mainVP.adverbials||[]).slice();adverbials[target.index]={...target.pp,phrase:enriched};
              tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,adverbials:Object.freeze(adverbials)}}};
            }else{
              const complements=(mainVP.complements||[]).slice();complements[target.index]=enriched;
              tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,complements:Object.freeze(complements)}}};
            }
            const uniqueConsumed=[...new Set(consumed)].sort((a,b)=>a-b);
            const unconsumed=tokens.map((_,index)=>index).filter(index=>!uniqueConsumed.includes(index));
            const surface=await root.syntaxGenerator?.realizeStructure?.(tree);
            alternatives.push({id:"relative-mixed-chain-"+relativeCommaIndex+"-"+alternatives.length,
              score:Math.round(score/(attached+1)*1000)/1000,tree,surface:surface||null,roles,
              consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed});
            if(alternatives.length>=maxParses*4)break;
          }
          if(alternatives.length>=maxParses*4)break;
        }
      }
      if(!alternatives.length){
        // Keep a valid main-clause analysis when a following mixed relative chain
        // cannot be attached; the untouched relative material remains unconsumed.
        for(const mainParse of mainParses.slice(0,maxParses)){
          const consumed=[...new Set(mainParse.consumedTokenIndexes||[])].sort((a,b)=>a-b);
          const unconsumed=tokens.map((_,index)=>index).filter(index=>!consumed.includes(index));
          const surface=await root.syntaxGenerator?.realizeStructure?.(mainParse.tree);
          alternatives.push({id:"relative-mixed-chain-unresolved-"+relativeCommaIndex+"-"+alternatives.length,
            score:mainParse.score||0,tree:mainParse.tree,surface:surface||null,
            roles:[...(mainParse.roles||[])],consumedTokenIndexes:consumed,unconsumedTokenIndexes:unconsumed});
        }
      }
      if(alternatives.length){
        alternatives.sort((left,right)=>right.score-left.score);
        const parses=alternatives.slice(0,maxParses);
        const status=parses.some(item=>!item.unconsumedTokenIndexes.length)?"parsed":"partial";
        return{type:"SyntaxParse",version:1,status,parses,
          diagnostics:status==="parsed"?[]:["relative-mixed-chain-partial"],latticeVersion:lattice.version};
      }
    }
    if(!hasRelativeAdverbialSegment&&relativeCommaIndex>0&&relativeCommaIndex+1<tokens.length&&relativeObjectForms.has(words[relativeCommaIndex+1])){
      const mainLattice=sliceLattice(lattice,0,relativeCommaIndex);
      const mainResult=await parse(mainLattice,nestedOptions);
      const mainParses=(mainResult?.parses||[]).filter(candidate=>candidate.tree?.category==="S");
      const segments=[];
      let pronounIndex=relativeCommaIndex+1,segmentStart=relativeCommaIndex+2,commaBefore=relativeCommaIndex;
      for(let index=segmentStart;index<tokens.length-1;index++){
        if(String(tokens[index].surface||tokens[index].normalized||"").trim()===","
          &&isRelativeChainMarker(words[index+1])){
          segments.push({pronounIndex,segmentStart,segmentEnd:index,commaBefore});
          pronounIndex=index+1;segmentStart=index+2;commaBefore=index;index++;
        }
      }
      segments.push({pronounIndex,segmentStart,segmentEnd:tokens.length,commaBefore});
      const maxRelativeClauses=Math.max(1,Math.min(6,Number(options.maxRelativeClauses)||4));
      const maxParses=Math.max(1,Math.min(24,Number(options.maxParses)||8));
      const alternatives=[];
      for(const mainParse of mainParses){
        const mainTree=mainParse.tree,mainVP=mainTree.clause.predicate,targets=[],relativeInfos=[];
        for(const segment of segments.slice(0,maxRelativeClauses)){
          const marker=words[segment.pronounIndex];
          const relativeLattice=sliceLattice(lattice,segment.segmentStart,segment.segmentEnd);
          let relativeParse=null,relativeTree=null,relativeClause=null,relativeNP=null,relativeKind=null;
          if(relativeAdverbTypes[marker]){
            const result=await parse(relativeLattice,nestedOptions);
            relativeParse=(result?.parses||[]).filter(candidate=>candidate.tree?.category==="S"
              &&candidate.tree.clause?.subject?.category==="NP"
              &&candidate.tree.clause?.predicate?.category==="VP"
              &&!(candidate.unconsumedTokenIndexes||[]).length)
              .sort((left,right)=>(right.score||0)-(left.score||0)
                ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
            relativeTree=relativeParse?.tree;
            if(relativeTree)relativeClause=grammar.mkRCl(relativeTree.clause.subject,relativeTree.clause.predicate,{
              kind:"relative-adverbial",adverb:marker,antecedentType:relativeAdverbTypes[marker]
            });
            relativeKind="adverbial";
          }else{
            const form=relativeForms[marker];
            if(!form)break;
            if(form.case==="nominative"){
              const lemma=form.number==="plural"?"они":form.gender==="feminine"?"она":form.gender==="neuter"?"оно":"он";
              const syntheticTree=grammar.mkNP(grammar.mkPron(lemma),{grammaticalCase:"nominative"});
              const syntheticSubject=syntheticTree?{
                category:"NP",start:-1,end:-1,grammaticalCase:"nominative",
                number:form.number,gender:form.gender||"masculine",
                tree:{...syntheticTree,syntheticRelativeSubject:true},score:3
              }:null;
              if(!syntheticSubject)break;
              const result=await parseSingle(relativeLattice,{...options,syntheticSubject});
              relativeParse=(result?.parses||[]).filter(candidate=>candidate.tree?.category==="S"
                &&candidate.tree.clause?.subject?.syntheticRelativeSubject
                &&!(candidate.unconsumedTokenIndexes||[]).length)
                .sort((left,right)=>(right.score||0)-(left.score||0))[0];
              relativeTree=relativeParse?.tree;
              if(relativeTree)relativeClause=grammar.mkRCl(null,relativeTree.clause.predicate,{kind:"relative-subject"});
              relativeKind="subject";
            }else{
              const objectRelativeLattice=sliceLattice(lattice,segment.pronounIndex,segment.segmentEnd);
              const result=await parse(objectRelativeLattice,{...options,_clauseDepth:(Number(options._clauseDepth)||0)+1});
              relativeParse=(result?.parses||[]).filter(candidate=>{
                const tree=candidate.tree,vp=tree?.clause?.predicate;
                return tree?.category==="S"&&vp?.category==="VP"&&tree.clause?.subject?.category==="NP"
                  &&(vp.complements||[]).some(item=>item?.relativePronoun||(item?.category==="PP"&&item.phrase?.relativePronoun))
                  &&!(candidate.unconsumedTokenIndexes||[]).length;
              }).sort((left,right)=>(right.score||0)-(left.score||0)
                ||(right.consumedTokenIndexes||[]).length-(left.consumedTokenIndexes||[]).length)[0];
              relativeTree=relativeParse?.tree;
              const vp=relativeTree?.clause?.predicate;
              const gapIndex=(vp?.complements||[]).findIndex(item=>item?.relativePronoun
                ||(item?.category==="PP"&&item.phrase?.relativePronoun));
              const gap=gapIndex>=0?vp.complements[gapIndex]:null;
              relativeNP=gap?.relativePronoun?gap:gap?.category==="PP"?gap.phrase:null;
              if(gap){
                const complements=(vp.complements||[]).slice();
                if(gap.category==="PP")complements[gapIndex]={...gap,phrase:grammar.mkRP()};
                else complements[gapIndex]=grammar.mkRP();
                relativeClause=grammar.mkRCl(relativeTree.clause.subject,{...vp,complements:Object.freeze(complements)},{
                  kind:"relative-object",complementIndex:gapIndex,
                  preposition:gap.category==="PP"?gap.preposition?.text||null:null
                });
              }
              relativeKind="object";
            }
          }
          if(!relativeParse||!relativeClause)break;
          const features=relativeTree.features||{};
          const tenseName=features.mood==="conditional"?"TCond":features.tense==="past"?"TPast":features.tense==="future"?"TFut":"TPres";
          const temp=grammar.mkTTAnt(grammar.mkTense(tenseName),grammar.mkAnteriority(features.anteriority==="anterior"?"AAnter":"ASimul"));
          const polarity=grammar.mkPolarity(features.polarity==="negative"?"PNeg":"PPos");
          const rs=temp&&polarity?grammar.mkUseRCl(temp,polarity,relativeClause):null;
          if(!rs)break;
          relativeInfos.push({segment,marker,relativeParse,relativeTree,relativeNP,relativeKind,rs});
          if(!targets.length&&relativeNP){
            const agreement=relativeNP.agreement||{};
            const matches=np=>np?.category==="NP"&&(np.agreement?.number||"singular")===(agreement.number||"singular")
              &&((agreement.number||"singular")==="plural"||!agreement.gender||np.agreement?.gender===agreement.gender)
              &&(relativeNP.grammaticalCase!=="accusative"||Boolean(np.animate)===Boolean(relativeNP.animate));
            if(mainVP?.category==="VP"){
              for(let i=(mainVP.complements||[]).length-1;i>=0;i--){const np=mainVP.complements[i];if(matches(np))targets.push({kind:"complement",index:i,np});}
              for(let i=(mainVP.adverbials||[]).length-1;i>=0;i--){const pp=mainVP.adverbials[i],np=pp?.category==="PP"?pp.phrase:null;if(matches(np))targets.push({kind:"adverbial",index:i,np,pp});}
            }
            if(matches(mainTree.clause.subject))targets.push({kind:"subject",index:-1,np:mainTree.clause.subject});
          }else if(!targets.length&&!relativeNP){
            if(mainVP?.category==="VP"){
              for(let i=(mainVP.complements||[]).length-1;i>=0;i--){const np=mainVP.complements[i];if(np?.category==="NP")targets.push({kind:"complement",index:i,np});}
              for(let i=(mainVP.adverbials||[]).length-1;i>=0;i--){const pp=mainVP.adverbials[i],np=pp?.category==="PP"?pp.phrase:null;if(np?.category==="NP")targets.push({kind:"adverbial",index:i,np,pp});}
            }
            if(mainTree.clause.subject?.category==="NP")targets.push({kind:"subject",index:-1,np:mainTree.clause.subject});
          }
        }
        if(!relativeInfos.length||!targets.length)continue;
        const compatibleTargets=targets.filter(target=>relativeInfos.every(info=>{
          const np=info.relativeNP;
          if(np){
            const agreement=np.agreement||{};
            return (target.np.agreement?.number||"singular")===(agreement.number||"singular")
              &&((agreement.number||"singular")==="plural"||!agreement.gender||target.np.agreement?.gender===agreement.gender)
              &&(np.grammaticalCase!=="accusative"||Boolean(target.np.animate)===Boolean(np.animate));
          }
          if(info.relativeKind==="subject"){
            const form=relativeForms[info.marker],genders=form?.genders||(form?.gender?[form.gender]:[]);
            return (target.np.agreement?.number||"singular")===(form?.number||"singular")
              &&(!genders.length||!target.np.agreement?.gender||genders.includes(target.np.agreement.gender));
          }
          const expected=expectedHeadsByType[relativeAdverbTypes[info.marker]];
          return !expected||expected.has(target.np.cn?.head?.lemma);
        }));
        for(const target of compatibleTargets){
          let enriched=target.np,attached=0,score=mainParse.score||0;
          const consumed=[...(mainParse.consumedTokenIndexes||[])],roles=[...(mainParse.roles||[])];
          for(const info of relativeInfos){
            const next=grammar.mkRelNP(enriched,info.rs);
            if(!next)break;
            enriched=next;attached++;score+=info.relativeParse.score||0;
            consumed.push(info.segment.commaBefore,info.segment.pronounIndex,
              ...(info.relativeParse.consumedTokenIndexes||[]).map(index=>index+(info.relativeKind==="object"?info.segment.pronounIndex:info.segment.segmentStart)));
            const role=info.relativeKind==="adverbial"?"relative-adverbial":info.relativeKind==="subject"?"relative-subject":"relative-object";
            roles.push({role,tokenStart:info.segment.pronounIndex,tokenEnd:info.segment.pronounIndex,
              lemma:info.relativeKind==="adverbial"?info.marker:"который"},
              ...(info.relativeKind==="subject"?(info.relativeParse.roles||[]).filter(item=>item.role!=="subject"):(info.relativeParse.roles||[]))
                .map(item=>({...item,tokenStart:item.tokenStart+(info.relativeKind==="object"?info.segment.pronounIndex:info.segment.segmentStart),tokenEnd:item.tokenEnd+(info.relativeKind==="object"?info.segment.pronounIndex:info.segment.segmentStart)})));
          }
          if(attached!==relativeInfos.length)continue;
          let tree;
          if(target.kind==="subject")tree={...mainTree,clause:{...mainTree.clause,subject:enriched}};
          else if(target.kind==="adverbial"){
            const adverbials=(mainVP.adverbials||[]).slice();adverbials[target.index]={...target.pp,phrase:enriched};
            tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,adverbials:Object.freeze(adverbials)}}};
          }else{
            const complements=(mainVP.complements||[]).slice();complements[target.index]=enriched;
            tree={...mainTree,clause:{...mainTree.clause,predicate:{...mainVP,complements:Object.freeze(complements)}}};
          }
          const uniqueConsumed=[...new Set(consumed)].sort((a,b)=>a-b);
          const unconsumed=tokens.map((_,index)=>index).filter(index=>!uniqueConsumed.includes(index));
          const surface=await root.syntaxGenerator?.realizeStructure?.(tree);
          alternatives.push({id:"relative-pronoun-led-mixed-chain-"+relativeCommaIndex+"-"+alternatives.length,
            score:Math.round(score/(attached+1)*1000)/1000,tree,surface:surface||null,roles,
            consumedTokenIndexes:uniqueConsumed,unconsumedTokenIndexes:unconsumed});
          if(alternatives.length>=maxParses*4)break;
        }
        if(alternatives.length>=maxParses*4)break;
      }
      if(alternatives.length){
        alternatives.sort((left,right)=>right.score-left.score);
        const parses=alternatives.slice(0,maxParses);
        const status=parses.some(item=>!item.unconsumedTokenIndexes.length)?"parsed":"partial";
        return{type:"SyntaxParse",version:1,status,parses,
          diagnostics:status==="parsed"?[]:["relative-pronoun-led-mixed-chain-partial"],latticeVersion:lattice.version};
      }
    }
    const subordinators = [
      "несмотря на то что", "для того чтобы", "перед тем как", "после того как",
      "до того как", "в то время как", "как только", "потому что", "так как",
      "до такой степени что", "настолько что", "столько что", "как будто",
      "если бы", "когда", "пока", "прежде чем", "едва", "поскольку", "ибо",
      "если", "хотя", "пусть", "пускай", "чтобы", "будто", "словно", "так что"
    ].sort((left, right) => right.split(" ").length - left.split(" ").length);
    const spans = tokenSpans(lattice);
    for (let index = 0; index < words.length; index++) {
      const marker = subordinators.find(value => {
        const parts = value.split(" ");
        return parts.every((part, offset) => words[index + offset] === part);
      });
      if (!marker) continue;
      const markerLength = marker.split(" ").length;
      const after = index + markerLength;
      if (after >= tokens.length) continue;
      let subordinateFirst = index === 0;
      let subordinateStart = after, subordinateEnd = tokens.length;
      let mainStart = 0, mainEnd = index;
      if (subordinateFirst) {
        const markerEnd = spans[after - 1]?.end || 0;
        const comma = String(lattice.source || "").indexOf(",", markerEnd);
        let splitIndex = comma >= 0
          ? spans.findIndex((span, tokenIndex) => tokenIndex >= after && span.start > comma)
          : -1;
        if (splitIndex < 0) {
          const finiteIndexes = [];
          for (let tokenIndex = after; tokenIndex < tokens.length; tokenIndex++) {
            if (hasFiniteVerb([tokens[tokenIndex]])) finiteIndexes.push(tokenIndex);
          }
          if (finiteIndexes.length >= 2) splitIndex = finiteIndexes[0] + 1;
        }
        if (splitIndex <= after || splitIndex >= tokens.length) continue;
        subordinateEnd = splitIndex;
        mainStart = splitIndex;
        mainEnd = tokens.length;
      } else {
        if (index === 0 || index >= tokens.length - 1) continue;
      }
      const subordinateLattice = sliceLattice(lattice, subordinateStart, subordinateEnd);
      const mainLattice = sliceLattice(lattice, mainStart, mainEnd);
      if (!hasFiniteVerb(subordinateLattice.tokens) || !hasFiniteVerb(mainLattice.tokens)) continue;
      const subordinateResult = await parse(subordinateLattice, nestedOptions);
      const mainResult = await parse(mainLattice, nestedOptions);
      const subordinateParses = (subordinateResult.parses || []).filter(item => item.tree?.category === "S");
      const mainParses = (mainResult.parses || []).filter(item => item.tree?.category === "S");
      const alternatives = [];
      const maxParses = Math.max(1, Math.min(24, Number(options.maxParses) || 8));
      for (const subordinate of subordinateParses) {
        for (const main of mainParses) {
          const adverbialClause = grammar.mkAdvCl(marker, subordinate.tree);
          const tree = adverbialClause && grammar.mkAdvS(adverbialClause, main.tree, {
            position: subordinateFirst ? "initial" : "final"
          });
          if (!tree) continue;
          const subordinateOffset = subordinateStart;
          const mainOffset = mainStart;
          const subordinateConsumed = (subordinate.consumedTokenIndexes || []).map(tokenIndex => tokenIndex + subordinateOffset);
          const mainConsumed = (main.consumedTokenIndexes || []).map(tokenIndex => tokenIndex + mainOffset);
          const markerIndexes = Array.from({ length: markerLength }, (_, offset) => index + offset);
          const consumed = [...subordinateConsumed, ...mainConsumed, ...markerIndexes].sort((x, y) => x - y);
          const uniqueConsumed = [...new Set(consumed)];
          const unconsumed = tokens.map((_, tokenIndex) => tokenIndex).filter(tokenIndex => !uniqueConsumed.includes(tokenIndex));
          const surface = await root.syntaxGenerator?.realizeStructure?.(tree);
          const status = unconsumed.length || (subordinate.unconsumedTokenIndexes || []).length
            || (main.unconsumedTokenIndexes || []).length ? "partial" : "parsed";
          alternatives.push({
            id: "subordinate-" + marker + "-" + index + "-" + alternatives.length,
            score: Math.round(((subordinate.score || 0) + (main.score || 0)) * 500) / 1000,
            tree, surface: surface || null,
            roles: [
              ...(subordinate.roles || []).map(role => ({ ...role, tokenStart: role.tokenStart + subordinateOffset, tokenEnd: role.tokenEnd + subordinateOffset })),
              ...(main.roles || []).map(role => ({ ...role, tokenStart: role.tokenStart + mainOffset, tokenEnd: role.tokenEnd + mainOffset }))
            ],
            consumedTokenIndexes: uniqueConsumed, unconsumedTokenIndexes: unconsumed
          });
          if (alternatives.length >= maxParses * 4) break;
        }
        if (alternatives.length >= maxParses * 4) break;
      }
      if (!alternatives.length) continue;
      alternatives.sort((left, right) => right.score - left.score);
      const parses = alternatives.slice(0, maxParses);
      const status = parses.some(item => !item.unconsumedTokenIndexes.length) ? "parsed" : "partial";
      return {
        type: "SyntaxParse", version: 1, status, parses,
        diagnostics: status === "parsed" ? [] : ["subordinate-clause-partial"],
        latticeVersion: lattice.version
      };
    }
    for (let index = 1; index < words.length - 1; index++) {
      const conjunction = words[index];
      if (!["и", "или"].includes(conjunction)) continue;
      const left = sliceLattice(lattice, 0, index), right = sliceLattice(lattice, index + 1, tokens.length);
      if (!hasFiniteVerb(left.tokens) || !hasFiniteVerb(right.tokens)) continue;
      const leftResult = await parse(left, nestedOptions), rightResult = await parse(right, nestedOptions);
      const leftParses = (leftResult.parses || []).filter(item => item.tree?.category === "S");
      const rightParses = (rightResult.parses || []).filter(item => item.tree?.category === "S");
      const alternatives = [];
      const maxParses = Math.max(1, Math.min(24, Number(options.maxParses) || 8));
      for (const leftParse of leftParses) {
        for (const rightParse of rightParses) {
          const tree = grammar.mkConjS([leftParse.tree, rightParse.tree], conjunction);
          if (!tree) continue;
          const consumed = [
            ...(leftParse.consumedTokenIndexes || []),
            index,
            ...(rightParse.consumedTokenIndexes || []).map(tokenIndex => tokenIndex + index + 1)
          ].sort((x, y) => x - y);
          const uniqueConsumed = [...new Set(consumed)];
          const unconsumed = tokens.map((_, tokenIndex) => tokenIndex).filter(tokenIndex => !uniqueConsumed.includes(tokenIndex));
          const surface = await root.syntaxGenerator?.realizeStructure?.(tree);
          alternatives.push({
            id: "coord-" + conjunction + "-" + index + "-" + alternatives.length,
            score: Math.round(((leftParse.score || 0) + (rightParse.score || 0)) * 500) / 1000,
            tree, surface: surface || null,
            roles: [...(leftParse.roles || []), ...(rightParse.roles || []).map(role => ({ ...role, tokenStart: role.tokenStart + index + 1, tokenEnd: role.tokenEnd + index + 1 }))],
            consumedTokenIndexes: uniqueConsumed, unconsumedTokenIndexes: unconsumed
          });
          if (alternatives.length >= maxParses * 4) break;
        }
        if (alternatives.length >= maxParses * 4) break;
      }
      if (!alternatives.length) continue;
      alternatives.sort((left, right) => right.score - left.score);
      const parses = alternatives.slice(0, maxParses);
      const status = parses.some(item => !item.unconsumedTokenIndexes.length) ? "parsed" : "partial";
      return {
        type: "SyntaxParse", version: 1, status, parses,
        diagnostics: status === "parsed" ? [] : ["coordination-partial"],
        latticeVersion: lattice.version
      };
    }
    return parseSingle(lattice, options);
  }

  const SYNTAX_DIAGNOSTICS = Object.freeze({
    "invalid-lexical-lattice": {
      summary: "Лексическая последовательность повреждена или имеет неподдерживаемую структуру.",
      instruction: "Проверь входные токены и результат лексического анализатора."
    },
    "grammar-engine-unavailable": {
      summary: "Грамматическое ядро не загружено.",
      instruction: "Проверь загрузку russian-grammar.js и порядок подключения скриптов."
    },
    "empty-token-sequence": {
      summary: "Парсер получил пустую последовательность токенов.",
      instruction: "Проверь, что исходная строка не пуста и токенизатор вернул токены."
    },
    "some-tokens-unattached": {
      summary: "Часть слов не вошла в синтаксическую структуру.",
      instruction: "Смотри unconsumedTokenIndexes: это слова, которые парсер пока не смог связать."
    },
    "no-supported-subject-predicate-frame": {
      summary: "Не найден поддерживаемый каркас подлежащего и сказуемого.",
      instruction: "Проверь распознавание главного глагола, подлежащего и границы предложения."
    },
    "discourse-prefix-partial": {
      summary: "Разобрана только часть дискурсивной последовательности.",
      instruction: "Проверь непоглощённые токены и разделение соседних высказываний."
    },
    "relative-clause-partial": {
      summary: "Относительная конструкция разобрана не полностью.",
      instruction: "Проверь антецедент, союзное слово и границы придаточной части."
    },
    "relative-clause-unresolved": {
      summary: "Не удалось связать относительную часть с главным предложением.",
      instruction: "Проверь поиск антецедента и совместимость грамматических признаков."
    },
    "relative-mixed-chain-partial": {
      summary: "В цепочке относительных конструкций разобрана только часть звеньев.",
      instruction: "Проверь первое непоглощённое звено и тип его относительной связи."
    },
    "relative-pronoun-led-mixed-chain-partial": {
      summary: "Цепочка с местоимением «который» разобрана частично.",
      instruction: "Проверь согласование местоимения с антецедентом и роли внутри придаточных."
    },
    "subordinate-clause-partial": {
      summary: "Придаточная или главная часть предложения разобрана не полностью.",
      instruction: "Проверь границы частей, союз и наличие грамматической основы в каждой части."
    },
    "coordination-partial": {
      summary: "Однородные или сочинённые части разобраны не полностью.",
      instruction: "Проверь части по обе стороны союза и непоглощённые токены."
    },
    "pp-wh-partial": {
      summary: "Предложная вопросительная конструкция разобрана частично.",
      instruction: "Проверь предлог, падеж вопросительного слова и оставшиеся токены."
    },
    "wh-question-partial": {
      summary: "Вопросительная конструкция разобрана частично.",
      instruction: "Проверь вопросительное слово и структуру сказуемого."
    },
    "polar-question-partial": {
      summary: "Общий вопрос разобран частично.",
      instruction: "Проверь наличие грамматической основы и вопросительной частицы."
    },
    "wh-subject-partial": {
      summary: "Вопросительное подлежащее распознано не полностью.",
      instruction: "Проверь согласование вопросительного слова со сказуемым."
    },
    "wh-object-partial": {
      summary: "Вопросительное дополнение распознано не полностью.",
      instruction: "Проверь управление глагола, падеж и границы дополнения."
    }
  });

  function describeDiagnostics(result, tokens = []) {
    const codes = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
    const indexes = [...new Set((result?.parses || []).flatMap(parseResult =>
      parseResult.unconsumedTokenIndexes || []
    ))].sort((left, right) => left - right);
    const tokenValues = Array.isArray(tokens)
      ? indexes.map(index => ({ index, token: tokens[index] ?? null }))
      : [];
    return {
      status: result?.status || "unknown",
      messages: codes.map(code => ({
        code,
        ...(SYNTAX_DIAGNOSTICS[code] || {
          summary: "Для этого диагностического кода пока нет описания.",
          instruction: "Сохрани код и исходное предложение, затем передай их разработчику."
        })
      })),
      unconsumedTokenIndexes: indexes,
      unconsumedTokens: tokenValues
    };
  }

  root.syntaxParser = Object.freeze({ version: 1, parse, describeDiagnostics });
})();
