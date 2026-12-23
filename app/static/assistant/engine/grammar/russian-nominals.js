(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  const NOUN_VALENCY_URL = "/static/assistant/knowledge/russian-noun-valency.json?v=1";

  root.createRussianGrammarNominals = function createRussianGrammarNominals({
    node, normalize, validCase, normalizeFeatures, mergeFeatures, mkUsePN, mkParticiple, CASES,
    getPrepositionCases, matchesPrepositionForm, matchesNominalModifierAgreement
  }) {
    if ([node, normalize, validCase, normalizeFeatures, mergeFeatures, mkUsePN, mkParticiple].some(value => typeof value !== "function")) {
      throw new TypeError("Russian nominal grammar dependencies are incomplete.");
    }

      function mkN(lemma, lexical = {}) {
        if (!lemma) return null;
        return node("N", {
          lemma: normalize(lemma),
          gender: lexical.gender || null,
          animacy: lexical.animate ? "animate" : "inanimate",
          nounClass: lexical.nounClass || null
        });
      }
    
      const PERSONAL_PRONOUNS = Object.freeze({
        я: { person: 1, number: "singular", gender: null, forms: { nominative: "я", genitive: "меня", dative: "мне", accusative: "меня", instrumental: "мной", prepositional: "мне" } },
        ты: { person: 2, number: "singular", gender: null, forms: { nominative: "ты", genitive: "тебя", dative: "тебе", accusative: "тебя", instrumental: "тобой", prepositional: "тебе" } },
        он: { person: 3, number: "singular", gender: "masculine", forms: { nominative: "он", genitive: "его", dative: "ему", accusative: "его", instrumental: "им", prepositional: "нём" } },
        она: { person: 3, number: "singular", gender: "feminine", forms: { nominative: "она", genitive: "её", dative: "ей", accusative: "её", instrumental: "ею", prepositional: "ней" } },
        оно: { person: 3, number: "singular", gender: "neuter", forms: { nominative: "оно", genitive: "его", dative: "ему", accusative: "его", instrumental: "им", prepositional: "нём" } },
        мы: { person: 1, number: "plural", gender: null, forms: { nominative: "мы", genitive: "нас", dative: "нам", accusative: "нас", instrumental: "нами", prepositional: "нас" } },
        вы: { person: 2, number: "plural", gender: null, forms: { nominative: "вы", genitive: "вас", dative: "вам", accusative: "вас", instrumental: "вами", prepositional: "вас" } },
        они: { person: 3, number: "plural", gender: null, forms: { nominative: "они", genitive: "их", dative: "им", accusative: "их", instrumental: "ими", prepositional: "них" } },
        кто: { person: 3, number: "singular", gender: null, forms: { nominative: "кто", genitive: "кого", dative: "кому", accusative: "кого", instrumental: "кем", prepositional: "ком" } },
        что: { person: 3, number: "singular", gender: "neuter", forms: { nominative: "что", genitive: "чего", dative: "чему", accusative: "что", instrumental: "чем", prepositional: "чём" } }
      });
    
      function mkPron(lemma) {
        const normalized = normalize(lemma);
        const entry = PERSONAL_PRONOUNS[normalized];
        return entry ? node("Pron", { lemma: normalized, person: entry.person, number: entry.number, gender: entry.gender }) : null;
      }
      function getPersonalPronounForm(lemma, grammaticalCase) {
        return PERSONAL_PRONOUNS[normalize(lemma)]?.forms?.[grammaticalCase] || null;
      }
    
      function mkCN(head, modifiers = []) {
        if (head?.category !== "N") return null;
        const normalizedModifiers = modifiers.filter(item =>
          item?.category === "A" || item?.category === "Participle" && !item.short);
        return node("CN", { head, modifiers: Object.freeze(normalizedModifiers), relationalComplements: Object.freeze([]) });
      }
    
    function mkDet(lemma, options = {}) {
        const normalized = normalize(lemma);
        return normalized ? node("Det", { lemma: normalized, number: options.number || null, forms: options.forms ? Object.freeze({ ...options.forms }) : null }) : null;
      }
    
      function mkDetCN(determiner, nounPhrase) {
        if (determiner?.category !== "Det" || nounPhrase?.category !== "CN") return null;
        const collectiveQuantity = determiner.lemma === "много";
        return node("CN", {
          ...nounPhrase,
          determiner,
          numeral: determiner.numeral?.value != null
            ? Object.freeze({ value: Number(determiner.numeral.value), surface: determiner.numeral.surface || null })
            : nounPhrase.numeral || null,
          agreement: collectiveQuantity
            ? Object.freeze({ person: 3, number: "singular", gender: "neuter" })
            : determiner.agreement || nounPhrase.agreement
        });
      }
      function mkQuant(lemma, options = {}) {
        if (!lemma && !["article", "indefinite-article", "definite-article"].includes(options.kind)) return null;
        return node("Quant", { lemma: lemma ? normalize(lemma) : null, kind: options.kind || "lexical", forms: options.forms ? Object.freeze({ ...options.forms }) : null, number: options.number || null });
      }
      function mkPredet(lemma, options = {}) {
        if (!lemma) return null;
        return node("Predet", { lemma: normalize(lemma), forms: options.forms ? Object.freeze({ ...options.forms }) : null });
      }
      function mkDetQuant(quant, numeral) {
        if (quant?.category !== "Quant" || numeral?.category !== "Num") return null;
        return node("Det", { quant, numeral, agreement: Object.freeze({ number: numeral.number || (numeral.value === 1 ? "singular" : "plural") }) });
      }
      function mkDetQuantOrd(quant, numeral, ordinal) {
        const det = mkDetQuant(quant, numeral);
        if (!det || ordinal?.category !== "Ord") return null;
        return node("Det", { ...det, ordinal });
      }
    
      function mkIndefArt() { return mkQuant(null, { kind: "indefinite-article" }); }
      function mkDefArt() { return mkQuant(null, { kind: "definite-article" }); }
      function mkPossPron(pronoun) {
        if (pronoun?.category !== "Pron") return null;
        const forms = {
          я: { masculine: "мой", feminine: "моя", neuter: "моё", plural: "мои" },
          ты: { masculine: "твой", feminine: "твоя", neuter: "твоё", plural: "твои" },
          он: { masculine: "его", feminine: "его", neuter: "его", plural: "его" },
          она: { masculine: "её", feminine: "её", neuter: "её", plural: "её" },
          оно: { masculine: "его", feminine: "его", neuter: "его", plural: "его" },
          мы: { masculine: "наш", feminine: "наша", neuter: "наше", plural: "наши" },
          вы: { masculine: "ваш", feminine: "ваша", neuter: "ваше", plural: "ваши" },
          они: { masculine: "их", feminine: "их", neuter: "их", plural: "их" }
        }[pronoun.lemma];
        if (!forms) return null;
        const inflectable = { я: "мой", ты: "твой", мы: "наш", вы: "ваш" }[pronoun.lemma];
        return inflectable ? mkQuant(inflectable, { kind: "possessive" })
          : mkQuant(forms.masculine, { kind: "possessive", forms });
      }
    
      function mkUsePron(pronoun) { return pronoun?.category === "Pron" ? mkNP(pronoun) : null; }
      function mkDetNP(determiner) {
        if (determiner?.category !== "Det") return null;
        const agreement = determiner.agreement || { person: 3, number: "singular", gender: "neuter" };
        return node("NP", { detOnly: determiner, grammaticalCase: "nominative", caseExplicit: false, agreement: normalizeFeatures(agreement), animate: false });
      }
      function mkDetCNNP(determiner, commonNoun) {
        if (determiner?.category !== "Det" || commonNoun?.category !== "CN") return null;
        return mkNP(mkDetCN(determiner, commonNoun), { number: determiner.agreement?.number });
      }
    
      function matchesNounComplementFrame(frame, phrase) {
        if (!frame?.case || !phrase) return false;
        const prepositional = Boolean(frame.preposition);
        if (prepositional) {
          if (phrase.category !== "PP" || phrase.preposition?.category !== "Prep" || phrase.phrase?.category !== "NP") return false;
          const actual = phrase.preposition.text;
          if (!matchesPrepositionForm(frame.preposition, actual)) return false;
          if (phrase.preposition.grammaticalCase !== frame.case
            || !getPrepositionCases(actual)?.includes(frame.case)) return false;
        } else if (phrase.category !== "NP") return false;
        const np = prepositional ? phrase.phrase : phrase;
        return !np.caseExplicit || np.grammaticalCase === frame.case;
      }

      function mkN2(lemma, complement = { case: "genitive" }, lexical = {}) {
        const head = lemma?.category === "N" ? lemma : mkN(lemma, lexical);
        if (!head || !complement?.case) return null;
        return node("N2", {
          head,
          complement: Object.freeze({
            role: complement.role || "complement",
            case: validCase(complement.case),
            preposition: complement.preposition || null
          })
        });
      }
    
      function mkN3(lemma, firstComplement, secondComplement, lexical = {}) {
        const head = lemma?.category === "N" ? lemma : mkN(lemma, lexical);
        if (!head || !firstComplement?.case || !secondComplement?.case) return null;
        return node("N3", {
          head,
          complements: Object.freeze([firstComplement, secondComplement].map((item, index) => Object.freeze({
            role: item.role || (index ? "second" : "first"),
            case: validCase(item.case),
            preposition: item.preposition || null
          })))
        });
      }

      let nounValencyPromise = null;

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
    
      function mkComplN3(noun, firstNP, secondNP = null) {
        if (noun?.category !== "N3"
          || !matchesNounComplementFrame(noun.complements[0], firstNP)
          || secondNP != null && !matchesNounComplementFrame(noun.complements[1], secondNP)) return null;
        const firstComplement = Object.freeze({ frame: noun.complements[0], phrase: firstNP });
        if (secondNP) {
          return node("CN", {
            head: noun.head,
            modifiers: Object.freeze([]),
            relationalComplements: Object.freeze([
              firstComplement,
              Object.freeze({ frame: noun.complements[1], phrase: secondNP })
            ])
          });
        }
        return node("N2", {
          head: noun.head,
          complement: noun.complements[1],
          relationalComplements: Object.freeze([firstComplement])
        });
      }
    
    
      function mkUseN2(noun) {
        if (noun?.category !== "N2") return null;
        return node("CN", { head: noun.head, modifiers: Object.freeze([]), relationalComplements: Object.freeze([]), implicitRelationalFrame: noun.complement });
      }
      function mkUse2N3(noun) {
        if (noun?.category !== "N3") return null;
        return node("N2", { head: noun.head, complement: noun.complements[0], sourceN3: noun, omittedComplement: 1 });
      }
      function mkUse3N3(noun) {
        if (noun?.category !== "N3") return null;
        return node("N2", { head: noun.head, complement: noun.complements[1], sourceN3: noun, omittedComplement: 0 });
      }
      function mkAdjCN(adjectivePhrase, commonNoun) {
        if (adjectivePhrase?.category !== "AP" || commonNoun?.category !== "CN") return null;
        const modifiers = (adjectivePhrase.members || []).filter(item =>
          item?.category === "A" || item?.category === "Participle" && !item.short);
        if (modifiers.length !== (adjectivePhrase.members || []).length) return null;
        return node("CN", { ...commonNoun, modifiers: Object.freeze([...modifiers, ...(commonNoun.modifiers || [])]) });
      }
      function mkAdvCN(commonNoun, adverb) {
        if (commonNoun?.category !== "CN" || !["Adv", "PP"].includes(adverb?.category)) return null;
        return node("CN", { ...commonNoun, postModifiers: Object.freeze([...(commonNoun.postModifiers || []), adverb]) });
      }
      function mkSentCN(commonNoun, sentenceComplement) {
        if (commonNoun?.category !== "CN" || sentenceComplement?.category !== "S") return null;
        return node("CN", { ...commonNoun, sententialComplements: Object.freeze([...(commonNoun.sententialComplements || []), sentenceComplement]) });
      }
      function mkApposCN(commonNoun, apposition) {
        if (commonNoun?.category !== "CN" || apposition?.category !== "NP") return null;
        return node("CN", { ...commonNoun, appositions: Object.freeze([...(commonNoun.appositions || []), apposition]) });
      }
      function mkPossNP(commonNoun, possessor) {
        if (commonNoun?.category !== "CN" || possessor?.category !== "NP") return null;
        return node("CN", { ...commonNoun, relationalComplements: Object.freeze([...(commonNoun.relationalComplements || []), Object.freeze({ frame: { case: "genitive", role: "possessor" }, phrase: possessor })]) });
      }
      function mkPartNP(commonNoun, whole) {
        if (commonNoun?.category !== "CN" || whole?.category !== "NP") return null;
        return node("CN", { ...commonNoun, relationalComplements: Object.freeze([...(commonNoun.relationalComplements || []), Object.freeze({ frame: { case: "genitive", semanticCase: "partitive", role: "whole" }, phrase: whole })]) });
      }
      function mkMassNP(commonNoun) {
        if (commonNoun?.category !== "CN") return null;
        return mkNP(commonNoun, { number: "singular" });
      }
      function mkPredetNP(predeterminer, nounPhrase) {
        if (predeterminer?.category !== "Predet" || nounPhrase?.category !== "NP") return null;
        if (predeterminer.collective) {
          if (!nounPhrase.cn) return null;
          return node("NP", {
            ...nounPhrase, collectiveQuantifier: predeterminer,
            agreement: Object.freeze({ person: 3, number: "singular", gender: "neuter" }),
            animate: false
          });
        }
        return node("NP", { ...nounPhrase, predeterminers: Object.freeze([...(nounPhrase.predeterminers || []), predeterminer]) });
      }
      function mkAdvNP(nounPhrase, adverb) {
        if (nounPhrase?.category !== "NP" || !["Adv", "PP"].includes(adverb?.category)) return null;
        return node("NP", { ...nounPhrase, postModifiers: Object.freeze([...(nounPhrase.postModifiers || []), adverb]) });
      }
      function mkExtAdvNP(nounPhrase, adverb) {
        const result = mkAdvNP(nounPhrase, adverb);
        return result ? node("NP", { ...result, postModifiers: Object.freeze(result.postModifiers.map(item => Object.freeze({ ...item, extended: true }))) }) : null;
      }
      function mkPPartNP(nounPhrase, transitiveVerb, options = {}) {
        const sourceVerb = transitiveVerb?.category === "VP" ? transitiveVerb.verb : transitiveVerb;
        if (nounPhrase?.category !== "NP" || sourceVerb?.category !== "V2") return null;
        const agreement = options.agreement || {
          case: nounPhrase.grammaticalCase || "nominative",
          number: nounPhrase.agreement?.number || "singular",
          gender: nounPhrase.agreement?.gender || nounPhrase.cn?.head?.gender || "masculine"
        };
        const participle = mkParticiple(transitiveVerb, {
          ...options, form: "passive-past", short: false, extended: false, agreement
        });
        if (!participle || !nominalModifiersAgree({ postModifiers: [participle] },
          agreement.case, agreement.number, agreement.gender)) return null;
        return node("NP", { ...nounPhrase, postModifiers: Object.freeze([...(nounPhrase.postModifiers || []), participle]) });
      }
        function mkCountNP(determiner, nounPhrase) {
        if (determiner?.category !== "Det" || nounPhrase?.category !== "NP") return null;
        return node("NP", { ...nounPhrase, countedBy: determiner, partitiveMarker: "из" });
      }
      function mkAdjDAP(dap, adjectivePhrase) {
        if (dap?.category !== "DAP" || adjectivePhrase?.category !== "AP") return null;
        return node("DAP", { ...dap, adjectivePhrase });
      }
      function mkDetDAP(determiner) {
        return determiner?.category === "Det" ? node("DAP", { determiner }) : null;
      }
      function mkQuantityNP(decimal, unit) {
        if (decimal?.category !== "Card" || unit?.category !== "MU") return null;
        return node("NP", { quantity: decimal, unit, grammaticalCase: "nominative", agreement: normalizeFeatures({ person: 3, number: "singular", gender: "masculine" }), animate: false });
      }
      function mkComplN2(noun, complementNP) {
        if (noun?.category !== "N2" || !matchesNounComplementFrame(noun.complement, complementNP)) return null;
        return node("CN", {
          head: noun.head,
          modifiers: Object.freeze([]),
          relationalComplements: Object.freeze([...(noun.relationalComplements || []), Object.freeze({
            frame: noun.complement,
            phrase: complementNP
          })])
        });
      }
    
      function mkModCN(noun, modifier) {
        if (noun?.category !== "CN" || !["AP", "PP", "Participle", "RelativeClauseModifier"].includes(modifier?.category)
          || (modifier.category === "Participle" && modifier.short)) return null;
        const attached = modifier.category === "Participle" && modifier.extended !== true
          && ((modifier.dependents || []).length > 0 || (modifier.adverbials || []).length > 0)
          ? Object.freeze({ ...modifier, extended: true }) : modifier;
        return node("CN", {
          ...noun,
          postModifiers: Object.freeze([...(noun.postModifiers || []), attached])
        });
      }
    
      function relativeClauseModifierAgrees(modifier, number, gender, animate) {
        if (modifier?.category !== "RelativeClauseModifier") return true;
        const clause = modifier.clause || {};
        const expected = clause.relativeAgreement || null;
        if (!expected) return true;
        if (expected.number && number && expected.number !== number) return false;
        if ((expected.number || number || "singular") === "singular"
          && expected.gender && gender && expected.gender !== gender) return false;
        if (clause.relativeCase === "accusative"
          && typeof clause.relativeAnimate === "boolean"
          && typeof animate === "boolean"
          && clause.relativeAnimate !== animate) return false;
        return true;
      }

      function nominalModifiersAgree(cn, grammaticalCase, number, gender, animate) {
        const postModifiers = cn?.postModifiers || [];
        const participles = postModifiers.filter(item => item?.category === "Participle");
        if (participles.some(participle => participle.short)) return false;
        if (!postModifiers.every(modifier => relativeClauseModifierAgrees(modifier, number, gender, animate))) return false;
        if (typeof matchesNominalModifierAgreement !== "function") return true;
        const adjectives = cn?.modifiers || [];
        return [...adjectives, ...participles].every(modifier =>
          matchesNominalModifierAgreement({ features: modifier.features || {} }, grammaticalCase, number, gender)
        );
      }

      function mkNP(source, options = {}) {
        if (source?.category === "PN") return mkUsePN(source);
        if (source?.category === "NP") {
          const grammaticalCase = validCase(options.grammaticalCase || source.grammaticalCase || "nominative");
          const inherited = mergeFeatures(source.features, source.agreement, options.features, options.agreement, {
            case: grammaticalCase,
            number: options.number,
            gender: options.gender,
            person: options.person
          });
          if (!inherited) return null;
          const agreement = mergeFeatures(source.agreement, inherited);
          if (!agreement) return null;
          const number = agreement.number || "singular";
          const gender = agreement.gender || source.cn?.head?.gender || "masculine";
          if (!nominalModifiersAgree(source.cn, grammaticalCase, number, gender, options.animate ?? source.animate)
            || !nominalModifiersAgree({ postModifiers: source.postModifiers || [] }, grammaticalCase, number, gender, options.animate ?? source.animate)) return null;
          return node("NP", {
            ...source,
            agreement,
            features: mergeFeatures(source.features, inherited, { case: grammaticalCase }),
            grammaticalCase,
            caseExplicit: options.grammaticalCase != null ? true : Boolean(source.caseExplicit),
            animate: options.animate ?? source.animate ?? (inherited.animacy ? inherited.animacy === "animate" : false)
          });
        }
        const pronoun = source?.category === "Pron" ? source : null;
        const cn = source?.category === "CN" ? source : null;
        const head = cn?.head || null;
        const suppliedFeatures = mergeFeatures(source?.features, source?.agreement, options.features, options.agreement, {
          case: options.grammaticalCase || source?.grammaticalCase,
          number: options.number,
          gender: options.gender,
          person: options.person
        });
        if (!suppliedFeatures) return null;
        const agreement = suppliedFeatures;
        const grammaticalCase = validCase(options.grammaticalCase || source?.grammaticalCase || "nominative");
        const number = agreement.number || source?.agreement?.number || source?.determiner?.agreement?.number || source?.numeral?.number || source?.number || "singular";
        const gender = agreement.gender || head?.gender || source?.gender || "masculine";
        if (cn && !nominalModifiersAgree(cn, grammaticalCase, number, gender, options.animate ?? source?.animate ?? (agreement.animacy ? agreement.animacy === 'animate' : head?.animacy === 'animate'))) return null;
        return node("NP", {
          cn,
          pronoun,
          parts: Array.isArray(source?.parts) ? source.parts : null,
          text: typeof source === "string" ? source : (typeof source?.text === "string" ? source.text : null),
          grammaticalCase,
          caseExplicit: Boolean(options.grammaticalCase || source?.grammaticalCase || options.features?.case || options.agreement?.case),
          agreement: mergeFeatures(agreement, {
            person: agreement.person || pronoun?.person || 3,
            number: pronoun?.number || number,
            gender: agreement.gender || pronoun?.gender || head?.gender || source?.gender || "masculine"
          }),
          features: mergeFeatures(agreement, { case: options.grammaticalCase || source?.grammaticalCase }),
          animate: options.animate ?? source?.animate ?? (agreement.animacy ? agreement.animacy === "animate" : head?.animacy === "animate")
        });
      }

    return Object.freeze({
      getPersonalPronounForm,
      loadNounValencyLexicon,
      getRelationalNoun,
      mkN,
      mkPron,
      mkCN,
      mkDet,
      mkDetCN,
      mkQuant,
      mkPredet,
      mkDetQuant,
      mkDetQuantOrd,
      mkIndefArt,
      mkDefArt,
      mkPossPron,
      mkUsePron,
      mkDetNP,
      mkDetCNNP,
      mkN2,
      mkN3,
      mkComplN3,
      mkUseN2,
      mkUse2N3,
      mkUse3N3,
      mkAdjCN,
      mkAdvCN,
      mkSentCN,
      mkApposCN,
      mkPossNP,
      mkPartNP,
      mkMassNP,
      mkPredetNP,
      mkAdvNP,
      mkExtAdvNP,
      mkPPartNP,
      mkCountNP,
      mkAdjDAP,
      mkDetDAP,
      mkQuantityNP,
      mkComplN2,
      matchesNounComplementFrame,
      mkModCN,
      mkNP
    });
  };
})();
