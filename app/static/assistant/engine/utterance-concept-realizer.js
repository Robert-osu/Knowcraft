/*
 * Лексическая и именная реализация концептов для utterance planner.
 * Разрешает lexical entries, строит GF/RGL noun phrases и согласует падежи;
 * не формирует proposition semantics и не выполняет actions.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createUtteranceConceptRealizer({morphologyEngine,russianGrammar}={}) {
    if(!morphologyEngine||typeof morphologyEngine.getLexicalEntry!=="function"
      ||!russianGrammar||typeof russianGrammar.mkNP!=="function") throw new Error("Utterance concept realizer dependencies are incomplete.");

      function normalize(value) {
        return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
      }
    
      async function resolveLexeme(surface) {
        const morphology = morphologyEngine;
        if (typeof morphology?.getLexicalEntry !== "function") return null;
        let entry = await morphology.getLexicalEntry(surface);
        if (entry) return { entry, features: {} };
        if (typeof morphology.analyzeWord !== "function") return null;
        const readings = await morphology.analyzeWord(surface);
        const candidates = readings.filter(item =>
          ["noun", "adjective"].includes(item.partOfSpeech)
        );
        const lemmas = [...new Set(candidates.map(item => item.lemma))];
        if (lemmas.length !== 1) return null;
        const lexical = await morphology.getLexicalEntry(lemmas[0]);
        const matching = candidates.filter(item => item.lemma === lemmas[0]);
        const numbers = [...new Set(matching.flatMap(item =>
          item.features?.numbers || (item.features?.number ? [item.features.number] : [])
        ))];
        return {
          entry: lexical,
          features: {
            ...(matching[0]?.features || {}),
            ...(numbers.length === 1 ? { number: numbers[0] } : {}),
            ...(numbers.length > 1 ? { numbers } : {})
          }
        };
      }
    
      function fallbackNP(text, grammaticalCase, agreement = {}) {
        const grammar = russianGrammar;
        const allowIndeclinableCase = agreement.indeclinable === true;
        const allowPreinflectedCase = agreement.alreadyInflected === true;
        if (!grammar || (grammaticalCase !== "nominative"
          && !allowIndeclinableCase && !allowPreinflectedCase)) return null;
        return grammar.mkNP({
          text: String(text || "").trim(),
          grammaticalCase: grammaticalCase || "nominative",
          agreement: {
            person: agreement.person || 3,
            number: agreement.number || "singular",
            gender: agreement.gender || "masculine"
          }
        });
      }
    
      async function realizeConcept(concept, grammaticalCase = "nominative") {
        if (!concept || typeof concept !== "object") return null;
        const grammar = russianGrammar;
        const morphology = morphologyEngine;
        if (!grammar || !morphology) return null;
        if (concept.category === "NP") return concept;
        if (Array.isArray(concept.members)) {
          const members = [];
          for (const member of concept.members) {
            const phrase = await toNP(member, grammaticalCase);
            if (!phrase) return null;
            members.push(phrase);
          }
          return grammar.mkConjNP(members, concept.conjunction || "и");
        }
        if (Array.isArray(concept.phrase)) {
          return grammar.mkNP({ parts: concept.phrase }, {
            grammaticalCase,
            agreement: concept.agreement || {}
          });
        }
    
        const descriptor = concept.grammar || concept.metadata?.grammar || {};
        if (descriptor.lemma) {
          const entry = await morphology.getLexicalEntry?.(descriptor.lemma);
          if (entry?.partOfSpeech === "noun") {
            const head = grammar.mkN(entry.lemma, entry);
            const modifiers = [];
            for (const modifier of descriptor.modifiers || []) {
              const modifierLemma = modifier.lemma || modifier;
              const adjective = await resolveLexeme(modifierLemma);
              if (adjective?.entry?.partOfSpeech !== "adjective") {
                root.__lastConceptRealizationTrace = {
                  source: "grammar-lemma",
                  lemma: entry.lemma,
                  grammaticalCase,
                  failedStage: "modifier-lexeme-lookup",
                  failedModifier: modifierLemma,
                  resolvedPartOfSpeech: adjective?.entry?.partOfSpeech || null,
                  reason: adjective ? "modifier-is-not-an-adjective" : "modifier-lexeme-not-found"
                };
                console.warn("[Knowcraft morphology-trace] concept-realization-failed",
                  root.__lastConceptRealizationTrace);
                return null;
              }
              const adjectiveNode = grammar.mkA(adjective.entry.lemma);
              if (!adjectiveNode) {
                root.__lastConceptRealizationTrace = {
                  source: "grammar-lemma",
                  lemma: entry.lemma,
                  grammaticalCase,
                  failedStage: "modifier-node-construction",
                  failedModifier: modifierLemma,
                  reason: "grammar-mkA-returned-empty"
                };
                return null;
              }
              modifiers.push(adjectiveNode);
            }
            if (Array.isArray(descriptor.purpose?.phrase) && descriptor.purpose.phrase.length) {
              const modifierParts = (descriptor.modifiers || []).map(modifier => ({
                lemma: modifier.lemma || modifier,
                partOfSpeech: modifier.partOfSpeech || "adjective",
                agreeWith: (descriptor.modifiers || []).length
              }));
              const phraseParts = [
                ...modifierParts,
                {
                  lemma: entry.lemma,
                  partOfSpeech: "noun",
                  features: {
                    case: "nominative",
                    number: descriptor.number || concept.number || "singular"
                  }
                },
                { lemma: descriptor.purpose.preposition || "для", partOfSpeech: "other" },
                ...descriptor.purpose.phrase
              ];
              const phrase = await morphology.realizePhrase?.(phraseParts);
              if (!phrase) return null;
              return fallbackNP(phrase, grammaticalCase, concept.agreement || {
                person: 3,
                number: descriptor.number || "singular",
                gender: entry.gender || "masculine"
              });
            }
            const cn = grammar.mkCN(head, modifiers);
            const number = descriptor.number || concept.number
              || concept.agreement?.number || "singular";
            const agreement = concept.agreement || {};
            const phrase = grammar.mkNP(cn, {
              grammaticalCase,
              number,
              agreement
            });
            root.__lastConceptRealizationTrace = {
              source: "grammar-lemma",
              lemma: entry.lemma,
              grammaticalCase,
              descriptorNumber: descriptor.number || null,
              conceptNumber: concept.number || null,
              agreementNumber: agreement.number || null,
              selectedNumber: number,
              output: phrase ? {
                category: phrase.category || null,
                number: phrase.number || phrase.features?.number || phrase.agreement?.number || null,
                grammaticalCase: phrase.grammaticalCase || null,
                agreement: phrase.agreement || null
              } : null
            };
            console.info("[Knowcraft morphology-trace] concept-realization",
              root.__lastConceptRealizationTrace);
            return phrase;
          }
        }
    
        const name = String(concept.name || concept.label || concept.text || "").trim();
        if (!name) return null;
        const tokens = name.split(/\s+/u);
        const entries = await Promise.all(tokens.map(resolveLexeme));
        let headIndex = -1;
        for (let index = entries.length - 1; index >= 0; index -= 1) {
          if (entries[index]?.entry?.partOfSpeech === "noun") {
            headIndex = index;
            break;
          }
        }
    
        if (headIndex < 0) {
          return fallbackNP(name, grammaticalCase, concept.agreement || descriptor);
        }
    
        const headEntry = entries[headIndex].entry;
        const headFeatures = entries[headIndex].features || {};
        const inferredNumber = headFeatures.numbers?.length === 1
          ? headFeatures.numbers[0] : headFeatures.number;
        const number = descriptor.number || concept.number
          || concept.agreement?.number || inferredNumber || "singular";
        const head = grammar.mkN(headEntry.lemma, headEntry);
        const modifiers = [];
        for (let index = 0; index < headIndex; index += 1) {
          const entry = entries[index]?.entry;
          if (!entry) {
            if (grammaticalCase !== "nominative") return null;
            continue;
          }
          if (entry.partOfSpeech !== "adjective") return null;
          modifiers.push(grammar.mkA(entry.lemma));
        }
        const cn = grammar.mkCN(head, modifiers);
        return grammar.mkNP(cn, {
          grammaticalCase,
          number,
          agreement: concept.agreement || {
            person: 3,
            number,
            gender: descriptor.gender || headEntry.gender || "masculine"
          }
        });
      }
    
      async function toNP(value, grammaticalCase) {
        if (value?.category === "NP") {
          return value.grammaticalCase === grammaticalCase ? value : null;
        }
        if (typeof value === "string") {
          return realizeConcept({ name: value }, grammaticalCase);
        }
        if (!value || typeof value !== "object") return null;
        if (Array.isArray(value.members)) return realizeConcept(value, grammaticalCase);
        if (value.category === "CN") {
          return russianGrammar.mkNP(value, { grammaticalCase, agreement: value.agreement || {} });
        }
        const text = String(value.name || value.label || value.text || value.metadata?.lemma || "").trim();
        if (!text) return null;
        const np = await realizeConcept({
          name: text,
          grammar: value.grammar || value.metadata?.grammar || {},
          agreement: value.agreement || {},
          number: value.number || value.metadata?.number
        }, grammaticalCase);
        if (np) return np;
        if (value.grammaticalCase === grammaticalCase) {
          return russianGrammar.mkNP({
            text,
            grammaticalCase,
            agreement: value.agreement || {}
          });
        }
        return null;
      }
    

    return Object.freeze({normalize,resolveLexeme,fallbackNP,realizeConcept,toNP});
  }
  root.UtteranceConceptRealizer=Object.freeze({create:createUtteranceConceptRealizer});
})();
