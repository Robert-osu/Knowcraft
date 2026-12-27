/*
 * GF/RGL VP realization, including finite/infinitive/modal/copular forms
 * and embedded complement structures.
 */
(() => {
  "use strict";
  const root=window.KnowcraftAssistant=window.KnowcraftAssistant||{};
  function createSyntaxVerbRealizer({getGrammar,getMorphology,realizePart,coordinate,appendReflexiveParticle,selfAdjectiveForm,modalAdjectiveForm,realizeAdverb,realizeAP,realizeGerund,realizeAdverbialClause,clean}={}) {
    const required=[getGrammar,getMorphology,realizePart,coordinate,appendReflexiveParticle,selfAdjectiveForm,modalAdjectiveForm,realizeAdverb,realizeAP,realizeGerund,realizeAdverbialClause,clean];
    if(required.some(value=>typeof value!=="function"))throw new Error("Syntax verb realizer dependencies are incomplete.");

      async function realizeVerbPhrase(vp, agreement = { person: 3, number: "singular", gender: "masculine" }) {
        if (vp?.category === "ConjVP") {
          const parts = [];
          for (const member of vp.members) parts.push(await realizeVerbPhrase(member, agreement));
          return coordinate(parts, vp.conjunction);
        }
        const grammar = getGrammar();
        const morphology = getMorphology();
        if(vp?.category!=="VP"||typeof morphology?.inflect!=="function")return null;
        if (vp.impersonalModal) {
          // Only present indicative is supported; never silently discard tense or polarity.
          const f = vp.features || {};
          if (f.tense !== "present" || f.mood !== "indicative" || f.polarity !== "positive" || f.anteriority === "anterior") return null;
          const complement = vp.complements?.[0];
          if (complement?.category !== "VP" || !["можно", "нельзя"].includes(vp.impersonalModal)) return null;
          const infinitive = await realizeVerbPhrase({
            ...complement, features: { ...(complement.features || {}), mood: "infinitive" }
          }, agreement);
          if (!infinitive) return null;
          const adverbials = [];
          for (const adverbial of vp.adverbials || []) {
            const realized = adverbial?.category === "PP"
              ? await grammar.realizePP(adverbial)
              : await realizeAdverb(adverbial);
            if (!realized) return null;
            adverbials.push(realized);
          }
          return [...adverbials, vp.impersonalModal, infinitive].join(" ");
        }
        const requestedAnteriority=vp.features?.anteriority==="anterior";
        if(vp.copulaOnly){
          const tense=vp.features?.tense||"present",mood=vp.features?.mood||"indicative",negative=vp.features?.polarity==="negative";
          const anteriority=vp.features?.anteriority==="anterior",number=agreement.number||"singular",person=Number(agreement.person||3);
          if(mood==="imperative"||mood==="infinitive"){
            if(anteriority)return null;
            const form=await morphology.inflect("быть",{form:mood==="imperative"?"imperative":"infinitive",...(mood==="imperative"?{number}:{})});
            return form?(negative?"не ":"")+form:null;
          }
          const realizationTense=anteriority&&tense==="present"?"past":tense;
          if(realizationTense==="present")return negative?"нет":"есть";
          const verbFeatures=realizationTense==="future"
            ? {tense:"future",person,number}
            : {tense:"past",number,...(number!=="plural"?{gender:agreement.gender||"masculine"}:{})};
          let finite=await morphology.inflect("быть",verbFeatures);
          if(!finite)return null;
          if(anteriority)finite=(negative?"ещё не ":"уже ")+finite;
          else if(negative)finite="не "+finite;
          if(mood==="conditional")finite+=" бы";
          return finite;
        }
        if (vp.modalLemma) {
          const complement = vp.complements?.[0];
          if (complement?.category !== "VP") return null;
          const infinitiveFeatures = grammar.mergeFeatures
            ? grammar.mergeFeatures(complement.features, { mood: "infinitive" })
            : { ...(complement.features || {}), mood: "infinitive" };
          const infinitive = infinitiveFeatures
            ? await realizeVerbPhrase({ ...complement, features: infinitiveFeatures }, agreement)
            : null;
          const modal = modalAdjectiveForm(vp.modalLemma, agreement);
          if (!infinitive || !modal) return null;
          const tense=vp.features?.tense||"present",mood=vp.features?.mood||"indicative",negative=vp.features?.polarity==="negative";
          const anteriority=vp.features?.anteriority==="anterior";
          if(anteriority&&["imperative","infinitive"].includes(mood))return null;
          const realizationTense=anteriority&&tense==="present"?"past":tense;
          let auxiliary="";
          if(realizationTense==="past"){
            auxiliary=await morphology.inflect("быть",{tense:"past",number:agreement.number||"singular",...(agreement.number!=="plural"?{gender:agreement.gender||"masculine"}:{})})||"";
          }else if(realizationTense==="future"){
            auxiliary=await morphology.inflect("быть",{tense:"future",person:agreement.person||3,number:agreement.number||"singular"})||"";
          }
          if(["past","future"].includes(realizationTense)&&!auxiliary)return null;
          const prefix=anteriority?(negative?"ещё не":"уже"):negative?"не":"";
          return [prefix,modal,auxiliary,mood==="conditional"?"бы":"",infinitive].filter(Boolean).join(" ");
        }
        if (vp.copularComplement) {
          const complement = vp.complements?.[0];
          const copulaType = vp.copula || "dash";
          let complementText = null;
          if (complement?.category === "AP") {
            const fullCopula = copulaType === "instrumental";
            complementText = await realizeAP(complement, agreement, fullCopula ? "instrumental" : "nominative");
          } else if (complement?.category === "NP") {
            complementText = await grammar.realizeNP(complement, "nominative");
          } else if (complement?.category === "Adv") {
            complementText = await realizeAdverb(complement);
          }
          if (!complementText) return null;
          const tense=vp.features?.tense||"present",mood=vp.features?.mood||"indicative",polarity=vp.features?.polarity||"positive";
          const anteriority=vp.features?.anteriority==="anterior",realizationTense=anteriority&&tense==="present"?"past":tense;
          if(anteriority&&["imperative","infinitive"].includes(mood))return null;
          let copula="";
          if(realizationTense==="present"&&mood!=="conditional"){
            if(copulaType==="explicit")copula="есть";
            else if(copulaType==="instrumental"){
              const forms={"1-singular":"являюсь","2-singular":"являешься","3-singular":"является","1-plural":"являемся","2-plural":"являетесь","3-plural":"являются"};
              copula=forms[(agreement.person||3)+"-"+(agreement.number||"singular")]||"";
            }
          }else{
            const copulaFeatures=realizationTense==="future"
              ? {tense:"future",person:agreement.person||3,number:agreement.number||"singular"}
              : {tense:"past",number:agreement.number||"singular",...(agreement.number!=="plural"?{gender:agreement.gender||"masculine"}:{})};
            copula=await morphology.inflect("быть",copulaFeatures);
            if(!copula)return null;
          }
          const polarityPrefix=anteriority?(polarity==="negative"?"ещё не":"уже"):polarity==="negative"?"не":"";
          return [polarityPrefix,copula,mood==="conditional"?"бы":"",complementText].filter(Boolean).join(" ");
        }
        const lexicalVerb = vp.verb.category === "V" ? vp.verb : vp.verb.verb;
        if (!lexicalVerb?.lemma) return null;
    
        const inherited = grammar.mergeFeatures
          ? grammar.mergeFeatures(agreement, vp.verb.features, vp.features)
          : { ...agreement, ...(vp.features || {}) };
        if (!inherited) return null;
        const features = grammar.normalizeFeatures
          ? grammar.normalizeFeatures(inherited)
          : inherited;
        if (!features) return null;
        const number=features.number||"singular";
        const person=Number(features.person||3);
        const anteriority=features.anteriority==="anterior";
        if(anteriority&&["imperative","infinitive"].includes(features.mood))return null;
        const realizationTense=anteriority&&features.tense==="present"?"past":features.tense;
        let finiteVerb=null;
        let auxiliary="";
    
        if (features.mood === "infinitive") {
          finiteVerb = await morphology.inflect(lexicalVerb.lemma, { form: "infinitive" });
        } else if (features.mood === "imperative") {
          finiteVerb = await morphology.inflect(lexicalVerb.lemma, {
            form: "imperative", number
          });
        } else if (features.mood === "conditional") {
          finiteVerb = await morphology.inflect(lexicalVerb.lemma, {
            tense: "past", number,
            ...(number === "singular" ? { gender: features.gender || agreement.gender || "masculine" } : {})
          });
        } else if (realizationTense === "past") {
          finiteVerb = await morphology.inflect(lexicalVerb.lemma, {
            tense: "past", number,
            ...(number === "singular" ? { gender: features.gender || agreement.gender || "masculine" } : {})
          });
        } else if (realizationTense === "future") {
          if (features.aspect === "perfective") {
            finiteVerb = await morphology.inflect(lexicalVerb.lemma, { tense: "present", person, number });
          } else if (features.aspect === "imperfective") {
            // Keep the auxiliary in the same morphology pipeline as every
            // other finite form of "быть"; do not maintain a second paradigm.
            auxiliary = await morphology.inflect("быть", { tense: "future", person, number });
            if (!auxiliary) return null;
            finiteVerb = await morphology.inflect(lexicalVerb.lemma, { form: "infinitive" });
          }
        } else if (realizationTense === "present") {
          finiteVerb = await morphology.inflect(lexicalVerb.lemma, { tense: "present", person, number });
        }
    
        if (!finiteVerb) return null;
        if (vp.passiveConstruction === "reflexive") {
          finiteVerb = appendReflexiveParticle(finiteVerb);
          if (!finiteVerb) return null;
        }
        const preverbalAdverbials = [];
        const adverbials = [];
        for (const adverbial of vp.adverbials) {
          if (adverbial?.category === "AdvCl") {
            const clauseText = await realizeAdverbialClause(adverbial);
            if (!clauseText) return null;
            adverbials.push(", " + clauseText);
            continue;
          }
          if (adverbial?.category === "Gerund") {
            const gerund = await realizeGerund(adverbial);
            if (!gerund) return null;
            adverbials.push(", " + gerund);
            continue;
          }
          const text = adverbial?.category === "PP"
            ? await grammar.realizePP(adverbial)
            : adverbial?.text || await realizePart(adverbial);
          if (!text) return null;
          if (adverbial.scope === "preverbal") preverbalAdverbials.push(clean(text));
          else if (adverbial.extended) adverbials.push(", " + clean(text));
          else adverbials.push(clean(text));
        }
    
        const verbParts=[];
        if(anteriority)verbParts.push(features.polarity==="negative"?"ещё":"уже");
        if(features.polarity==="negative")verbParts.push("не");
        if (auxiliary) verbParts.push(auxiliary, finiteVerb);
        else if (features.mood === "conditional") verbParts.push(finiteVerb, "бы");
        else verbParts.push(finiteVerb);
    
        const complementTexts = [];
        if (vp.agentAction) {
          for (const complement of vp.complements || []) {
            let text = null;
            if (complement?.category === "CoordinatePair") {
              text = [complement.preposition, complement.x, complement.y].filter(value => value != null).join(" ");
            } else if (complement?.category === "PP") {
              text = await grammar.realizePP(complement);
            } else if (complement?.category === "Adv") {
              text = await realizeAdverb(complement);
            } else if (complement?.category === "NP") {
              text = await grammar.realizeNP(complement, complement.grammaticalCase || "nominative");
            } else if (complement?.category === "AgentName") {
              const objectText = complement.objectPhrase
                ? await grammar.realizeNP(complement.objectPhrase, complement.objectPhrase.grammaticalCase || "accusative")
                : null;
              const nameText = await grammar.realizeNP(complement.namePhrase, "nominative");
              if (nameText) text = [objectText, complement.marker, nameText].filter(Boolean).join(" ");
            }
            if (!text) return null;
            complementTexts.push(text);
          }
        } else for (let index = 0; index < vp.complements.length; index += 1) {
          const frame = vp.verb.complements[index];
          const complement = vp.complements[index];
          if (!complement) continue;
          let text = null;
          if (frame.category === "VP") {
            const infinitiveFeatures = grammar.mergeFeatures
              ? grammar.mergeFeatures(complement.features, { mood: "infinitive" })
              : { ...(complement.features || {}), mood: "infinitive" };
            text = infinitiveFeatures
              ? await realizeVerbPhrase({ ...complement, features: infinitiveFeatures }, agreement)
              : null;
          } else if (frame.category === "S") {
            const clause = await realizeStructure(complement, true);
            text = clause ? ", " + (frame.conjunction || "что") + " " + clause : null;
          } else if (frame.category === "QS") {
            const question = await realizeStructure(complement, true);
            text = question ? ", " + question.replace(/[?]+$/u, "") : null;
          } else if (frame.category === "AP") {
            text = await realizeAP(complement, agreement, frame.case || "nominative");
          } else if (complement.category === "IP") {
            text = await grammar.realizeIP(complement, frame.case);
          } else if (complement.category === "RP") {
            text = await morphology.inflect?.(complement.lemma || "который", {
              partOfSpeech: "adjective", case: frame.case || complement.grammaticalCase || "nominative",
              number: agreement.number || "singular", gender: agreement.gender || "masculine",
              animate: agreement.animacy === "animate"
            });
          } else {
            text = await grammar.realizeNP(complement, frame.case);
          }
          if (text && frame.preposition) text = frame.preposition + " " + text;
          if (!text) return null;
          complementTexts.push(text);
        }
    
        const postModifiers = [];
        for (const modifier of vp.postModifiers || []) {
          const text = await realizePart(modifier);
          if (text) postModifiers.push(text);
        }
        if(vp.passiveAgent){
          const agent=await grammar.realizeNP(vp.passiveAgent,"instrumental");
          if(!agent)return null;
          postModifiers.push(agent);
        }
        const pieces = [...preverbalAdverbials, ...verbParts, ...complementTexts, ...adverbials, ...postModifiers];
        if (vp.selfEmphasis === "preverbal") {
          const self = selfAdjectiveForm(agreement, "nominative", true);
          if (!self) return null;
          pieces.unshift(self);
        } else if (vp.selfEmphasis === "postverbal") {
          const self = selfAdjectiveForm(agreement, "nominative", true);
          if (!self) return null;
          pieces.push(self);
        }
        const realizedVPText = pieces.join(" ").replace(/\s+([,;:])/gu, "$1").trim() || null;
        root.__lastTypedVPRealization = {
          lexicalLemma: lexicalVerb.lemma,
          verbCategory: vp.verb.category,
          features,
          auxiliary: auxiliary || null,
          finiteVerb,
          verbParts: verbParts.slice(),
          complementTexts: complementTexts.slice(),
          pieces: pieces.slice(),
          output: realizedVPText
        };
        return realizedVPText;
      }
    
      async function realizeEmbeddedComplement(complement) {
        if (complement?.category !== "SC" || !complement.source) return null;
        const source = complement.source;
        if (source.category === "S") {
          const sentence = await realizeStructure(source, true);
          return sentence ? (complement.marker ? complement.marker + " " : "") + sentence : null;
        }
        if (source.category === "QS") return realizeStructure(source, true);
        if (source.category === "VP") {
          const verb = source.verb?.category === "V" ? source.verb : source.verb?.verb;
          if (!verb?.lemma) return null;
          const infinitive = await getMorphology()?.inflect?.(verb.lemma, {
            partOfSpeech: "verb", form: "infinitive", tense: "infinitive"
          });
          if (!infinitive) return null;
          const complements = [];
          for (const item of source.complements || []) {
            if (!item) continue;
            if (item.category === "NP") {
              const text = await getGrammar()?.realizeNP?.(item, item.grammaticalCase);
              if (!text) return null;
              complements.push(text);
            } else if (item.category === "PP") {
              const text = await getGrammar()?.realizePP?.(item);
              if (!text) return null;
              complements.push(text);
            }
          }
          return [infinitive, ...complements].join(" ");
        }
        return null;
      }

    return Object.freeze({realizeVerbPhrase,realizeEmbeddedComplement});
  }
  root.SyntaxVerbRealizer=Object.freeze({create:createSyntaxVerbRealizer});
})();
