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

  function sourceFor(entry, factId) {
    const sources = Array.isArray(entry.sources) ? clone(entry.sources) : [];
    if (entry.verification?.review) {
      sources.push({ id: entry.verification.review, type: "review", reference: null });
    }
    return {
      entryId: entry.id || null,
      references: sources,
      factId: factId || null
    };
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

  function buildRegistry(knowledge) {
    const entries = Array.isArray(knowledge?.entries) ? knowledge.entries : [];
    const entities = [];
    const facts = [];
    const statements = [];
    const relations = [];

    for (const rawEntry of entries) {
      const entry = normalizeEntry(rawEntry);
      if (!entry) continue;
      const entityId = entry.concept_refs?.[0] || entry.id;
      if (entry.facts && typeof entry.facts === "object") {
        entities.push({
          id: entityId,
          entryId: entry.id,
          name: entry.facts.name || entry.facts.subject || entry.id,
          kind: entry.facts.kind || null,
          grammar: clone(entry.facts.grammar || {}),
          verification: clone(entry.verification),
          source: sourceFor(entry, entry.id)
        });

        for (const [key, value] of Object.entries(entry.facts.properties || {})) {
          if (["string", "number", "boolean"].includes(typeof value) || value === null) {
            facts.push(makeFact(entry, "properties." + key, value, {
              entityId, label: key, id: entry.id + ":properties." + key
            }));
          }
        }
        for (const [key, record] of Object.entries(entry.facts.numericProperties || {})) {
          if (!record || typeof record.value !== "number" || !Number.isFinite(record.value)) continue;
          facts.push(makeFact(entry, "numericProperties." + key, record.value, {
            entityId, label: record.label || key, unit: record.unit,
            aliases: record.aliases, id: entry.id + ":numeric:" + key
          }));
        }
        for (const [key, rule] of Object.entries(entry.facts.derivedProperties || {})) {
          if (!rule || !Array.isArray(rule.inputs)) continue;
          statements.push({
            id: entry.id + ":derived:" + key,
            entityId,
            type: "derivation",
            key,
            rule: clone(rule),
            verification: clone(entry.verification),
            source: sourceFor(entry, key)
          });
        }
      }

      for (const conceptId of Array.isArray(entry.concept_refs) ? entry.concept_refs : []) {
        relations.push({
          id: entry.id + ":references:" + conceptId,
          from: entry.id,
          to: conceptId,
          type: "references_concept",
          verification: clone(entry.verification),
          source: sourceFor(entry, conceptId)
        });
      }

      for (const part of Array.isArray(entry.knowledgeParts) ? entry.knowledgeParts : []) {
        if (!part || !String(part.text || "").trim()) continue;
        statements.push({
          id: entry.id + ":statement:" + statements.length,
          entityId,
          type: "statement",
          text: String(part.text).trim(),
          status: part.status === "known" && status === "verified" ? "verified"
            : part.status === "unknown" ? "unknown" : status,
          verification: clone(entry.verification),
          source: sourceFor(entry, entry.id)
        });
      }
      if (status === "planned" && String(entry.plannedAnswer || "").trim()) {
        statements.push({
          id: entry.id + ":planned",
          entityId,
          type: "statement",
          text: String(entry.plannedAnswer).trim(),
          status: "planned",
          verification: clone(entry.verification),
          source: sourceFor(entry, entry.id)
        });
      }
    }

    return {
      schema: "knowcraft.knowledge",
      schemaVersion: 1,
      language: knowledge?.language || "ru",
      entities,
      facts,
      statements,
      relations
    };
  }

  function normalize(knowledge) {
    if (!knowledge || typeof knowledge !== "object") {
      throw new TypeError("Knowledge base must be an object.");
    }
    const entries = Array.isArray(knowledge.entries) ? knowledge.entries.map(normalizeEntry).filter(Boolean) : [];
    const normalized = { ...knowledge, entries };
    normalized.registry = buildRegistry(normalized);
    return normalized;
  }

  function toLogicFacts(registry) {
    return (registry?.facts || [])
      .filter(fact => fact.verification?.status === "verified")
      .map(fact => ({
        id: fact.id,
        key: fact.key,
        value: fact.value,
        label: fact.label,
        verification: fact.verification,
        source: fact.source?.entryId || fact.id
      }));
  }

  root.knowledgeSchema = Object.freeze({
    normalize,
    buildRegistry,
    toLogicFacts,
    allowedStatuses: Object.freeze(Array.from(ALLOWED_STATUSES))
  });
})();