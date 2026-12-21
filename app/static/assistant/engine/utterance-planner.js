(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  }

  async function resolveLexeme(surface) {
    const morphology = root.morphologyEngine;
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
    const grammar = root.russianGrammar;
    if (!grammar || grammaticalCase !== "nominative") return null;
    return grammar.mkNP({
      text: String(text || "").trim(),
      grammaticalCase: "nominative",
      agreement: {
        person: agreement.person || 3,
        number: agreement.number || "singular",
        gender: agreement.gender || "masculine"
      }
    });
  }

  async function realizeConcept(concept, grammaticalCase = "nominative") {
    if (!concept || typeof concept !== "object") return null;
    const grammar = root.russianGrammar;
    const morphology = root.morphologyEngine;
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
          const adjective = await resolveLexeme(modifier.lemma || modifier);
          if (adjective?.entry?.partOfSpeech !== "adjective") return null;
          modifiers.push(grammar.mkA(adjective.entry.lemma));
        }
        const cn = grammar.mkCN(head, modifiers);
        return grammar.mkNP(cn, {
          grammaticalCase,
          number: descriptor.number || concept.number || "singular",
          agreement: concept.agreement || {}
        });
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
    const number = descriptor.number || concept.number || inferredNumber || "singular";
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
      return root.russianGrammar.mkNP(value, { grammaticalCase, agreement: value.agreement || {} });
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
      return root.russianGrammar.mkNP({
        text,
        grammaticalCase,
        agreement: value.agreement || {}
      });
    }
    return null;
  }

  async function loadRelationConfig() {
    if (typeof root.loadRelationSemantics !== "function") return null;
    return root.loadRelationSemantics();
  }

  async function buildSentencePlan(input, relationConfig, options = {}) {
    if (!input || typeof input !== "object") return null;
    const grammar = root.russianGrammar;
    const syntax = relationConfig?.relations?.[input.predicate]?.syntax;
    if (!grammar || !syntax) return null;

    const subjectCase = syntax.kind === "relational-noun"
      ? (syntax.subjectCase || "genitive") : "nominative";
    const subject = await toNP(input.subject, subjectCase);
    if (!subject) return null;

    if (syntax.kind === "copula") {
      const complement = await toNP(input.object, "nominative");
      if (!complement) return null;
      const clause = grammar.mkCl(subject, grammar.mkComp(complement, { copula: "dash" }), {
        punctuation: input.punctuation || "."
      });
      return grammar.mkS(clause);
    }

    if (syntax.kind === "relational-noun") {
      const complement = await toNP(input.object, "nominative");
      const nounEntry = await root.morphologyEngine?.getLexicalEntry?.(syntax.nounLemma);
      if (!complement || nounEntry?.partOfSpeech !== "noun") return null;
      const relationalNoun = grammar.mkN2(
        grammar.mkN(nounEntry.lemma, nounEntry),
        { case: syntax.subjectCase || "genitive", role: "described-entity" }
      );
      const relationalCN = grammar.mkComplN2(relationalNoun, subject);
      const nominalSubject = grammar.mkNP(relationalCN, { grammaticalCase: "nominative" });
      if (!nominalSubject) return null;
      const clause = grammar.mkCl(nominalSubject, grammar.mkComp(complement, { copula: "dash" }), {
        punctuation: input.punctuation || "."
      });
      return grammar.mkS(clause);
    }

    if (syntax.kind !== "verb" || !syntax.verbLemma) return null;
    const verb = options.verb || await grammar.getVerb(syntax.verbLemma);
    if (!verb) return null;
    const supplied = Array.isArray(input.arguments)
      ? input.arguments
      : [input.object, ...(input.argumentsAfterObject || [])];
    const complements = [];
    for (let index = 0; index < verb.complements.length; index += 1) {
      const frame = verb.complements[index];
      const np = await toNP(supplied[index], frame.case);
      if (!np) return null;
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
    if (!vp) return null;
    return grammar.mkS(grammar.mkCl(subject, vp, { punctuation: input.punctuation || "." }));
  }

  async function realizeRelation(input, options = {}) {
    const relationConfig = options.relationSemantics || await loadRelationConfig();
    const structure = await buildSentencePlan(input, relationConfig, options);
    if (!structure) return null;
    return root.syntaxGenerator?.realizeStructure?.(structure) || null;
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
        const verb = await root.russianGrammar?.getVerb?.(syntax.verbLemma);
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

  async function buildCommunicativePlan(analysis, context = {}, knowledge = null) {
    const speechAct = analysis?.discourse?.speechAct;
    if (speechAct !== "Greeting") return null;
    const tokens = analysis?.lexical?.tokens || [];
    if (tokens.length !== 1) return null;
    const incoming = tokens[0].candidates?.find(candidate => candidate.partOfSpeech === "interjection");
    if (!incoming) return null;

    const morphology = root.morphologyEngine;
    const grammar = root.russianGrammar;
    const adapter = root.gfRglAdapter;
    if (typeof morphology?.getLexicalEntries !== "function" || !grammar || !adapter) return null;

    const incomingLexical = await morphology.getLexicalEntry(incoming.lemma, "interjection");
    const register = incomingLexical?.communicative?.register || "informal";
    const graphFacts = knowledge?.registry?.facts || [];
    const verifiedProperty = key => graphFacts.find(fact =>
      fact.key === "properties." + key
      && fact.verification?.status === "verified"
    );
    const greetingCapability = verifiedProperty("responds_to_greetings");
    const conversationCapability = verifiedProperty("supports_general_conversation");
    const greetingTone = verifiedProperty("greeting_tone");
    const communicativeEvidence = [
      greetingCapability,
      conversationCapability,
      greetingTone
    ].filter(Boolean).map(fact => ({
      factId: fact.id,
      key: fact.key,
      value: fact.value,
      sourceEntryId: fact.source?.entryId || null
    }));
    const candidates = await morphology.getLexicalEntries({
      partOfSpeech: "interjection",
      responseAct: "reciprocal-greeting",
      register
    });
    if (!candidates.length) return null;

    // Select response content independently from the incoming lexical item.
    const alternatives = candidates.filter(candidate => candidate.lemma !== incoming.lemma);
    const selected = (alternatives.length ? alternatives : candidates)
      .slice()
      .sort((left, right) => left.lemma.localeCompare(right.lemma, "ru"))[0];
    const surface = selected.paradigm?.interjection?.forms?.[0] || selected.lemma;
    const interjection = grammar.mkInterj(surface);
    const utterance = interjection && adapter.construct("UttInterj", interjection);
    if (!utterance?.ok) return null;

    return {
      schema: "knowcraft.communicative-plan",
      version: 2,
      communicativeGoal: "maintain-social-contact",
      responseAct: "reciprocal-greeting",
      sourceSpeechAct: speechAct,
      context: {
        hasDialogueHistory: Boolean(context?.lastAssistant || context?.recent?.some(turn => turn.role === "assistant")),
        topic: context?.topic || null,
        previousAssistantAct: context?.lastAssistant?.act || null
      },
      content: {
        kind: "lexical-discourse-act",
        category: "interjection",
        lemma: selected.lemma,
        register,
        source: "communicative-lexicon",
        independentOfInput: selected.lemma !== incoming.lemma,
        interactionPolicy: {
          greetingTone: greetingTone?.value || null,
          generalConversationSupported: conversationCapability?.value === true
        },
        grounding: {
          status: greetingCapability?.value === true ? "verified" : "not-available",
          evidence: communicativeEvidence
        }
      },
      utterance: utterance.value,
      realization: {
        method: "gf-rgl-structured-utterance",
        status: "planned"
      }
    };
  }

  async function realizeCommunicativePlan(plan) {
    if (plan?.schema !== "knowcraft.communicative-plan" || !plan.utterance) return null;
    const realized = await root.syntaxGenerator?.realizeStructure?.(plan.utterance);
    if (!realized) return null;
    const text = String(realized).trim();
    if (!text) return null;
    return {
      text: text.charAt(0).toLocaleUpperCase("ru") + text.slice(1).replace(/[.!?]+$/u, "") + "!",
      generated: true,
      generationMethod: "gf-rgl-communicative-content-selection",
      communicativePlan: plan
    };
  }

  root.utterancePlanner = Object.freeze({
    buildSentencePlan,
    realizeRelation,
    realizeMeaning,
    realizeConcept,
    buildCommunicativePlan,
    realizeCommunicativePlan
  });
})();