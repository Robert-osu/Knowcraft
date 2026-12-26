/*
 * Реализация отношений и comparison propositions.
 * Преобразует relation metadata в GF/RGL sentence plans и surface text,
 * используя существующие syntax/grammar constructors.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createUtteranceRelationRealizer({russianGrammar,morphologyEngine=null,syntaxGenerator=null,loadRelationSemantics,loadGameOntology,toNP,normalize}={}) {
    if(!russianGrammar||typeof russianGrammar.mkS!=="function"
      ||typeof toNP!=="function"||typeof normalize!=="function"
      ||typeof loadRelationSemantics!=="function"||typeof loadGameOntology!=="function") throw new Error("Utterance relation realizer dependencies are incomplete.");

      async function loadRelationConfig() {
        if (typeof loadRelationSemantics !== "function") return null;
        return loadRelationSemantics();
      }
    
      async function buildSentencePlan(input, relationConfig, options = {}) {
        const diagnose = (stage, reason, details = {}) => {
          if (options.diagnostic && typeof options.diagnostic === "object") {
            Object.assign(options.diagnostic, { stage, reason, predicate: input?.predicate || null, ...details });
          }
          return null;
        };
        if (!input || typeof input !== "object") return diagnose("relation-input", "missing-or-invalid-relation-input");
        const grammar = russianGrammar;
        const syntax = relationConfig?.relations?.[input.predicate]?.syntax;
        if (!grammar) return diagnose("relation-grammar", "russian-grammar-unavailable");
        if (!syntax) return diagnose("relation-semantics", "relation-syntax-not-configured");
    
        const subjectCase = syntax.kind === "relational-noun"
          ? (syntax.subjectCase || "genitive") : "nominative";
        const subject = await toNP(input.subject, subjectCase);
        if (!subject) return diagnose("subject-noun-phrase", "subject-np-realization-failed", {
          subjectId: input.subject?.id || null,
          subjectName: input.subject?.name || null,
          grammaticalCase: subjectCase
        });
    
        if (syntax.kind === "copula") {
          const complement = await toNP(input.object, "nominative");
          if (!complement) return diagnose("object-noun-phrase", "object-np-realization-failed", {
            objectId: input.object?.id || null,
            objectName: input.object?.name || null,
            grammaticalCase: "nominative"
          });
          const clause = grammar.mkCl(subject, grammar.mkComp(complement, { copula: "dash" }), {
            punctuation: input.punctuation || "."
          });
          if (!clause) return diagnose("copula-clause", "copula-clause-construction-failed");
          const sentence = grammar.mkS(clause);
          return sentence || diagnose("sentence-structure", "sentence-structure-construction-failed");
        }
    
        if (syntax.kind === "relational-noun") {
          const complement = await toNP(input.object, "nominative");
          const nounEntry = await morphologyEngine?.getLexicalEntry?.(syntax.nounLemma);
          if (!complement) return diagnose("object-noun-phrase", "relational-object-np-realization-failed");
          if (nounEntry?.partOfSpeech !== "noun") return diagnose("relational-noun", "relational-noun-lexeme-unavailable", {
            nounLemma: syntax.nounLemma || null
          });
          const relationalNoun = grammar.mkN2(
            grammar.mkN(nounEntry.lemma, nounEntry),
            { case: syntax.subjectCase || "genitive", role: "described-entity" }
          );
          const relationalCN = grammar.mkComplN2(relationalNoun, subject);
          const nominalSubject = grammar.mkNP(relationalCN, { grammaticalCase: "nominative" });
          if (!nominalSubject) return diagnose("relational-subject", "relational-subject-construction-failed");
          const clause = grammar.mkCl(nominalSubject, grammar.mkComp(complement, { copula: "dash" }), {
            punctuation: input.punctuation || "."
          });
          if (!clause) return diagnose("relational-clause", "relational-clause-construction-failed");
          const sentence = grammar.mkS(clause);
          return sentence || diagnose("sentence-structure", "sentence-structure-construction-failed");
        }
    
        if (syntax.kind !== "verb" || !syntax.verbLemma) return diagnose("relation-syntax", "unsupported-relation-syntax-kind", {
          syntaxKind: syntax.kind || null
        });
        const verb = options.verb || await grammar.getVerb(syntax.verbLemma);
        if (!verb) return diagnose("relation-verb", "relation-verb-unavailable", {
          verbLemma: syntax.verbLemma
        });
        const supplied = Array.isArray(input.arguments)
          ? input.arguments
          : [input.object, ...(input.argumentsAfterObject || [])];
        const complements = [];
        for (let index = 0; index < verb.complements.length; index += 1) {
          const frame = verb.complements[index];
          const np = await toNP(supplied[index], frame.case);
          if (!np) return diagnose("relation-complement", "relation-complement-np-realization-failed", {
            complementIndex: index,
            grammaticalCase: frame.case || null,
            role: frame.role || null
          });
          complements.push(np);
        }
        const adverbials = (input.adverbials || []).map(value =>
          typeof value === "string" ? grammar.mkAdv(value) : value
        ).filter(Boolean);
        const vp = grammar.mkVP(verb, complements, {
          tense: input.tense || "present",
          mood: input.mood || "indicative",
          polarity: input.polarity || "positive",
          adverbials,
          postModifiers: input.complements || []
        });
        if (!vp) return diagnose("verb-phrase", "relation-vp-construction-failed");
        const clause = grammar.mkCl(subject, vp, { punctuation: input.punctuation || "." });
        if (!clause) return diagnose("relation-clause", "relation-clause-construction-failed");
        const sentence = grammar.mkS(clause);
        return sentence || diagnose("sentence-structure", "sentence-structure-construction-failed");
      }
    
      async function realizeRelation(input, options = {}) {
        const relationConfig = options.relationSemantics || await loadRelationConfig();
        const structure = await buildSentencePlan(input, relationConfig, options);
        if (!structure) return null;
        return syntaxGenerator?.realizeStructure?.(structure) || null;
      }
    
      async function realizeMeaning(meaning, options = {}) {
        if (!meaning || !Array.isArray(meaning.relations) || !meaning.relations.length) return null;
        const ontology = options.ontology || await loadGameOntology?.();
        const ontologyConcepts = new Map((ontology?.concepts || []).map(item => [item.id, item]));
        const mentions = new Map();
        for (const concept of [...(meaning.entities || []), ...(meaning.concepts || [])]) {
          if (concept?.conceptId) mentions.set(concept.conceptId, concept);
          else if (concept?.id) mentions.set(concept.id, concept);
        }
        const relationConfig = options.relationSemantics || await loadRelationConfig();
        if (!relationConfig) return null;
    
        const sentences = [];
        const sentenceSubjects = [];
        const usedRelations = [];
        for (const relation of meaning.relations) {
          const syntax = relationConfig.relations?.[relation.relationType]?.syntax;
          if (!syntax) continue;
          const subjectId = relation.subjectConceptId;
          const objectId = relation.objectConceptId;
          const subjectMention = mentions.get(subjectId);
          const objectMention = mentions.get(objectId);
          const subjectOntology = ontologyConcepts.get(subjectId);
          const objectOntology = ontologyConcepts.get(objectId);
          const subjectConcept = subjectMention && subjectOntology
            ? { ...subjectOntology, ...subjectMention } : subjectMention || subjectOntology;
          const objectConcept = objectMention && objectOntology
            ? { ...objectOntology, ...objectMention } : objectMention || objectOntology;
          if (!subjectConcept || !objectConcept) continue;
    
          let subjectCase = "nominative";
          let objectCase = "nominative";
          if (syntax.kind === "verb") {
            const verb = await russianGrammar?.getVerb?.(syntax.verbLemma);
            if (!verb || verb.complements.length !== 1) continue;
            objectCase = verb.complements[0].case;
          } else if (syntax.kind === "relational-noun") {
            subjectCase = syntax.subjectCase || "genitive";
          }
          const subject = await realizeConcept(subjectConcept, subjectCase);
          const object = await realizeConcept(objectConcept, objectCase);
          if (!subject || !object) continue;
    
          const sentence = await realizeRelation({
            predicate: relation.relationType,
            subject,
            object,
            polarity: relation.polarity,
            punctuation: "."
          }, { relationSemantics: relationConfig });
          if (!sentence) continue;
          sentences.push(sentence);
          sentenceSubjects.push({ id: relation.subjectConceptId });
          usedRelations.push(relation);
        }
    
        if (!sentences.length) return null;
        const sameSubject = sentenceSubjects.every(item => item.id === sentenceSubjects[0].id);
        let text;
        if (sameSubject && sentences.length > 1) {
          const subjectName = String(
            mentions.get(sentenceSubjects[0].id)?.name
            || ontologyConcepts.get(sentenceSubjects[0].id)?.name
            || ""
          ).trim();
          if (subjectName && sentences.every(sentence => sentence.startsWith(subjectName))) {
            const clauses = sentences.map(sentence =>
              sentence.slice(subjectName.length).trim().replace(/[.!?]+$/u, "")
            ).filter(Boolean);
            const first = clauses.shift();
            const coordinated = clauses.length === 1 ? clauses[0]
              : clauses.slice(0, -1).join(", ") + " и " + clauses[clauses.length - 1];
            text = subjectName + " " + first + (coordinated ? ", " + coordinated : "") + ".";
          } else {
            text = sentences.join(" ");
          }
        } else {
          text = sentences.join(" ");
        }
        return {
          text,
          generated: true,
          generationMethod: "gf-inspired-russian-syntax",
          usedRelations,
          validation: {
            status: "typed-syntax-realized",
            realizedRelations: sentences.length,
            skippedRelations: meaning.relations.length - sentences.length
          }
        };
      }
    
      async function realizeComparisonProperty(item, entities, both) {
        const grammar = russianGrammar;
        const morphology = morphologyEngine;
        if (!grammar || !morphology || !item?.key || typeof item.value !== "boolean" && item.leftValue == null) return null;
        const concepts = both ? [entities.left, entities.right] : [entities.current];
        const realizeEntityNP = async (concept, grammaticalCase) => realizeConcept({
          id: concept.id, name: concept.name, number: "singular"
        }, grammaticalCase);
        const combine = phrases => phrases.length === 1 ? phrases[0] : grammar.mkConjNP(phrases, "и");
        const makeSentence = async (value, targetConcepts = concepts) => {
          const nounCase = item.key === "properties.occupiesCell" ? "nominative" : "accusative";
          const phrases = [];
          for (const concept of targetConcepts) {
            const phrase = await realizeEntityNP(concept, nounCase);
            if (!phrase) return null;
            phrases.push(phrase);
          }
          const entityPhrase = combine(phrases);
          if (!entityPhrase) return null;
    
          if (item.key === "properties.occupiesCell") {
            const cell = await realizeConcept({
              name: "клетка", number: targetConcepts.length > 1 ? "plural" : "singular"
            }, "accusative");
            const verb = await grammar.getVerb("занимать");
            if (!cell || !verb) return null;
            const vp = grammar.mkVP(verb, [cell], { polarity: value ? "positive" : "negative" });
            const clause = vp && grammar.mkCl(entityPhrase, vp);
            return clause ? grammar.mkS(clause) : null;
          }
    
          if (item.key === "properties.minable") {
            const verb = await grammar.getVerb("добывать");
            const action = verb && grammar.mkVP(verb, [entityPhrase]);
            const modal = action && grammar.mkModalVP(value ? "можно" : "нельзя", action);
            const clause = modal && grammar.mkImpersCl(modal);
            return clause ? grammar.mkS(clause) : null;
          }
    
          if (item.key === "properties.passable") {
            const entry = await morphology.getLexicalEntry?.("идти", "verb");
            const verb = entry && grammar.mkV(entry.lemma, { ...entry, aspect: entry.paradigm?.verb?.aspect || entry.aspect });
            const action = verb && grammar.mkVP(verb, []);
            const preposition = grammar.mkPrep("через", "accusative");
            const phrase = preposition && grammar.mkPrepNP(preposition, entityPhrase);
            const modal = action && grammar.mkModalVP(value ? "можно" : "нельзя", action);
            const modifiedModal = modal && phrase ? { ...modal, adverbials: Object.freeze([phrase]) } : null;
            const clause = modifiedModal && grammar.mkImpersCl(modifiedModal);
            return clause ? grammar.mkS(clause) : null;
          }
          return null;
        };
    
        if (both) return makeSentence(item.value);
        return makeSentence(item.value, [entities.current]);
      }
    
      async function realizeConceptComparison(plan) {
        if (plan?.type !== "concept-comparison" || !plan.entities?.left?.name || !plan.entities?.right?.name) return null;
        const grammar = russianGrammar;
        const syntax = syntaxGenerator;
        if (!grammar || !syntax) return null;
        const entities = plan.entities;
        const realizeGroup = async (items, both) => {
          const structures = [];
          for (const item of items || []) {
            if (both) {
              const structure = await realizeComparisonProperty(item, entities, true);
              if (!structure) return null;
              structures.push(structure);
            } else {
              const left = await realizeComparisonProperty({
                ...item, value: item.leftValue
              }, { left: entities.left, right: entities.right, current: entities.left }, false);
              const right = await realizeComparisonProperty({
                ...item, value: item.rightValue
              }, { left: entities.left, right: entities.right, current: entities.right }, false);
              if (!left || !right) return null;
              structures.push(left, right);
            }
          }
          if (!structures.length) return "";
          const combined = structures.length === 1 ? structures[0] : grammar.mkConjS(structures, "и");
          return combined ? syntax.realizeStructure(combined) : null;
        };
    
        const shared = await realizeGroup(plan.shared || [], true);
        if (shared == null) return null;
        const differences = await realizeGroup(plan.different || [], false);
        if (differences == null) return null;
        const parts = [];
        if (shared) parts.push("Общее: " + shared.replace(/[.!?]+$/u, "") + ".");
        if (differences) parts.push("Различия: " + differences.replace(/[.!?]+$/u, "") + ".");
        if (!differences) parts.push("Подтверждённых различий по известным свойствам пока нет.");
        if ((plan.unknown || []).length) parts.push("По некоторым другим свойствам данных недостаточно для сравнения.");
        if (!shared && !differences) return null;
        return {
          text: entities.left.name + " и " + entities.right.name + ". " + parts.join(" "),
          knownParts: (plan.shared || []).length + (plan.different || []).length,
          unknownParts: (plan.unknown || []).length ? 1 : 0,
          partial: (plan.unknown || []).length > 0,
          realization: "gf-rgl-typed-concept-comparison"
        };
      }
    

    return Object.freeze({buildSentencePlan,realizeRelation,realizeMeaning,realizeConceptComparison});
  }
  root.UtteranceRelationRealizer=Object.freeze({create:createUtteranceRelationRealizer});
})();
