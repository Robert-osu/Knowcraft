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
      || /^(?:для чего ты здесь|какая у тебя задача|в чем твоя задача|чем ты можешь помочь(?: новым игрокам)?|ты помогаешь новым игрокам|как ты помогаешь освоиться в knowcraft|зачем нужен комплекс)(?:\s+комплекс)?$/.test(q)) return "description";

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
    if (typeof root.morphologyEngine?.realizePhrase !== "function") return entity.occupies;
    const number = entity.plural ? "plural" : "singular";
    try {
      const phrase = await root.morphologyEngine.realizePhrase([
        { lemma: entity.pronoun, partOfSpeech: "pronoun" },
        { lemma: "занимать", partOfSpeech: "verb", features: { person: 3, number, tense: "present" } },
        { lemma: "клетка", partOfSpeech: "noun", features: { case: "accusative", number } }
      ]);
      return capitalize(phrase);
    } catch (error) {
      console.warn("[Knowcraft assistant] Occupancy phrase realization unavailable:", error);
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

  function buildKnowledgePartsAnswer() { return null; }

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
    if (!creatorQuestion && !/(?:кто ты|кто такая|кто такой|что такое|расскажи о|расскажи про|опиши|твоя роль|твоя задача|для чего нужен)/u.test(q)) return null;
    const facts = entry.atomicFacts.filter(fact => fact && typeof fact.predicate === "string" && fact.subject && fact.object);
    if (!facts.length) return null;
    const subject = facts[0].subject;
    if (!subject?.id || facts.some(fact => fact.subject?.id !== subject.id)) return null;
    const perspective = subject.perspective || "third_person";
    const typeFact = creatorQuestion ? null : facts.find(fact => fact.predicate === "is_a");
    const membership = creatorQuestion ? null : facts.find(fact => fact.predicate === "belongs_to");
    const helpFacts = creatorQuestion ? [] : facts.filter(fact => fact.predicate === "helps" && fact.object?.type === "action");
    const clauses = [];
    const selected = [];
    if (typeFact) {
      const typePhrase = await realizeStructuredPhrase(typeFact.object);
      if (!typePhrase) return null;
      if (perspective === "first_person") {
        let definition = typePhrase;
        if (membership) {
          const membershipPhrase = await realizeStructuredPhrase(membership.object);
          if (membershipPhrase) definition += " " + membershipPhrase;
        }
        clauses.push("Я — " + definition + ".");
      } else {
        clauses.push(String(subject.name || "Сущность") + " — " + typePhrase + ".");
      }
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
      const verb = perspective === "first_person" ? "помогать" : "помогать";
      const finiteVerb = await root.morphologyEngine?.inflect?.(verb, {
        person: perspective === "first_person" ? 1 : 3,
        number: "singular", tense: "present"
      });
      if (!finiteVerb || !recipientPhrase) return null;
      const coordinated = actionPhrases.length < 2 ? actionPhrases[0]
        : actionPhrases.slice(0, -1).join(", ") + " и " + actionPhrases[actionPhrases.length - 1];
      clauses.push(capitalize(finiteVerb) + " " + recipientPhrase + " " + coordinated + ".");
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

  async function buildFactAnswer(question, entry) {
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

  function buildConversationalAnswer(question, knowledge, intent) {
    const q = normalize(question).replace(/[^а-яa-z0-9 ]/giu, " ").replace(/\s+/gu, " ").trim();
    let text = "";
    let questionType = "";
    let sourceEntryIds = [];
    if (intent === "ambiguous_action") {
      text = "Я поняла это как вопрос о возможности, а не как команду. Если хочешь поручить действие, сформулируй его прямо.";
      questionType = "capability-clarification";
    } else if (/^(?:привет|здравствуй|здравствуйте|хай|доброе утро|добрый день|добрый вечер)(?: комплекс)?$/u.test(q)) {
      text = "Привет! Я на связи. Что хочешь узнать?";
      questionType = "greeting";
    } else if (/^(?:спасибо|спс|благодарю|спасибо большое|очень помогла|очень помог)$/u.test(q)) {
      text = "Пожалуйста! Если понадобится, продолжим.";
      questionType = "thanks";
    } else if (/^(?:(?:что|че|чо) (?:ты )?)?(?:делаешь|делаеш|делешь|далешь)(?: сейчас)?(?: комплекс)?$/.test(q)
      || /^(?:чем (?:ты )?)?занимаешься(?: сейчас)?(?: комплекс)?$/.test(q)) {
      text = "Сейчас я обрабатываю твой вопрос и готова помочь с Knowcraft.";
      questionType = "current-activity";
    } else if (/^(?:как дела|как ты|как жизнь|как поживаешь|ты тут|ты здесь|ты работаешь|че дела|чо дела|че как|чё как)$/u.test(q)) {
      text = "Я на связи и готова продолжить разговор. Что обсудим?";
      questionType = "small-talk";
    } else if (/^(?:о чем поболтать|о чем поговорить|о чем можем поговорить|о чем можем поболтать|предложи темы|предложи тему|какие темы обсудим|какие темы ты знаешь)$/u.test(q)) {
      const labels = {
        project: "идее и назначении Knowcraft",
        "assistant-role": "роли Комплекса",
        gameplay: "игровом мире и его механиках",
        mining: "добыче ресурсов",
        controls: "управлении роботом",
        scan: "сканировании территории",
        "world-concepts": "объектах игрового мира",
        player: "твоём игровом персонаже"
      };
      const seen = new Set();
      const topics = [];
      for (const entry of knowledge?.entries || []) {
        const label = labels[entry?.topic];
        const example = (entry?.questions || []).find(value => String(value || "").trim());
        if (entry?.verification?.status !== "verified" || !label || !example || seen.has(entry.topic)) continue;
        seen.add(entry.topic);
        topics.push({ label, example: String(example).trim(), id: entry.id });
      }
      if (topics.length) {
        text = "Можем обсудить:\n" + topics.slice(0, 6).map(item => "• " + item.label + " — например: «" + item.example + "»").join("\n");
        sourceEntryIds = topics.slice(0, 6).map(item => item.id);
      } else {
        text = "Пока в подтверждённой базе нет тем, которые я могу предложить.";
      }
      questionType = "topic-suggestions";
    } else if (/^(?:можешь ли ты|ты можешь|сможешь ли ты|умеешь ли ты)\b/u.test(q) && /\?$/u.test(String(question || "").trim())) {
      text = "Я поняла это как вопрос о возможности, а не как команду. Уточни, что именно ты хочешь узнать или поручить.";
      questionType = "capability-clarification";
    }
    if (!text) return null;
    return {
      text,
      generated: true,
      generationMethod: "fact-realizer-conversation",
      questionType,
      knownParts: sourceEntryIds.length,
      unknownParts: 0,
      partial: false,
      sourceEntryIds,
      factProvenance: sourceEntryIds,
      validation: { status: "runtime-grounded", reason: "conversation-state-or-verified-topic-index" }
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

  async function buildLogicExplanation(proofTree, realizeAtom, options = {}) {
    if (!proofTree || typeof proofTree !== "object" || typeof realizeAtom !== "function") return null;

    async function realizeNode(node) {
      if (!node || typeof node !== "object") return null;
      if (node.type === "atom") {
        const realized = await realizeAtom(node);
        const text = typeof realized === "string" ? realized : realized?.text;
        if (!String(text || "").trim()) return null;
        return {
          type: "atom",
          truth: node.truth || "unknown",
          text: String(text).trim(),
          reliability: realized?.reliability || null,
          factProvenance: Array.isArray(realized?.factProvenance)
            ? realized.factProvenance
            : [node.fact_id].filter(Boolean)
        };
      }

      if (node.type === "not") {
        const child = await realizeNode(node.child);
        if (!child) return null;
        const childTruth = child.reliability?.truth_state || "unknown";
        const invertedTruth = childTruth === "supported" ? "refuted"
          : childTruth === "refuted" ? "supported" : childTruth;
        return {
          type: "not",
          truth: node.truth || "unknown",
          text: "не (" + child.text + ")",
          reliability: child.reliability
            ? { ...child.reliability, truth_state: invertedTruth, combination: "not_same_reliability" }
            : null,
          factProvenance: child.factProvenance
        };
      }

      if (node.type !== "and" && node.type !== "or") return null;
      const children = Array.isArray(node.children) ? node.children : [];
      const selectedIndexes = Array.isArray(node.relevant_children)
        ? node.relevant_children
        : children.map((_, index) => index);
      const realizedChildren = [];
      for (const index of selectedIndexes) {
        if (!Number.isInteger(index) || index < 0 || index >= children.length) continue;
        const child = await realizeNode(children[index]);
        if (child) realizedChildren.push(child);
      }
      if (!realizedChildren.length) return null;
      const separator = node.type === "and" ? " и " : " или ";
      const scoredChildren = realizedChildren.filter(item =>
        typeof item.reliability?.score === "number" && Number.isFinite(item.reliability.score)
      );
      const supportedChildren = scoredChildren.filter(item => item.reliability.truth_state === "supported");
      const refutedChildren = scoredChildren.filter(item => item.reliability.truth_state === "refuted");
      let reliabilityScore = null;
      let reliabilityTruth = "unknown";
      if (node.type === "and") {
        if (refutedChildren.length) {
          reliabilityScore = Math.max(...refutedChildren.map(item => item.reliability.score));
          reliabilityTruth = "refuted";
        } else if (supportedChildren.length === realizedChildren.length) {
          reliabilityScore = Math.min(...supportedChildren.map(item => item.reliability.score));
          reliabilityTruth = "supported";
        }
      } else if (supportedChildren.length) {
        reliabilityScore = Math.max(...supportedChildren.map(item => item.reliability.score));
        reliabilityTruth = "supported";
      } else if (refutedChildren.length === realizedChildren.length) {
        reliabilityScore = Math.min(...refutedChildren.map(item => item.reliability.score));
        reliabilityTruth = "refuted";
      }
      const reliabilityLevel = reliabilityScore === null
        ? 0 : Math.min(6, Math.max(1, Math.round(reliabilityScore * 6)));
      return {
        type: node.type,
        truth: node.truth || "unknown",
        text: realizedChildren.map(item => item.text).join(separator),
        reliability: reliabilityScore === null ? null : {
          score: reliabilityScore,
          reliability_level: reliabilityLevel,
          reliability_label: ["unknown", "minimal", "low", "moderate", "high", "very_high", "exceptional"][reliabilityLevel],
          truth_state: reliabilityTruth,
          combination: node.type === "and" ? "and_minimum" : "or_maximum"
        },
        factProvenance: [...new Set(realizedChildren.flatMap(item => item.factProvenance))]
      };
    }

    const realized = await realizeNode(proofTree);
    if (!realized) return null;
    const truthLabels = {
      true: "Логический вывод подтверждается",
      false: "Логический вывод опровергается",
      unknown: "Логический вывод пока нельзя подтвердить"
    };
    const prefix = options.mode === "fact-composition"
      ? "По подтверждённым фактам"
      : (truthLabels[realized.truth] || truthLabels.unknown);
    return {
      text: prefix + ": " + realized.text + ".",
      generated: true,
      generationMethod: "fact-realizer-logical-proof",
      questionType: "logical-explanation",
      knownParts: realized.factProvenance.length,
      unknownParts: realized.truth === "unknown" ? 1 : 0,
      partial: realized.truth === "unknown",
      reliability: realized.reliability || null,
      answerPlan: {
        truth: realized.truth,
        reliability: realized.reliability || null,
        proofTree,
        realizedTree: realized
      },
      factProvenance: realized.factProvenance,
      validation: {
        status: "proof-tree-grounded",
        reason: "atomic-claims-realized-through-existing-fact-generator"
      }
    };
  }

  function buildKnowledgeGapAnswer(question) {
    const request = String(question || "").replace(/\s+/g, " ").trim().slice(0, 180);
    if (!request) return "Ответ не сформирован: в подтверждённых фактах не нашлось подходящих сведений.";
    return "По запросу «" + request + "» генератор не нашёл достаточных подтверждённых фактов, чтобы составить ответ.";
  }

  root.factRealizer = Object.freeze({ buildFactAnswer, buildConversationalAnswer, buildLiveWorldAnswer, buildUnverifiedCandidate, frameEpistemicClaim, buildLogicExplanation, realizePhrase, buildKnowledgeGapAnswer });
})();
