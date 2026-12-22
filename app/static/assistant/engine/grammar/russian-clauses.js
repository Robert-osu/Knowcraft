(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createRussianGrammarClauses = function createRussianGrammarClauses({ node, normalize }) {
      const SUBORDINATORS = new Set([
        "когда", "пока", "прежде чем", "перед тем как", "до того как",
        "после того как", "как только", "едва", "в то время как",
        "потому что", "так как", "поскольку", "ибо", "если", "если бы", "хотя",
        "несмотря на то что", "пусть", "пускай", "чтобы", "для того чтобы",
        "как будто", "будто", "словно", "так что", "настолько что", "столько что",
        "до такой степени что"
      ]);
      const COMPARISON_RELATIONS = Object.freeze({
        "как будто": "similative",
        "будто": "similative",
        "словно": "similative"
      });
      const RESULT_RELATIONS = Object.freeze({
        "так что": "result",
        "настолько что": "degree-result",
        "столько что": "degree-result",
        "до такой степени что": "degree-result"
      });
      function resolveComparisonRelation(conjunction) {
        return COMPARISON_RELATIONS[normalize(conjunction)] || null;
      }
      function resolveResultRelation(conjunction) {
        return RESULT_RELATIONS[normalize(conjunction)] || null;
      }
      function interpretComparisonResultClause(adverbial, matrixFeatures) {
        if (adverbial?.category !== "AdvCl") return adverbial;
        const subordinateFeatures = adverbial.sentence?.clause?.features || {};
        if (adverbial.comparisonRelation) {
          return Object.freeze({
            ...adverbial,
            comparisonInterpretation: Object.freeze({
              relation: adverbial.comparisonRelation,
              marker: adverbial.conjunction,
              scope: "subordinate-to-matrix-proposition",
              matrixTense: matrixFeatures?.tense || "unknown",
              subordinateTense: subordinateFeatures.tense || "unknown",
              factuality: "not-inferred",
              comparisonBasis: "unspecified"
            })
          });
        }
        if (adverbial.resultRelation) {
          return Object.freeze({
            ...adverbial,
            resultInterpretation: Object.freeze({
              relation: adverbial.resultRelation,
              marker: adverbial.conjunction,
              scope: "matrix-event-to-subordinate-result",
              matrixTense: matrixFeatures?.tense || "unknown",
              subordinateTense: subordinateFeatures.tense || "unknown",
              degreeSource: adverbial.resultRelation === "degree-result" ? "explicit-marker" : "not-specified",
              causality: "result-link-not-causal-proof"
            })
          });
        }
        return adverbial;
      }
    
      const TEMPORAL_RELATIONS = Object.freeze({
        "когда": "overlap",
        "пока": "simultaneous",
        "прежде чем": "posterior",
        "перед тем как": "posterior",
        "до того как": "posterior",
        "после того как": "anterior",
        "как только": "anterior",
        "едва": "anterior",
        "в то время как": "simultaneous"
      });
      function resolveTemporalRelation(conjunction, explicitRelation = null) {
        if (explicitRelation != null) {
          return ["simultaneous", "anterior", "posterior", "overlap"].includes(explicitRelation)
            ? explicitRelation : null;
        }
        return TEMPORAL_RELATIONS[normalize(conjunction)] || null;
      }
      function mkAdvCl(conjunction, sentence, options = {}) {
        const marker=normalize(conjunction);
        if(!SUBORDINATORS.has(marker)||sentence?.category!=="S")return null;
        const temporalRelation=resolveTemporalRelation(marker,options.temporalRelation);
        if(options.temporalRelation!=null&&!temporalRelation)return null;
        const conditionType=resolveConditionalType(marker,options.conditionType);
        if(options.conditionType!=null&&!conditionType)return null;
        let subordinate=sentence;
        if(conditionType&&conditionType!=="open"&&sentence.clause){
          const clause=sentence.clause;
          const predicate=clause.predicate?{...clause.predicate,features:{...(clause.predicate.features||{}),tense:"past",mood:"indicative"}}:null;
          subordinate=node("S",{...sentence,clause:{...clause,...(predicate?{predicate}:{}),features:{...(clause.features||{}),tense:"past",mood:"indicative"}},features:{...(sentence.features||{}),tense:"past",mood:"indicative"}});
        }
        return node("AdvCl",{
          conjunction:marker,sentence:subordinate,temporalRelation,
          temporalRelationSource:options.temporalRelation?"explicit":temporalRelation?"conjunction":null,
          temporalScope:temporalRelation?"subordinate-to-matrix-event":null,
          conditionType,conditionTypeSource:options.conditionType?"explicit":conditionType?"conjunction":null,
          discourseRelation:resolveDiscourseRelation(marker),
          discourseRelationSource:resolveDiscourseRelation(marker)?"conjunction-inventory":null,
          clauseRelation:resolveClauseRelation(marker,"adverbial"),
          clauseRelationSource:resolveClauseRelation(marker,"adverbial")?"conjunction-inventory":null,
          comparisonRelation:resolveComparisonRelation(marker),resultRelation:resolveResultRelation(marker)
        });
      }

      function interpretTemporalClause(adverbial, matrixFeatures) {
        if (adverbial?.category !== "AdvCl" || !adverbial.temporalRelation) return adverbial;
        const subordinateFeatures = adverbial.sentence?.clause?.features || {};
        const relation = adverbial.temporalRelation;
        return Object.freeze({
          ...adverbial,
          temporalInterpretation: Object.freeze({
            relation, source: adverbial.temporalRelationSource || null,
            matrixTense: matrixFeatures?.tense || null,
            subordinateTense: subordinateFeatures.tense || null,
            matrixAspect: matrixFeatures?.aspect || null,
            subordinateAspect: subordinateFeatures.aspect || null,
            ordering: relation === "anterior" ? "subordinate-before-matrix"
              : relation === "posterior" ? "subordinate-after-matrix"
                : relation === "simultaneous" ? "same-time"
                  : relation === "overlap" ? "overlapping-events" : "undetermined",
            tenseAdjustment: "none"
          })
        });
      }
    
      const CLAUSE_LINKS = Object.freeze({
        "чтобы": "purpose",
        "для того чтобы": "purpose",
        "что": "content",
        "как": "manner-or-content"
      });
      function resolveClauseRelation(conjunction, context = "adverbial") {
        const marker = normalize(conjunction);
        const relation = CLAUSE_LINKS[marker] || null;
        if (!relation) return null;
        if (context === "adverbial" && relation === "content") return null;
        if (context === "complement" && relation === "purpose") return "purpose-complement";
        return relation;
      }
      function interpretPurposeClause(adverbial, matrixFeatures) {
        if (adverbial?.category !== "AdvCl" || adverbial.clauseRelation !== "purpose") return adverbial;
        const subordinateFeatures = adverbial.sentence?.clause?.features || {};
        return Object.freeze({
          ...adverbial,
          purposeInterpretation: Object.freeze({
            relation: "purpose",
            marker: adverbial.conjunction,
            scope: "subordinate-to-matrix-event",
            matrixTense: matrixFeatures?.tense || "unknown",
            subordinateMood: subordinateFeatures.mood || "unknown",
            subordinateTense: subordinateFeatures.tense || "unknown",
            goal: "intended-result-or-goal",
            automaticMoodAdjustment: "none"
          })
        });
      }
    
      const DISCOURSE_RELATIONS = Object.freeze({
        "потому что": "cause",
        "так как": "cause",
        "поскольку": "cause",
        "ибо": "cause",
        "хотя": "concession",
        "несмотря на то что": "concession",
        "пусть": "concession",
        "пускай": "concession"
      });
      function resolveDiscourseRelation(conjunction) {
        return DISCOURSE_RELATIONS[normalize(conjunction)] || null;
      }
      function interpretDiscourseClause(adverbial, matrixFeatures) {
        if (adverbial?.category !== "AdvCl" || !adverbial.discourseRelation) return adverbial;
        const subordinateFeatures = adverbial.sentence?.clause?.features || {};
        const relation = adverbial.discourseRelation;
        return Object.freeze({
          ...adverbial,
          discourseInterpretation: Object.freeze({
            relation,
            marker: adverbial.conjunction,
            source: "subordinator",
            scope: "subordinate-to-matrix-proposition",
            subordinateTense: subordinateFeatures.tense || "unknown",
            matrixTense: matrixFeatures?.tense || "unknown",
            subordinatePolarity: subordinateFeatures.polarity || "positive",
            matrixPolarity: matrixFeatures?.polarity || "positive",
            semanticRole: relation === "cause" ? "grounds-matrix-event"
              : "concedes-matrix-event",
            inference: relation === "cause" ? "supports-matrix-proposition"
              : "matrix-proposition-holds-despite-subordinate-proposition"
          })
        });
      }
    
      const CONDITIONAL_TYPES = new Set(["open", "hypothetical", "counterfactual", "unknown"]);
      function resolveConditionalType(conjunction, explicitType = null) {
        if (explicitType != null) return CONDITIONAL_TYPES.has(explicitType) ? explicitType : null;
        const marker = normalize(conjunction);
        return marker === "если бы" ? "hypothetical" : marker === "если" ? "open" : null;
      }
      function interpretConditionalClause(adverbial, matrixFeatures) {
        if (adverbial?.category !== "AdvCl" || !adverbial.conditionType) return adverbial;
        const subordinateFeatures = adverbial.sentence?.clause?.features || {};
        return Object.freeze({
          ...adverbial,
          conditionalInterpretation: Object.freeze({
            type: adverbial.conditionType,
            source: adverbial.conditionTypeSource,
            marker: adverbial.conjunction,
            protasisMood: subordinateFeatures.mood || "unknown",
            apodosisMood: matrixFeatures?.mood || "unknown",
            protasisTense: subordinateFeatures.tense || "unknown",
            apodosisTense: matrixFeatures?.tense || "unknown",
            moodAgreement: subordinateFeatures.mood && matrixFeatures?.mood
              ? subordinateFeatures.mood === matrixFeatures.mood ? "aligned" : "mixed"
              : "undetermined",
            expectedProtasis: adverbial.conditionType==="open"?Object.freeze({mood:"indicative",tense:"context-dependent"}):Object.freeze({mood:"indicative",tense:"past",...(adverbial.conjunction==="если бы"?{particle:"бы"}:{})}),
            expectedApodosis: adverbial.conditionType==="open"?Object.freeze(["indicative","imperative","conditional"]):Object.freeze(["conditional"]),
            canonicalPattern: adverbial.conditionType==="open"?(subordinateFeatures.mood&&subordinateFeatures.mood!=="indicative"?"noncanonical-protasis":"open-condition"):(matrixFeatures?.mood==="conditional"&&subordinateFeatures.tense==="past"&&subordinateFeatures.mood==="indicative"?"canonical-counterfactual":matrixFeatures?.mood?"noncanonical-apodosis":"underspecified"),
            automaticMoodAdjustment:"construction-level-protasis-past-indicative"
          })
        });
      }

      function interpretAdverbialRelation(adverbial, matrixFeatures = {}) {
        if (adverbial?.category !== "AdvCl") return adverbial;
        const relation = adverbial.discourseRelation || adverbial.clauseRelation;
        if (!["cause", "concession", "purpose"].includes(relation)) return adverbial;
        const subordinateFeatures = adverbial.sentence?.clause?.features || {};
        const expectedMoods = relation === "purpose" ? Object.freeze(["infinitive", "conditional", "indicative"])
          : relation === "cause" ? Object.freeze(["indicative", "conditional"])
            : Object.freeze(["indicative", "conditional", "imperative"]);
        const observedMood = subordinateFeatures.mood || "unknown";
        return Object.freeze({ ...adverbial, relationInterpretation: Object.freeze({
          relation, marker: adverbial.conjunction,
          source: relation === "purpose" ? "clause-link-inventory" : "discourse-link-inventory",
          scope: relation === "purpose" ? "subordinate-goal-of-matrix-event" : "subordinate-to-matrix-proposition",
          semanticDirection: relation === "cause" ? "subordinate-explains-matrix"
            : relation === "concession" ? "matrix-holds-despite-subordinate" : "subordinate-is-intended-goal-of-matrix",
          matrixTense: matrixFeatures?.tense || "unknown", subordinateTense: subordinateFeatures.tense || "unknown",
          matrixPolarity: matrixFeatures?.polarity || "positive", subordinatePolarity: subordinateFeatures.polarity || "positive",
          expectedSubordinateMoods: expectedMoods, observedSubordinateMood: observedMood,
          moodAssessment: observedMood === "unknown" ? "undetermined" : expectedMoods.includes(observedMood) ? "within-expected-range" : "context-dependent",
          factuality: "not-inferred", causality: relation === "cause" ? "relation-marked-not-independent-proof" : "not-applicable",
          automaticTenseOrMoodAdjustment: "none"
        }) });
      }
      function interpretAdverbialClause(adverbial, matrixFeatures = {}) {
        if (adverbial?.category !== "AdvCl") return adverbial;
        const interpreted = interpretComparisonResultClause(interpretPurposeClause(interpretDiscourseClause(
          interpretConditionalClause(interpretTemporalClause(adverbial, matrixFeatures), matrixFeatures), matrixFeatures
        ), matrixFeatures), matrixFeatures);
        return interpretAdverbialRelation(interpreted, matrixFeatures);
      }
    return Object.freeze({
      mkAdvCl, resolveTemporalRelation, resolveConditionalType, resolveDiscourseRelation,
      resolveClauseRelation, resolveComparisonRelation, resolveResultRelation,
      interpretAdverbialClause, interpretTemporalClause, interpretPurposeClause,
      interpretDiscourseClause, interpretConditionalClause, interpretComparisonResultClause,
      interpretAdverbialRelation
    });
  };
})();
