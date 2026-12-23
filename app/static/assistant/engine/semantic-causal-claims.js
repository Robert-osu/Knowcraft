/*
 * Семантическая фиксация явных причинно-следственных утверждений.
 * Строит канонические event phrases и проверяет лексически лицензированные
 * конструкции причины/следствия. Результат остаётся unverified.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createSemanticCausalClaims({ morphologyEngine } = {}) {
    if (!morphologyEngine || typeof morphologyEngine.inflect !== "function") {
      throw new Error("Semantic causal claims require morphology inflection.");
    }

    function expandFeatureVariants(tokens) {
      return (tokens || []).map(token => ({
        ...token,
        candidates: (token.candidates || []).flatMap(candidate => {
          const variants = candidate?.features?.variants;
          if (!Array.isArray(variants) || !variants.length) return [candidate];
          return variants.map((features,index) => ({
            ...candidate,
            id: String(candidate.id || "candidate") + ":m" + index,
            features: { ...features }
          }));
        })
      }));
    }

      async function buildLexicalEventPhrase(head, tokens, grammaticalCase, endIndex = tokens.length, sourceText = "") {
        const noun = head?.candidates?.find(candidate => candidate.partOfSpeech === "noun"
          && candidate.lexicalCategory === "event"
          && ((candidate.features?.cases || []).includes(grammaticalCase) || candidate.features?.case === grammaticalCase));
        if (!noun) return null;
        const nounNumber = noun.features?.number || "singular", nounGender = noun.features?.gender || null;
        const modifiers = [], intensifiers = [];
        let cursor = head.index - 1;
        while (cursor >= 0) {
          const token = tokens.find(item => item.index === cursor);
          if (!token) break;
          if (token.unknown || token.candidates.some(candidate => candidate.partOfSpeech === "adverb")) {
            const adverb = token.candidates.find(candidate => candidate.partOfSpeech === "adverb" && candidate.lemma === "очень");
            if (!adverb || !modifiers.length || intensifiers.length) return null;
            intensifiers.unshift({ token, candidate: adverb });
            cursor--;
            continue;
          }
          const candidates = token.candidates.filter(candidate => candidate.partOfSpeech === "adjective");
          if (!candidates.length) break;
          const matching = candidates.filter(candidate => {
            const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
            return cases.includes(grammaticalCase) && (features.number || "singular") === nounNumber
              && (!nounGender || !features.gender || features.gender === nounGender);
          });
          if (matching.length !== 1) return null;
          modifiers.unshift({ token, candidate: matching[0] });
          cursor--;
        }
        const canonicalModifiers = [];
        for (const item of modifiers) {
          const form = await morphologyEngine.inflect(item.candidate.lemma, {
            partOfSpeech: "adjective", case: "nominative", number: nounNumber,
            gender: nounGender || "masculine", animate: false
          });
          if (!form) return null;
          canonicalModifiers.push(form);
        }
    
        let canonical = [...intensifiers.map(item => item.candidate.lemma), ...canonicalModifiers, noun.lemma].join(" ");
        let endOffset = head.span.end;
        const locationAttachments = [];
        const locationTree = [];
        let attachmentCursor = head.index + 1;
        let previousLocationAttachment = null;
        const surface = token => String(token?.surface || token?.normalized || "")
          .toLocaleLowerCase("ru").replace(/ё/g, "е");
    
        while (attachmentCursor < endIndex) {
          const relativeToken = tokens.find(item => item.index === attachmentCursor);
          const relativePronoun = relativeToken?.candidates?.filter(candidate =>
            candidate.partOfSpeech === "adjective" && candidate.lemma === "который"
            && (candidate.features?.cases || [candidate.features?.case]).includes("nominative"));
          if (relativeToken && relativePronoun?.length) {
            if (!previousLocationAttachment || relativePronoun.length !== 1) return null;
            const antecedent = previousLocationAttachment.location;
            const pronounFeatures = relativePronoun[0].features || {};
            const between = String(sourceText).slice(antecedent.sourceSpan.end, relativeToken.span.start);
            if (!/^\s*,\s*$/u.test(between)
              || (pronounFeatures.number || "singular") !== (antecedent.number || "singular")
              || (antecedent.gender && pronounFeatures.gender && antecedent.gender !== pronounFeatures.gender)) return null;
            const relativeVerbToken = tokens.find(item => item.index === attachmentCursor + 1);
            const relativeVerbs = relativeVerbToken?.candidates?.filter(candidate =>
              candidate.partOfSpeech === "verb"
              && ["находиться", "располагаться", "граничить", "примыкать"].includes(candidate.lemma)
              && ["present", "past"].includes(candidate.features?.tense));
            if (!relativeVerbToken || relativeVerbs?.length !== 1) return null;
    
            const spatialRelations = [];
            let clauseVerbToken = relativeVerbToken;
            let clauseVerb = relativeVerbs[0];
            let clauseCursor = attachmentCursor + 1;
            let firstPredicate = null;
            while (true) {
              const verbFeatures = clauseVerb.features || {};
              if ((verbFeatures.number || "singular") !== (antecedent.number || "singular")
                || (verbFeatures.tense === "past" && antecedent.gender && verbFeatures.gender
                  && antecedent.gender !== verbFeatures.gender)) return null;
              if (!firstPredicate) firstPredicate = {
                lemma: clauseVerb.lemma, surface: clauseVerbToken.surface, sourceSpan: { ...clauseVerbToken.span }
              };
    
              let relation = null, complementPrep = null, complementCase = null;
              let complementCursor = clauseCursor + 1;
              if (clauseVerb.lemma === "граничить") {
                relation = "boundary"; complementPrep = "с"; complementCase = "instrumental";
              } else if (clauseVerb.lemma === "примыкать") {
                relation = "adjacency"; complementPrep = "к"; complementCase = "dative";
              } else {
                const nearby = tokens.find(item => item.index === complementCursor);
                if (surface(nearby) === "рядом") {
                  const nearbyReading = nearby.candidates.filter(candidate =>
                    candidate.partOfSpeech === "adverb" && candidate.lemma === "рядом");
                  const prep = tokens.find(item => item.index === complementCursor + 1);
                  if (nearbyReading.length !== 1 || surface(prep) !== "с") return null;
                  relation = "proximity"; complementPrep = "с"; complementCase = "instrumental";
                  complementCursor += 2;
                }
              }
    
              if (!relation) {
                if (spatialRelations.length) return null;
                attachmentCursor = clauseCursor + 1;
                break;
              }
    
              const prepToken = tokens.find(item => item.index === complementCursor);
              if (surface(prepToken) !== complementPrep) return null;
              let targetCursor = complementCursor + 1;
              const targetModifiers = [];
              while (targetCursor < endIndex) {
                const modifierToken = tokens.find(item => item.index === targetCursor);
                const adjectiveCandidates = modifierToken?.candidates?.filter(candidate => {
                  const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
                  return candidate.partOfSpeech === "adjective" && cases.includes(complementCase);
                });
                if (!adjectiveCandidates?.length) break;
                if (adjectiveCandidates.length !== 1) return null;
                targetModifiers.push({ token: modifierToken, candidate: adjectiveCandidates[0] });
                targetCursor++;
              }
              const targetHead = tokens.find(item => item.index === targetCursor);
              const targetCandidates = targetHead?.candidates?.filter(candidate => {
                const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
                return candidate.partOfSpeech === "noun" && candidate.lexicalCategory === "location"
                  && cases.includes(complementCase);
              });
              if (!targetHead || targetCandidates?.length !== 1) return null;
              const targetNoun = targetCandidates[0], targetFeatures = targetNoun.features || {};
              const targetNumber = targetFeatures.number || "singular", targetGender = targetFeatures.gender || null;
              if (targetModifiers.some(item => {
                const features = item.candidate.features || {};
                return (features.number || "singular") !== targetNumber
                  || Boolean(targetGender && features.gender && features.gender !== targetGender);
              })) return null;
    
              const targetForms = [];
              for (const item of targetModifiers) {
                const form = await morphologyEngine.inflect(item.candidate.lemma, {
                  partOfSpeech: "adjective", case: complementCase, number: targetNumber,
                  gender: targetGender || "masculine", animate: false
                });
                if (!form) return null;
                targetForms.push(form);
              }
              const targetForm = await morphologyEngine.inflect(targetNoun.lemma, {
                partOfSpeech: "noun", case: complementCase, number: targetNumber
              });
              if (!targetForm) return null;
    
              const target = {
                lemma: targetNoun.lemma, surface: targetHead.surface, grammaticalCase: complementCase,
                canonical: [...targetForms, targetForm].join(" "),
                modifiers: targetModifiers.map(item => ({
                  lemma: item.candidate.lemma, surface: item.token.surface, sourceSpan: { ...item.token.span }
                })),
                sourceSpan: { start: prepToken.span.start, end: targetHead.span.end }
              };
              const relationRecord = {
                type: relation, predicate: clauseVerb.lemma, predicateSurface: clauseVerbToken.surface,
                predicateSourceSpan: { ...clauseVerbToken.span },
                preposition: complementPrep, grammaticalCase: complementCase, target,
                sourceSpan: { start: clauseVerbToken.span.start, end: targetHead.span.end },
                direction: "antecedent-to-target"
              };
              spatialRelations.push(relationRecord);
              endOffset = targetHead.span.end;
              clauseCursor = targetCursor + 1;
    
              const conjunction = tokens.find(item => item.index === clauseCursor);
              if (!conjunction || surface(conjunction) !== "и") {
                attachmentCursor = clauseCursor;
                break;
              }
              const nextVerbToken = tokens.find(item => item.index === clauseCursor + 1);
              const nextVerbs = nextVerbToken?.candidates?.filter(candidate =>
                candidate.partOfSpeech === "verb"
                && ["находиться", "располагаться", "граничить", "примыкать"].includes(candidate.lemma)
                && ["present", "past"].includes(candidate.features?.tense));
              if (!nextVerbToken || nextVerbs?.length !== 1) return null;
              clauseVerbToken = nextVerbToken;
              clauseVerb = nextVerbs[0];
              clauseCursor += 1;
            }
    
            previousLocationAttachment.relativeClause = {
              type: "locative-relative-clause",
              pronoun: { lemma: "который", surface: relativeToken.surface, sourceSpan: { ...relativeToken.span } },
              predicate: firstPredicate,
              predicates: spatialRelations.map(item => ({
                lemma: item.predicate, surface: item.predicateSurface, sourceSpan: item.predicateSourceSpan
              })),
              antecedent: { lemma: antecedent.lemma, sourceSpan: { ...antecedent.sourceSpan } },
              spatialRelations,
              spatialRelation: spatialRelations[0] || null,
              attachmentBasis: "relative-pronoun-and-predicate-agreement-with-explicit-governed-spatial-relations"
            };
            continue;
          }
          const prepToken = tokens.find(item => item.index === attachmentCursor);
          const preposition = surface(prepToken);
          const rule = preposition === "в"
            ? { nounCases: ["locative", "prepositional"], adjectiveCase: "prepositional" }
            : preposition === "возле"
              ? { nounCases: ["genitive"], adjectiveCase: "genitive" }
              : null;
          if (!rule) break;
    
          let phraseCursor = attachmentCursor + 1;
          const locationModifiers = [];
          while (phraseCursor < tokens.length) {
            const modifierToken = tokens.find(item => item.index === phraseCursor);
            if (!modifierToken || phraseCursor >= endIndex) return null;
            const adjectiveCandidates = modifierToken.candidates.filter(candidate => {
              const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
              return candidate.partOfSpeech === "adjective" && cases.includes(rule.adjectiveCase);
            });
            if (!adjectiveCandidates.length) break;
            if (adjectiveCandidates.length !== 1) return null;
            locationModifiers.push({ token: modifierToken, candidate: adjectiveCandidates[0] });
            phraseCursor++;
          }
    
          const locationHead = tokens.find(item => item.index === phraseCursor);
          const locationCandidates = locationHead?.candidates?.filter(candidate => {
            const features = candidate.features || {}, cases = features.cases || (features.case ? [features.case] : []);
            return candidate.partOfSpeech === "noun" && candidate.lexicalCategory === "location"
              && rule.nounCases.some(allowedCase => cases.includes(allowedCase));
          });
          if (!locationHead || !locationCandidates || locationCandidates.length !== 1) return null;
          const locationNoun = locationCandidates[0];
          const locationCases = locationNoun.features?.cases || (locationNoun.features?.case ? [locationNoun.features.case] : []);
          const nounCase = rule.nounCases.find(allowedCase => locationCases.includes(allowedCase));
          const locationNumber = locationNoun.features?.number || "singular";
          const locationGender = locationNoun.features?.gender || null;
          if (locationModifiers.some(item => {
            const features = item.candidate.features || {};
            return (features.number || "singular") !== locationNumber
              || Boolean(locationGender && features.gender && features.gender !== locationGender);
          })) return null;
    
          const locationForms = [];
          for (const item of locationModifiers) {
            const form = await morphologyEngine.inflect(item.candidate.lemma, {
              partOfSpeech: "adjective", case: rule.adjectiveCase, number: locationNumber,
              gender: locationGender || "masculine", animate: false
            });
            if (!form) return null;
            locationForms.push(form);
          }
          const locationForm = await morphologyEngine.inflect(locationNoun.lemma, {
            partOfSpeech: "noun", case: nounCase, number: locationNumber
          });
          if (!locationForm) return null;
    
          canonical += " " + preposition + " " + [...locationForms, locationForm].join(" ");
          endOffset = locationHead.span.end;
          const compatibleParents = locationAttachments.filter(item =>
            item.attachmentCapabilities?.acceptsPrepositions?.includes(preposition));
          if (compatibleParents.length > 1) return null;
          const parentAttachment = compatibleParents[0] || null;
          const attachmentCapabilities = locationNoun.locationAttachment || null;
          const attachment = {
            preposition,
            grammaticalCase: nounCase,
            sourceSpan: { start: prepToken.span.start, end: locationHead.span.end },
            modifiers: locationModifiers.map(item => ({
              lemma: item.candidate.lemma, surface: item.token.surface, sourceSpan: { ...item.token.span }
            })),
            location: {
              lemma: locationNoun.lemma,
              surface: locationHead.surface,
              sourceSpan: { ...locationHead.span },
              number: locationNumber,
              gender: locationGender
            },
            parentLocation: parentAttachment
              ? { lemma: parentAttachment.location.lemma, sourceSpan: { ...parentAttachment.location.sourceSpan } }
              : null,
            attachmentCapabilities,
            children: []
          };
          if (parentAttachment) parentAttachment.children.push(attachment);
          else locationTree.push(attachment);
          locationAttachments.push(attachment);
          previousLocationAttachment = attachment;
          attachmentCursor = phraseCursor + 1;
        }
        if (attachmentCursor !== endIndex) return null;
    
        return {
          canonical: canonical.charAt(0).toLocaleUpperCase("ru") + canonical.slice(1),
          sourceSpan: { start: intensifiers[0]?.token.span.start ?? modifiers[0]?.token.span.start ?? head.span.start, end: endOffset },
          headLemma: noun.lemma,
          modifiers: modifiers.map(item => ({ lemma: item.candidate.lemma, surface: item.token.surface, sourceSpan: { ...item.token.span } })),
          intensifiers: intensifiers.map(item => ({ lemma: item.candidate.lemma, surface: item.token.surface, sourceSpan: { ...item.token.span } })),
          location: locationAttachments[0] || null,
          locationAttachments,
          locationTree,
          grammaticalCase, number: nounNumber, gender: nounGender
        };
      }
    
      async function detectExplicitCausalClaim(tokens, text) {
        tokens = expandFeatureVariants(tokens);
        const source = String(text || ""), normalized = source.toLocaleLowerCase("ru").replace(/ё/g,"е");
        if (!source.trim() || /[?？]/u.test(source) || /(?:^|\s)(?:не|ни)(?:\s|$)/u.test(normalized) || /[,;:]/u.test(source)) return null;
        const verbs=tokens.flatMap(token=>token.candidates.filter(c=>c.partOfSpeech==="verb"&&["present","past","future"].includes(c.features?.tense)&&c.features?.form!=="imperative").map(candidate=>({token,candidate})));
        if(verbs.length!==1)return null;
        const {token:predicateToken,candidate:predicate}=verbs[0];
        const markers=tokens.filter(t=>t.candidates.some(c=>c.partOfSpeech==="noun"&&c.lemma==="событие"));
        const marked=markers.length===2&&markers[0].index===0;
        const heads=marked?markers:tokens.filter(t=>t.candidates.some(c=>c.partOfSpeech==="noun"&&c.lexicalCategory==="event"));
        if(heads.length!==2)return null;
        const hasCase=(t,cas)=>t.candidates.some(c=>c.partOfSpeech==="noun"&&(!marked||c.lemma==="событие")&&((c.features?.cases||[]).includes(cas)||c.features?.case===cas));
        const surface=t=>String(t?.normalized||t?.surface||"").toLocaleLowerCase("ru").replace(/ё/g,"е");
        const clean=items=>items.length&&items.every(t=>!t.unknown&&!t.candidates.some(c=>(c.partOfSpeech==="verb" && c.lemma!=="находиться")||c.partOfSpeech==="conjunction"||(c.partOfSpeech==="pronoun"&&["я","ты","он","она","оно","мы","вы","они"].includes(c.lemma)))&&!/^[,;:!?？]$/u.test(t.surface));
        const claim=(construction,cause,effect,causeStart,causeEnd,effectStart,effectEnd,causePhrase=null,effectPhrase=null)=>{
          const canon=(value,phrase)=> phrase?.canonical || value.trim().replace(/[.!…]+\s*$/u,"").replace(/^[сС]обыти(?:е|я|ю)(?=\s|$)/u,"Событие");
          const causeEvent=canon(source.slice(causeStart,causeEnd),causePhrase),effectEvent=canon(source.slice(effectStart,effectEnd),effectPhrase);
          if(causeEvent.length<2||effectEvent.length<2||causeEvent.length>300||effectEvent.length>300)return null;
          return {predicate:"causes",construction,causeEvent,effectEvent,sourceText:source,verification:"unverified",predicateLemma:predicate.lemma,sourceSpans:{cause:causePhrase?.sourceSpan||{start:causeStart,end:causeEnd},predicate:{...predicateToken.span},effect:effectPhrase?.sourceSpan||{start:effectStart,end:effectEnd}},eventPhrases:{cause:causePhrase,effect:effectPhrase}};
        };
        const [first,second]=heads;
        if(predicate.lemma==="привести"&&predicate.features?.tense==="past"&&first.index<predicateToken.index&&predicateToken.index<second.index
          &&hasCase(first,"nominative")&&hasCase(second,"dative")){
          const prep=tokens.find(t=>t.index===second.index-1);
          if(surface(prep)==="к"&&clean(tokens.filter(t=>t.index>=first.index&&t.index<predicateToken.index))&&clean(tokens.filter(t=>t.index>=second.index))){
            const causePhrase=marked?null:await buildLexicalEventPhrase(first,tokens,"nominative",predicateToken.index,source),effectPhrase=marked?null:await buildLexicalEventPhrase(second,tokens,"dative",tokens.length,source);
            if(marked||(causePhrase&&effectPhrase))return claim(marked?"explicit-event-event-resultative-k-dative":"lexically-typed-event-resultative-k-dative",first,second,first.span.start,predicateToken.span.start,second.span.start,source.length,causePhrase,effectPhrase);
          }
        }
        if(predicate.lemma==="произойти"&&predicate.features?.tense==="past"&&first.index<predicateToken.index&&predicateToken.index<second.index
          &&hasCase(first,"nominative")&&hasCase(second,"genitive")){
          const prep=tokens.find(t=>t.index===second.index-1);
          if(surface(prep)==="из-за"&&clean(tokens.filter(t=>t.index>=second.index))&&clean(tokens.filter(t=>t.index>=first.index&&t.index<predicateToken.index))){
            const effectPhrase=marked?null:await buildLexicalEventPhrase(first,tokens,"nominative",predicateToken.index,source),causePhrase=marked?null:await buildLexicalEventPhrase(second,tokens,"genitive",tokens.length,source);
            if(marked||(causePhrase&&effectPhrase))return claim(marked?"explicit-event-event-cause-preposition-genitive":"lexically-typed-event-cause-preposition-genitive",second,first,second.span.start,source.length,first.span.start,predicateToken.span.start,causePhrase,effectPhrase);
          }
        }
        if(["вызывать","вызвать"].includes(predicate.lemma)&&["present","past","future"].includes(predicate.features?.tense)
          &&first.index<predicateToken.index&&predicateToken.index<second.index&&hasCase(first,"nominative")&&hasCase(second,"accusative")
          &&clean(tokens.filter(t=>t.index>=first.index&&t.index<predicateToken.index))&&clean(tokens.filter(t=>t.index>=second.index))){
          const causePhrase=marked?null:await buildLexicalEventPhrase(first,tokens,"nominative",predicateToken.index,source),effectPhrase=marked?null:await buildLexicalEventPhrase(second,tokens,"accusative",tokens.length,source);
          if(marked||(causePhrase&&effectPhrase))return claim(marked?"explicit-event-event-active-causative":"lexically-typed-event-active-causative",first,second,first.span.start,predicateToken.span.start,second.span.start,source.length,causePhrase,effectPhrase);
        }
        return null;
      }

    return Object.freeze({ detectExplicitCausalClaim });
  }
  root.SemanticCausalClaims = Object.freeze({ create: createSemanticCausalClaims });
})();
