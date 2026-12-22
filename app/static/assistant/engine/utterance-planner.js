// TODO(audit 2026-12-21): Согласовать сквозной контракт речевого акта и реализации:
// не переносить диагностику в реплику; расширять GF/RGL-реализацию вместо длинных шаблонов.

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

  async function realizeComparisonProperty(item, entities, both) {
    const grammar = root.russianGrammar;
    const morphology = root.morphologyEngine;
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
    const grammar = root.russianGrammar;
    const syntax = root.syntaxGenerator;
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

  async function buildPropositionStructure(proposition, options = {}) {
    if (proposition?.kind !== "relation-proposition"
      || !proposition.predicate || !proposition.subject || !proposition.object) return null;
    const relationConfig = options.relationSemantics || await loadRelationConfig();
    const syntax = relationConfig?.relations?.[proposition.predicate]?.syntax;
    if (!syntax) return null;
    if (proposition.polarity === "negative" && syntax.kind !== "verb") return null;
    return buildSentencePlan({
      predicate: proposition.predicate,
      subject: proposition.subject,
      object: proposition.object,
      polarity: proposition.polarity || "positive",
      punctuation: "."
    }, relationConfig);
  }

  async function buildPropositionTreeStructure(tree, options = {}) {
    const grammar = root.russianGrammar;
    if (!tree || !grammar) return null;
    if (tree.kind === "relation-proposition") {
      return buildPropositionStructure(tree, options);
    }
    if (tree.kind === "negation-proposition") {
      if (tree.child?.kind !== "relation-proposition") return null;
      return buildPropositionStructure({ ...tree.child, polarity: "negative" }, options);
    }
    if (tree.kind === "coordination-proposition") {
      if (!["and", "or"].includes(tree.operator)
        || !Array.isArray(tree.children) || tree.children.length < 2) return null;
      const structures = [];
      for (const child of tree.children) {
        const structure = await buildPropositionTreeStructure(child, options);
        if (!structure) return null;
        structures.push(structure);
      }
      return grammar.mkConjS(structures, tree.operator === "and" ? "и" : "или");
    }
    if (tree.kind === "causal-proposition") {
      if (tree.marker !== "потому что") return null;
      const cause = await buildPropositionTreeStructure(tree.cause, options);
      const effect = await buildPropositionTreeStructure(tree.effect, options);
      if (cause?.category !== "S" || effect?.category !== "S"
        || effect.clause?.predicate?.category !== "VP") return null;
      const causeClause = grammar.mkAdvCl("потому что", cause);
      if (!causeClause) return null;
      const effectVP = effect.clause.predicate;
      const modifiedVP = grammar.mkVP(effectVP.verb, effectVP.complements, {
        tense: effectVP.tense,
        mood: effectVP.mood,
        polarity: effectVP.polarity,
        adverbials: [...(effectVP.adverbials || []), causeClause],
        postModifiers: effectVP.postModifiers || []
      });
      const clause = modifiedVP && grammar.mkCl(effect.clause.subject, modifiedVP, {
        punctuation: "."
      });
      return clause ? grammar.mkS(clause) : null;
    }
    return null;
  }

  async function realizePropositionTree(tree, plan = null) {
    const structure = await buildPropositionTreeStructure(tree);
    if (!structure) return null;
    const realized = await root.syntaxGenerator?.realizeStructure?.(structure);
    const text = String(realized || "").trim();
    if (!text) return null;
    const factIds = [];
    const collect = node => {
      if (!node || typeof node !== "object") return;
      if (node.kind === "relation-proposition" && node.factId) factIds.push(node.factId);
      if (node.kind === "causal-proposition" && node.relationFactId) factIds.push(node.relationFactId);
      if (node.kind === "negation-proposition") collect(node.child);
      if (Array.isArray(node.children)) node.children.forEach(collect);
      if (node.kind === "causal-proposition") {
        collect(node.cause);
        collect(node.effect);
      }
    };
    collect(tree);
    return {
      text: text.charAt(0).toLocaleUpperCase("ru") + text.slice(1).replace(/[.!?]+$/u, "") + ".",
      generated: true,
      generationMethod: "gf-rgl-typed-complex-proposition",
      communicativePlan: plan,
      validation: {
        status: "typed-syntax-realized",
        propositionTreeKind: tree.kind,
        factIds: [...new Set(factIds)]
      }
    };
  }

  async function realizeProposition(proposition, plan = null) {
    if (proposition?.kind === "measurement-proposition") {
      if (typeof proposition.label !== "string" || !proposition.label.trim()
        || !Number.isFinite(proposition.value)
        || typeof proposition.factId !== "string" || !proposition.factId) return null;
      const grammar = root.russianGrammar;
      const syntax = root.syntaxGenerator;
      if (!grammar || !syntax) return null;
      const subject = await realizeConcept({ name: proposition.label }, "nominative");
      const formattedValue = new Intl.NumberFormat("ru-RU", {
        maximumFractionDigits: 3
      }).format(proposition.value);
      const valueText = formattedValue + (proposition.unit ? " " + proposition.unit : "");
      const complement = fallbackNP(valueText, "nominative", {
        person: 3, number: "singular", gender: "masculine"
      });
      if (!subject || !complement) return null;
      const clause = grammar.mkCl(subject, grammar.mkComp(complement, { copula: "dash" }), {
        punctuation: "."
      });
      const structure = clause && grammar.mkS(clause);
      if (!structure) return null;
      const realized = String(await syntax.realizeStructure(structure) || "").trim();
      if (!realized) return null;
      return {
        text: realized.charAt(0).toLocaleUpperCase("ru") + realized.slice(1).replace(/[.!?]+$/u, "") + ".",
        generated: true,
        generationMethod: "gf-rgl-typed-measurement-proposition",
        communicativePlan: plan,
        validation: {
          status: "typed-syntax-realized",
          propositionKind: proposition.kind,
          label: proposition.label,
          value: proposition.value,
          unit: proposition.unit || "",
          factId: proposition.factId
        }
      };
    }
    if (proposition?.kind === "quantity-proposition") {
      if (typeof proposition.lemma !== "string" || !proposition.lemma.trim()
        || !Number.isSafeInteger(proposition.value) || proposition.value < 0
        || typeof proposition.factId !== "string" || !proposition.factId) return null;
      const countedPhrase = await root.morphologyEngine?.realizeCountedNoun?.(
        proposition.lemma,
        proposition.value,
        proposition.adjective ? { adjective: proposition.adjective } : {}
      );
      if (!countedPhrase) return null;
      return {
        text: countedPhrase.charAt(0).toLocaleUpperCase("ru") + countedPhrase.slice(1) + ".",
        generated: true,
        generationMethod: "gf-rgl-typed-quantity-proposition",
        communicativePlan: plan,
        validation: {
          status: "typed-syntax-realized",
          propositionKind: proposition.kind,
          lemma: proposition.lemma,
          value: proposition.value,
          factId: proposition.factId
        }
      };
    }
    if (proposition?.kind === "relation-proposition") {
      if (!proposition.predicate || !proposition.subject || !proposition.object) return null;
      const relationConfig = await loadRelationConfig();
      const syntax = relationConfig?.relations?.[proposition.predicate]?.syntax;
      if (!syntax || (proposition.polarity === "negative" && syntax.kind !== "verb")) return null;
      const text = await realizeRelation({
        predicate: proposition.predicate,
        subject: proposition.subject,
        object: proposition.object,
        polarity: proposition.polarity || "positive",
        punctuation: "."
      }, { relationSemantics: relationConfig });
      if (!text) return null;
      return {
        text: text.charAt(0).toLocaleUpperCase("ru") + text.slice(1).replace(/[.!?]+$/u, "") + ".",
        generated: true,
        generationMethod: "gf-rgl-typed-relation-proposition",
        communicativePlan: plan,
        dialogueResolution: plan?.context?.dialogue || null,
        validation: {
          status: "typed-syntax-realized",
          propositionKind: proposition.kind,
          predicate: proposition.predicate,
          factId: proposition.factId || null
        }
      };
    }
    if (proposition?.kind !== "verbal-proposition") return null;
    const grammar = root.russianGrammar;
    if (proposition.infinitiveComplement) {
      const fail = reason => {
        console.error("[Knowcraft utterance] infinitive action realization failed:", reason);
        return null;
      };
      const syntax = root.syntaxGenerator;
      const morphology = root.morphologyEngine;
      if (!grammar || !syntax || !morphology) return fail("missing-grammar-runtime");
      const mainVerbRecord = await grammar.getVerb(proposition.verb?.lemma);
      if (!mainVerbRecord) return fail("main-verb-not-found");
      const mainVerb = mainVerbRecord.category === "V"
        ? mainVerbRecord : mainVerbRecord.verb || mainVerbRecord;
      const recipientFrame = mainVerbRecord.complements?.find(frame =>
        frame.role === "recipient"
      ) || { case: "dative", role: "recipient" };
      const mainVV = grammar.mkV2V(mainVerb, recipientFrame);
      const suppliedRecipient = proposition.complements?.find(item => item.role === "recipient");
      const recipientValue = suppliedRecipient?.value || suppliedRecipient;
      const recipient = recipientValue
        ? await realizeConcept(recipientValue, recipientFrame.case || "dative") : null;
      if (!mainVV) return fail("main-v2v-construction-failed");
      if (!recipient) return fail("recipient-np-realization-failed");

      const action = proposition.infinitiveComplement;
      const actionVerb = await grammar.getVerb(action.verb?.lemma);
      if (!actionVerb) return fail("infinitive-verb-not-found");
      const actionFrames = Array.isArray(actionVerb.complements) ? actionVerb.complements : [];
      const actionComplements = Array.isArray(action.complements) ? action.complements : [];
      if (actionFrames.length > actionComplements.length) return fail("missing-action-valency-complement");
      const realizedComplements = [];
      for (let index = 0; index < actionFrames.length; index += 1) {
        const source = actionComplements[index];
        if (!Array.isArray(source?.phrase) || !source.phrase.length) return fail("missing-action-complement-phrase-" + index);
        const phrase = await morphology.realizePhrase?.(source.phrase);
        if (!phrase) return fail("action-complement-morphology-failed-" + index);
        const grammaticalCase = actionFrames[index].case || "accusative";
        const complement = fallbackNP(phrase, grammaticalCase, {
          person: 3, number: "singular", gender: "masculine", alreadyInflected: true
        });
        if (!complement) return fail("action-complement-np-failed-" + index);
        realizedComplements.push(complement);
      }
      const adverbials = [];
      for (const source of actionComplements.slice(actionFrames.length)) {
        if (!source.preposition || !Array.isArray(source.phrase) || !source.phrase.length) return fail("unsupported-extra-action-complement");
        const phrase = await morphology.realizePhrase?.(source.phrase);
        if (!phrase) return fail("extra-action-complement-morphology-failed");
        const grammaticalCase = source.phrase.find(part => part.features?.case)?.features.case
          || "prepositional";
        const complement = fallbackNP(phrase, grammaticalCase, {
          person: 3, number: "singular", gender: "masculine", alreadyInflected: true
        });
        const preposition = grammar.mkPrep(source.preposition, grammaticalCase);
        const pp = complement && preposition && grammar.mkPP(preposition, complement);
        if (!pp) return fail("extra-action-complement-pp-failed");
        adverbials.push(pp);
      }
      const infinitiveVP = grammar.mkVP(actionVerb, realizedComplements, {
        mood: "infinitive",
        adverbials
      });
      const subject = await realizeConcept(
        proposition.subject, proposition.subject.grammaticalCase || "nominative"
      );
      const vp = infinitiveVP && grammar.mkVP(mainVV, [recipient, infinitiveVP], {
        tense: "present",
        mood: "indicative",
        polarity: "positive"
      });
      const clause = subject && vp && grammar.mkCl(subject, vp, {
        punctuation: proposition.punctuation || "."
      });
      const structure = clause && grammar.mkS(clause);
      if (!structure) return fail("main-infinitive-clause-construction-failed");
      const realized = String(await syntax.realizeStructure(structure) || "").trim();
      if (!realized) return fail("gf-rgl-syntax-realization-failed");
      return {
        text: realized.charAt(0).toLocaleUpperCase("ru") + realized.slice(1).replace(/[.!?]+$/u, "") + ".",
        generated: true,
        generationMethod: "gf-rgl-typed-infinitive-action-proposition",
        communicativePlan: plan,
        validation: {
          status: "typed-syntax-realized",
          propositionKind: proposition.kind,
          predicate: proposition.verb.lemma,
          infinitive: action.verb.lemma,
          factId: proposition.factId || null,
          actionComplementCount: realizedComplements.length + adverbials.length
        }
      };
    }
    const syntax = root.syntaxGenerator;
    if (!grammar || !syntax || !proposition.verb?.lemma || !proposition.subject) return null;

    const verb = await grammar.getVerb(proposition.verb.lemma);
    if (!verb) return null;
    const frames = Array.isArray(verb.complements) ? verb.complements : [];
    const suppliedComplements = Array.isArray(proposition.complements)
      ? proposition.complements
      : proposition.object
        ? [proposition.object]
        : [];
    // The current typed realizer supports zero, one or two nominal complements.
    // The syntax generator attaches a valency frame's preposition to its NP;
    // verbal/clausal complements still require dedicated typed phrase builders.
    if (suppliedComplements.length !== frames.length || frames.length > 2
      || frames.some(frame => frame.category && frame.category !== "NP")) return null;

    const subjectAgreement = proposition.subject.agreement || {};
    const subject = await realizeConcept(
      proposition.subject,
      proposition.subject.grammaticalCase || "nominative"
    );
    if (!subject) return null;

    const complements = [];
    for (let index = 0; index < frames.length; index++) {
      const frame = frames[index];
      const supplied = suppliedComplements[index];
      if (!supplied) return null;
      const suppliedRole = supplied.role || null;
      if (suppliedRole && frame.role && suppliedRole !== frame.role) return null;
      const hasWrappedValue = Object.prototype.hasOwnProperty.call(supplied, "value");
      const rawValue = hasWrappedValue ? supplied.value : supplied;
      const value = typeof rawValue === "string" ? { name: rawValue } : rawValue;
      const grammaticalCase = frame.case || "accusative";
      const complement = await realizeConcept(value, grammaticalCase);
      if (!complement) return null;
      complements.push(complement);
    }

    const features = proposition.features || {};
    const vp = grammar.mkVP(verb, complements, {
      tense: features.tense || "present",
      mood: features.mood || "indicative",
      polarity: features.polarity || "positive",
      adverbials: proposition.adverbials || []
    });
    const clause = vp && grammar.mkCl(subject, vp, {
      punctuation: proposition.punctuation || "."
    });
    const structure = clause && grammar.mkS(clause);
    if (!structure) return null;
    const realized = await syntax.realizeStructure(structure);
    const text = String(realized || "").trim();
    if (!text) return null;

    return {
      text: text.charAt(0).toLocaleUpperCase("ru") + text.slice(1).replace(/[.!?]+$/u, "") + ".",
      generated: true,
      generationMethod: "gf-rgl-typed-verbal-proposition",
      communicativePlan: plan,
      validation: {
        status: "typed-syntax-realized",
        propositionKind: proposition.kind,
        predicate: proposition.verb.lemma,
        tense: features.tense || "present",
        polarity: features.polarity || "positive",
        complementCount: complements.length,
        complementRoles: frames.map(frame => frame.role || null),
        subjectAgreement
      }
    };
  }

  async function realizeCommunicativePlan(plan) {
    if (plan?.schema !== "knowcraft.communicative-content-plan") return null;
    const dialogueResolution = plan.context?.dialogue || null;
    if (plan.content?.propositionTree?.kind) {
      const realized = await realizePropositionTree(plan.content.propositionTree, plan);
      return realized ? { ...realized, dialogueResolution } : null;
    }
    if (plan.content?.proposition?.kind) {
      const realized = await realizeProposition(plan.content.proposition, plan);
      return realized ? { ...realized, dialogueResolution } : null;
    }
    const thought = plan.content?.thought;
    const discourse = plan.content?.discoursePlan;
    const inferences = Array.isArray(thought?.inferences) ? thought.inferences : [];
    const epistemicSegments = Array.isArray(discourse?.epistemicSegments)
      ? discourse.epistemicSegments : [];
    if (thought?.status === "epistemic-grounded"
      && thought.parts?.length === 0
      && inferences.length > 0
      && epistemicSegments.length === inferences.length
      && epistemicSegments.every(segment => segment.kind === "hypothesis")
      && plan.grounding?.status === "hypothesis-grounded"
      && plan.contextPolicy?.requiresUncertaintyFraming === true) {
      const realizedHypotheses = [];
      for (const segment of epistemicSegments) {
        const inference = inferences.find(item => item.id === segment.inferenceId);
        const basisFactIds = Array.isArray(inference?.basisFactIds) ? inference.basisFactIds : [];
        if (!inference || inference.status !== "hypothesis"
          || !inference.proposition
          || inference.proposition.factId !== inference.derivedFactId
          || !inference.derivedFactId
          || plan.grounding.factIds.includes(inference.derivedFactId)
          || !basisFactIds.length
          || !basisFactIds.every(id => plan.grounding.factIds.includes(id))
          || (inference.ruleFactId && !basisFactIds.includes(inference.ruleFactId))
          || !Array.isArray(segment.factIds)
          || segment.factIds.length !== basisFactIds.length
          || !segment.factIds.every(id => basisFactIds.includes(id))) return null;
        const item = await realizeProposition(inference.proposition, plan);
        if (!item?.text) return null;
        realizedHypotheses.push({
          id: inference.id,
          text: item.text,
          basisFactIds,
          derivedFactId: inference.derivedFactId
        });
      }
      const alternativeGroups = new Set(inferences
        .map(item => item.alternativeGroup).filter(Boolean));
      const areAlternatives = realizedHypotheses.length > 1
        && alternativeGroups.size === 1
        && inferences.every(item => item.alternativeGroup === [...alternativeGroups][0]);
      const intro = realizedHypotheses.length > 1
        ? areAlternatives ? "Есть несколько альтернативных гипотез: " : "Есть несколько гипотез: "
        : "Возможно, ";
      const statements = realizedHypotheses.map(item =>
        item.text.charAt(0).toLocaleLowerCase("ru") + item.text.slice(1)
      );
      const factIds = [...new Set(realizedHypotheses.flatMap(item => item.basisFactIds))];
      const verificationQuestion = (discourse?.followUpSegments || [])
        .find(item => item.kind === "verification-question"
          && typeof item.text === "string" && item.text.trim())?.text || null;
      const verificationPrompt = verificationQuestion
        ? " Для проверки нужно уточнить: " + verificationQuestion : "";
      return {
        text: intro + statements.join(" ") + verificationPrompt,
        generated: true,
        generationMethod: "gf-rgl-grounded-hypothesis-realization",
        communicativePlan: plan,
        dialogueResolution,
        validation: {
          status: "hypothesis",
          factIds,
          inferenceIds: realizedHypotheses.map(item => item.id),
          derivedFactIds: realizedHypotheses.map(item => item.derivedFactId),
          verificationQuestion
        }
      };
    }
    const conflicts = Array.isArray(thought?.conflicts) ? thought.conflicts : [];
    if (thought?.status === "epistemic-grounded"
      && thought.parts?.length === 0
      && inferences.length === 0
      && conflicts.length > 0
      && epistemicSegments.length === conflicts.length
      && epistemicSegments.every(segment => segment.kind === "conflicting-evidence")
      && plan.grounding?.status === "conflicted"
      && plan.contextPolicy?.requiresUncertaintyFraming === true
      && plan.contextPolicy?.mayPresentAsFact === false) {
      const realizedConflicts = [];
      for (const segment of epistemicSegments) {
        const conflict = conflicts.find(item => item.id === segment.conflictId);
        const claims = Array.isArray(conflict?.claims) ? conflict.claims : [];
        const conflictFactIds = Array.isArray(conflict?.factIds) ? conflict.factIds : [];
        const claimFactIds = claims.map(item => item.factId);
        const subjectIds = new Set(claims.map(item => item.proposition?.subject?.id));
        const predicates = new Set(claims.map(item => item.proposition?.predicate));
        const objectIds = new Set(claims.map(item => item.proposition?.object?.id));
        if (!conflict || claims.length < 2
          || conflictFactIds.length !== claims.length
          || claimFactIds.some(id => !conflictFactIds.includes(id))
          || conflictFactIds.some(id => !claimFactIds.includes(id))
          || subjectIds.size !== 1 || !subjectIds.has(conflict.subjectNodeId)
          || predicates.size !== 1 || !predicates.has(conflict.predicate)
          || objectIds.size < 2
          || !conflictFactIds.every(id => plan.grounding.factIds.includes(id))
          || !Array.isArray(segment.factIds)
          || segment.factIds.length !== conflictFactIds.length
          || !segment.factIds.every(id => conflictFactIds.includes(id))) return null;
        const statements = [];
        for (const claim of claims) {
          if (claim.proposition?.factId !== claim.factId) return null;
          const item = await realizeProposition(claim.proposition, plan);
          if (!item?.text) return null;
          statements.push(item.text);
        }
        realizedConflicts.push({
          id: conflict.id,
          factIds: conflictFactIds,
          statements
        });
      }
      const factIds = [...new Set(realizedConflicts.flatMap(item => item.factIds))];
      return {
        text: "Есть противоречивые сведения: "
          + realizedConflicts.flatMap(item => item.statements).join(" "),
        generated: true,
        generationMethod: "gf-rgl-grounded-conflict-realization",
        communicativePlan: plan,
        dialogueResolution,
        validation: {
          status: "conflicting",
          factIds,
          conflictIds: realizedConflicts.map(item => item.id)
        }
      };
    }
    // Follow the discourse ordering, but only for parts whose fact references
    // are present in the grounded plan. Never silently drop a segment.
    if (thought?.parts?.length && discourse?.segments?.length) {
      // Do not realize only the factual subset when the discourse plan also
      // contains hypotheses or conflicts that this surface path cannot yet
      // express. A partial utterance would silently change the epistemic claim.
      if (Array.isArray(discourse.epistemicSegments) && discourse.epistemicSegments.length) return null;
      const parts = new Map(thought.parts.map(part => [part.id, part]));
      const realized = [];
      for (const segment of discourse.segments) {
        const part = parts.get(segment.partId);
        if (!part || !part.factIds?.length
          || !part.factIds.every(id => plan.grounding?.factIds?.includes(id))
          || !segment.factIds?.every(id => part.factIds.includes(id))) return null;
        const item = await realizeProposition(part.proposition, plan);
        if (!item?.text) return null;
        realized.push(item.text);
      }
      return {
        text: realized.join(" "),
        generated: true,
        generationMethod: "gf-rgl-grounded-discourse-segments",
        communicativePlan: plan,
        dialogueResolution,
        validation: {
          status: "typed-syntax-realized",
          segmentCount: realized.length,
          factIds: [...new Set(thought.parts.flatMap(part => part.factIds))]
        }
      };
    }
    if (Array.isArray(plan.content?.propositions) && plan.content.propositions.length) {
      const realized = [];
      for (const proposition of plan.content.propositions) {
        const item = await realizeProposition(proposition, plan);
        if (!item?.text) return null;
        realized.push(item.text);
      }
      return {
        text: realized.join(" "),
        generated: true,
        generationMethod: "gf-rgl-typed-proposition-set",
        communicativePlan: plan,
        dialogueResolution,
        validation: {
          status: "typed-syntax-realized",
          propositionCount: realized.length,
          factIds: plan.content.propositions.map(item => item.factId).filter(Boolean)
        }
      };
    }
    if (plan.content?.category !== "interjection") return null;

    const morphology = root.morphologyEngine;
    const grammar = root.russianGrammar;
    const adapter = root.gfRglAdapter;
    if (!morphology || !grammar || !adapter) return null;
    const lexical = await morphology.getLexicalEntry(plan.content.lemma, "interjection");
    if (!lexical) return null;
    const forms = lexical.paradigm?.interjection?.forms || [lexical.lemma];
    const surface = forms.find(form => normalize(form) === normalize(plan.content.surface));
    if (!surface) return null;

    const interjection = grammar.mkInterj(surface);
    const utterance = interjection && adapter.construct("UttInterj", interjection);
    if (!utterance?.ok) return null;
    const realized = await root.syntaxGenerator?.realizeStructure?.(utterance.value);
    if (!realized) return null;
    const text = String(realized).trim();
    if (!text) return null;
    return {
      text: text.charAt(0).toLocaleUpperCase("ru") + text.slice(1).replace(/[.!?]+$/u, "") + "!",
      generated: true,
      generationMethod: "gf-rgl-communicative-content-selection",
      communicativePlan: plan,
      dialogueResolution
    };
  }

  root.utterancePlanner = Object.freeze({
    buildSentencePlan,
    realizeRelation,
    realizeMeaning,
    realizeConcept,
    realizeCommunicativePlan,
    realizeProposition,
    realizePropositionTree,
    realizeConceptComparison
  });
})();