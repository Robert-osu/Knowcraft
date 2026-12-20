(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  }

  function agreementFor(concept, lexicalEntry) {
    const grammar = concept?.grammar || {};
    return {
      person: 3,
      number: grammar.number || "singular",
      gender: grammar.gender || lexicalEntry?.gender || "masculine"
    };
  }

  async function resolveLexeme(surface) {
    const morphology = root.morphologyEngine;
    if (typeof morphology?.getLexicalEntry !== "function") return null;
    let entry = await morphology.getLexicalEntry(surface);
    if (entry) return entry;
    if (typeof morphology.analyzeWord !== "function") return null;
    const readings = await morphology.analyzeWord(surface);
    const candidates = readings.filter(item =>
      ["noun", "adjective"].includes(item.partOfSpeech)
    );
    const lemmas = [...new Set(candidates.map(item => item.lemma))];
    if (lemmas.length !== 1) return null;
    return morphology.getLexicalEntry(lemmas[0]);
  }

  async function realizeConcept(concept, grammaticalCase = "nominative") {
    if (!concept || typeof concept !== "object") return null;
    const morphology = root.morphologyEngine;
    if (concept.phrase && Array.isArray(concept.phrase)) {
      return morphology?.realizePhrase
        ? morphology.realizePhrase(concept.phrase)
        : null;
    }

    const grammar = concept.grammar || {};
    if (grammar.lemma) {
      const phrase = await morphology?.realizePhrase?.([{
        lemma: grammar.lemma,
        partOfSpeech: grammar.partOfSpeech || "noun",
        features: {
          case: grammaticalCase,
          number: grammar.number || "singular",
          gender: grammar.gender,
          animate: grammar.animate
        }
      }]);
      return phrase ? {
        text: phrase,
        agreement: agreementFor(concept, await morphology.getLexicalEntry(grammar.lemma))
      } : null;
    }

    const name = String(concept.name || concept.label || "").trim();
    if (!name) return null;
    const tokens = name.split(/\s+/u);
    const entries = await Promise.all(tokens.map(resolveLexeme));
    let headIndex = -1;
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (entries[index]?.partOfSpeech === "noun") {
        headIndex = index;
        break;
      }
    }

    if (headIndex < 0) {
      if (grammaticalCase !== "nominative") return null;
      return {
        text: name,
        agreement: agreementFor(concept, null)
      };
    }

    const head = entries[headIndex];
    const number = grammar.number || "singular";
    const parts = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const entry = entries[index];
      if (!entry) {
        if (grammaticalCase !== "nominative") return null;
        parts.push({ lemma: tokens[index], partOfSpeech: "other" });
        continue;
      }
      if (entry.partOfSpeech === "adjective" && index < headIndex) {
        parts.push({
          lemma: entry.lemma,
          partOfSpeech: "adjective",
          agreeWith: headIndex,
          features: { case: grammaticalCase, number, gender: head.gender || "masculine" }
        });
      } else if (index === headIndex) {
        parts.push({
          lemma: entry.lemma,
          partOfSpeech: "noun",
          features: {
            case: grammaticalCase,
            number,
            animate: Boolean(head.animate)
          }
        });
      } else {
        if (grammaticalCase !== "nominative") return null;
        parts.push({ lemma: tokens[index], partOfSpeech: "other" });
      }
    }
    const text = await morphology?.realizePhrase?.(parts);
    if (!text) return null;
    return { text, agreement: agreementFor(concept, head) };
  }

  function applyCase(spec, grammaticalCase) {
    if (!spec || !grammaticalCase) return spec;
    if (Array.isArray(spec.parts)) {
      return {
        ...spec,
        parts: spec.parts.map(part => part?.partOfSpeech === "noun"
          ? { ...part, features: { ...(part.features || {}), case: grammaticalCase } }
          : part)
      };
    }
    if (spec.head) {
      return { ...spec, head: { ...spec.head, grammaticalCase } };
    }
    return spec;
  }

  async function loadRelationConfig() {
    if (typeof root.loadRelationSemantics !== "function") return null;
    return root.loadRelationSemantics();
  }

  async function buildSentencePlan(input, relationConfig) {
    if (!input || typeof input !== "object") return null;
    const relation = relationConfig?.relations?.[input.predicate];
    const syntax = relation?.syntax;
    if (!syntax) return null;

    if (syntax.kind === "copula") {
      return {
        subject: input.subject,
        predicate: input.object,
        copula: "dash",
        punctuation: input.punctuation || "."
      };
    }

    if (syntax.kind !== "verb" || !syntax.verbLemma || !input.object) return null;
    const object = applyCase(input.object, syntax.objectCase);
    const complements = [...(input.complements || [])];
    if (syntax.objectPreposition) {
      if (!object || typeof object !== "object") return null;
      object.preposition = syntax.objectPreposition;
    }
    return {
      subject: input.subject,
      verb: { lemma: syntax.verbLemma, tense: input.tense || "present" },
      object,
      complements,
      negation: input.polarity === "negative",
      punctuation: input.punctuation || "."
    };
  }

  async function realizeRelation(input, options = {}) {
    const relationConfig = options.relationSemantics || await loadRelationConfig();
    const relationSyntax = relationConfig?.relations?.[input?.predicate]?.syntax;
    if (!relationSyntax) return null;
    if (relationSyntax.objectCase && input.object?.parts) {
      const morphology = root.morphologyEngine;
      for (const part of input.object.parts) {
        if (part?.partOfSpeech !== "noun") continue;
        const entry = await morphology?.getLexicalEntry?.(part.lemma);
        if (!entry) return null;
      }
    }
    if (relationSyntax.objectCase && input.object?.text
      && input.object.grammaticalCase !== relationSyntax.objectCase) return null;
    const plan = await buildSentencePlan(input, relationConfig);
    if (!plan) return null;
    return root.syntaxGenerator?.realizeSentence?.(plan) || null;
  }

  async function realizeMeaning(meaning, options = {}) {
    if (!meaning || !Array.isArray(meaning.relations) || !meaning.relations.length) return null;
    const ontology = options.ontology || await root.loadGameOntology?.();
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
      const definition = relationConfig.relations?.[relation.relationType]?.syntax;
      if (!definition) continue;
      const subjectConcept = mentions.get(relation.subjectConceptId)
        || ontologyConcepts.get(relation.subjectConceptId);
      const objectConcept = mentions.get(relation.objectConceptId)
        || ontologyConcepts.get(relation.objectConceptId);
      if (!subjectConcept || !objectConcept) continue;

      const subjectResult = await realizeConcept(subjectConcept, "nominative");
      const objectCase = definition.objectCase || "nominative";
      const objectResult = await realizeConcept(objectConcept, objectCase);
      if (!subjectResult || !objectResult) continue;

      const sentence = await realizeRelation({
        predicate: relation.relationType,
        subject: {
          text: subjectResult.text,
          agreement: subjectResult.agreement
        },
        object: { text: objectResult.text, grammaticalCase: objectCase },
        polarity: relation.polarity,
        punctuation: "."
      });
      if (!sentence) continue;
      sentences.push(sentence);
      sentenceSubjects.push({ id: relation.subjectConceptId, text: subjectResult.text });
      usedRelations.push(relation);
    }

    if (!sentences.length) return null;
    const sameSubject = sentenceSubjects.every(item =>
      item.id === sentenceSubjects[0].id && normalize(item.text) === normalize(sentenceSubjects[0].text)
    );
    let text;
    if (sameSubject && sentences.length > 1) {
      const subjectText = sentenceSubjects[0].text;
      const clauses = sentences.map((sentence, index) => {
        const prefixLength = sentenceSubjects[index].text.length;
        return sentence.slice(prefixLength).trim().replace(/[.!?]+$/u, "");
      }).filter(Boolean);
      const first = sentences[0].slice(0, subjectText.length + clauses[0].length).replace(/[.!?]+$/u, "");
      const tail = clauses.slice(1);
      const coordinated = tail.length === 1 ? tail[0]
        : tail.slice(0, -1).join(", ") + " и " + tail[tail.length - 1];
      text = first + ", " + coordinated + ".";
    } else {
      text = sentences.join(" ");
    }
    return {
      text,
      generated: true,
      generationMethod: "semantic-relation-to-sentence",
      usedRelations,
      validation: {
        status: "semantic-roles-realized",
        realizedRelations: sentences.length,
        skippedRelations: meaning.relations.length - sentences.length
      }
    };
  }

  root.utterancePlanner = Object.freeze({
    buildSentencePlan,
    realizeRelation,
    realizeMeaning,
    realizeConcept
  });
})();
