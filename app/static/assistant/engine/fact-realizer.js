(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  }

  function getWords(value) {
    return normalize(value).match(/[а-яa-z]+/g) || [];
  }

  function includesAny(words, values) {
    const normalized = (Array.isArray(values) ? values : []).map(normalize).filter(Boolean);
    return words.some(word => normalized.includes(word));
  }

  async function resolveEntity(question, facts) {
    const grammar = facts.grammar || {};
    const words = getWords(question);
    const pluralForms = grammar.pluralForms || [];
    const singularForms = [facts.name, ...(grammar.forms || [])]
      .filter(form => !pluralForms.map(normalize).includes(normalize(form)));
    const singularMatch = includesAny(words, singularForms);
    const pluralMatch = includesAny(words, pluralForms);
    if (!singularMatch && !pluralMatch) return null;

    let plural = pluralMatch && !singularMatch;
    const morphology = root.morphologyEngine;
    if (typeof morphology?.analyzeWord === "function") {
      const tokens = [...String(question || "").matchAll(/[а-яё]+/giu)];
      for (let index = 0; index < tokens.length; index++) {
        const token = tokens[index];
        const readings = await morphology.analyzeWord(token[0]);
        const reading = readings.find(item => normalize(item.lemma) === normalize(facts.name) && item.partOfSpeech === "noun");
        if (!reading) continue;
        const features = reading.features || {};
        const numbers = features.numbers || (features.number ? [features.number] : []);
        if (numbers.length === 1) {
          plural = numbers[0] === "plural";
        } else if (numbers.length > 1) {
          const before = String(question).slice(0, token.index).toLocaleLowerCase("ru");
          const after = String(question).slice(token.index + token[0].length).toLocaleLowerCase("ru");
          const genitiveCue = /(?:^|\s)(?:у|около|возле|без|для|из|от|до|вокруг)\s+$/u.test(before);
          const pluralCue = /(?:^|\s)(?:через|сквозь|между|эти|все|добывать|добыть|собирать|видеть)\s+$/u.test(before)
            || /^(?:что такое|кто такие|опиши|расскажи про)\s+$/u.test(before)
            || /^\s+(?:занимают|находятся|стоят|лежат|могут|добывают|добывать|добыть|собирать|разрушают)(?=\s|[?!,.]|$)/u.test(after);
          plural = pluralCue && !genitiveCue;
        }
        break;
      }
    }
    const subject = plural ? grammar.pluralSubject : facts.subject;
    const kind = plural ? grammar.pluralKind : facts.kind;
    if (!subject || !kind) return null;

    const gender = grammar.gender;
    return {
      plural,
      lemma: grammar.lemma || facts.name,
      subject,
      kind,
      kindParts: !plural && Array.isArray(grammar.kindParts) ? grammar.kindParts : null,
      through: plural ? "через них" : gender === "f" ? "через неё" : "через него",
      object: plural ? "их" : gender === "f" ? "её" : gender === "m" || gender === "n" ? "его" : "этот объект",
      pronoun: plural ? "они" : gender === "f" ? "она" : gender === "n" ? "оно" : "он",
      occupies: plural ? "они занимают клетки" : gender === "f" ? "она занимает клетку" : "он занимает клетку",
      minableObject: plural ? "их" : gender === "f" ? "её" : "его"
    };
  }

  function detectQuestionType(question) {
    const q = normalize(question).replace(/[?!.,;:]+$/u, "").trim();
    if (/^(что такое|кто такой|кто такая|расскажи о|расскажи про|что представляет собой|что за)\s/.test(q)
      || /^(что известно о|опиши)\s/.test(q)
      || /^(?:для чего ты здесь|какая у тебя задача|в чем твоя задача|чем ты можешь помочь(?: новым игрокам)?|ты помогаешь(?: мне)?|ты помогаешь новым игрокам|как ты помогаешь освоиться в knowcraft|зачем нужен комплекс)(?:\s+комплекс)?$/.test(q)) return "description";

    // Узкие вопросы о конкретном свойстве должны иметь приоритет над общим описанием.
    if (/(можно ли|можно|нельзя ли|получится ли)\s+(пройти|проходить|проехать)|(?:пройти|проехать)\s+через|проходим\w*|(?:есть ли|имеется ли)\s+(?:путь|проход)|(?:путь|проход)\s+есть/.test(q)) {
      return "passability";
    }
    if (/(можно ли|можно|нельзя ли|получится ли)\s+(добыть|добывать|добывается)|добываем\w*|добываем\w*\s+(?:ли|это)/.test(q)) {
      return "minability";
    }
    if (/занима\w*.{0,40}клетк|сколько\s+клеток\s+занима|(?:одну|одна|несколько|сколько)\s+клетк.{0,30}занима|размер.{0,25}клетк/.test(q)) {
      return "occupancy";
    }
    if (/^(какие свойства|что умеет|что можно делать с|что можно сделать с)\s/.test(q)) {
      return "properties";
    }
    return null;
  }

  async function inflectEntity(entity, grammaticalCase, number) {
    if (!entity?.lemma || typeof root.morphologyEngine?.realizePhrase !== "function") return null;
    try {
      return await root.morphologyEngine.realizePhrase([{
        lemma: entity.lemma,
        partOfSpeech: "noun",
        features: {
          case: grammaticalCase,
          number: number || (entity.plural ? "plural" : "singular")
        }
      }]);
    } catch (error) {
      console.warn("[Knowcraft assistant] Entity inflection unavailable:", error);
      return null;
    }
  }

  function capitalize(value) {
    const text = String(value || "");
    return text ? text[0].toLocaleUpperCase("ru") + text.slice(1) : text;
  }

  async function realizeKind(entity) {
    if (!Array.isArray(entity.kindParts) || typeof root.morphologyEngine?.realizePhrase !== "function") return entity.kind;
    try {
      return await root.morphologyEngine.realizePhrase(entity.kindParts);
    } catch (error) {
      console.warn("[Knowcraft assistant] Description phrase realization unavailable:", error);
      return entity.kind;
    }
  }

  async function realizeOccupancy(entity) {
    const number = entity.plural ? "plural" : "singular";
    if (typeof root.syntaxGenerator?.realizeSentence !== "function") return entity.occupies;
    try {
      return await root.syntaxGenerator.realizeSentence({
        subject: { text: entity.pronoun, agreement: { person: 3, number } },
        verb: { lemma: "занимать", tense: "present" },
        object: {
          parts: [{
            lemma: "клетка",
            partOfSpeech: "noun",
            features: { case: "accusative", number }
          }]
        },
        punctuation: "."
      }) || entity.occupies;
    } catch (error) {
      console.warn("[Knowcraft assistant] Occupancy sentence realization unavailable:", error);
      return entity.occupies;
    }
  }

  async function buildAssertionPlan(properties, entity) {
    const assertions = [];
    const number = entity.plural ? "plural" : "singular";

    if (typeof properties.occupiesCell === "boolean") {
      assertions.push({
        factKey: "properties.occupiesCell",
        value: properties.occupiesCell,
        text: properties.occupiesCell
          ? await realizeOccupancy(entity)
          : entity.pronoun + " не занимает отдельную клетку"
      });
    }
    if (typeof properties.passable === "boolean") {
      assertions.push({
        factKey: "properties.passable",
        value: properties.passable,
        text: properties.passable
          ? entity.through + " можно пройти"
          : entity.through + " пройти нельзя"
      });
    }
    if (typeof properties.minable === "boolean") {
      assertions.push({
        factKey: "properties.minable",
        value: properties.minable,
        text: entity.minableObject + (properties.minable ? " можно добывать" : " нельзя добывать")
      });
    }

    return {
      entityId: entity.lemma,
      realization: number,
      assertions
    };
  }

  function validateAssertionPlan(plan, facts, entry) {
    if (entry?.verification?.status !== "verified") {
      return { valid: false, reason: "entry-not-verified", checked: 0 };
    }
    const properties = facts?.properties || {};
    let checked = 0;
    for (const assertion of plan?.assertions || []) {
      let actual;
      if (assertion.factKey === "kind") actual = facts.kind;
      else if (assertion.factKey.startsWith("properties.")) {
        actual = properties[assertion.factKey.slice("properties.".length)];
      } else {
        return { valid: false, reason: "unsupported-assertion", factKey: assertion.factKey, checked };
      }
      if (actual === undefined || actual === null) {
        return { valid: false, reason: "missing-source-fact", factKey: assertion.factKey, checked };
      }
      if (actual !== assertion.value) {
        return { valid: false, reason: "fact-value-mismatch", factKey: assertion.factKey, checked };
      }
      checked += 1;
    }
    return { valid: checked > 0, reason: checked ? "all-assertions-grounded" : "empty-plan", checked };
  }

  function getAssertionText(plan) {
    return plan.assertions.map(assertion => assertion.text).filter(Boolean);
  }

  function joinAssertions(assertions) {
    const clauses = (assertions || []).map(value => String(value || "").trim()).filter(Boolean);
    if (clauses.length < 2) return clauses[0] || "";
    if (clauses.length === 2) return clauses[0] + " и " + clauses[1];
    return clauses.slice(0, -1).join(", ") + " и " + clauses[clauses.length - 1];
  }

  function selectAssertions(plan, questionType) {
    const allowedFacts = {
      description: ["kind", "properties.occupiesCell", "properties.passable", "properties.minable"],
      properties: ["properties.occupiesCell", "properties.passable", "properties.minable"],
      passability: ["properties.passable"],
      minability: ["properties.minable"],
      occupancy: ["properties.occupiesCell"]
    }[questionType] || [];

    return {
      ...plan,
      assertions: plan.assertions.filter(assertion => allowedFacts.includes(assertion.factKey))
    };
  }

  function detectQuestionPolarity(question, type) {
    const q = normalize(question);
    if (type === "occupancy") {
      return /(?:\bне\s+занима\w*|\bне\s+зан\w*\s+клетк)/u.test(q) ? false : true;
    }
    if (type === "passability") {
      return /(?:\bнепроходим\w*|\bне\s+проходим\w*|\bнельзя\s+(?!ли\b)(?:пройти|проехать)|\bневозможно\s+(?:пройти|проехать))/u.test(q) ? false : true;
    }
    if (type === "minability") {
      return /(?:\bне\s+добываем\w*|\bнедобываем\w*|\bнельзя\s+(?!ли\b)(?:добыть|добывать)|\bневозможно\s+(?:добыть|добывать))/u.test(q) ? false : true;
    }
    return true;
  }

  function isCountQuestion(question) {
    return /(?:^|\s)сколько(?:\s|$)/u.test(normalize(question));
  }

  function findCountFact(facts) {
    const properties=facts?.numericProperties||{};
    const countKeys=new Set(["count","quantity","objectcount","entitycount","totalcount"]);
    for(const [key,record] of Object.entries(properties)){
      if(!record||!Number.isFinite(record.value))continue;
      const normalizedKey=normalize(key).replace(/[\s_-]+/gu,"");
      const isCount=countKeys.has(normalizedKey)||record.measure==="count"||record.kind==="count"||record.type==="count";
      if(isCount)return {...record,key:record.key||key};
    }
    return null;
  }

  function findNumericFact(question, facts) {
    if (typeof root.factInference?.resolve === "function") {
      const resolved = root.factInference.resolve(question, facts);
      if (resolved) return resolved;
    }
    const normalizedQuestion = normalize(question);
    const numericProperties = facts.numericProperties || {};
    for (const [key, fact] of Object.entries(numericProperties)) {
      if (!fact || typeof fact.value !== "number" || !Number.isFinite(fact.value)) continue;
      const labels = [key, fact.label, ...(fact.aliases || [])]
        .map(normalize)
        .filter(label => label.length >= 3);
      if (!labels.some(label => normalizedQuestion.includes(label))) continue;
      return fact;
    }
    return null;
  }

  function validateNumericFact(fact, facts, entry) {
    if (entry?.verification?.status !== "verified" || !fact || !Number.isFinite(fact.value)) {
      return { valid: false, reason: "numeric-source-not-verified", checked: 0 };
    }
    if (fact.origin === "derived") {
      const allowed = new Set(["sum", "multiply", "divide", "percent_increase"]);
      const inputs = Array.isArray(fact.provenance) ? fact.provenance : [];
      const sourceFacts = facts?.numericProperties || {};
      if (!allowed.has(fact.formula) || !inputs.length) {
        return { valid: false, reason: "invalid-derived-fact", checked: 0 };
      }
      for (const key of inputs) {
        const source = sourceFacts[key];
        if (!source || !Number.isFinite(source.value)) {
          return { valid: false, reason: "missing-derived-input", factKey: key, checked: 0 };
        }
      }
      return { valid: true, reason: "derived-from-recorded-numeric-facts", checked: inputs.length };
    }
    const source = facts?.numericProperties?.[fact.key];
    if (!source || !Number.isFinite(source.value) || source.value !== fact.value) {
      return { valid: false, reason: "stored-numeric-fact-mismatch", checked: 0 };
    }
    return { valid: true, reason: "stored-numeric-fact", checked: 1 };
  }

  function formatNumericValue(value) {
    return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 }).format(value);
  }

  function buildKnowledgePartsAnswer(question, entry, knowledge) {
    const ownParts = Array.isArray(entry?.knowledgeParts) ? entry.knowledgeParts : [];
    if (entry?.verification?.status === "verified" && ownParts.length) {
      const knownParts = ownParts.map((part, index) => ({ part, index }))
        .filter(item => item.part?.status === "known" && String(item.part.text || "").trim());
      if (knownParts.length) {
        const unknownParts = ownParts.length - knownParts.length;
        return {
          text: knownParts.map(item => String(item.part.text).trim()).join(" "),
          generated: true,
          generationMethod: "verified-entry-knowledge-parts",
          questionType: "knowledge-parts",
          sourceEntryId: entry.id,
          knownParts: knownParts.length,
          unknownParts,
          partial: unknownParts > 0,
          answerPlan: {
            type: "verified-source-knowledge-parts",
            deferredRealization: true,
            status: "verified",
            sourceParts: knownParts.map(item => ({
              sourceEntryId: entry.id,
              partIndex: item.index,
              text: String(item.part.text).trim()
            }))
          },
          factProvenance: knownParts.map(item => entry.id + ":knowledgeParts:" + item.index),
          validation: {
            status: "verified",
            reason: "composed-only-from-verified-entry-knowledge-parts",
            checkedAssertions: knownParts.length
          }
        };
      }
    }
    const sourceIds = Array.isArray(entry?.knowledgeSources) ? entry.knowledgeSources : [];
    if (!sourceIds.length || !Array.isArray(knowledge?.entries)) return null;
    const allowedQuestions = Array.isArray(entry.knowledgeSourceQuestions)
      ? entry.knowledgeSourceQuestions : null;
    if (allowedQuestions) {
      const normalizeQuestion = value => String(value || "").toLocaleLowerCase("ru")
        .replace(/ё/g, "е").replace(/[?!.,;:]+/gu, "").replace(/\s+/g, " ").trim();
      const normalizedQuestion = normalizeQuestion(question);
      if (!allowedQuestions.some(value => normalizeQuestion(value) === normalizedQuestion)) return null;
    }
    const entries = new Map(knowledge.entries.map(item => [item.id, item]));
    const sourceParts = [];
    for (const sourceId of sourceIds) {
      const source = entries.get(sourceId);
      if (!source || source.verification?.status !== "verified"
        || !Array.isArray(source.knowledgeParts) || !source.knowledgeParts.length) return null;
      for (let index = 0; index < source.knowledgeParts.length; index += 1) {
        const part = source.knowledgeParts[index];
        const text = String(part?.text || "").trim();
        if (part?.status !== "known" || !text) continue;
        sourceParts.push({ sourceEntryId: source.id, partIndex: index, text });
      }
    }
    if (!sourceParts.length) return null;
    return {
      text: sourceParts.map(part => part.text).join(" "),
      generated: true,
      generationMethod: "verified-source-knowledge-parts",
      questionType: "knowledge-parts",
      sourceEntryId: entry.id,
      knownParts: sourceParts.length,
      unknownParts: 0,
      partial: false,
      answerPlan: {
        type: "verified-source-knowledge-parts",
        deferredRealization: true,
        status: "verified",
        sourceParts: sourceParts.map(part => ({
          sourceEntryId: part.sourceEntryId,
          partIndex: part.partIndex,
          text: part.text
        }))
      },
      factProvenance: sourceParts.map(part =>
        part.sourceEntryId + ":knowledgeParts:" + part.partIndex),
      validation: {
        status: "verified",
        reason: "composed-only-from-verified-source-knowledge-parts",
        checkedAssertions: sourceParts.length
      }
    };
  }

  async function realizeStructuredPhrase(spec) {
    if (!spec) return "";
    const morphology = root.morphologyEngine;
    if (Array.isArray(spec)) return morphology?.realizePhrase
      ? morphology.realizePhrase(spec) : spec.map(part => part.lemma || "").join(" ");
    if (spec.phrase) return realizeStructuredPhrase(spec.phrase);
    if ((spec.type === "concept" || spec.type === "noun_phrase") && spec.head) {
      const parts = (spec.modifiers || []).map(modifier => ({
        lemma: modifier.lemma, partOfSpeech: modifier.partOfSpeech || "adjective",
        agreeWith: (spec.modifiers || []).length
      }));
      parts.push({ lemma: spec.head.lemma, partOfSpeech: "noun", features: {
        case: spec.head.grammaticalCase || "nominative",
        number: spec.head.number || "singular"
      }});
      let phrase = morphology?.realizePhrase ? await morphology.realizePhrase(parts)
        : [...(spec.modifiers || []).map(x => x.lemma), spec.head.lemma].join(" ");
      if (spec.purpose?.phrase) {
        const purpose = await realizeStructuredPhrase(spec.purpose.phrase);
        phrase += " " + (spec.purpose.preposition || "для") + " " + purpose;
      }
      return phrase;
    }
    if (spec.type === "entity" && spec.container) {
      const container = await morphology?.inflect?.(spec.container.lemma, {
        case: spec.container.grammaticalCase || "genitive", number: "singular"
      });
      return [container || spec.container.lemma, spec.name].filter(Boolean).join(" ");
    }
    return spec.name || "";
  }

  async function realizeAction(action) {
    if (!action || typeof action !== "object") return "";
    const parts = [];
    const verb = action.verb || {};
    parts.push({ lemma: verb.lemma, partOfSpeech: "verb", features: verb.features || { form: "infinitive" } });
    for (const complement of action.complements || []) {
      if (complement.preposition) parts.push({ lemma: complement.preposition, partOfSpeech: "other" });
      const phrase = await realizeStructuredPhrase(complement.phrase || []);
      if (phrase) parts.push({ lemma: phrase, partOfSpeech: "other" });
    }
    return parts.map(part => part.partOfSpeech === "other" ? part.lemma : part.lemma).join(" ");
  }

  async function buildAtomicFactAnswer(question, entry) {
    if (entry?.verification?.status !== "verified" || !Array.isArray(entry.atomicFacts)) return null;
    const q = normalize(question);
    const creatorQuestion = /(?:кто создал|кто автор|кто разработчик|кто его создатель)/u.test(q);
    if (!creatorQuestion && !/(?:кто ты|кто такая|кто такой|что такое|что ты делаешь|чем (?:ты )?занимаешься|как ты помогаешь|ты помогаешь|расскажи о|расскажи про|опиши|твоя роль|твоя задача|для чего нужен|твое имя|как тебя зовут|ты(?: и есть)? комплекс|ты (?:виртуальный )?помощник(?: комплекс)?)/u.test(q)) return null;
    const candidateFacts = entry.atomicFacts.filter(fact =>
      fact && typeof fact.predicate === "string" && fact.subject && fact.object);
    if (!candidateFacts.length) return null;
    const subject = candidateFacts[0].subject;
    if (!subject?.id) return null;
    const facts = candidateFacts.filter(fact => fact.subject?.id === subject.id);
    const perspective = subject.perspective || "third_person";
    const nameQuestion = /^(?:как тебя зовут|твое имя(?: комплекс)?|как зовут комплекс|имя комплекса)$/u.test(q);
    if (nameQuestion && entry.facts?.name) {
      const name = String(entry.facts.name).trim();
      return {
        text: "Меня зовут " + name + ".",
        generated: true,
        generationMethod: "verified-entry-name-realization",
        realization: "verified-entity-name",
        questionType: "assistant-name",
        sourceEntryId: entry.id,
        knownParts: 1,
        unknownParts: 0,
        partial: false,
        answerPlan: {
          status: "verified",
          assertions: [{ factKey: "facts.name", predicate: "name", value: name, text: name }]
        },
        factProvenance: [entry.id + ":facts:name"],
        validation: { status: "verified", reason: "verified-entry-name", checkedAssertions: 1 }
      };
    }
    const typeQuestion = /(?:кто ты|кто такая|кто такой|что такое|что ты делаешь|чем (?:ты )?занимаешься|расскажи о|расскажи про|опиши|твоя роль|твоя задача|для чего нужен|ты(?: и есть)? комплекс|ты (?:виртуальный )?помощник(?: комплекс)?)/u.test(q);
    const helpQuestion = /(?:что ты делаешь|чем (?:ты )?занимаешься|как ты помогаешь|чем ты можешь помочь|ты помогаешь|для чего ты здесь|какая у тебя задача|в чем твоя задача)/u.test(q);
    const typeFact = creatorQuestion || !typeQuestion ? null : facts.find(fact => fact.predicate === "is_a");
    const membership = creatorQuestion ? null : facts.find(fact => fact.predicate === "belongs_to");
    const helpFacts = creatorQuestion || !helpQuestion ? [] : facts.filter(fact => fact.predicate === "helps" && fact.object?.type === "action");
    const clauses = [];
    const selected = [];
    if (typeFact) {
      const typePhrase = await realizeStructuredPhrase(typeFact.object);
      if (!typePhrase) return null;
      let definition = typePhrase;
      if (perspective === "first_person" && membership) {
        const membershipPhrase = await realizeStructuredPhrase(membership.object);
        if (membershipPhrase) definition += " " + membershipPhrase;
      }
      const sentence = await root.utterancePlanner?.realizeRelation({
        predicate: "is_a",
        subject: { text: perspective === "first_person" ? "Я" : String(subject.name || "Сущность") },
        object: { text: definition, grammaticalCase: "nominative" },
        punctuation: "."
      });
      if (!sentence) return null;
      clauses.push(sentence);
      selected.push(typeFact);
      if (membership) selected.push(membership);
    }
    const progressFact = creatorQuestion ? null : facts.find(fact => fact.predicate === "tracks_progress_by");
    if (progressFact?.object) {
      const phrase = await realizeStructuredPhrase(progressFact.object);
      if (phrase) {
        clauses.push("Прогресс отслеживается " + phrase + ".");
        selected.push(progressFact);
      }
    }
    const gameplayFact = creatorQuestion ? null : facts.find(fact => fact.predicate === "uses_game_mechanics_for");
    if (gameplayFact?.object) {
      const phrase = await realizeStructuredPhrase(gameplayFact.object);
      if (phrase) {
        clauses.push("Knowcraft использует игровые механики " + phrase + ".");
        selected.push(gameplayFact);
      }
    }
    const creatorFact = facts.find(fact => fact.predicate === "created_by");
    if (creatorFact?.object?.name) {
      clauses.push("Создатель Knowcraft — " + creatorFact.object.name + ".");
      selected.push(creatorFact);
    }
    if (helpFacts.length) {
      const firstAction = helpFacts[0].object;
      const recipient = (firstAction.participants || []).find(item => item.role === "recipient")?.entity;
      let recipientPhrase = "";
      if (recipient) {
        recipientPhrase = await realizeStructuredPhrase({
          type: "noun_phrase",
          head: {
            lemma: recipient.lemma,
            grammaticalCase: recipient.grammaticalCase || "dative",
            number: recipient.number || "plural",
            animate: Boolean(recipient.animate)
          },
          modifiers: recipient.modifiers || []
        });
      }
      const actionPhrases = [];
      for (const fact of helpFacts) {
        const actionPhrase = await realizeAction(fact.object);
        if (!actionPhrase) return null;
        actionPhrases.push(actionPhrase);
        selected.push(fact);
      }
      if (!recipientPhrase) return null;
      const coordinated = actionPhrases.length < 2 ? actionPhrases[0]
        : actionPhrases.slice(0, -1).join(", ") + " и " + actionPhrases[actionPhrases.length - 1];
      const helpSentence = await root.utterancePlanner?.realizeRelation({
        predicate: "helps",
        subject: {
          text: perspective === "first_person" ? "Я" : String(subject.name || "Сущность"),
          agreement: { person: perspective === "first_person" ? 1 : 3, number: "singular" }
        },
        object: { text: recipientPhrase, grammaticalCase: "dative" },
        complements: [{ text: coordinated }],
        punctuation: "."
      });
      if (!helpSentence) return null;
      clauses.push(helpSentence);
    }
    if (!clauses.length) return null;
    return {
      text: clauses.join(" "),
      generated: true,
      generationMethod: "atomic-fact-realization",
      realization: "semantic-relations-with-morphology",
      questionType: "description",
      sourceEntryId: entry.id,
      knownParts: selected.length,
      unknownParts: 0,
      partial: false,
      answerPlan: { status: "verified", assertions: selected.map(fact => ({
        factKey: fact.id, predicate: fact.predicate, value: fact.object, text: fact.id
      })) },
      factProvenance: selected.map(fact => entry.id + ":atomicFacts:" + fact.id),
      validation: { status: "verified", reason: "structured-semantic-relations", checkedAssertions: selected.length }
    };
  }

  function atomicFactObjectConcept(object, grammaticalCase = "nominative") {
    if (!object || typeof object !== "object") return null;
    if (object.type === "concept" && object.head?.lemma) {
      return {
        id: object.id || null,
        name: object.head.lemma,
        grammar: {
          lemma: object.head.lemma,
          number: object.head.number || "singular",
          modifiers: (object.modifiers || []).map(modifier => ({
            lemma: modifier.lemma,
            partOfSpeech: modifier.partOfSpeech || "adjective"
          })),
          purpose: object.purpose || null
        }
      };
    }
    if (object.type === "entity" && object.container?.lemma && object.name) {
      return {
        id: object.id || null,
        name: object.name,
        phrase: [
          {
            lemma: object.container.lemma,
            partOfSpeech: "noun",
            features: {
              case: grammaticalCase,
              number: "singular"
            }
          },
          { lemma: object.name, partOfSpeech: "other" }
        ]
      };
    }
    if (typeof object.name === "string" && object.name.trim()) {
      return { id: object.id || null, name: object.name.trim() };
    }
    return null;
  }

  function selectVerifiedEntryPropositions(question, entry) {
    if (entry?.verification?.status !== "verified") return null;
    const q = normalize(question).replace(/[?!.,;:]+$/u, "").trim();
    const facts = entry.facts || {};
    if (isCountQuestion(q)) {
      const countFact = findCountFact(facts);
      const validation = validateNumericFact(countFact, facts, entry);
      const lemma = facts.grammar?.lemma || facts.name;
      if (!countFact || !validation.valid || !lemma
        || !Number.isSafeInteger(countFact.value) || countFact.value < 0) return null;
      const factId = entry.id + ":numericProperties:" + countFact.key;
      return {
        kind: "verified-entry-count",
        sourceEntryId: entry.id,
        factIds: [factId],
        propositions: [{
          kind: "quantity-proposition",
          lemma,
          value: countFact.value,
          adjective: countFact.adjective || null,
          factId
        }]
      };
    }
    const numericFact = findNumericFact(q, facts);
    if (numericFact?.origin === "derived") {
      const numericValidation = validateNumericFact(numericFact, facts, entry);
      const rule = facts.derivedProperties?.[numericFact.key];
      const supportFactIds = (numericFact.provenance || []).map(key =>
        entry.id + ":numericProperties:" + key
      );
      const ruleFactId = entry.id + ":derivedProperties:" + numericFact.key;
      const derivedFactId = entry.id + ":derived:" + numericFact.key;
      const label = String(numericFact.label || numericFact.key || "").trim();
      if (numericValidation.valid && rule && supportFactIds.length
        && Array.isArray(rule.inputs)
        && rule.inputs.length === supportFactIds.length
        && label) {
        return {
          kind: "verified-entry-derived-measurement",
          sourceEntryId: entry.id,
          factIds: [derivedFactId, ruleFactId, ...supportFactIds],
          propositions: [{
            kind: "measurement-proposition",
            label,
            value: numericFact.value,
            unit: String(numericFact.unit || "").trim(),
            epistemicStatus: "inferred",
            factId: derivedFactId,
            ruleFactId,
            supportFactIds,
            inferenceType: "verified-numeric-rule",
            formula: numericFact.formula
          }]
        };
      }
    }
    if (numericFact && numericFact.origin !== "derived") {
      const numericValidation = validateNumericFact(numericFact, facts, entry);
      const source = Object.entries(facts.numericProperties || {})
        .find(([key, record]) => key === numericFact.key || record?.key === numericFact.key
          || record === numericFact);
      const storageKey = source?.[0] || null;
      const label = String(numericFact.label || numericFact.key || storageKey || "").trim();
      if (numericValidation.valid && storageKey && label) {
        const factId = entry.id + ":numericProperties:" + storageKey;
        return {
          kind: "verified-entry-measurement",
          sourceEntryId: entry.id,
          factIds: [factId],
          propositions: [{
            kind: "measurement-proposition",
            label,
            value: numericFact.value,
            unit: String(numericFact.unit || "").trim(),
            factId
          }]
        };
      }
    }
    const subjectFacts = (entry.atomicFacts || []).filter(fact =>
      fact && fact.subject?.id && fact.object && typeof fact.predicate === "string"
    );
    const subject = subjectFacts[0]?.subject;
    if (!subject) return null;
    const firstPerson = subject.perspective === "first_person";
    const subjectConcept = {
      id: subject.id,
      name: firstPerson ? "Я" : subject.name,
      agreement: firstPerson
        ? { person: 1, number: "singular", gender: "feminine" }
        : { person: 3, number: "singular", gender: subject.gender || "masculine" }
    };
    const nameQuestion = /^(?:как тебя зовут|твое имя(?: комплекс)?|как зовут комплекс|имя комплекса)$/u.test(q);
    if (nameQuestion && entry.facts?.name) {
      const factId = entry.id + ":facts:name";
      return {
        kind: "verified-entry-name",
        sourceEntryId: entry.id,
        factIds: [factId],
        propositions: [{
          kind: "relation-proposition",
          predicate: "has_name",
          subject: subjectConcept,
          object: { id: entry.id + ":name", name: String(entry.facts.name).trim() },
          polarity: "positive",
          factId
        }]
      };
    }
    const creatorQuestion = /(?:кто создал|кто автор|кто разработчик|кто его создатель|кто создатель)/u.test(q);
    if (creatorQuestion) {
      const creatorFact = subjectFacts.find(fact => fact.predicate === "created_by");
      const object = atomicFactObjectConcept(creatorFact?.object);
      if (!creatorFact || !object) return null;
      const factId = entry.id + ":atomicFacts:" + creatorFact.id;
      return {
        kind: "verified-entry-creator",
        sourceEntryId: entry.id,
        factIds: [factId],
        propositions: [{
          kind: "relation-proposition",
          predicate: "created_by",
          subject: {
            id: subject.id,
            name: subject.name,
            agreement: {
              person: 3,
              number: "singular",
              gender: subject.gender || "masculine",
              indeclinable: subject.id === "knowcraft" || subject.name === "Knowcraft"
            }
          },
          object,
          polarity: "positive",
          factId
        }]
      };
    }
    const helpQuestion = /(?:как ты помогаешь|чем ты можешь помочь|ты помогаешь|для чего ты здесь|какая у тебя задача|в чем твоя задача|что ты делаешь|чем (?:ты )?занимаешься)/u.test(q);
    if (helpQuestion) {
      let helpFacts = subjectFacts.filter(fact =>
        fact.predicate === "helps" && fact.object?.type === "action"
      );
      if (/освоиться/u.test(q)) helpFacts = helpFacts.filter(fact => fact.object.id === "onboarding");
      else if (/механик/u.test(q)) helpFacts = helpFacts.filter(fact => fact.object.id === "understand-mechanics");
      else if (/первые шаги/u.test(q)) helpFacts = helpFacts.filter(fact => fact.object.id === "first-steps");
      if (!helpFacts.length) return null;
      const propositions = helpFacts.map(fact => {
        const recipient = (fact.object.participants || [])
          .find(item => item.role === "recipient")?.entity;
        if (!recipient?.lemma || !fact.object.verb?.lemma) return null;
        return {
          kind: "verbal-proposition",
          subject: subjectConcept,
          verb: { lemma: "помогать" },
          complements: [{
            role: "recipient",
            value: {
              id: recipient.id || null,
              name: recipient.lemma,
              grammar: {
                lemma: recipient.lemma,
                number: recipient.number || "singular",
                modifiers: recipient.modifiers || []
              },
              agreement: {
                person: 3,
                number: recipient.number || "singular",
                gender: "masculine"
              }
            }
          }],
          infinitiveComplement: {
            verb: { lemma: fact.object.verb.lemma },
            complements: fact.object.complements || []
          },
          factId: entry.id + ":atomicFacts:" + fact.id
        };
      });
      if (propositions.some(item => !item)) return null;
      return {
        kind: "verified-entry-help",
        sourceEntryId: entry.id,
        factIds: propositions.map(item => item.factId),
        propositions
      };
    }
    const typeQuestion = /(?:кто ты|кто такая|кто такой|что такое|что ты делаешь|чем (?:ты )?занимаешься|расскажи о|расскажи про|опиши|твоя роль|твоя задача|для чего нужен|ты(?: и есть)? комплекс|ты (?:виртуальный )?помощник(?: комплекс)?)/u.test(q);
    if (!typeQuestion) return null;
    const typeFact = subjectFacts.find(fact => fact.predicate === "is_a");
    if (!typeFact) return null;
    const object = atomicFactObjectConcept(typeFact.object, "nominative");
    if (!object) return null;
    const factIds = [entry.id + ":atomicFacts:" + typeFact.id];
    const proposition = {
      kind: "relation-proposition",
      predicate: typeFact.predicate,
      subject: subjectConcept,
      object,
      polarity: "positive",
      factId: entry.id + ":atomicFacts:" + typeFact.id
    };
    return {
      kind: "verified-entry-atomic-facts",
      sourceEntryId: entry.id,
      factIds,
      propositions: [proposition]
    };
  }

  async function buildFactAnswer(question, entry, knowledge) {
    const partsAnswer = buildKnowledgePartsAnswer(question, entry, knowledge);
    if (partsAnswer) return partsAnswer;
    const atomicAnswer = buildAtomicFactAnswer(question, entry);
    if (atomicAnswer) return atomicAnswer;
    const facts = entry?.facts;
    if (entry?.verification?.status !== "verified" || !facts?.subject || !facts?.name) return null;

    const entity = await resolveEntity(question, facts);
    if (!entity) return null;

    if (isCountQuestion(question)) {
      const countFact=findCountFact(facts);
      if(!countFact)return null;
      const countValidation=validateNumericFact(countFact,facts,entry);
      if(!countValidation.valid||!Number.isSafeInteger(countFact.value)||countFact.value<0)return null;
      if(typeof root.morphologyEngine?.realizeCountedNoun!=="function")return null;
      const countedPhrase=await root.morphologyEngine.realizeCountedNoun(
        facts.grammar?.lemma||facts.name,
        countFact.value,
        countFact.adjective?{adjective:countFact.adjective}:{}
      );
      if(!countedPhrase)return null;
      return {
        text: capitalize(countedPhrase)+".",
        knownParts:1,
        unknownParts:0,
        partial:false,
        generated:true,
        realization:"counted-noun",
        questionType:"entity-count",
        sourceEntryId:entry.id,
        answerPlan:{
          status:"verified",
          entityId:facts.grammar?.lemma||facts.name,
          assertions:[{factKey:"numericProperties."+countFact.key,value:countFact.value,text:countedPhrase}]
        },
        factProvenance:[countFact.key],
        validation:{
          status:"verified",
          reason:countValidation.reason,
          checkedAssertions:countValidation.checked
        }
      };
    }

    const numericFact = findNumericFact(question, facts);
    if (numericFact) {
      const numericValidation = validateNumericFact(numericFact, facts, entry);
      if (!numericValidation.valid) return null;
      const label = String(numericFact.label || "Значение").trim();
      const unit = String(numericFact.unit || "").trim();
      const value = formatNumericValue(numericFact.value);
      return {
        text: label + ": " + value + (unit ? " " + unit : "") + ".",
        knownParts: 1,
        unknownParts: 0,
        partial: false,
        generated: true,
        realization: entity.plural ? "plural" : "singular",
        questionType: numericFact.origin === "derived" ? "derived-numeric-property" : "numeric-property",
        factOrigin: numericFact.origin || "stored",
        factFormula: numericFact.formula || null,
        factProvenance: Array.isArray(numericFact.provenance) ? numericFact.provenance : [numericFact.key].filter(Boolean),
        validation: {
          status: "verified",
          reason: numericValidation.reason,
          checkedAssertions: numericValidation.checked
        },
        sourceEntryId: entry.id
      };
    }

    const type = detectQuestionType(question);
    if (!type) return null;
    const expectedValue = detectQuestionPolarity(question, type);

    const properties = facts.properties || {};
    let answerPlan = await buildAssertionPlan(properties, entity);
    if (type === "description") {
      answerPlan.assertions.unshift({
        factKey: "kind",
        value: facts.kind,
        text: await realizeKind(entity)
      });
    }
    answerPlan = selectAssertions(answerPlan, type);
    const validation = validateAssertionPlan(answerPlan, facts, entry);
    if (!validation.valid) return null;
    const selected = answerPlan.assertions;
    const selectedByKey = Object.fromEntries(selected.map(assertion => [assertion.factKey, assertion]));
    let text = "";

    if (type === "description") {
      const definition = selectedByKey.kind;
      if (!definition) return null;
      text = entity.subject + " — " + definition.text + ".";
      const propertyTexts = selected.filter(assertion => assertion.factKey !== "kind").map(assertion => {
        const clause = assertion.text;
        return clause ? clause[0].toLocaleLowerCase("ru") + clause.slice(1) : "";
      });
      if (propertyTexts.length) text += " " + capitalize(joinAssertions(propertyTexts)) + ".";
    } else if (type === "properties") {
      const clauses = selected.map(assertion => assertion.text).filter(Boolean);
      if (!clauses.length) return null;
      text = entity.subject + ": " + joinAssertions(clauses.map(clause =>
        clause[0].toLocaleLowerCase("ru") + clause.slice(1)
      )) + ".";
    } else if (type === "passability") {
      const assertion = selectedByKey["properties.passable"];
      if (!assertion) return null;
      const objectName = await inflectEntity(entity, "accusative", entity.plural ? "plural" : "singular");
      const throughPhrase = entity.plural ? entity.through : "через " + (objectName || entity.lemma);
      const statement = assertion.value
        ? throughPhrase + " можно пройти."
        : throughPhrase + " пройти нельзя.";
      text = (assertion.value === expectedValue ? "Да, " : "Нет, ") + statement;
    } else if (type === "minability") {
      const assertion = selectedByKey["properties.minable"];
      if (!assertion) return null;
      const objectName = await inflectEntity(entity, "accusative", entity.plural ? "plural" : "singular");
      const statement = assertion.value
        ? "можно добывать " + (objectName || entity.object) + "."
        : "добывать " + (objectName || entity.object) + " нельзя.";
      text = (assertion.value === expectedValue ? "Да, " : "Нет, ") + statement;
    } else if (type === "occupancy") {
      const assertion = selectedByKey["properties.occupiesCell"];
      if (!assertion) return null;
      const subject = entity.subject;
      const statement = assertion.value
        ? (await realizeOccupancy(entity)).toLocaleLowerCase("ru") + "."
        : subject + (entity.plural ? " не занимают отдельные клетки." : " не занимает отдельную клетку.");
      text = (assertion.value === expectedValue ? "Да, " : "Нет, ") + statement;
    }

    if (!text) return null;

    return {
      text,
      knownParts: selected.length,
      unknownParts: 0,
      partial: false,
      generated: true,
      realization: entity.plural ? "plural" : "singular",
      questionType: type,
      questionPolarity: expectedValue ? "positive" : "negative",
      sourceEntryId: entry.id,
      answerPlan: {
        status: "verified",
        entityId: answerPlan.entityId,
        realization: answerPlan.realization,
        assertions: selected
      },
      validation: {
        status: "verified",
        reason: validation.reason,
        checkedAssertions: validation.checked
      },
      factProvenance: selected.map(assertion => assertion.factKey)
    };
  }


  function selectLiveWorldQuantityPropositions(question, snapshot) {
    if (!snapshot?.ready) return null;
    const q = normalize(question);
    if (!/(?:^|\s)сколько(?:\s|$)/u.test(q)) return null;
    const wantsRock = /(?:^|\s)(?:скал|камн)\p{L}*/u.test(q);
    const wantsCrystal = /(?:^|\s)кристалл\p{L}*/u.test(q);
    const includeBoth = !wantsRock && !wantsCrystal;
    const counts = snapshot.counts || {};
    const selected = [];
    if (wantsRock || includeBoth) {
      if (!Number.isSafeInteger(counts.rocks) || counts.rocks < 0) return null;
      selected.push({ key: "rocks", lemma: "скала", value: counts.rocks });
    }
    if (wantsCrystal || includeBoth) {
      if (!Number.isSafeInteger(counts.crystals) || counts.crystals < 0) return null;
      selected.push({ key: "crystals", lemma: "кристалл", value: counts.crystals });
    }
    if (!selected.length) return null;
    const revision = snapshot.mapRevision == null ? "current" : String(snapshot.mapRevision);
    const propositions = selected.map(item => ({
      kind: "quantity-proposition",
      lemma: item.lemma,
      value: item.value,
      epistemicStatus: "observed",
      factId: "runtime:world:" + revision + ":" + item.key
    }));
    return {
      kind: "live-world-quantity-selection",
      snapshotRevision: snapshot.mapRevision ?? null,
      source: {
        channel: "game-data",
        kind: "observation",
        id: "KnowcraftGameAgent.getVisibleResources"
      },
      factIds: propositions.map(item => item.factId),
      propositions
    };
  }

  async function buildLiveWorldAnswer(question, snapshot) {
    const q = normalize(question);
    if (!snapshot?.ready) {
      return {
        text: "Пока не могу проверить количество объектов: игровой обзор ещё не предоставил готовые данные.",
        generated: true,
        generationMethod: "fact-realizer-live-world",
        questionType: "live-world-count-unavailable",
        knownParts: 0,
        unknownParts: 1,
        partial: true,
        factProvenance: ["KnowcraftGameAgent.getVisibleResources"],
        validation: { status: "runtime-unavailable", reason: "live-world-snapshot-not-ready" }
      };
    }
    if (!/(?:^|\s)сколько(?:\s|$)/u.test(q)) return null;
    const wantsRock = /(?:^|\s)(?:скал|камн)\p{L}*/u.test(q);
    const wantsCrystal = /(?:^|\s)кристалл\p{L}*/u.test(q);
    const includeBoth = !wantsRock && !wantsCrystal;
    const counts = snapshot.counts || {};
    const morphology = root.morphologyEngine;
    if (typeof morphology?.realizeCountedNoun !== "function"
      || ((wantsRock || includeBoth) && !Number.isFinite(counts.rocks))
      || ((wantsCrystal || includeBoth) && !Number.isFinite(counts.crystals))) {
      return {
        text: "Игровой обзор пока не предоставил подтверждённые числовые данные для этого подсчёта.",
        generated: true,
        generationMethod: "fact-realizer-live-world",
        questionType: "live-world-count-unavailable",
        knownParts: 0,
        unknownParts: 1,
        partial: true,
        factProvenance: ["KnowcraftGameAgent.getVisibleResources"],
        validation: { status: "runtime-unavailable", reason: "live-world-count-missing" }
      };
    }
    const parts = [];
    if (wantsRock || includeBoth) {
      const phrase = await morphology.realizeCountedNoun("скала", counts.rocks);
      if (!phrase) return null;
      parts.push(phrase);
    }
    if (wantsCrystal || includeBoth) {
      const phrase = await morphology.realizeCountedNoun("кристалл", counts.crystals);
      if (!phrase) return null;
      parts.push(phrase);
    }
    return {
      text: "Сейчас в пределах текущего окна мира: " + parts.join(" и ") + ".",
      generated: true,
      generationMethod: "fact-realizer-live-world",
      questionType: "live-world-count",
      knownParts: parts.length,
      unknownParts: 0,
      partial: false,
      factProvenance: ["KnowcraftGameAgent.getVisibleResources"],
      validation: { status: "runtime-grounded", reason: "live-world-snapshot", snapshotRevision: snapshot.mapRevision ?? null }
    };
  }

  function frameEpistemicClaim(claim, assessment = {}, source = {}) {
    const statement = String(claim || "").trim().replace(/[.!?;]+$/u, "");
    if (!statement) return "";
    if (source.type === "dialogue-user-claim") {
      return "В одном из прошлых разговоров прозвучало: «" + statement
        + "». Это сохранённое утверждение, но оно пока не подтверждено независимо.";
    }
    if (assessment.freshness === "review_due") {
      return "Сведения требуют повторной проверки: " + statement + ".";
    }
    if (assessment.freshness === "no_current_evidence") {
      return "Ранее были свидетельства, но сейчас нет действующих подтверждений: " + statement + ".";
    }

    const label = String(assessment.reliability_label || assessment.level || "unknown").toLowerCase();
    const truth = String(assessment.truth_state || "unknown").toLowerCase();
    const supported = {
      minimal: "Есть слабые основания предполагать, что ",
      low: "Есть отдельное свидетельство в пользу того, что ",
      moderate: "Несколько свидетельств указывают, что ",
      high: "Несколько независимых свидетельств подтверждают, что ",
      very_high: "Многочисленные независимые свидетельства убедительно подтверждают, что ",
      exceptional: "Это исключительно хорошо подтверждённое утверждение: "
    };
    const refuted = {
      minimal: "Есть слабые основания сомневаться в том, что ",
      low: "Есть отдельное свидетельство против утверждения, что ",
      moderate: "Несколько свидетельств ставят под сомнение утверждение, что ",
      high: "Есть сильные независимые свидетельства против утверждения, что ",
      very_high: "Многочисленные независимые свидетельства опровергают утверждение, что ",
      exceptional: "Это утверждение опровергается исключительно сильной совокупностью свидетельств: "
    };
    if (truth === "conflict") {
      return "Свидетельства расходятся: часть поддерживает, а часть опровергает утверждение, что "
        + statement + ".";
    }
    if (truth === "refuted") {
      return (refuted[label] || "Есть свидетельства против утверждения, что ") + statement + ".";
    }
    if (truth === "supported") {
      return (supported[label] || "Имеющиеся свидетельства поддерживают утверждение, что ")
        + statement + ".";
    }
    return "Пока недостаточно данных, чтобы подтвердить: " + statement + ".";
  }

  function buildUnverifiedCandidate(entry) {
    const facts = (entry?.atomicFacts || []).filter(fact =>
      fact && typeof fact.predicate === "string" && typeof fact.object === "string" && fact.object.trim()
    );
    if (!facts.length) return "";
    return "В записи найдены отдельные неподтверждённые утверждения:\\n"
      + facts.map(fact => "• " + fact.predicate + ": " + fact.object.trim()).join("\\n");
  }

  async function realizePhrase(parts) {
    if (typeof root.morphologyEngine?.realizePhrase !== "function") {
      return (parts || []).map(part => String(part.lemma || "")).filter(Boolean).join(" ");
    }
    return root.morphologyEngine.realizePhrase(parts);
  }

  root.factRealizer = Object.freeze({
    buildFactAnswer,
    realizeAction,
    selectVerifiedEntryPropositions,
    buildKnowledgePartsAnswer,
    buildLiveWorldAnswer,
    selectLiveWorldQuantityPropositions,
    buildUnverifiedCandidate,
    frameEpistemicClaim,
    realizePhrase
  });
})();
