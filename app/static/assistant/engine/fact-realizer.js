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
    const q = normalize(question);
    if (/^(что такое|кто такой|кто такая|расскажи о|расскажи про|что представляет собой|что за)\s/.test(q)
      || /^(что известно о|опиши)\s/.test(q)) return "description";

    if (/(можно ли|можно|нельзя ли|получится ли)\s+(пройти|проходить|проехать)|(?:пройти|проехать)\s+через|проходим\w*/.test(q)) {
      return "passability";
    }
    if (/(можно ли|можно|нельзя ли|получится ли)\s+(добыть|добывать|добывается)|добываем\w*/.test(q)) {
      return "minability";
    }
    if (/занима\w*.{0,30}клетк|сколько\s+клеток\s+занима/.test(q)) {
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

  async function describeProperties(properties, entity) {
    const clauses = [];
    const number = entity.plural ? "plural" : "singular";
    const accusative = await inflectEntity(entity, "accusative", number);
    const objectName = accusative || entity.object;
    if (properties.occupiesCell === true) clauses.push(await realizeOccupancy(entity));
    if (properties.passable === true) clauses.push(entity.through + " можно пройти");
    if (properties.passable === false) clauses.push(entity.through + " пройти нельзя");
    if (properties.minable === true) clauses.push(entity.minableObject + " можно добывать");
    if (properties.minable === false) clauses.push(entity.minableObject + " нельзя добывать");
    return clauses;
  }

  async function buildAssertionPlan(properties, entity) {
    const assertions = [];
    const number = entity.plural ? "plural" : "singular";

    if (properties.occupiesCell === true) {
      assertions.push({
        factKey: "properties.occupiesCell",
        value: true,
        text: await realizeOccupancy(entity)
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

  function getAssertionText(plan) {
    return plan.assertions.map(assertion => assertion.text).filter(Boolean);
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

  function formatNumericValue(value) {
    return new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 3 }).format(value);
  }

  async function buildFactAnswer(question, entry) {
    const facts = entry?.facts;
    if (entry?.verification?.status !== "verified" || !facts?.subject || !facts.kind || !facts.name) return null;

    const entity = await resolveEntity(question, facts);
    if (!entity) return null;

    const numericFact = findNumericFact(question, facts);
    if (numericFact) {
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
        sourceEntryId: entry.id
      };
    }

    const type = detectQuestionType(question);
    if (!type) return null;

    const properties = facts.properties || {};
    const answerPlan = await buildAssertionPlan(properties, entity);
    if (type === "description") {
      answerPlan.assertions.unshift({
        factKey: "kind",
        value: facts.kind,
        text: await realizeKind(entity)
      });
    }
    const propertyClauses = getAssertionText(answerPlan).filter((_, index) =>
      type !== "description" || index > 0
    );
    let text = "";

    if (type === "description") {
      text = entity.subject + " — " + answerPlan.assertions[0].text + ".";
      if (propertyClauses.length) text += " " + capitalize(propertyClauses[0]) + (propertyClauses.length > 1 ? ", " + propertyClauses.slice(1).join(", ") : "") + ".";
    } else if (type === "properties") {
      if (!propertyClauses.length) return null;
      const clauses = propertyClauses.map((clause, index) => index === 0
        ? clause[0].toLocaleLowerCase("ru") + clause.slice(1)
        : clause);
      text = entity.subject + ": " + clauses.join(", ") + ".";
    } else if (type === "passability") {
      if (typeof properties.passable !== "boolean") return null;
      const objectName = await inflectEntity(entity, "accusative", entity.plural ? "plural" : "singular");
      const throughPhrase = entity.plural ? entity.through : "через " + (objectName || entity.lemma);
      text = properties.passable
        ? "Да, " + throughPhrase + " можно пройти."
        : "Нет, " + throughPhrase + " пройти нельзя.";
    } else if (type === "minability") {
      if (typeof properties.minable !== "boolean") return null;
      const objectName = await inflectEntity(entity, "accusative", entity.plural ? "plural" : "singular");
      text = properties.minable
        ? "Да, можно добывать " + (objectName || entity.object) + "."
        : "Нет, добывать " + (objectName || entity.object) + " нельзя.";
    } else if (type === "occupancy") {
      if (typeof properties.occupiesCell !== "boolean") return null;
      text = properties.occupiesCell
        ? "Да, " + (await realizeOccupancy(entity)).toLocaleLowerCase("ru") + "."
        : "Нет, объект не занимает отдельную клетку.";
    }

    if (!text) return null;
    const usedPropertyCount = type === "description" || type === "properties"
      ? propertyClauses.length
      : 1;

    return {
      text,
      knownParts: (type === "description" ? 1 : 0) + usedPropertyCount,
      unknownParts: 0,
      partial: false,
      generated: true,
      realization: entity.plural ? "plural" : "singular",
      questionType: type,
      sourceEntryId: entry.id,
      answerPlan: {
        status: "verified",
        entityId: answerPlan.entityId,
        realization: answerPlan.realization,
        assertions: answerPlan.assertions
      },
      factProvenance: answerPlan.assertions.map(assertion => assertion.factKey)
    };
  }

  async function realizePhrase(parts) {
    if (typeof root.morphologyEngine?.realizePhrase !== "function") {
      return (parts || []).map(part => String(part.lemma || "")).filter(Boolean).join(" ");
    }
    return root.morphologyEngine.realizePhrase(parts);
  }

  root.factRealizer = Object.freeze({ buildFactAnswer, realizePhrase });
})();
