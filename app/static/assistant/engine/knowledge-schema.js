/*
 * Возможности и границы knowledge-schema.js
 *
 * Модуль нормализует записи базы знаний и объединяет их с онтологией в
 * реестр сущностей, понятий, фактов, текстовых утверждений и типизированных
 * отношений. Сохраняет источники и статусы проверки; отдельно формирует
 * для логического движка только подтверждённые факты.
 *
 * Поддерживает поиск понятий по ID и точным именам/синонимам, извлечение
 * упоминаний сущностей и понятий по точным алиасам, построение кандидатов
 * отношений по заданным шаблонам связок, предварительное определение речевого
 * акта и кандидатов утверждений. Предоставляет выборки фактов, связей,
 * утверждений и профиля сущности, а также сравнение двух сущностей.
 *
 * Ограничения: это схема и набор вспомогательных операций над знаниями,
 * а не полноценный NLU или механизм понимания намерений. Упоминания ищутся
 * по буквальным алиасам онтологии; свободные переформулировки, морфологические
 * варианты и контекстная неоднозначность сами по себе не разрешаются.
 * Отношения создаются только по явно заданным relationPatterns между
 * соседними распознанными упоминаниями. Речевой акт определяется простыми
 * лексическими/пунктуационными правилами и необязательным intent-параметром.
 * Полученные отношения и утверждения остаются кандидатами: модуль не
 * подтверждает истинность, не сохраняет новые знания и не исполняет команды.
 *
 * Качество результата зависит от полноты ontology, записей knowledge и
 * relationPatterns, а также от корректности переданного текста. Модуль
 * должен получать исправленный текст как единый входной источник.
 */
(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const ALLOWED_STATUSES = new Set(["verified", "planned", "unverified", "unknown"]);

  function normalizeStatus(value) {
    return ALLOWED_STATUSES.has(value) ? value : "unverified";
  }

  function clone(value) {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
  }

  function normalizeText(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  }

  function sourceFor(entry, factId) {
    const sources = Array.isArray(entry.sources) ? clone(entry.sources) : [];
    if (entry.verification?.review) {
      sources.push({ id: entry.verification.review, type: "review", reference: null });
    }
    return { entryId: entry.id || null, references: sources, factId: factId || null };
  }

  function makeFact(entry, key, value, options = {}) {
    return {
      id: options.id || entry.id + ":" + key,
      entityId: options.entityId || entry.concept_refs?.[0] || entry.id,
      key,
      value: clone(value),
      label: options.label || key,
      unit: options.unit || "",
      aliases: Array.isArray(options.aliases) ? options.aliases.slice() : [],
      verification: clone(entry.verification || { status: "unverified" }),
      source: sourceFor(entry, options.id || key),
      origin: options.origin || "recorded"
    };
  }

  function normalizeEntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    const status = normalizeStatus(entry.verification?.status);
    const verification = { ...(clone(entry.verification) || {}), status };
    const normalized = { ...entry, verification };
    if (entry.facts && typeof entry.facts === "object") {
      normalized.facts = { ...entry.facts };
      normalized.facts.properties = { ...(entry.facts.properties || {}) };
      normalized.facts.numericProperties = { ...(entry.facts.numericProperties || {}) };
      normalized.facts.derivedProperties = { ...(entry.facts.derivedProperties || {}) };
    }
    return normalized;
  }

  function indexOntology(ontology) {
    const concepts = Array.isArray(ontology?.concepts) ? ontology.concepts : [];
    const byId = new Map(concepts.filter(item => item?.id).map(item => [item.id, item]));
    const byAlias = new Map();
    for (const concept of concepts) {
      for (const alias of [concept.name, ...(concept.aliases || [])]) {
        const key = normalizeText(alias);
        if (!key) continue;
        if (!byAlias.has(key)) byAlias.set(key, []);
        byAlias.get(key).push(concept.id);
      }
    }
    return { concepts, byId, byAlias };
  }

  function buildRegistry(knowledge, ontology = null) {
    const entries = Array.isArray(knowledge?.entries) ? knowledge.entries : [];
    const hasCanonicalAssertions = Array.isArray(knowledge?.assertions);
    const ontologyIndex = indexOntology(ontology);
    const entities = [];
    const facts = [];
    const assertions = [];
    const statements = [];
    const relations = [];
    const factKeys = new Set();
    if (hasCanonicalAssertions) assertions.push(...knowledge.assertions.map(assertion => normalizeAssertion(assertion)));

    // Ontology concepts are the canonical nodes. Their parent/target/capability
    // links are retained as typed edges instead of being flattened into text.
    for (const concept of ontologyIndex.concepts) {
      entities.push({
        id: concept.id,
        name: concept.name || concept.id,
        kind: concept.type || "concept",
        parentId: concept.parent || null,
        description: concept.description || "",
        aliases: Array.isArray(concept.aliases) ? concept.aliases.slice() : [],
        grammar: clone(concept.grammar || {}),
        source: clone(concept.source || null),
        verification: { status: concept.verification?.status || "unverified" },
        ontology: true
      });
      if (concept.parent) relations.push({
        id: "ontology:parent:" + concept.id,
        from: concept.id, to: concept.parent, type: "is_a",
        verification: { status: "verified" }, source: { registry: "game-concepts.json" }
      });
      for (const [relationType, target] of Object.entries(concept.relations || {})) {
        const targets = Array.isArray(target) ? target : [target];
        for (const targetId of targets) if (targetId) relations.push({
          id: "ontology:" + relationType + ":" + concept.id + ":" + targetId,
          from: concept.id, to: targetId, type: relationType,
          verification: { status: "unverified" }, source: { registry: "game-concepts.json" }
        });
      }
      for (const field of ["targets", "target_concepts", "default_targets", "capabilities", "actions"]) {
        for (const targetId of Array.isArray(concept[field]) ? concept[field] : []) {
          relations.push({
            id: "ontology:" + field + ":" + concept.id + ":" + targetId,
            from: concept.id, to: targetId, type: field,
            verification: { status: "unverified" }, source: { registry: "game-concepts.json" }
          });
        }
      }
      if (concept.capability) relations.push({
        id: "ontology:capability:" + concept.id + ":" + concept.capability,
        from: concept.id, to: concept.capability, type: "uses_capability",
        verification: { status: "unverified" }, source: { registry: "game-concepts.json" }
      });
    }

    for (const rawEntry of entries) {
      const entry = normalizeEntry(rawEntry);
      if (!entry) continue;
      const refs = Array.isArray(entry.concept_refs) ? entry.concept_refs.filter(Boolean) : [];
      const linkedAssertions = hasCanonicalAssertions
        ? assertions.filter(assertion => assertion.provenance?.details?.entryId === entry.id) : [];
      const atomicSubjectRef = linkedAssertions.find(assertion => assertion.kind === "relation")
        ?.arguments?.find(argument => argument.role === "subject")?.value?.id
        || (entry.atomicFacts || []).find(fact => fact?.subject?.id && fact.subject.perspective !== "category")?.subject.id;
      const concreteRef = entry.entity?.id
        || refs.find(id => ontologyIndex.byId.get(id)?.type === "entity")
        || atomicSubjectRef || refs.find(id => ontologyIndex.byId.has(id)) || entry.id;
      const entryAssertions = hasCanonicalAssertions ? [] : assertionsFromLegacyEntry(entry, concreteRef);
      assertions.push(...entryAssertions);
      const entityMetadata = entry.entity || (entry.facts ? {
        id: concreteRef, name: entry.facts.name || entry.facts.subject || entry.id,
        kind: entry.facts.kind || null, grammar: entry.facts.grammar || {}
      } : null);
      if (entityMetadata && typeof entityMetadata === "object") {
        const kindAssertion = linkedAssertions.find(assertion => assertion.predicate?.id === "property.kind");
        const canonicalKind = kindAssertion?.arguments?.find(argument => argument.role === "value")?.value?.value;
        const factEntity = {
          id: concreteRef, entryId: entry.id,
          name: entityMetadata.name || entityMetadata.subjectLabel || entry.id,
          kind: entityMetadata.kind || canonicalKind || null, grammar: clone(entityMetadata.grammar || {}),
          propertyMetadata: clone(entityMetadata.propertyMetadata || {}),
          verification: clone(entry.verification), source: sourceFor(entry, entry.id), ontology: false
        };
        const existing = entities.find(item => item.id === concreteRef);
        if (existing) Object.assign(existing, {
          entryId: entry.id, name: factEntity.name, kind: factEntity.kind,
          grammar: factEntity.grammar, propertyMetadata: factEntity.propertyMetadata,
          verification: factEntity.verification, factSource: factEntity.source
        });
        else entities.push(factEntity);
      }
      if (entry.facts && typeof entry.facts === "object") {
        for (const key of ["name", "kind"]) {
          const item = entry.facts[key];
          if (typeof item !== "string" || !item.trim()) continue;
          const fact = makeFact(entry, "facts." + key, item, {
            entityId: concreteRef, label: key, id: entry.id + ":facts:" + key
          });
          if (!factKeys.has(fact.id)) { facts.push(fact); factKeys.add(fact.id); }
        }
        for (const [key, item] of Object.entries(entry.facts.properties || {})) {
          if (!["string", "number", "boolean"].includes(typeof item) && item !== null) continue;
          const fact = makeFact(entry, "properties." + key, item, {
            entityId: concreteRef, label: key, id: entry.id + ":properties:" + key
          });
          if (!factKeys.has(fact.id)) { facts.push(fact); factKeys.add(fact.id); }
        }
        for (const [key, record] of Object.entries(entry.facts.numericProperties || {})) {
          if (!record || typeof record.value !== "number" || !Number.isFinite(record.value)) continue;
          const fact = makeFact(entry, "numericProperties." + key, record.value, {
            entityId: concreteRef, label: record.label || key, unit: record.unit,
            aliases: record.aliases, id: entry.id + ":numeric:" + key
          });
          if (!factKeys.has(fact.id)) { facts.push(fact); factKeys.add(fact.id); }
        }
        for (const [key, rule] of Object.entries(entry.facts.derivedProperties || {})) {
          if (!rule || !Array.isArray(rule.inputs)) continue;
          statements.push({
            id: entry.id + ":derived:" + key, entityId: concreteRef,
            type: "derivation", key, rule: clone(rule),
            verification: clone(entry.verification), source: sourceFor(entry, key)
          });
        }
      }

      for (const conceptId of refs) {
        relations.push({
          id: entry.id + ":references:" + conceptId,
          from: conceptId, to: entry.id, type: "has_knowledge",
          verification: clone(entry.verification), source: sourceFor(entry, conceptId)
        });
      }

      // Preserve every knowledge entry as a sourced statement, even when it
      // has not yet been decomposed into atomic properties. Its status remains
      // the entry's status; prose is never silently promoted to verified facts.
      const parts = Array.isArray(entry.knowledgeParts) ? entry.knowledgeParts : [];
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        if (!part || !String(part.text || "").trim()) continue;
        const status = part.status === "unknown" ? "unknown"
          : part.status === "known" && entry.verification.status === "verified" ? "verified"
          : entry.verification.status;
        statements.push({
          id: entry.id + ":statement:" + index,
          entityId: concreteRef,
          conceptIds: refs.slice(),
          type: "statement",
          text: String(part.text).trim(),
          status,
          verification: clone(entry.verification),
          source: sourceFor(entry, entry.id)
        });
      }

      // entry.answer is legacy presentation text, not a knowledge assertion.
      // It must not be promoted into the semantic registry; response generation
      // must use structured facts and their provenance instead.

      const plannedText = String(entry.plannedAnswer || "").trim();
      if (plannedText && entry.verification.status === "planned") {
        statements.push({
          id: entry.id + ":planned",
          entityId: concreteRef,
          conceptIds: refs.slice(),
          type: "statement",
          text: plannedText,
          status: "planned",
          verification: clone(entry.verification),
          source: sourceFor(entry, entry.id)
        });
      }
    }

    // Relation records are projections of canonical assertions, never independent facts.
    for (const assertion of assertions) {
      if (assertion.kind !== "relation") continue;
      const subject = assertion.arguments.find(argument => argument.role === "subject")?.value;
      const object = assertion.arguments.find(argument => argument.role === "object")?.value;
      if (!subject?.id || !object?.id) continue;
      relations.push({
        id: "assertion-projection:" + assertion.id, assertionId: assertion.id,
        from: subject.id, to: object.id, type: assertion.predicate.id,
        verification: { status: assertion.epistemic.status },
        source: { assertionId: assertion.id, provenance: clone(assertion.provenance) }
      });
    }

    // Legacy fact records are read-model projections of canonical attribute
    // assertions. Each projection links back to its sole source via assertionId.
    for (const assertion of assertions) {
      if (assertion.kind !== "attribute" && assertion.kind !== "measurement") continue;
      const subject = assertion.arguments.find(argument => argument.role === "subject")?.value;
      const typed = assertion.arguments.find(argument => argument.role === "value")?.value;
      if (!subject?.id || !typed) continue;
      const metadata = typed.metadata || {};
      facts.push({
        id: assertion.id, assertionId: assertion.id, entityId: subject.id,
        key: metadata.key || assertion.predicate.id, value: clone(typed.value),
        label: metadata.label || metadata.key || assertion.predicate.id,
        unit: typed.unit || "", aliases: clone(metadata.aliases || []),
        verification: { status: assertion.epistemic.status, confidence: assertion.epistemic.confidence ?? null },
        source: { entryId: assertion.provenance?.details?.entryId || null, assertionId: assertion.id },
        provenance: clone(assertion.provenance), origin: "assertion-projection"
      });
    }

    // Attach ontology labels and aliases to fact-bearing entities and create
    // explicit entity-to-fact edges for graph traversal.
    for (const fact of facts) {
      relations.push({
        id: "fact-link:" + fact.id, from: fact.entityId, to: fact.id,
        type: "has_fact", verification: clone(fact.verification), source: fact.source
      });
    }

    const canonicalOntology = ontology ? adaptLegacyOntology(ontology, assertions) : null;
    return {
      schema: "knowcraft.knowledge",
      schemaVersion: 2,
      language: knowledge?.language || ontology?.language || "ru",
      entities, concepts: ontologyIndex.concepts.map(clone),
      assertions, facts, statements, relations,
      ontologyVersion: ontology?.version ?? null,
      canonicalOntology,
      assertionValidation: canonicalOntology
        ? assertions.map(assertion => ({ id: assertion.id, ...validateAssertion(assertion, canonicalOntology) }))
        : []
    };
  }

  function normalize(knowledge, ontology = null) {
    if (!knowledge || typeof knowledge !== "object") throw new TypeError("Knowledge base must be an object.");
    const entries = Array.isArray(knowledge.entries) ? knowledge.entries.map(normalizeEntry).filter(Boolean) : [];
    const normalized = { ...knowledge, entries };
    if (normalized.schema === "knowcraft.knowledge-base" && normalized.version !== 2) {
      throw new TypeError("Unsupported canonical knowledge-base version.");
    }
    if (normalized.schema === "knowcraft.knowledge-base" && !Array.isArray(normalized.assertions)) {
      throw new TypeError("Canonical knowledge base must contain an assertions array.");
    }
    normalized.registry = buildRegistry(normalized, ontology);
    const invalidAssertions = normalized.registry.assertionValidation.filter(item => !item.valid);
    if (normalized.schema === "knowcraft.knowledge-base" && invalidAssertions.length) {
      throw new TypeError("Invalid canonical knowledge assertions: " + invalidAssertions.map(item =>
        item.id + ": " + item.errors.join(", ")
      ).join("; "));
    }
    normalized.ontology = ontology || null;
    return normalized;
  }

  function toLogicFacts(registry) {
    const assertions = (registry?.assertions || []).filter(assertion =>
      assertion.epistemic?.status === "verified"
      && (assertion.kind === "attribute" || assertion.kind === "measurement")
    );
    const projected = assertions.map(assertion => {
      const typed = assertion.arguments?.find(argument => argument.role === "value")?.value;
      const metadata = typed?.metadata || {};
      return {
        id: assertion.id,
        assertionId: assertion.id,
        key: metadata.key || assertion.predicate.id,
        value: typed?.value,
        label: metadata.label || metadata.key || assertion.predicate.id,
        unit: typed?.unit || "",
        verification: { status: assertion.epistemic.status, confidence: assertion.epistemic.confidence ?? null },
        source: assertion.provenance?.sourceId || assertion.id,
        provenance: clone(assertion.provenance)
      };
    });
    if (projected.length) return projected;
    return (registry?.facts || []).filter(fact => fact.verification?.status === "verified")
      .map(fact => ({
        id: fact.id, key: fact.key, value: fact.value,
        label: fact.label, verification: fact.verification,
        source: fact.source?.entryId || fact.id
      }));
  }

  function getConcept(registry, id) {
    return (registry?.concepts || []).find(concept => concept.id === id) || null;
  }

  function findConcepts(registry, query) {
    const key = normalizeText(query);
    if (!key) return [];
    return (registry?.concepts || []).filter(concept =>
      [concept.name, ...(concept.aliases || [])].some(alias => normalizeText(alias) === key)
    );
  }

  function extractMeaning(registry, text) {
    const source = normalizeText(text);
    if (!source) return { entities: [], concepts: [], unresolved: [] };
    const byId = new Map((registry?.concepts || []).map(item => [item.id, item]));
    const aliases = [];
    for (const concept of registry?.concepts || []) {
      for (const alias of [concept.name, ...(concept.aliases || [])]) {
        const value = normalizeText(alias).replace(/\\s+/g, " ");
        if (value) aliases.push({ value, conceptId: concept.id });
      }
    }
    aliases.sort((a, b) => b.value.length - a.value.length);
    const occupied = [];
    const entities = [], concepts = [], unresolved = [];
    const seen = new Set();
    for (const alias of aliases) {
      const escaped = alias.value.split(" ").map(part =>
        part.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&")
      ).join("\\s+");
      const pattern = new RegExp("(^|[^\\p{L}\\p{N}])(" + escaped + ")(?=$|[^\\p{L}\\p{N}])", "giu");
      let match;
      while ((match = pattern.exec(source))) {
        const start = match.index + match[1].length;
        const end = start + match[2].length;
        if (occupied.some(range => start < range.end && end > range.start)) continue;
        const key = start + ":" + end;
        if (seen.has(key)) continue;
        const candidates = aliases.filter(item => item.value === alias.value)
          .map(item => item.conceptId).filter((id, index, all) => all.indexOf(id) === index);
        const mention = {
          surface: String(text).slice(start, end),
          start, end, conceptIds: candidates,
          status: candidates.length === 1 ? "resolved" : "ambiguous"
        };
        if (candidates.length === 1) {
          const concept = byId.get(candidates[0]);
          mention.conceptId = concept.id;
          mention.type = concept.type || "concept";
          (mention.type === "entity" ? entities : concepts).push(mention);
        } else {
          unresolved.push(mention);
        }
        occupied.push({ start, end });
        seen.add(key);
      }
    }
    return { entities, concepts, unresolved };
  }

  function extractRelationCandidates(meaning, text, semantics) {
    const source = normalizeText(text);
    if (!source || !meaning || !semantics || !semantics.relationPatterns) return [];
    const mentions = [...(meaning.entities || []), ...(meaning.concepts || [])]
      .filter(item => item?.status === "resolved" && item.conceptId && Number.isInteger(item.start) && Number.isInteger(item.end))
      .sort((a, b) => a.start - b.start);
    const candidates = [];
    for (let index = 0; index < mentions.length - 1; index += 1) {
      const left = mentions[index], right = mentions[index + 1];
      if (left.end > right.start) continue;
      const connector = source.slice(left.end, right.start).trim().replace(/\\s+/g, " ");
      if (!connector) continue;
      for (const [relationType, definitions] of Object.entries(semantics.relationPatterns)) {
        for (const definition of Array.isArray(definitions) ? definitions : []) {
          let matches = false;
          try { matches = new RegExp("^(?:" + definition.pattern + ")$", "iu").test(connector); }
          catch (_) { continue; }
          if (!matches) continue;
          const subject = definition.subject === "right" ? right : left;
          const object = definition.object === "left" ? left : right;
          candidates.push({
            relationType,
            subjectConceptId: subject.conceptId,
            objectConceptId: object.conceptId,
            polarity: definition.polarity === "negative" ? "negative" : "positive",
            status: "candidate",
            assertion: false,
            evidence: {
              text: String(text).slice(left.start, right.end),
              connector: String(text).slice(left.end, right.start).trim(),
              start: left.start,
              end: right.end
            }
          });
          break;
        }
        if (candidates.length && candidates[candidates.length - 1].evidence.start === left.start
          && candidates[candidates.length - 1].evidence.end === right.end) break;
      }
    }
    return candidates;
  }

  function classifySpeechAct(text, intent = null) {
    const value = normalizeText(text);
    if (!value) return "unknown";
    if (/[?？]\s*$/.test(String(text))
      || /^(?:кто|что|где|когда|почему|зачем|как|какой|какая|какие|какое|кому|чей|чья|чье|чьи|сколько|есть ли)(?![\p{L}\p{N}])/u.test(value)) {
      return "question";
    }
    if (/^(?:если|при условии|допустим|предположим)(?![\p{L}\p{N}])/u.test(value)) return "conditional";
    if (/^(?:возможно|вероятно|кажется|похоже|думаю|предполагаю|мне кажется)(?![\p{L}\p{N}])/u.test(value)) return "hypothesis";
    if (/^(?:необходимо|нужно|пожалуйста|сделай|покажи|объясни|расскажи|проверь|найди|создай|добавь|удали|измени)(?![\p{L}\p{N}])/u.test(value)) {
      return "directive";
    }
    if (["question", "information_request", "identity_question"].includes(intent)) return "question";
    return "assertion";
  }

  function extractClaimCandidates(relations, text, intent = null) {
    const speechAct = classifySpeechAct(text, intent);
    return (Array.isArray(relations) ? relations : []).map((relation, index) => ({
      id: "message-claim:" + index,
      kind: speechAct === "question" ? "query"
        : speechAct === "conditional" ? "conditional"
        : speechAct === "hypothesis" ? "hypothesis"
        : speechAct === "directive" ? "directive"
        : "claim",
      subjectConceptId: relation.subjectConceptId,
      predicate: relation.relationType,
      objectConceptId: relation.objectConceptId,
      polarity: relation.polarity || "positive",
      speechAct,
      status: "candidate",
      // A declarative sentence is only linguistically assertive. It is not
      // evidence that the proposition is true or safe to store as a fact.
      declarativeForm: speechAct === "assertion",
      assertion: false,
      evidence: clone(relation.evidence)
    }));
  }

  function getEntityFacts(registry, entityId, options = {}) {
    const includeUnverified = options.includeUnverified === true;
    const assertions = (registry?.assertions || []).filter(assertion =>
      assertion.kind === "attribute" || assertion.kind === "measurement"
    );
    const projected = assertions.flatMap(assertion => {
      const subject = assertion.arguments?.find(argument => argument.role === "subject")?.value;
      const valueArgument = assertion.arguments?.find(argument => argument.role === "value");
      const typed = valueArgument?.value;
      if (subject?.id !== entityId || !typed) return [];
      const metadata = typed.metadata || {};
      const key = metadata.key || assertion.predicate.id;
      const status = assertion.epistemic?.status || "unverified";
      return [{
        id: assertion.id, assertionId: assertion.id, entityId, key,
        value: typed.value, label: metadata.label || key,
        unit: typed.unit || "", aliases: clone(metadata.aliases || []),
        verification: { status, confidence: assertion.epistemic?.confidence ?? null },
        source: { entryId: assertion.provenance?.details?.entryId || null, assertionId: assertion.id },
        assertion: clone(assertion)
      }];
    });
    const projectedKeys = new Set(projected.map(fact => fact.key));
    const legacyMetadata = (registry?.facts || []).filter(fact =>
      fact.entityId === entityId && !projectedKeys.has(fact.key)
    );
    return [...projected, ...legacyMetadata].filter(fact =>
      includeUnverified || fact.verification?.status === "verified"
    );
  }

  // Build an ephemeral compatibility view for consumers that still expect
  // the former entry shape. Canonical assertions remain the only stored source.
  function getEntryReadModel(registry, entry) {
    if (!entry || typeof entry !== "object") return null;
    const entryId = String(entry.id || "");
    const assertions = (registry?.assertions || []).filter(assertion =>
      assertion.provenance?.details?.entryId === entryId
    );
    const entity = entry.entity || {};
    const facts = {
      name: entity.name || entity.subjectLabel || entryId,
      subject: entity.subjectLabel || entity.name || entryId,
      kind: entity.kind || null,
      grammar: clone(entity.grammar || {}),
      propertyMetadata: clone(entity.propertyMetadata || {}),
      properties: {},
      numericProperties: {},
      derivedProperties: {}
    };
    const atomicFacts = [];
    const assertionIds = {};
    for (const assertion of assertions) {
      if (assertion.kind === "relation") {
        const original = assertion.provenance?.details?.record;
        if (original && typeof original === "object") atomicFacts.push({ ...clone(original), assertionId: assertion.id });
        continue;
      }
      if (assertion.kind !== "attribute" && assertion.kind !== "measurement") continue;
      const typed = assertion.arguments?.find(argument => argument.role === "value")?.value;
      if (!typed) continue;
      const metadata = typed.metadata || {};
      const rawKey = String(metadata.key || assertion.predicate?.id || "");
      const isNumeric = rawKey.startsWith("numericProperties.") || assertion.kind === "measurement";
      const key = rawKey.replace(/^(?:properties|numericProperties)\./u, "");
      if (!key) continue;
      if (!Array.isArray(assertionIds[rawKey])) assertionIds[rawKey] = [];
      assertionIds[rawKey].push(assertion.id);
      if (rawKey === "entity.kind") {
        facts.kind = typed.value;
        continue;
      }
      if (isNumeric) {
        facts.numericProperties[key] = {
          value: typed.value,
          ...(typed.unit ? { unit: typed.unit } : {}),
          ...(metadata.label ? { label: metadata.label } : {}),
          ...(Array.isArray(metadata.aliases) ? { aliases: clone(metadata.aliases) } : {})
        };
      } else if (metadata.collection === "set") {
        const values = Array.isArray(facts.properties[key]) ? facts.properties[key] : [];
        values[Number.isInteger(metadata.index) ? metadata.index : values.length] = typed.value;
        facts.properties[key] = values;
      } else {
        facts.properties[key] = typed.value;
      }
    }
    for (const values of Object.values(facts.properties)) {
      if (Array.isArray(values)) {
        for (let index = 0; index < values.length; index += 1) {
          if (values[index] === undefined) values[index] = null;
        }
      }
    }
    return {
      ...entry,
      facts,
      atomicFacts,
      canonicalAssertions: assertions,
      assertionIds
    };
  }

  function getRelatedConcepts(registry, conceptId, options = {}) {
    const allowed = Array.isArray(options.types) ? new Set(options.types) : null;
    const includeUnverified = options.includeUnverified === true;
    const concepts = new Map((registry?.concepts || []).map(item => [item.id, item]));
    return (registry?.relations || []).filter(relation =>
      relation.from === conceptId &&
      (!allowed || allowed.has(relation.type)) &&
      (includeUnverified || relation.verification?.status === "verified")
    ).map(relation => ({
      relation: relation.type,
      status: relation.verification?.status || "unverified",
      concept: concepts.get(relation.to) || null,
      targetId: relation.to
    }));
  }

  function getConceptStatements(registry, conceptId, options = {}) {
    return (registry?.statements || []).filter(item =>
      (item.entityId === conceptId || (item.conceptIds || []).includes(conceptId)) &&
      (options.includeUnverified === true || item.status === "verified")
    );
  }

  function getConceptRelations(registry, conceptId, options = {}) {
    const includeUnverified = options.includeUnverified === true;
    return (registry?.relations || []).filter(relation =>
      (relation.from === conceptId || relation.to === conceptId) &&
      (includeUnverified || relation.verification?.status === "verified")
    );
  }

  function getEntityProfile(registry, entityId, options = {}) {
    const entity = (registry?.entities || []).find(item => item.id === entityId) || null;
    if (!entity) return null;
    return {
      entity,
      facts: getEntityFacts(registry, entityId, options),
      related: getRelatedConcepts(registry, entityId, {
        includeUnverified: options.includeUnverified === true
      }),
      statements: (registry?.statements || []).filter(item =>
        (item.entityId === entityId || (item.conceptIds || []).includes(entityId)) &&
        (options.includeUnverified === true || item.status === "verified")
      )
    };
  }

  function compareEntities(registry, leftId, rightId) {
    const left = (registry?.entities || []).find(item => item.id === leftId);
    const right = (registry?.entities || []).find(item => item.id === rightId);
    if (!left || !right) return { found: false, shared: [], different: [], unknown: [] };
    const verified = entityId => getEntityFacts(registry, entityId)
      .reduce((map, fact) => { map.set(fact.key, fact); return map; }, new Map());
    const a = verified(leftId), b = verified(rightId);
    const keys = new Set([...a.keys(), ...b.keys()]);
    const shared = [], different = [], unknown = [];
    for (const key of keys) {
      const fa = a.get(key), fb = b.get(key);
      if (fa && fb) {
        if (JSON.stringify(fa.value) === JSON.stringify(fb.value)) shared.push({ key, value: fa.value });
        else different.push({ key, left: fa.value, right: fb.value });
      } else unknown.push({ key, knownFor: fa ? leftId : rightId });
    }
    return { found: true, left: { id: left.id, name: left.name }, right: { id: right.id, name: right.name }, shared, different, unknown };
  }


  // Canonical, versioned contracts shared by knowledge ingestion and retrieval.
  // Legacy knowledge-base and ontology documents are not silently rewritten:
  // callers can validate/migrate them explicitly before adopting these shapes.
  const ASSERTION_SCHEMA = "knowcraft.assertion";
  const ASSERTION_VERSION = 2;
  const ONTOLOGY_SCHEMA = "knowcraft.ontology";
  const ASSERTION_KINDS = new Set([
    "relation", "attribute", "measurement", "event", "action", "rule", "statement"
  ]);
  const EPISTEMIC_STATUSES = new Set([
    "unverified", "verified", "unknown", "disputed", "hypothesis",
    "supported", "refuted", "conflicting", "observed", "attributed", "derived", "inferred", "conflicted"
  ]);
  const PROVENANCE_CHANNELS = new Set([
    "game_observation", "dialogue", "preloaded_knowledge"
  ]);
  const ASSERTION_RECORD_TYPES = new Set(["observation", "assertion", "rule", "inference"]);
  const PROVENANCE_RECORD_TYPES = new Set([...ASSERTION_RECORD_TYPES, "dialogue-act"]);
  const ONTOLOGY_METACLASSES = new Set([
    "entity", "concept", "event", "action", "property", "predicate", "role", "unit"
  ]);
  const VALUE_TYPES = new Set([
    "entity_ref", "concept_ref", "event_ref", "action_ref",
    "string", "number", "boolean", "measurement"
  ]);
  const CONTEXT_KINDS = new Set([
    "temporal", "spatial", "situation", "communicative", "conditions", "domain"
  ]);

  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }


  function epistemicStatusFromLegacy(value) {
    const status = normalizeStatus(value);
    return status === "planned" ? "unverified" : status;
  }

  function typedValue(value, metadata = null, unit = null) {
    let result;
    if (typeof value === "boolean") result = { type: "boolean", value };
    else if (typeof value === "number" && Number.isFinite(value)) {
      result = unit ? { type: "measurement", value, unit: String(unit) } : { type: "number", value };
    } else if (typeof value === "string") result = { type: "string", value };
    else result = { type: "string", value: JSON.stringify(value) };
    if (metadata !== null && metadata !== undefined) result.metadata = clone(metadata);
    return result;
  }

  function legacyObjectValue(value) {
    const source = isPlainObject(value) ? clone(value) : { value: clone(value) };
    const typeMap = { entity: "entity_ref", person: "entity_ref", concept: "concept_ref", action: "action_ref", event: "event_ref" };
    const referenceType = typeMap[source.type];
    if (referenceType && typeof source.id === "string" && source.id.trim()) {
      return { type: referenceType, id: source.id, metadata: source };
    }
    const phrase = Array.isArray(source.phrase)
      ? source.phrase.map(item => item?.lemma || "").filter(Boolean).join(" ")
      : [source.head?.lemma, ...(source.modifiers || []).map(item => item?.lemma)].filter(Boolean).join(" ");
    return { type: "string", value: phrase || source.name || source.lemma || source.type || JSON.stringify(source), metadata: source };
  }

  function assertionSource(entry, recordId, rawRecord = null) {
    const status = normalizeStatus(entry.verification?.status);
    const rawChannel = entry.provenance?.channel || entry.source?.channel || "preloaded_knowledge";
    const channel = ({
      "pre-entered-knowledge": "preloaded_knowledge",
      "game-observation": "game_observation"
    })[rawChannel] || rawChannel;
    const recordedAt = entry.recordedAt || entry.updatedAt || entry.createdAt || "1970-01-01T00:00:00.000Z";
    return {
      channel: PROVENANCE_CHANNELS.has(channel) ? channel : null,
      sourceId: String(recordId || entry.id || "knowledge-base"),
      author: String(entry.author || entry.source?.author || "knowledge-base"),
      recordedAt,
      method: String(entry.provenance?.method || "legacy-knowledge-base-import"),
      messageId: null,
      recordType: "assertion",
      details: {
        entryId: entry.id || null,
        verification: clone(entry.verification || { status }),
        timestampStatus: entry.recordedAt || entry.updatedAt || entry.createdAt ? "provided" : "not_recorded",
        sources: clone(entry.sources || []),
        record: rawRecord === null ? undefined : clone(rawRecord)
      }
    };
  }

  function epistemicPolicy(status, provenance = []) {
    const normalizedStatus = EPISTEMIC_STATUSES.has(status) ? status : "unknown";
    const sources = Array.isArray(provenance) ? provenance : [provenance];
    const channels = new Set();
    for (const item of sources) {
      const candidates = [
        item?.channel, ...(Array.isArray(item?.channels) ? item.channels : []),
        item?.source?.channel, ...(Array.isArray(item?.source?.channels) ? item.source.channels : [])
      ];
      for (const channel of candidates) if (PROVENANCE_CHANNELS.has(channel)) channels.add(channel);
    }
    const hasKnownChannel = channels.size > 0;
    const directlyObservedGameState = normalizedStatus === "observed"
      && channels.has("game_observation");
    const mayAssertAsFact = hasKnownChannel
      && (normalizedStatus === "verified" || directlyObservedGameState);
    return {
      status: normalizedStatus,
      mayAssertAsFact,
      requiresAttribution: channels.has("dialogue"),
      requiresUncertaintyFraming: !mayAssertAsFact
    };
  }

  function createAssertion(input, ontology = null) {
    const assertion = {
      schema: ASSERTION_SCHEMA, version: ASSERTION_VERSION,
      id: String(input.id || ""), logicalKey: String(input.logicalKey || input.id || ""),
      kind: input.kind || "attribute",
      predicate: { id: String(input.predicate?.id || input.predicate || "") },
      arguments: clone(input.arguments || []),
      epistemic: {
        status: input.epistemic?.status || "unverified",
        confidence: input.epistemic?.confidence ?? null,
        scope: String(input.epistemic?.scope || "record-level")
      },
      provenance: clone(input.provenance || {}),
      context: clone(input.context || []),
      evidenceIds: clone(input.evidenceIds || []),
      derivationId: input.derivationId ?? null
    };
    if (input.validity !== undefined) assertion.validity = clone(input.validity);
    const validation = validateAssertion(assertion, ontology);
    if (!validation.valid) {
      const error = new TypeError("Invalid Assertion v2: " + validation.errors.join("; "));
      error.validation = validation;
      throw error;
    }
    return assertion;
  }

  function normalizeAssertion(assertion, ontology = null) {
    if (!isPlainObject(assertion)) throw new TypeError("Assertion must be an object.");
    return createAssertion(assertion, ontology);
  }

  function assertionFromLegacyAtomicFact(entry, atomicFact) {
    if (!atomicFact || !isPlainObject(atomicFact.subject) || !atomicFact.predicate || atomicFact.object === undefined) return null;
    const id = String(atomicFact.id || (entry.id + ":atomic:" + atomicFact.predicate));
    return createAssertion({
      id: entry.id + ":assertion:" + id,
      logicalKey: "knowledge-base:" + entry.id + ":atomic:" + id,
      kind: "relation",
      predicate: { id: String(atomicFact.predicate) },
      arguments: [
        { role: "subject", value: {
          type: atomicFact.subject.perspective === "category" ? "concept_ref" : "entity_ref",
          id: String(atomicFact.subject.id || entry.id),
          metadata: clone(atomicFact.subject)
        } },
        { role: "object", value: legacyObjectValue(atomicFact.object) }
      ],
      epistemic: { status: epistemicStatusFromLegacy(entry.verification?.status), confidence: null, scope: String(entry.verification?.scope || "record-level") },
      provenance: assertionSource(entry, id, atomicFact),
      context: [], evidenceIds: [], derivationId: null
    });
  }

  function assertionsFromLegacyEntry(entry, entityId) {
    const assertions = [];
    const epistemic = { status: epistemicStatusFromLegacy(entry.verification?.status), confidence: null, scope: String(entry.verification?.scope || "record-level") };
    const facts = entry.facts || {};
    for (const [key, value] of Object.entries(facts.properties || {})) {
      if (!["string", "number", "boolean"].includes(typeof value) && value !== null) continue;
      assertions.push(createAssertion({
        id: entry.id + ":assertion:property:" + key,
        logicalKey: "knowledge-base:" + entry.id + ":property:" + key,
        kind: "attribute", predicate: { id: "property." + key },
        arguments: [
          { role: "subject", value: { type: "entity_ref", id: entityId } },
          { role: "value", value: typedValue(value, { key: "properties." + key, label: key }) }
        ],
        epistemic, provenance: assertionSource(entry, entry.id + ":property:" + key),
        context: [], evidenceIds: [], derivationId: null
      }));
    }
    for (const [key, record] of Object.entries(facts.numericProperties || {})) {
      if (!record || typeof record.value !== "number" || !Number.isFinite(record.value)) continue;
      assertions.push(createAssertion({
        id: entry.id + ":assertion:numeric:" + key,
        logicalKey: "knowledge-base:" + entry.id + ":numeric:" + key,
        kind: record.unit ? "measurement" : "attribute",
        predicate: { id: "property." + key },
        arguments: [
          { role: "subject", value: { type: "entity_ref", id: entityId } },
          { role: "value", value: typedValue(record.value, { key: "numericProperties." + key, label: record.label || key, aliases: record.aliases || [] }, record.unit) }
        ],
        epistemic, provenance: assertionSource(entry, entry.id + ":numeric:" + key, record),
        context: [], evidenceIds: [], derivationId: null
      }));
    }
    for (const atomicFact of Array.isArray(entry.atomicFacts) ? entry.atomicFacts : []) {
      const assertion = assertionFromLegacyAtomicFact(entry, atomicFact);
      if (assertion) assertions.push(assertion);
    }
    return assertions;
  }

  function validateTypedValue(value, path, errors) {
    if (!isPlainObject(value)) {
      errors.push(path + " must be a typed value object");
      return;
    }
    if (!VALUE_TYPES.has(value.type)) {
      errors.push(path + ".type is unsupported");
      return;
    }
    if (["entity_ref", "concept_ref", "event_ref", "action_ref"].includes(value.type)) {
      if (typeof value.id !== "string" || !value.id.trim()) {
        errors.push(path + ".id must be a non-empty canonical ID");
      }
    } else if (value.type === "string") {
      if (typeof value.value !== "string") errors.push(path + ".value must be a string");
    } else if (value.type === "number") {
      if (!Number.isFinite(value.value)) errors.push(path + ".value must be a finite number");
    } else if (value.type === "boolean") {
      if (typeof value.value !== "boolean") errors.push(path + ".value must be a boolean");
    } else if (value.type === "measurement") {
      if (!Number.isFinite(value.value)) errors.push(path + ".value must be a finite number");
      if (typeof value.unit !== "string" || !value.unit.trim()) {
        errors.push(path + ".unit must be a non-empty canonical unit ID");
      }
    }
  }


  function legacyOntologyMetaclass(concept) {
    const type = String(concept?.type || "").trim();
    if (type === "entity") return "entity";
    if (type === "action") return "action";
    if (type === "event") return "event";
    if (type === "attribute" || type === "property") return "property";
    if (type === "unit") return "unit";
    if (type === "predicate") return "predicate";
    if (type === "role") return "role";
    return "concept";
  }

  function adaptLegacyOntology(legacyOntology, assertions = []) {
    if (!isPlainObject(legacyOntology)) {
      throw new TypeError("Legacy ontology must be an object.");
    }
    if (legacyOntology.schema === ONTOLOGY_SCHEMA) {
      const validation = validateOntology(legacyOntology);
      if (!validation.valid) {
        const error = new TypeError("Invalid canonical ontology: " + validation.errors.join("; "));
        error.validation = validation;
        throw error;
      }
      return clone(legacyOntology);
    }
    const legacyNodes = Array.isArray(legacyOntology.concepts) ? legacyOntology.concepts : [];
    if (!legacyNodes.length) throw new TypeError("Legacy ontology must contain concepts.");
    const ids = new Set(legacyNodes.map(item => item?.id).filter(Boolean));
    const nodes = legacyNodes.filter(item => item && typeof item.id === "string" && item.id.trim()).map(item => {
      const metaclass = legacyOntologyMetaclass(item);
      const node = {
        id: item.id,
        label: String(item.name || item.id),
        metaclass,
        aliases: Array.isArray(item.aliases) ? clone(item.aliases) : [],
        metadata: {
          legacyType: item.type || null,
          legacyParent: item.parent || null,
          legacyConcept: clone(item),
          source: clone(item.source || null),
          description: item.description || ""
        }
      };
      if (item.parent && ids.has(item.parent)) {
        const parent = legacyNodes.find(candidate => candidate?.id === item.parent);
        const parentMetaclass = legacyOntologyMetaclass(parent);
        if (parentMetaclass === "concept") {
          if (metaclass === "entity") node.instanceOf = [item.parent];
          else node.isA = [item.parent];
        }
      }
      return node;
    });
    const predicateIds = new Set(["is_a"]);
    const predicates = [];
    const addPredicate = id => {
      if (typeof id !== "string" || !id.trim() || predicateIds.has(id)) return;
      predicateIds.add(id);
      predicates.push({
        id,
        roles: [
          { id: "subject", valueType: "string", required: true },
          { id: "object", valueType: "string", required: true }
        ],
        metadata: { origin: "legacy-ontology-adapter" }
      });
    };
    predicates.push({
      id: "is_a",
      roles: [
        { id: "subject", valueType: "string", required: true },
        { id: "object", valueType: "string", required: true }
      ],
      metadata: { origin: "legacy-parent-hierarchy" }
    });
    for (const concept of legacyNodes) {
      for (const relationType of Object.keys(concept?.relations || {})) addPredicate(relationType);
      for (const field of ["targets", "target_concepts", "default_targets", "capabilities", "actions"]) {
        if (Array.isArray(concept?.[field]) && concept[field].length) addPredicate(field);
      }
      if (concept?.capability) addPredicate("uses_capability");
    }
    const nodeById = new Map(nodes.map(node => [node.id, node]));
    const assertionPredicateMap = new Map();
    for (const assertion of Array.isArray(assertions) ? assertions : []) {
      if (!assertion?.predicate?.id || !Array.isArray(assertion.arguments)) continue;
      const roles = [];
      for (const argument of assertion.arguments) {
        const value = argument?.value;
        if (!argument?.role || !value?.type) continue;
        roles.push({
          id: argument.role,
          valueType: value.type,
          required: true,
          targetMetaclasses: ({
            entity_ref: ["entity"], concept_ref: ["concept"],
            action_ref: ["action"], event_ref: ["event"]
          })[value.type]
        });
        const expectedMetaclass = ({
          entity_ref: "entity", concept_ref: "concept",
          action_ref: "action", event_ref: "event"
        })[value.type];
        if (expectedMetaclass && value.id && !nodeById.has(value.id)) {
          const node = {
            id: value.id,
            label: String(value.metadata?.name || value.metadata?.lemma || value.id),
            metaclass: expectedMetaclass,
            aliases: [],
            metadata: { origin: "knowledge-base-assertion-reference", sourceMetadata: clone(value.metadata || {}) }
          };
          nodes.push(node);
          nodeById.set(node.id, node);
        }
      }
      assertionPredicateMap.set(assertion.predicate.id, roles);
    }
    for (const [predicateId, roles] of assertionPredicateMap) {
      const existingIndex = predicates.findIndex(predicate => predicate.id === predicateId);
      const definition = { id: predicateId, roles, metadata: { origin: "knowledge-base-assertion-adapter" } };
      if (existingIndex >= 0) predicates[existingIndex] = definition;
      else predicates.push(definition);
    }
    const ontology = {
      schema: ONTOLOGY_SCHEMA,
      version: 1,
      nodes,
      predicates,
      metadata: {
        sourceSchema: "legacy-game-concepts",
        sourceVersion: legacyOntology.version ?? null,
        language: legacyOntology.language || null,
        description: legacyOntology.description || "",
        roots: clone(legacyOntology.roots || []),
        speech_acts: clone(legacyOntology.speech_acts || {}),
        professions: clone(legacyOntology.professions || {}),
        source: clone(legacyOntology)
      }
    };
    const validation = validateOntology(ontology);
    if (!validation.valid) {
      const error = new TypeError("Legacy ontology adaptation failed: " + validation.errors.join("; "));
      error.validation = validation;
      throw error;
    }
    return ontology;
  }

  function validateOntology(ontology) {
    const errors = [];
    if (!isPlainObject(ontology)) return { valid: false, errors: ["ontology must be an object"] };
    if (ontology.schema !== ONTOLOGY_SCHEMA) errors.push("schema must be " + ONTOLOGY_SCHEMA);
    if (ontology.version !== 1) errors.push("unsupported ontology version");
    if (!Array.isArray(ontology.nodes)) errors.push("nodes must be an array");
    if (!Array.isArray(ontology.predicates)) errors.push("predicates must be an array");
    const nodes = Array.isArray(ontology.nodes) ? ontology.nodes : [];
    const predicates = Array.isArray(ontology.predicates) ? ontology.predicates : [];
    const nodeIds = new Set(), predicateIds = new Set();
    for (const [index, node] of nodes.entries()) {
      const path = "nodes[" + index + "]";
      if (!isPlainObject(node)) { errors.push(path + " must be an object"); continue; }
      if (typeof node.id !== "string" || !node.id.trim()) errors.push(path + ".id must be a non-empty canonical ID");
      else if (nodeIds.has(node.id)) errors.push(path + ".id must be unique");
      else nodeIds.add(node.id);
      if (typeof node.label !== "string" || !node.label.trim()) errors.push(path + ".label must be non-empty");
      if (!ONTOLOGY_METACLASSES.has(node.metaclass)) errors.push(path + ".metaclass is invalid");
      for (const field of ["isA", "instanceOf"]) {
        if (node[field] !== undefined && (!Array.isArray(node[field])
          || node[field].some(id => typeof id !== "string" || !id.trim()))) {
          errors.push(path + "." + field + " must be an array of canonical IDs");
        }
      }
      if (node.aliases !== undefined && (!Array.isArray(node.aliases)
        || node.aliases.some(alias => typeof alias !== "string" || !alias.trim()))) {
        errors.push(path + ".aliases must be an array of non-empty strings");
      }
    }
    for (const [index, predicate] of predicates.entries()) {
      const path = "predicates[" + index + "]";
      if (!isPlainObject(predicate)) { errors.push(path + " must be an object"); continue; }
      if (typeof predicate.id !== "string" || !predicate.id.trim()) errors.push(path + ".id must be a non-empty canonical ID");
      else if (predicateIds.has(predicate.id)) errors.push(path + ".id must be unique");
      else predicateIds.add(predicate.id);
      if (!Array.isArray(predicate.roles) || predicate.roles.length === 0) {
        errors.push(path + ".roles must be a non-empty array");
        continue;
      }
      const roles = new Set();
      for (const [roleIndex, role] of predicate.roles.entries()) {
        const rolePath = path + ".roles[" + roleIndex + "]";
        if (!isPlainObject(role)) { errors.push(rolePath + " must be an object"); continue; }
        if (typeof role.id !== "string" || !role.id.trim()) errors.push(rolePath + ".id must be non-empty");
        else if (roles.has(role.id)) errors.push(rolePath + ".id must be unique within predicate");
        else roles.add(role.id);
        if (!VALUE_TYPES.has(role.valueType)) errors.push(rolePath + ".valueType is invalid");
        if (role.required !== undefined && typeof role.required !== "boolean") {
          errors.push(rolePath + ".required must be boolean");
        }
        if (role.targetMetaclasses !== undefined && (!Array.isArray(role.targetMetaclasses)
          || role.targetMetaclasses.some(item => !ONTOLOGY_METACLASSES.has(item)))) {
          errors.push(rolePath + ".targetMetaclasses contains an invalid metaclass");
        }
      }
    }
    for (const [index, node] of nodes.entries()) {
      if (!isPlainObject(node)) continue;
      for (const id of Array.isArray(node.isA) ? node.isA : []) {
        const target = nodes.find(item => item?.id === id);
        if (!target) errors.push("nodes[" + index + "].isA references missing node " + id);
        else if (target.metaclass !== "concept") errors.push("nodes[" + index + "].isA must reference a concept node");
      }
      for (const id of Array.isArray(node.instanceOf) ? node.instanceOf : []) {
        const target = nodes.find(item => item?.id === id);
        if (!target) errors.push("nodes[" + index + "].instanceOf references missing node " + id);
        else if (target.metaclass !== "concept") errors.push("nodes[" + index + "].instanceOf must reference a concept node");
      }
    }
    if (ontology.units !== undefined && (!Array.isArray(ontology.units)
      || ontology.units.some(unit => typeof unit !== "string" || !unit.trim()))) {
      errors.push("units must be an array of canonical unit IDs");
    }
    const unitIds = new Set();
    for (const [index, unit] of (ontology.units || []).entries()) {
      if (unitIds.has(unit)) errors.push("units[" + index + "] must be unique");
      unitIds.add(unit);
      if (nodes.some(node => node?.id === unit) === false) {
        errors.push("units[" + index + "] must reference a unit node");
      } else if (nodes.find(node => node.id === unit)?.metaclass !== "unit") {
        errors.push("units[" + index + "] must reference a node with metaclass unit");
      }
    }
    return { valid: errors.length === 0, errors };
  }

  function validateAssertion(assertion, ontology = null) {
    const errors = [];
    if (!isPlainObject(assertion)) return { valid: false, errors: ["assertion must be an object"] };
    if (assertion.schema !== ASSERTION_SCHEMA) errors.push("schema must be " + ASSERTION_SCHEMA);
    if (assertion.version !== ASSERTION_VERSION) errors.push("unsupported assertion version");
    for (const field of ["id", "logicalKey"]) {
      if (typeof assertion[field] !== "string" || !assertion[field].trim()) {
        errors.push(field + " must be a non-empty stable identifier");
      }
    }
    if (!ASSERTION_KINDS.has(assertion.kind)) errors.push("kind is invalid");
    if (!isPlainObject(assertion.predicate) || typeof assertion.predicate.id !== "string"
      || !assertion.predicate.id.trim()) errors.push("predicate.id must be a non-empty canonical predicate ID");
    if (!Array.isArray(assertion.arguments) || assertion.arguments.length === 0) {
      errors.push("arguments must be a non-empty array");
    }
    const args = Array.isArray(assertion.arguments) ? assertion.arguments : [];
    const roleIds = new Set();
    for (const [index, argument] of args.entries()) {
      const path = "arguments[" + index + "]";
      if (!isPlainObject(argument)) { errors.push(path + " must be an object"); continue; }
      if (typeof argument.role !== "string" || !argument.role.trim()) errors.push(path + ".role must be non-empty");
      else if (roleIds.has(argument.role)) errors.push(path + ".role must be unique");
      else roleIds.add(argument.role);
      validateTypedValue(argument.value, path + ".value", errors);
    }
    if (!isPlainObject(assertion.epistemic)) errors.push("epistemic must be an object");
    else {
      if (!EPISTEMIC_STATUSES.has(assertion.epistemic.status)) errors.push("epistemic.status is invalid");
      if (assertion.epistemic.confidence !== undefined && assertion.epistemic.confidence !== null
        && (!Number.isFinite(assertion.epistemic.confidence)
          || assertion.epistemic.confidence < 0 || assertion.epistemic.confidence > 1)) {
        errors.push("epistemic.confidence must be null or between 0 and 1");
      }
      if (typeof assertion.epistemic.scope !== "string" || !assertion.epistemic.scope.trim()) {
        errors.push("epistemic.scope must state the verification scope");
      }
    }
    if (!isPlainObject(assertion.provenance)) errors.push("provenance must be an object");
    else {
      const provenanceChannels = Array.isArray(assertion.provenance.channels)
        ? assertion.provenance.channels : [];
      const hasCanonicalChannel = PROVENANCE_CHANNELS.has(assertion.provenance.channel);
      const hasCanonicalChannelSet = provenanceChannels.length === 0
        || (provenanceChannels.every(channel => PROVENANCE_CHANNELS.has(channel))
          && new Set(provenanceChannels).size === provenanceChannels.length);
      if (!hasCanonicalChannel && !(assertion.provenance.channel === null && hasCanonicalChannelSet)) {
        errors.push("provenance.channel or provenance.channels is invalid");
      }
      if (hasCanonicalChannel && provenanceChannels.length
        && (!hasCanonicalChannelSet || !provenanceChannels.includes(assertion.provenance.channel))) {
        errors.push("provenance.channels must be a unique canonical set containing provenance.channel");
      }
      if (assertion.provenance.recordType !== null
        && assertion.provenance.recordType !== undefined
        && !ASSERTION_RECORD_TYPES.has(assertion.provenance.recordType)) {
        errors.push("provenance.recordType is invalid for a knowledge assertion");
      }
      for (const field of ["sourceId", "author", "method"]) {
        const value = assertion.provenance[field];
        if (value !== undefined && value !== null
          && (typeof value !== "string" || !value.trim())) {
          errors.push("provenance." + field + " must be a non-empty string or null");
        }
      }
      if (assertion.provenance.recordedAt !== undefined
        && (typeof assertion.provenance.recordedAt !== "string" || !assertion.provenance.recordedAt.trim())) {
        errors.push("provenance.recordedAt must be a non-empty timestamp");
      }
      if (typeof assertion.provenance.recordedAt === "string"
        && !Number.isFinite(Date.parse(assertion.provenance.recordedAt))) {
        errors.push("provenance.recordedAt must be an ISO-compatible timestamp");
      }
      if (assertion.provenance.messageId !== undefined && assertion.provenance.messageId !== null
        && typeof assertion.provenance.messageId !== "string") {
        errors.push("provenance.messageId must be null or a string");
      }
      const span = assertion.provenance.textSpan;
      if (span !== undefined && span !== null && (!isPlainObject(span)
        || !Number.isInteger(span.start) || !Number.isInteger(span.end)
        || span.start < 0 || span.end < span.start)) {
        errors.push("provenance.textSpan must contain a valid half-open range");
      }
    }
    if (!Array.isArray(assertion.context)) errors.push("context must be an array");
    for (const [index, item] of (Array.isArray(assertion.context) ? assertion.context : []).entries()) {
      if (!isPlainObject(item) || !CONTEXT_KINDS.has(item.kind)) {
        errors.push("context[" + index + "].kind is invalid");
        continue;
      }
      validateTypedValue(item.value, "context[" + index + "].value", errors);
    }
    for (const field of ["evidenceIds"]) {
      if (!Array.isArray(assertion[field]) || assertion[field].some(id => typeof id !== "string" || !id.trim())) {
        errors.push(field + " must be an array of non-empty IDs");
      } else if (new Set(assertion[field]).size !== assertion[field].length) {
        errors.push(field + " must not contain duplicate IDs");
      }
    }
    if (assertion.derivationId !== null && assertion.derivationId !== undefined
      && (typeof assertion.derivationId !== "string" || !assertion.derivationId.trim())) {
      errors.push("derivationId must be null or a non-empty ID");
    }
    if (assertion.validity !== undefined && assertion.validity !== null) {
      const validity = assertion.validity;
      if (!isPlainObject(validity)) errors.push("validity must be an object");
      else {
        for (const field of ["from", "to"]) {
          if (validity[field] !== null && validity[field] !== undefined
            && (typeof validity[field] !== "string" || !Number.isFinite(Date.parse(validity[field])))) {
            errors.push("validity." + field + " must be null or an ISO-compatible timestamp");
          }
        }
        if (validity.from && validity.to && Date.parse(validity.from) > Date.parse(validity.to)) {
          errors.push("validity.from must not be later than validity.to");
        }
      }
    }
    if (ontology) {
      const ontologyResult = validateOntology(ontology);
      if (!ontologyResult.valid) errors.push("ontology is invalid: " + ontologyResult.errors.join("; "));
      else {
        const predicate = ontology.predicates.find(item => item.id === assertion.predicate?.id);
        if (!predicate) errors.push("predicate.id is not defined in ontology");
        else {
          const definitions = new Map(predicate.roles.map(role => [role.id, role]));
          for (const argument of args) {
            const definition = definitions.get(argument?.role);
            if (!definition) errors.push("argument role is not defined by predicate: " + argument?.role);
            else if (argument?.value?.type !== definition.valueType) {
              errors.push("argument " + argument.role + " must use value type " + definition.valueType);
            }
          }
          for (const definition of predicate.roles) {
            if (definition.required !== false && !roleIds.has(definition.id)) {
              errors.push("required predicate role is missing: " + definition.id);
            }
          }
        }
        for (const argument of args) {
          const value = argument?.value;
          const definition = predicate?.roles.find(role => role.id === argument?.role);
          if (value && ["entity_ref", "concept_ref", "event_ref", "action_ref"].includes(value.type)) {
            const target = ontology.nodes.find(node => node.id === value.id);
            if (!target) errors.push("argument references unknown ontology node: " + value.id);
            else {
              const expectedMetaclass = {
                entity_ref: "entity", concept_ref: "concept",
                event_ref: "event", action_ref: "action"
              }[value.type];
              if (target.metaclass !== expectedMetaclass) {
                errors.push("argument " + argument.role + " references a node with incompatible metaclass");
              }
              if (definition?.targetMetaclasses?.length
                && !definition.targetMetaclasses.includes(target.metaclass)) {
                errors.push("argument " + argument.role + " references a disallowed target metaclass");
              }
            }
          }
          if (value?.type === "measurement" && !ontology.nodes.some(node => node.id === value.unit && node.metaclass === "unit")) {
            errors.push("measurement references unknown unit node: " + value.unit);
          }
        }
        for (const item of assertion.context || []) {
          const value = item?.value;
          if (value && ["entity_ref", "concept_ref", "event_ref", "action_ref"].includes(value.type)) {
            const target = ontology.nodes.find(node => node.id === value.id);
            if (!target) errors.push("context references unknown ontology node: " + value.id);
            else {
              const expectedMetaclass = {
                entity_ref: "entity", concept_ref: "concept",
                event_ref: "event", action_ref: "action"
              }[value.type];
              if (target.metaclass !== expectedMetaclass) {
                errors.push("context reference has an incompatible metaclass: " + value.id);
              }
            }
          }
        }
      }
    }
    return { valid: errors.length === 0, errors };
  }

  root.knowledgeSchema = Object.freeze({
    normalize, buildRegistry, toLogicFacts, getConcept, findConcepts,
    getEntityFacts, getEntryReadModel, getRelatedConcepts, getEntityProfile, getConceptStatements, getConceptRelations, compareEntities, extractMeaning, extractRelationCandidates, classifySpeechAct, extractClaimCandidates,
    createAssertion, normalizeAssertion, validateAssertion, validateOntology, adaptLegacyOntology,
    epistemicPolicy,
    provenanceChannels: Object.freeze(Array.from(PROVENANCE_CHANNELS)),
    provenanceRecordTypes: Object.freeze(Array.from(PROVENANCE_RECORD_TYPES)),
    assertionRecordTypes: Object.freeze(Array.from(ASSERTION_RECORD_TYPES)),
    assertionSchema: ASSERTION_SCHEMA, assertionVersion: ASSERTION_VERSION, ontologySchema: ONTOLOGY_SCHEMA,
    allowedStatuses: Object.freeze(Array.from(ALLOWED_STATUSES))
  });
})();