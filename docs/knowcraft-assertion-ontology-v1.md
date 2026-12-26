# Canonical assertion and ontology contracts v1

Status: contract definition and validator introduced; runtime persistence/import migration is intentionally not part of this change.

This document defines the canonical semantic model for Knowcraft. It is independent of the current SQL table layout and of the legacy authoring format in `knowledge-base.json`.

## 1. Design invariants

1. A semantic assertion has one canonical representation. A relation is an assertion with typed arguments, not a second independently authoritative graph edge.
2. Entity identity is global within the ontology. Mentioning an entity in a dialogue, game observation, or preloaded record does not create a second entity ID.
3. Assertions, evidence, provenance, epistemic status, confidence, derivation, and validity are distinct concepts.
4. `unverified` affects how a statement may be presented as knowledge; it never suppresses the dialogue item, its speech act, its references, or its use in discourse resolution.
5. An assertion records what is being claimed. Evidence records what supports or challenges it. Repeating a dialogue claim does not create independent evidence.
6. Only three provenance channels are valid: `game_observation`, `dialogue`, and `preloaded_knowledge`.
7. Corrected utterance text is the sole text source for semantic extraction and provenance spans.

## 2. `knowcraft.assertion` v1

Top-level shape:

```json
{
  "schema": "knowcraft.assertion",
  "version": 1,
  "id": "assertion:robot:movement-speed",
  "logicalKey": "robot-01:has-movement-speed",
  "kind": "measurement",
  "predicate": { "id": "has_movement_speed" },
  "arguments": [
    { "role": "subject", "value": { "type": "entity_ref", "id": "robot-01" } },
    { "role": "value", "value": { "type": "measurement", "value": 150, "unit": "unit:cell-per-second" } }
  ],
  "epistemic": {
    "status": "observed",
    "confidence": 1,
    "scope": "current game session"
  },
  "provenance": {
    "channel": "game_observation",
    "sourceId": "game-state:session-42",
    "author": "knowcraft-runtime",
    "recordedAt": "2026-12-26T10:00:00.000Z",
    "method": "runtime-state-observation",
    "messageId": null,
    "textSpan": null
  },
  "context": [
    { "kind": "situation", "value": { "type": "string", "value": "active gameplay" } }
  ],
  "evidenceIds": ["evidence:game-state:session-42"],
  "derivationId": null,
  "validity": { "from": "2026-12-26T10:00:00.000Z", "to": null }
}
```

The example's `epistemic.status` must use one of the validator's supported values below. `observed` is intentionally a provenance/method description, not an epistemic status; the canonical status for this example is `verified` only if the observation has been validated within the stated game-session scope, otherwise `unverified`. Do not treat a game observation as verified knowledge about the external world.

### 2.1 Required fields

- `id`: stable identity of this assertion revision. It is not a database row UUID requirement.
- `logicalKey`: stable identity of the semantic proposition across revisions. A changed value or epistemic state may create a new assertion revision with the same logical key.
- `kind`: one of `relation`, `attribute`, `measurement`, `event`, `action`, `rule`, or `statement`.
- `predicate.id`: canonical predicate ID defined by the ontology.
- `arguments[]`: named semantic roles with typed values. Role names are unique within one assertion.
- `epistemic`: status, optional confidence in [0,1], and an explicit verification scope.
- `provenance`: one permitted channel plus source, author, time, and method.
- `context[]`: typed context records (may be empty).
- `evidenceIds[]`: IDs of evidence records (may be empty).
- `derivationId`: derivation record ID or null.

Optional `validity` carries temporal applicability, with nullable ISO-compatible `from` and `to`.

### 2.2 Typed argument values

Supported value types:

- `entity_ref`, `concept_ref`, `event_ref`, `action_ref`: `{ "type": "...", "id": "canonical-ontology-id" }`.
- `string`: `{ "type": "string", "value": "..." }`.
- `number`: finite numeric scalar.
- `boolean`: boolean scalar.
- `measurement`: finite numeric `value` plus canonical `unit` ID.

A number is not automatically a measurement. A measurement must carry a unit. Entity-like values are references, not copied names or ad-hoc IDs.

### 2.3 Epistemic model

Allowed assertion statuses in v1:

- `unverified`: the proposition is recorded but has not met its declared verification criteria.
- `verified`: it has met the declared criteria within `epistemic.scope`; this is not a universal guarantee of truth.
- `unknown`: the current system has no determination.
- `disputed`: available sources materially disagree.
- `hypothesis`: explicitly proposed as a hypothesis.
- `supported`: evidence supports it but the verification threshold has not been met.
- `refuted`: evidence supports its negation within the declared scope.
- `conflicting`: incompatible active assertions exist and have not been reconciled.

Confidence is a separate optional numeric estimate. It must not be inferred from the status. Modality such as planned, requested, or hypothetical action belongs in the predicate/argument semantics or a future explicit modality field; it must not be smuggled into epistemic status.

A dialogue claim is preserved as an assertion with `provenance.channel = "dialogue"` and normally `epistemic.status = "unverified"`. This does not make the claim a verified fact, but it remains available for dialogue memory, anaphora, reference resolution, and attributed recall.

### 2.4 Provenance and context

Provenance channels are strictly limited to:

- `game_observation`
- `dialogue`
- `preloaded_knowledge`

`sourceId` identifies the originating game observation, dialogue turn, or preloaded record. `author` identifies the actor/source author, `method` identifies how the record was produced, and `recordedAt` is its recording timestamp. Dialogue provenance may include `messageId` and a half-open corrected-text `textSpan` with `start` and `end` offsets.

Context is an array of typed records with `kind` in `temporal`, `spatial`, `situation`, `communicative`, `conditions`, or `domain`, each carrying a typed value. Context is not a substitute for assertion arguments.

## 3. `knowcraft.ontology` v1

Top-level shape:

```json
{
  "schema": "knowcraft.ontology",
  "version": 1,
  "language": "ru",
  "nodes": [
    { "id": "robot-01", "label": "Робот", "metaclass": "entity", "isA": [], "instanceOf": ["robot"], "aliases": ["мой робот"] },
    { "id": "robot", "label": "Робот", "metaclass": "concept", "isA": [], "instanceOf": [] },
    { "id": "unit:cell-per-second", "label": "клеток в секунду", "metaclass": "unit", "isA": [], "instanceOf": [] }
  ],
  "predicates": [
    {
      "id": "has_movement_speed",
      "roles": [
        { "id": "subject", "valueType": "entity_ref", "required": true, "targetMetaclasses": ["entity"] },
        { "id": "value", "valueType": "measurement", "required": true }
      ]
    }
  ],
  "units": ["unit:cell-per-second"]
}
```

### 3.1 Metaclass, category, and hierarchy

A node's `metaclass` describes what kind of ontology element it is, not its domain category. Allowed metaclasses are:

- `entity`: an individual or uniquely identified object;
- `concept`: a domain concept or category;
- `event`: an event individual/type, according to the node's identity;
- `action`: an action individual/type;
- `property`: a property concept;
- `predicate`: a predicate definition;
- `role`: a semantic argument role;
- `unit`: a measurement unit.

Domain classification is represented by `instanceOf` references to concept nodes. Concept hierarchy is represented by `isA` references. These are not interchangeable: `isA` defines subclass/superclass structure, while `instanceOf` classifies an individual. Predicate definitions are declared in `predicates[]`; their role definitions constrain assertion arguments.

### 3.2 Predicate role definitions

Every predicate has a stable ID and one or more unique role definitions. Each role declares a `valueType`, whether it is required, and optionally allowed target metaclasses. The assertion validator checks argument role names and value types against the predicate definition. Unknown role names and missing required roles are errors.

## 4. Canonical identity and graph projection

- Canonical ontology IDs identify concepts/entities regardless of whether they were mentioned by a game subsystem, a dialogue utterance, or a preloaded record.
- Surface forms, aliases, and source-local identifiers are lookup metadata. They do not create a second canonical entity.
- Prefixes such as `semantic:` must not be added merely because a reference came from semantic parsing. A namespace prefix is valid only when it represents a real, separately governed identity space.
- Assertion `id` identifies a revision; `logicalKey` identifies the proposition lineage. Internal database UUIDs may remain storage keys but must map to the canonical assertion ID.
- A `GraphRelation` may remain as a materialized query projection/index generated from a relation assertion. It must not own separate status, evidence, provenance, or history. Updating or deleting the source assertion must regenerate/invalidate the projection.
- Evidence, derivations, dependencies, revisions, and temporal validity attach to canonical assertions, not to one legacy representation of a relation.

## 5. Compatibility and migration boundary

The current `knowledge-base.json` and `game-concepts.json` remain legacy source documents until migrated. Their `facts.properties`, `numericProperties`, `atomicFacts`, `knowledgeParts`, aliases, questions, and search metadata must not be assumed to already satisfy v1. In particular, questions and aliases are retrieval metadata, not assertions; `answer` and `plannedAnswer` are presentation material, not a substitute for canonical propositions.

`knowledge-schema.js` exposes `validateAssertion(assertion, ontology?)` and `validateOntology(ontology)`. These validators are an adoption boundary, not an automatic migration. Existing importers, GraphFact/GraphRelation tables, SemanticMessage v2, and legacy JSON are not changed by this contract-only package.

## 6. SemanticMessage boundary

`knowcraft.semantic-message` remains a dialogue record, not a knowledge assertion and not a knowledge store. It preserves corrected text, speech act, syntax, meaning, ambiguity, references, discourse context, and action/communication outcomes.

When a dialogue meaning is persisted as a knowledge assertion, the assertion must reference the source turn and corrected-text span. SemanticMessage should link to the canonical assertion ID(s); it must not independently re-encode the same proposition in incompatible claim shapes. Questions, commands, assumptions, and ambiguous utterances remain dialogue records even when no assertion can yet be created. Their epistemic status never gates dialogue-memory storage or reference resolution.

## 7. Implementation status

This package adds contract validation and this specification only. It does not yet:
- migrate legacy ontology or knowledge-base JSON;
- change GraphFact/GraphRelation database storage;
- unify evidence/derivation/dependency tables;
- change SemanticMessage v2 or its builder;
- change ingestion, retrieval, reasoning, or answer realization.

Those are follow-on migrations and must be done against these frozen contracts with compatibility and end-to-end checks.
