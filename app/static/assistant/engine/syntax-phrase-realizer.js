/*
 * GF/RGL phrase-level realization: AP/Adv/gerund/participle/relative/adverbial clauses.
 * Uses morphology and grammar providers; leaves whole-sentence dispatch to syntax-generator.
 */
(() => {
  "use strict";
  const root=window.KnowcraftAssistant=window.KnowcraftAssistant||{};
  function createSyntaxPhraseRealizer({getGrammar,getMorphology,realizeVerbPhrase,coordinate,clean,capitalize}={}) {
    const required=[getGrammar,getMorphology,realizeVerbPhrase,coordinate,clean,capitalize];
    if(required.some(value=>typeof value!=="function"))throw new Error("Syntax phrase realizer dependencies are incomplete.");

      async function realizeAP(ap, agreement = {}, grammaticalCase = "nominative") {
        if (ap?.category !== "AP") return null;
        const morphology = getMorphology();
        const grammar = getGrammar();
        const features = {
          case: grammaticalCase,
          number: agreement.number || "singular",
          gender: agreement.gender || "masculine",
          animate: agreement.animacy === "animate"
        };
        const parts = [];
        for (const member of ap.members || []) {
          if (member.category === "AP") {
            parts.push(await realizeAP(member, agreement, grammaticalCase));
          } else if (member.category === "Ord") {
            let form = member.surface || null;
            if(!form&&member.kind==="superlative"){
              const entry=await morphology?.getLexicalEntry?.(String(member.value));
              const licensed=entry?.paradigm?.adjective?.comparisonClass==="regular-ee"||entry?.paradigm?.adjective?.comparative||entry?.comparative||entry?.paradigm?.adjective?.superlative||entry?.superlative;
              if(licensed){
                const most=await morphology?.inflect?.("самый",{partOfSpeech:"adjective",...features});
                const adjective=await morphology?.inflect?.(String(member.value),{partOfSpeech:"adjective",...features});
                form=most&&adjective?most+" "+adjective:null;
              }
            }else if(!form&&member.kind==="numeral-superlative"){
              const parts=member.numeral?.ordinalParts,forms=member.numeral?.ordinalForms;
              const ordinalRaw=parts?.lemma?await morphology?.inflect?.(parts.lemma,{partOfSpeech:"adjective",...features}):forms?.[features.number==="plural"?"plural":features.gender]?.[grammaticalCase]||forms?.[grammaticalCase]||null;
              const ordinal=ordinalRaw?(parts?.compoundPrefix||"")+ordinalRaw:null;
              const entry=await morphology?.getLexicalEntry?.(String(member.value));
              const licensed=entry?.paradigm?.adjective?.comparisonClass==="regular-ee"||entry?.paradigm?.adjective?.comparative||entry?.comparative||entry?.paradigm?.adjective?.superlative||entry?.superlative;
              const most=licensed?await morphology?.inflect?.("самый",{partOfSpeech:"adjective",...features}):null;
              const adjective=licensed?await morphology?.inflect?.(String(member.value),{partOfSpeech:"adjective",...features}):null;
              form=ordinal&&most&&adjective?[parts?.prefix,ordinal,most,adjective].filter(Boolean).join(" "):null;
            }else if(!form&&(member.kind==="digits"||member.kind==="numeral")){
              const parts=member.ordinalParts;
              const raw=parts?.lemma?await morphology?.inflect?.(parts.lemma,{partOfSpeech:"adjective",...features}):null;
              const ordinal=raw?(parts?.compoundPrefix||"")+raw:null;
              form=ordinal?[parts?.prefix,ordinal].filter(Boolean).join(" "):null;
            }
            if (!form) return null;
            parts.push(form);
          } else if (member.category === "Participle" && member.short) {
            const form = await realizeParticiple(member, agreement, grammaticalCase);
            if (!form) return null;
            parts.push(form);
          } else if (["A", "A2"].includes(member.category)) {
            let form=await morphology?.inflect?.(member.lemma,{
              partOfSpeech:"adjective",...features,
              ...(ap.degree==="comparative"?{degree:"comparative"}:{}),
              ...(ap.degree==="superlative"?{degree:"superlative"}:{})
            });
            if(!form&&ap.degree==="superlative"){
              const entry=await morphology?.getLexicalEntry?.(member.lemma);
              const licensed=entry?.paradigm?.adjective?.comparisonClass==="regular-ee"||entry?.paradigm?.adjective?.comparative||entry?.comparative;
              if(licensed){
                const most=await morphology?.inflect?.("самый",{partOfSpeech:"adjective",...features});
                const positive=await morphology?.inflect?.(member.lemma,{partOfSpeech:"adjective",...features});
                if(most&&positive)form=most+" "+positive;
              }
            }
            if(!form)return null;
            parts.push(form);
          } else return null;
        }
        if (parts.some(part => !part)) return null;
        let realized = ap.members?.length > 1
          ? coordinate(parts, ap.conjunction || "и")
          : parts.join(" ");
        if (!realized) return null;
        if (ap.adAdjective) {
          const modifier = await realizeAdAdjective(ap.adAdjective);
          if (!modifier) return null;
          realized = modifier + " " + realized;
        }
        if (ap.comparative) realized = ap.comparative.text + " " + realized;
        for (const item of ap.complements || []) {
          const phrase = await grammar?.realizeNP?.(item.phrase, item.frame.case);
          if (!phrase) return null;
          realized += " " + [item.frame.preposition, phrase].filter(Boolean).join(" ");
        }
        if (ap.reflexive) {
          const frame = ap.members?.[0]?.complement;
          const reflexive = await grammar?.realizeNP?.({
            category: "NP", reflexivePronoun: true,
            agreement: { number: "singular", gender: "masculine", person: 3 },
            animate: true
          }, frame?.case || "instrumental");
          if (!reflexive) return null;
          realized += " " + [frame?.preposition, reflexive].filter(Boolean).join(" ");
        }
        if (ap.comparisonNP) {
          const phrase = await grammar?.realizeNP?.(ap.comparisonNP, ap.comparisonCase || "genitive");
          if (!phrase) return null;
          realized+=ap.comparative
            ?(ap.comparative.punctuation===false?" ":", ")+ap.comparative.preposition+" "+phrase
            :" "+phrase;
        }
        if (ap.postAdverb) {
          const adverb = ap.postAdverb.category === "PP"
            ? await grammar?.realizePP?.(ap.postAdverb)
            : await realizeAdverb(ap.postAdverb);
          if (!adverb) return null;
          realized += " " + adverb;
        }
        if (ap.sententialComplement) {
          const sentence = await realizeEmbeddedComplement(ap.sententialComplement);
          if (!sentence) return null;
          realized += " " + sentence;
        }
        return realized.trim() || null;
      }
    
      async function realizeAdAdjective(adjective) {
        if (adjective?.text) return adjective.text;
        if (adjective?.sourceAdjective) {
          return getMorphology()?.inflect?.(adjective.sourceAdjective.lemma, {
            partOfSpeech: "adverb"
          }) || null;
        }
        return null;
      }
    
      async function realizeAdverb(adverb) {
        if (Array.isArray(adverb?.members)) { const parts=[]; for(const item of adverb.members){const part=await realizeAdverb(item);if(!part)return null;parts.push(part);} return coordinate(parts,adverb.conjunction||"и"); }
        if (adverb?.adAdjective) {
          const modifier = await realizeAdAdjective(adverb.adAdjective);
          if (!modifier) return null;
          const base = adverb.text || (adverb.sourceAdjective
            ? await getMorphology()?.inflect?.(adverb.sourceAdjective.lemma, {
              partOfSpeech: "adverb"
            }) : null);
          return base ? modifier + " " + base : null;
        }
        if ((adverb?.category === "Adv" || adverb?.category === "AdV" || adverb?.category === "AdA" || adverb?.category === "AdN" || adverb?.category === "Subj") && adverb.text) return adverb.text;
        const morphology = getMorphology();
        const grammar = getGrammar();
        if (adverb?.sourceAdjective && !adverb?.comparative) {
          return morphology?.inflect?.(adverb.sourceAdjective.lemma, {
            partOfSpeech: "adverb"
          }) || null;
        }
        if (adverb?.derivation === "prepositional-adverb") {
          return grammar?.realizePP?.({ category: "PP", preposition: adverb.preposition, phrase: adverb.phrase }) || null;
        }
        if (adverb?.derivation === "instrumental-means") {
          return grammar?.realizeNP?.(adverb.phrase,"instrumental") || null;
        }
        if (adverb?.derivation === "subordinate-adverbial") {
          const sentence = await realizeStructure(adverb.sentence, true);
          return sentence ? adverb.subordinator.text + " " + sentence : null;
        }
        if (adverb?.comparative && adverb?.sourceAdjective) {
          const adjective = await morphology?.inflect?.(adverb.sourceAdjective.lemma, {
            partOfSpeech: "adverb"
          });
          if (!adjective) return null;
          let comparison = "";
          if (adverb.comparisonNP) comparison = await grammar?.realizeNP?.(adverb.comparisonNP, "nominative");
          else if (adverb.comparisonSentence) comparison = await realizeStructure(adverb.comparisonSentence, true);
          if (!comparison) return null;
          const separator=adverb.comparative.punctuation===false?" ":", ";
          return [adverb.comparative.text,adjective].filter(Boolean).join(" ")+separator+[adverb.comparative.preposition,comparison].filter(Boolean).join(" ");
        }
        if (adverb?.category === "AdN" && adverb.comparative) {
          return [adverb.comparative.text, adverb.comparative.preposition].filter(Boolean).join(" ");
        }
        return null;
      }
    
      async function realizeGerund(gerund) {
        if (gerund?.category !== "Gerund") return null;
        const morphology=getMorphology(),grammar=getGrammar();
        let base=gerund.lemma||null;
        if(!base){
          if(typeof morphology?.inflectDerivedVerbForm!=="function"||!gerund.sourceVerb)return null;
          base=await morphology.inflectDerivedVerbForm(gerund.sourceVerb,gerund.aspect==="perfective"?"gerund-perfective":"gerund-imperfective");
        }
        if(!base)return null;
        const dependents=[];
        for(const item of gerund.dependents||[]){
          let text=null;
          if(item.category==="NP")text=await grammar?.realizeNP?.(item,item.grammaticalCase||"nominative");
          else if(item.category==="PP")text=await grammar?.realizePP?.(item);
          else if(item.category==="Adv")text=await realizeAdverb(item);
          if(!text)return null;
          dependents.push(text);
        }
        for(const item of gerund.adverbials||[]){
          const text=item.category==="PP"?await grammar?.realizePP?.(item):await realizeAdverb(item);
          if(!text)return null;
          dependents.push(text);
        }
        return [base,...dependents].join(" ");
      }
    
      async function realizeParticiple(participle, agreement = {}, grammaticalCase = "nominative") {
        if (participle?.category !== "Participle") return null;
        const features={
          number:agreement.number||"singular",
          gender:agreement.gender||"masculine",
          animate:agreement.animacy==="animate"
        };
        if(!participle.short)features.case=grammaticalCase;
        const morphology=getMorphology();
        let base=null;
        if(participle.short){
          if(participle.sourceVerb&&typeof morphology?.inflectDerivedVerbForm==="function"){
            base=await morphology.inflectDerivedVerbForm(participle.sourceVerb,participle.form,{...features,form:"short",short:true});
          }
          if(!base&&participle.lemma&&typeof morphology?.inflect==="function"){
            base=await morphology.inflect(participle.lemma,{partOfSpeech:"adjective",...features,form:"short",short:true});
          }
        }else if(participle.lemma){
          if(typeof morphology?.inflect!=="function")return null;
          base=await morphology.inflect(participle.lemma,{partOfSpeech:"adjective",...features});
        }else{
          if(typeof morphology?.inflectDerivedVerbForm!=="function"||!participle.sourceVerb)return null;
          base=await morphology.inflectDerivedVerbForm(participle.sourceVerb,participle.form,features);
        }
        if(!base)return null;
        const grammar=getGrammar(),dependents=[];
        for(const item of participle.dependents||[]){
          let text=null;
          if(item.category==="NP")text=await grammar?.realizeNP?.(item,item.grammaticalCase||"nominative");
          else if(item.category==="PP")text=await grammar?.realizePP?.(item);
          else if(item.category==="Adv")text=await realizeAdverb(item);
          if(!text)return null;
          dependents.push(text);
        }
        for(const item of participle.adverbials||[]){
          const text=item.category==="PP"?await grammar?.realizePP?.(item):await realizeAdverb(item);
          if(!text)return null;
          dependents.push(text);
        }
        if(participle.agent){
          if(typeof grammar?.matchesParticipleAgent!=="function"||!grammar.matchesParticipleAgent(participle.agent))return null;
          const agent=await grammar.realizeNP(participle.agent,"instrumental");
          if(!agent)return null;
          dependents.push(agent);
        }
        return [base,...dependents].join(" ");
      }
    
      async function realizeRelativeClause(relativeClause, antecedentAgreement = {}) {
        if (relativeClause?.category === "ConjRS") {
          const parts = [];
          for (const member of relativeClause.members || []) {
            const text = await realizeRelativeClause(member, antecedentAgreement);
            if (!text) return null;
            parts.push(text);
          }
          return coordinate(parts, relativeClause.conjunction);
        }
        if (relativeClause?.category === "RS") relativeClause = relativeClause.relativeClause;
        if (relativeClause?.category !== "RCl") return null;
        const grammar = getGrammar();
        if (relativeClause.kind === "relative-clause") {
          const such = await getMorphology()?.inflect?.("такой", {
            partOfSpeech: "adjective",
            case: antecedentAgreement.case || "nominative",
            number: antecedentAgreement.number || "singular",
            gender: antecedentAgreement.gender || "masculine",
            animate: antecedentAgreement.animacy === "animate" || antecedentAgreement.animate === true
          });
          const clause = await realizeStructure(relativeClause.sourceClause, true);
          return such && clause ? such + ", что " + clause : null;
        }
        const objectFrame = relativeClause.kind === "relative-object" && relativeClause.complementIndex >= 0
          ? relativeClause.predicate.verb.complements[relativeClause.complementIndex] : null;
        const rp = relativeClause.relativePronoun;
        const lemma = rp?.lemma || "который";
        const relativeCase = rp?.preposition?.grammaticalCase || objectFrame?.case || relativeClause.relativeCase || "nominative";
        const sentenceRelativeForms={nominative:"что",genitive:"чего",dative:"чему",accusative:"что",instrumental:"чем",prepositional:"чём"};
        const antecedentNumber=antecedentAgreement.number||"singular";
        const antecedentGender=antecedentNumber==="plural"?"plural":antecedentAgreement.gender||"masculine";
        const antecedentAnimate=antecedentAgreement.animacy==="animate"||antecedentAgreement.animate===true;
        const relativeForms={
          masculine:{nominative:"который",genitive:"которого",dative:"которому",accusative:antecedentAnimate?"которого":"который",instrumental:"которым",prepositional:"котором"},
          feminine:{nominative:"которая",genitive:"которой",dative:"которой",accusative:"которую",instrumental:"которой",prepositional:"которой"},
          neuter:{nominative:"которое",genitive:"которого",dative:"которому",accusative:"которое",instrumental:"которым",prepositional:"котором"},
          plural:{nominative:"которые",genitive:"которых",dative:"которым",accusative:antecedentAnimate?"которых":"которые",instrumental:"которыми",prepositional:"которых"}
        };
        const pronoun=relativeClause.kind==="relative-adverbial"
          ? relativeClause.adverb
          : antecedentAgreement.antecedentType==="sentence"
            ? sentenceRelativeForms[relativeCase]||null
            : await getMorphology()?.inflect?.(lemma,{
              partOfSpeech:"adjective",case:relativeCase,number:antecedentNumber,
              gender:antecedentAgreement.gender||"masculine",animate:antecedentAnimate
            })||relativeForms[antecedentGender]?.[relativeCase]||null;
        if (!pronoun) return null;
        let relativePrefix = "";
        if (rp?.prefix && rp?.preposition) {
          const prefix = await grammar.realizeNP(rp.prefix, antecedentAgreement.case || "nominative");
          if (!prefix) return null;
          relativePrefix = [prefix, rp.preposition.text, pronoun].join(" ");
        } else if (relativeClause.preposition) {
          relativePrefix = relativeClause.preposition + " " + pronoun;
        } else {
          relativePrefix = pronoun;
        }
        const subject = relativeClause.kind === "relative-subject"
          ? relativePrefix : await grammar.realizeNP(relativeClause.subject, "nominative");
        if (!subject) return null;
        const agreement = relativeClause.kind === "relative-subject" ? antecedentAgreement : relativeClause.subject.agreement;
        const predicateStructure = relativeClause.kind === "relative-object" && relativeClause.complementIndex >= 0
          ? { ...relativeClause.predicate, complements: relativeClause.predicate.complements.map((item, index) => index === relativeClause.complementIndex ? null : item) }
          : relativeClause.predicate;
        const predicate = await realizeVerbPhrase(predicateStructure, agreement);
        if (!predicate) return null;
        if (relativeClause.kind === "relative-subject") return [relativePrefix, predicate].filter(Boolean).join(" ");
        return [relativePrefix, subject, predicate].filter(Boolean).join(" ");
      }
    
      function inheritClauseFeatures(predicate, clauseFeatures, grammar) {
        if (!clauseFeatures) return predicate;
        if (predicate?.category === "VP") {
          const features = grammar.mergeFeatures
            ? grammar.mergeFeatures(predicate.features, clauseFeatures)
            : { ...(predicate.features || {}), ...clauseFeatures };
          return features ? { ...predicate, features } : null;
        }
        if (predicate?.category === "ConjVP") {
          const members = predicate.members.map(member => inheritClauseFeatures(member, clauseFeatures, grammar));
          return members.some(member => !member) ? null : { ...predicate, members };
        }
        return predicate;
      }
    
      function prepareAdverbialClause(adverbial) {
        const subordinate = adverbial?.sentence;
        if (!subordinate || adverbial.conjunction !== "если бы") return subordinate;
        const clause = subordinate.clause;
        if (!clause) return null;
        const grammar = getGrammar();
        const features = grammar.mergeFeatures ? grammar.mergeFeatures(clause.features, { mood: "indicative", tense: "past" }) : { ...(clause.features || {}), mood: "indicative", tense: "past" };
        if (!features) return null;
        const predicate = clause.predicate?.category === "VP"
          ? { ...clause.predicate, features: grammar.mergeFeatures ? grammar.mergeFeatures(clause.predicate.features, { mood: "indicative", tense: "past" }) : { ...(clause.predicate.features || {}), mood: "indicative", tense: "past" } }
          : clause.predicate;
        if (clause.predicate?.category === "VP" && !predicate.features) return null;
        return { ...subordinate, clause: { ...clause, features, predicate } };
      }
      async function realizeAdverbialClause(adverbial) {
        const sentence = await realizeStructure(prepareAdverbialClause(adverbial), true);
        return sentence ? [adverbial.conjunction, sentence].filter(Boolean).join(" ") : null;
      }

    return Object.freeze({realizeAP,realizeAdAdjective,realizeAdverb,realizeGerund,realizeParticiple,realizeRelativeClause,inheritClauseFeatures,prepareAdverbialClause,realizeAdverbialClause});
  }
  root.SyntaxPhraseRealizer=Object.freeze({create:createSyntaxPhraseRealizer});
})();
