/*
 * Планирование фактических ответов и проверка утверждений.
 * Владеет определением типа вопроса, выбором сущности, assertion plans,
 * numeric facts и проверкой grounded values.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createFactAssertionPlanner({morphologyEngine=null,syntaxGenerator=null,factInference=null,reportWarning=()=>{}}={}) {
    if((morphologyEngine&&typeof morphologyEngine.analyzeWord!=="function")
      ||(syntaxGenerator&&typeof syntaxGenerator.realizeSentence!=="function")
      ||(factInference&&typeof factInference.resolve!=="function")
      ||typeof reportWarning!=="function") throw new Error("Fact assertion planner dependencies are invalid.");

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
        const morphology = morphologyEngine;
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
        if (!entity?.lemma || typeof morphologyEngine?.realizePhrase !== "function") return null;
        try {
          return await morphologyEngine.realizePhrase([{
            lemma: entity.lemma,
            partOfSpeech: "noun",
            features: {
              case: grammaticalCase,
              number: number || (entity.plural ? "plural" : "singular")
            }
          }]);
        } catch (error) {
          reportWarning("[Knowcraft assistant] Entity inflection unavailable:", error);
          return null;
        }
      }
    
      function capitalize(value) {
        const text = String(value || "");
        return text ? text[0].toLocaleUpperCase("ru") + text.slice(1) : text;
      }
    
      async function realizeKind(entity) {
        if (!Array.isArray(entity.kindParts) || typeof morphologyEngine?.realizePhrase !== "function") return entity.kind;
        try {
          return await morphologyEngine.realizePhrase(entity.kindParts);
        } catch (error) {
          reportWarning("[Knowcraft assistant] Description phrase realization unavailable:", error);
          return entity.kind;
        }
      }
    
      async function realizeOccupancy(entity) {
        const number = entity.plural ? "plural" : "singular";
        if (typeof syntaxGenerator?.realizeSentence !== "function") return entity.occupies;
        try {
          return await syntaxGenerator.realizeSentence({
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
          reportWarning("[Knowcraft assistant] Occupancy sentence realization unavailable:", error);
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
        if (typeof factInference?.resolve === "function") {
          const resolved = factInference.resolve(question, facts);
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
    

    return Object.freeze({
      normalize,getWords,includesAny,resolveEntity,detectQuestionType,inflectEntity,capitalize,
      realizeKind,realizeOccupancy,buildAssertionPlan,validateAssertionPlan,getAssertionText,
      joinAssertions,selectAssertions,detectQuestionPolarity,isCountQuestion,findCountFact,
      findNumericFact,validateNumericFact,formatNumericValue
    });
  }
  root.FactAssertionPlanner=Object.freeze({create:createFactAssertionPlanner});
})();
