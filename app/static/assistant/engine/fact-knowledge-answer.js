/*
 * Реализация ответов по проверенным knowledge entries.
 * Содержит knowledge parts, atomic facts, structured propositions
 * и сборку фактологического ответа без обращения к executor.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createFactKnowledgeAnswer({assertionPlanner,morphologyEngine=null,utterancePlanner=null,getEntryReadModel=null}={}) {
    if(!assertionPlanner||typeof assertionPlanner.resolveEntity!=="function"
      ||typeof assertionPlanner.validateAssertionPlan!=="function") throw new Error("Fact knowledge answer requires assertion planning.");
    const {
      normalize,isCountQuestion,findCountFact,validateNumericFact,findNumericFact,
      formatNumericValue,resolveEntity,detectQuestionType,inflectEntity,capitalize,
      realizeKind,realizeOccupancy,buildAssertionPlan,validateAssertionPlan,
      selectAssertions,detectQuestionPolarity,joinAssertions
    } = assertionPlanner;

      function entryAssertionId(entry, key, fallback) {
        const ids = entry?.assertionIds?.[key];
        return Array.isArray(ids) && ids.length ? ids[0] : fallback;
      }
      function atomicAssertionId(entry, fact) {
        return fact?.assertionId || entry.id + ":atomicFacts:" + fact?.id;
      }

      function canonicalEntryView(entry, knowledge) {
        if (!entry) return null;
        if (entry.facts || Array.isArray(entry.atomicFacts)) return entry;
        const registry = knowledge?.registry
          || root.knowledgeSchema?.buildRegistry(knowledge, knowledge?.ontology);
        return getEntryReadModel?.(registry, entry)
          || root.knowledgeSchema?.getEntryReadModel?.(registry, entry)
          || entry;
      }

      function getEntryReadModel(entry, knowledge) {
        return canonicalEntryView(entry, knowledge);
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
        const morphology = morphologyEngine;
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
            factProvenance: [entry.id + ":entity:name"],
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
          const sentence = await utterancePlanner?.realizeRelation({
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
          const helpSentence = await utterancePlanner?.realizeRelation({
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
          factProvenance: selected.map(fact => atomicAssertionId(entry, fact)),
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
    
      function selectVerifiedEntryPropositions(question, entry, knowledge = null) {
        entry = canonicalEntryView(entry, knowledge);
        if (!entry || !entry.facts || typeof entry.facts !== "object") return null;
        const q = normalize(question).replace(/[?!.,;:]+$/u, "").trim();
        const facts = entry.facts || {};
        if (isCountQuestion(q)) {
          const countFact = findCountFact(facts);
          const validation = validateNumericFact(countFact, facts, entry);
          const lemma = facts.grammar?.lemma || facts.name;
          if (!countFact || !validation.valid || !lemma
            || !Number.isSafeInteger(countFact.value) || countFact.value < 0) return null;
          const factId = entryAssertionId(entry, "numericProperties." + countFact.key, entry.id + ":numericProperties:" + countFact.key);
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
            entryAssertionId(entry, "numericProperties." + key, entry.id + ":numericProperties:" + key)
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
            const factId = entryAssertionId(entry, "numericProperties." + storageKey, entry.id + ":numericProperties:" + storageKey);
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
        // Scalar properties become propositions only when the entry explicitly
        // declares how the property is referred to in questions. This avoids
        // guessing semantic labels from arbitrary storage keys.
        const propertyRecords = Object.entries(facts.properties || {});
        for (const [key, value] of propertyRecords) {
          const metadata = facts.propertyMetadata?.[key] || {};
          const aliases = [
            ...(Array.isArray(metadata.aliases) ? metadata.aliases : []),
            ...(Array.isArray(facts.propertyAliases?.[key]) ? facts.propertyAliases[key] : [])
          ].map(item => normalize(item)).filter(item => item.length >= 3);
          if (!aliases.length || !aliases.some(alias => q.includes(alias))) continue;
          const label = String(metadata.label || facts.propertyLabels?.[key] || "").trim();
          if (!label) continue;
          const factId = entryAssertionId(entry, "properties." + key, entry.id + ":properties:" + key);
          if (typeof value === "number" && Number.isFinite(value)) {
            return {
              kind: "structured-entry-numeric-property",
              sourceEntryId: entry.id,
              factIds: [factId],
              propositions: [{
                kind: "measurement-proposition",
                label,
                value,
                unit: String(metadata.unit || "").trim(),
                factId,
                epistemicStatus: entry.verification?.status || "unknown"
              }]
            };
          }
          let realizedValue = null;
          if (typeof value === "string" && value.trim()) realizedValue = value.trim();
          else if (typeof value === "boolean") {
            realizedValue = value ? metadata.trueText : metadata.falseText;
            if (typeof realizedValue !== "string" || !realizedValue.trim()) continue;
            realizedValue = realizedValue.trim();
          } else continue;
          return {
            kind: "structured-entry-property",
            sourceEntryId: entry.id,
            factIds: [factId],
            propositions: [{
              kind: "attribute-proposition",
              label,
              value: realizedValue,
              factId,
              epistemicStatus: entry.verification?.status || "unknown"
            }]
          };
        }

        const subjectFacts = (entry.atomicFacts || []).filter(fact =>
          fact && fact.subject?.id && fact.object && typeof fact.predicate === "string"
        );
        const subject = subjectFacts[0]?.subject;
        if (!subject) {
          const subjectName = String(facts.subject || facts.name || "").trim();
          const kind = String(facts.kind || "").trim();
          const aboutQuestion = /(?:знаешь о|что такое|расскажи о|расскажи про|опиши|для чего нужен)/u.test(q);
          if (!subjectName || !kind || !aboutQuestion) return null;
          const factId = entryAssertionId(entry, "entity.kind", entry.id + ":entity-metadata:kind");
          return {
            kind: "structured-entry-kind",
            sourceEntryId: entry.id,
            factIds: [factId],
            propositions: [{
              kind: "relation-proposition",
              predicate: "is_a",
              subject: {
                id: entry.id + ":subject",
                name: subjectName,
                agreement: {
                  person: 3,
                  number: "singular",
                  gender: facts.grammar?.gender === "f" ? "feminine" : "masculine"
                }
              },
              object: { id: entry.id + ":kind", name: kind },
              polarity: "positive",
              epistemicStatus: entry.verification?.status || "unknown",
              factId
            }]
          };
        }
        const mappedAtomicFact = subjectFacts.find(item => {
          const aliases = [
            ...(Array.isArray(item.questions) ? item.questions : []),
            ...(Array.isArray(item.aliases) ? item.aliases : [])
          ].map(normalize).filter(alias => alias.length >= 3);
          return aliases.some(alias => q.includes(alias));
        });
        if (mappedAtomicFact) {
          const object = atomicFactObjectConcept(mappedAtomicFact.object);
          if (!object) return null;
          const factId = atomicAssertionId(entry, mappedAtomicFact);
          return {
            kind: "structured-entry-atomic-relation",
            sourceEntryId: entry.id,
            factIds: [factId],
            propositions: [{
              kind: "relation-proposition",
              predicate: mappedAtomicFact.predicate,
              subject: {
                id: subject.id,
                name: subject.perspective === "first_person" ? "Я" : subject.name,
                agreement: subject.perspective === "first_person"
                  ? { person: 1, number: "singular", gender: "feminine" }
                  : { person: 3, number: "singular", gender: subject.gender || "masculine" }
              },
              object,
              polarity: mappedAtomicFact.polarity || "positive",
              epistemicStatus: entry.verification?.status || "unknown",
              factId
            }]
          };
        }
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
          const factId = entry.id + ":entity:name";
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
          const factId = atomicAssertionId(entry, creatorFact);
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
              factId: atomicAssertionId(entry, fact)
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
        const factIds = [atomicAssertionId(entry, typeFact)];
        const proposition = {
          kind: "relation-proposition",
          predicate: typeFact.predicate,
          subject: subjectConcept,
          object,
          polarity: "positive",
          factId: atomicAssertionId(entry, typeFact)
        };
        return {
          kind: "verified-entry-atomic-facts",
          sourceEntryId: entry.id,
          factIds,
          propositions: [proposition]
        };
      }
    
      async function buildFactAnswer(question, entry, knowledge) {
        entry = canonicalEntryView(entry, knowledge);
        // knowledgeParts are source text, not generated propositions. They are
        // deliberately excluded from ordinary answer construction.
        const atomicAnswer = await buildAtomicFactAnswer(question, entry);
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
          if(typeof morphologyEngine?.realizeCountedNoun!=="function")return null;
          const countedPhrase=await morphologyEngine.realizeCountedNoun(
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
            factProvenance:[entryAssertionId(entry, "numericProperties." + countFact.key, entry.id + ":numericProperties:" + countFact.key)],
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
            factProvenance: [entryAssertionId(entry, "numericProperties." + numericFact.key,
            entry.id + ":numericProperties:" + numericFact.key)],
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
          factProvenance: selected.map(assertion => {
            const key = assertion.factKey === "kind" ? "entity.kind" : assertion.factKey;
            return entryAssertionId(entry, key, entry.id + ":entity-metadata:" + assertion.factKey);
          })
        };
      }
    
    

    return Object.freeze({buildKnowledgePartsAnswer,realizeAction,getEntryReadModel,selectVerifiedEntryPropositions,buildFactAnswer});
  }
  root.FactKnowledgeAnswer=Object.freeze({create:createFactKnowledgeAnswer});
})();
