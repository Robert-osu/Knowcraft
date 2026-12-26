# Knowledge graph predicate contract v1

This contract defines the semantics required by the curated category-purpose inference rule.

## Predicates

- `is_a(entity, category)`: the entity is an instance of the category. It is a classification relation, not a claim that the entity has every possible property of every category member.
- `defines_function(category, function)`: the function is part of the category's defining role or intended function. This relation describes the category's meaning, not whether a particular instance can perform the function.
- `has_purpose(entity, function)`: the function is an intended purpose of the entity. It does not assert current capability, successful execution, reliability, or actual performance.

## Curated inference

Given:

- `is_a(X, Y)`
- `defines_function(Y, Z)`

the system may derive:

- `has_purpose(X, Z)`

The derived conclusion is limited to intended purpose. It must not be rewritten as a claim that X can perform Z or already performs Z.

The rule is valid only when both premise facts and the curated rule itself are active and verified. Its derivation must retain references to both premise fact IDs and the rule fact ID so later changes can invalidate or downgrade the conclusion.

## Explicit event and causal graph contract

Causal links are imported only from explicitly structured knowledge-base atomic facts. The importer does not create them from temporal order, co-occurrence, shared participants, wording that merely suggests a possible cause, or graph connectivity.

An event proposition uses this shape:

```json
{
  "id": "event-proposition-id",
  "subject": {
    "id": "event-id",
    "name": "Event description",
    "type": "event"
  },
  "predicate": "event_predicate",
  "object": {
    "id": "event-detail-id",
    "name": "Event detail",
    "type": "value"
  },
  "eventProposition": true
}
```

The `eventProposition: true` marker is an explicit declaration that this atomic fact describes the event represented by its subject node. During import, the graph stores the resulting fact ID in that event node's `metadata.event_proposition_fact_id`. The referenced fact must have the event node as its subject and must not itself be a `causes` fact.

A causal assertion is a separate atomic fact with `predicate: "causes"`, an event-typed subject, and an event-typed object. Both event nodes must already reference distinct, current, verified event-proposition facts. The importer processes event propositions before causal edges, even if the source array lists them in another order. Invalid or incomplete causal assertions are not imported as graph facts or relations.

Its source representation is deliberately explicit:

```json
{
  "id": "causal-edge-id",
  "subject": {
    "id": "cause-event-id",
    "name": "Cause event",
    "type": "event"
  },
  "predicate": "causes",
  "object": {
    "id": "effect-event-id",
    "name": "Effect event",
    "type": "event"
  }
}
```

The enclosing knowledge entry's verification status is retained for this causal fact. Marking the source entry unverified does not create a verified causal edge, even when both event descriptions are verified.

The resulting graph contract is:

- `GraphFact(predicate="causes")` points from the cause event node to the effect event node through `value.object_node_id`.
- Each event node carries its own `metadata.event_proposition_fact_id`.
- The referenced proposition facts and the causal fact retain their own verification statuses and provenance.
- The assistant may realize a causal sentence only when the cause proposition, effect proposition, and causal edge are all verified and covered by the same proof.

A user-submitted claim cannot become verified through the ordinary fact-creation endpoint. The structured knowledge-base import retains its declared review status; it does not upgrade unverified source material.

## Capturing explicit causal assertions from conversation

The semantic layer accepts three deliberately narrow constructions:

```
Событие пожара вызывает событие наводнения.
Событие пожара привело к событию наводнения.
Событие наводнения произошло из-за события пожара.
```

Both event mentions must be explicitly introduced by the noun `событие`. The active causative pattern requires nominative cause, accusative effect, and a finite form of `вызывать` or `вызвать`. The resultative pattern requires nominative cause, a past-tense form of `привести`, the explicit preposition `к`, and a dative effect. The causal-preposition pattern requires a nominative effect, a past-tense form of `произойти`, the explicit preposition `из-за`, and a genitive cause; surface order is therefore reversed but the stored edge remains cause → effect.

Questions, negated statements, unsupported verb forms, and incomplete event pairs are not persisted by this path. Event phrases are taken from the corrected utterance, not reconstructed from the original uncorrected input. These patterns do not infer causality from event order or context.

The assistant sends the recognized structure to `POST /api/knowledge-graph/causal-claims`. That endpoint writes, in one transaction:

- two event nodes;
- one `is_a` proposition fact for each event, linked through `metadata.event_proposition_fact_id`;
- one `causes` fact and one matching graph relation;
- source provenance containing the corrected utterance and conversation turn ID.

All facts and relations created from a conversational assertion are forced to `unverified` with zero confidence. The user message is evidence that the claim was made, not evidence that the causal relationship is true. This ingestion path does not promote claims, infer missing event descriptions, or make them eligible for verified causal answers.



### Capturing causal claims from lexically typed event nouns

The semantic layer accepts a limited marker-free set when both event mentions are nouns explicitly tagged with lexical category `event`:

```text
Пожар привел к наводнению.
Наводнение произошло из-за пожара.
Пожар вызывает наводнение.
```

The parser requires exactly two lexically typed event nouns, one supported finite causal predicate, the construction's required case roles, and its explicit preposition where applicable. Arbitrary nouns are not treated as events; eventhood is not inferred from context. The initial event vocabulary is intentionally limited to `пожар`, `наводнение`, `землетрясение`, and `авария`; extending it requires reviewed lexical entries with complete inflection paradigms. Conversational claims remain unverified with zero confidence.


### Согласованные определения в событийных группах

Для лексически типизированных событийных существительных причинный парсер включает непосредственно предшествующие прилагательные в ту же именную группу. Каждое определение должно иметь лексическую запись и морфологические признаки, согласованные с вершиной по падежу, числу и (когда выражен) роду. Неизвестное или несогласованное определение блокирует сохранение утверждения, а не отбрасывается.

В граф записывается каноническая последовательность лемм прилагательных и событийного существительного, например: «Сильный лесной пожар» и «Масштабное наводнение». Исходные поверхностные формы и диапазоны текста сохраняются в eventPhrases и sourceSpans. Падежная проверка выполняется отдельно для причины и следствия в соответствии с причинной конструкцией. Каноническое имя предназначено для идентификации; естественное согласование отображаемой формы выполняется отдельным этапом генерации.


### Вложенные модификаторы событийной группы

Поддержан ограниченный разбор интенсиватора «очень» перед согласованными прилагательными и последовательности явно разрешённых локативных групп после событийной вершины. Для «в» принимается предложный падеж существительного либо словарно заданный местный падеж (например, «в густом лесу»); определение согласуется в предложном падеже. Для «возле» требуется родительный падеж существительного и согласованного определения (например, «возле населённого пункта»). Существительные места должны быть явно размечены категорией location. Первая локативная группа присоединяется к событию. Последующие группы не вкладываются автоматически по одному лишь порядку слов: лексическая запись места может явно задавать locationAttachment.acceptsPrepositions — список предлогов, чьи группы допустимо присоединять к этому месту. Например, «лес» разрешает вложенное уточнение с «возле», поэтому в «пожар в густом лесу возле небольшого населённого пункта» населённый пункт присоединяется к лесу. Если несколько ранее введённых мест явно допускают один и тот же предлог, парсер отклоняет утверждение как неоднозначное, не выбирая ближайшее место наугад. Если совместимой пространственной опоры нет, группа остаётся отдельным уточнением события. Иерархия доступна через locationTree и children; плоский locationAttachments сохранён для совместимости и содержит parentLocation. Каждая группа сохраняет собственную границу исходного текста; неизвестные элементы, неподходящий падеж и несогласование блокируют фиксацию утверждения. Произвольные предложные группы и неразрешённые предлоги не принимаются.


### Относительное локативное уточнение

Поддержан ограниченный шаблон относительной конструкции после явно разобранной локативной группы: «в лесу, который находится возле населённого пункта». Относительное местоимение «который» должно стоять после запятой, согласовываться с предшествующим существительным места в роде и числе и иметь именительный падеж. Сказуемое должно быть распознано как форма глагола «находиться» и согласовываться с тем же антецедентом. Последующая локативная группа разбирается отдельно и может присоединяться к антецеденту только при наличии явного лексического разрешения соответствующего предлога. Неизвестные глаголы, несогласование, отсутствие запятой или неоднозначный антецедент не допускаются; произвольные относительные придаточные этим правилом не покрываются.


### Дополнительное пространственное сказуемое в относительной конструкции

К ранее поддержанному «находиться» добавлено «располагаться» с явными формами настоящего и прошедшего времени. В конструкции «лес, который располагается возле населённого пункта» относительное местоимение и сказуемое должны согласовываться с антецедентом по числу и, для прошедшего времени единственного числа, по роду. В структуру относительного уточнения записывается фактически распознанная лемма сказуемого. Другие пространственные глаголы автоматически не допускаются: каждый требует отдельной лексической парадигмы и грамматического контракта.


### Пространственные отношения в относительных придаточных

Для относительного местоимения, согласованного с предшествующей локацией, поддерживаются дополнительные строго управляемые сказуемые: «граничить с» + творительный падеж (отношение границы), «примыкать к» + дательный падеж (непосредственное примыкание), а также «находиться/располагаться рядом с» + творительный падеж (близость). Целевой объект обязан быть лексически размечен как location; его определения должны согласовываться с существительным. Цель записывается в relativeClause.spatialRelation отдельно от locationTree: это отношение между двумя местами, а не вложенность одного места в другое. В записи сохраняются тип отношения, управление, падеж, направление от антецедента к цели и исходные интервалы. Неверный предлог, падеж, неизвестный объект или неоднозначная морфология приводят к отказу от разбора. 


### Несколько пространственных связей в одном относительном придаточном

Одно относительное придаточное может содержать цепочку явно выраженных пространственных предикатов, соединённых союзом «и»: например, «лес, который граничит с посёлком и примыкает к дороге». Каждая связь записывается отдельным элементом массива `relativeClause.spatialRelations` со своим предикатом, типом, предлогом, падежом, целевым местом, интервалами исходного текста и направлением от антецедента к цели. Поле `spatialRelation` сохраняется как совместимое представление первой связи. Каждый следующий предикат и его управление проверяются заново; союз без следующего поддерживаемого предиката, неизвестная цель, неверный падеж или несогласованность приводят к отказу от разбора всей цепочки. Связи не объединяются в один объект и не превращаются во вложенные локации.

## Открытые проблемы эпистемической модели — аудит 2026-12-21

- [ ] Не трактовать verified как объективную истину: статус записи должен быть отделён от области и способа проверки.
- [ ] Явно различать происхождение из игры, диалога и внесённых знаний; отдельно хранить тип записи (наблюдение, утверждение, правило, вывод), автора и зависимости.
- [ ] Повторение утверждения в диалоге не считать независимым подтверждением; внесённые ассистентом знания не считать истинными по умолчанию.
- [ ] Различать подтверждение внутри игровой модели и утверждения о внешнем мире. Не предполагать доступ к внешним источникам.
- [ ] Передавать границы применимости, противоречия и неопределённость в план речи, не превращая внутренний анализ в длинный отчёт.

Это задачи адаптации существующей модели, а не заявление о наличии готового механизма. Аудит статический; подробности речевого конвейера — assistant-response-generation.md.


## Server adaptation package — 2026-12-26

The server persistence adapter has been advanced from the additive contract to a linked assertion model:

1. `GraphFact.assertion_json` stores the canonical `knowcraft.assertion` v1 representation. SQLAlchemy insert/update hooks regenerate it from the compatibility columns, and the importer backfills existing rows. The canonical assertion ID is the existing `GraphFact.id`; no proof references or fact primary keys are rewritten.
2. `GraphEvidence.assertion_id`, `GraphDerivation.derived_assertion_id`, and `GraphDependency.premise_assertion_id` explicitly reference that same assertion identity. Existing rows are backfilled. Compatibility foreign keys remain because existing reliability and inference code still uses them.
3. `GraphRelation.assertion_id` makes each relation row a materialized projection of an assertion. Ontology relations are now imported as `GraphFact` assertions first; the relation row points to that assertion. The `/relations` write endpoint also creates an unverified dialogue assertion and then updates its projection. Graph traversal filters through the linked assertion's status and temporal validity, rather than treating the projection's cached status as authoritative.
4. Import of structured atomic facts now prefers an existing canonical ontology ID over generating `semantic:<id>`. Startup import merges legacy `semantic:<ontology-id>` nodes into the canonical ontology node when the ontology declares that ID, rewrites fact and relation references, and records a node revision. Explicitly namespaced IDs such as `lexeme:` and `conversation-event:` remain separate because those namespaces are meaningful.

### Compatibility boundaries still in place

- `GraphFact` is still the SQLAlchemy table/model name; the canonical assertion is its serialized and persisted semantic contract. This avoids a destructive table rename while existing endpoints and proof evaluators are being migrated.
- `GraphRelation` retains cached legacy columns for traversal and historical API compatibility. Those fields are projection data; assertion status and validity are authoritative for graph traversal.
- `GraphDerivation` and `GraphDependency` retain their legacy `*_fact_id` columns as compatibility foreign keys. Their new assertion-ID columns are explicit aliases, not independent identities.
- Historical `GraphRevision` rows are preserved. New writes from the relation endpoint are recorded as assertion revisions; old revision entity labels are not rewritten.
- Legacy semantic nodes are consolidated only when their `semantic_id` resolves to an ID declared in the loaded ontology. Unresolved namespaced nodes are preserved rather than guessed or merged.

## Browser ontology adapter — 2026-12-26

The browser knowledge schema now adapts the legacy `game-concepts.json` document to `knowcraft.ontology` v1 without replacing the source file during this migration.

- Legacy concept IDs are preserved as canonical node IDs. Labels and aliases are retained.
- Explicit legacy `entity`, `action`, `event`, `attribute` and `unit` types map to the corresponding ontology metaclasses. Hierarchical legacy types such as `world_object`, `mineable_object`, `capability`, `profession` and `game_system` map to `concept`; their original type strings remain in node metadata instead of being mistaken for ontology metaclasses.
- A legacy parent pointing to a concept becomes `isA`, except an entity's parent becomes `instanceOf`. Parent links that cannot be represented by those typed hierarchy fields (for example, an attribute whose legacy parent is the entity `robot`) remain explicitly preserved in `metadata.legacyParent` and the complete source concept.
- Legacy relation declarations and target/action arrays generate predicate definitions. Predicates referenced by imported Assertion v1 records are completed from their actual typed argument roles; referenced entity/concept/action/event IDs are added as nodes when absent from the game ontology, retaining source metadata.
- The full original ontology, roots, speech-act lexicon, profession configuration, descriptions, source declarations and unrecognized fields remain in ontology metadata. The original legacy object is still returned by the loader for existing consumers; the validated v1 representation is exposed as `canonicalOntology`.
- The knowledge registry exposes `canonicalOntology` and per-assertion validation results. Logic-fact projection now reads verified attribute/measurement assertions first; the old fact projection remains only as a compatibility fallback when no canonical assertions are present.

This is an adapter boundary, not yet a source-data migration: `game-concepts.json` remains legacy v1 until the later ontology-data migration step. The adapter intentionally does not infer a semantic metaclass from arbitrary legacy type names beyond the explicit mapping above.


## SemanticMessage v3 — dialogue acts separated from knowledge (2026-12-26)

`knowcraft.semantic-message` version 3 represents every corrected utterance in `dialogue.acts`.
Each act retains its type (assertion, question, command, assumption, conditional,
exclamation or undetermined), original speech-act label, communicative function,
corrected text, semantic-role candidates, references, unresolved items, provenance
and epistemic status. Assertion and assumption acts remain unverified dialogue
content; question and command acts are retained as dialogue with
`not-applicable` epistemic status.

`meaning` contains semantic interpretation candidates, not a dialogue-derived
knowledge assertion. Its `claims` collection is intentionally empty in the
SemanticMessage builder. A complete, unambiguous assertion may be projected into
the separate attributed-dialogue claim inbox, but that projection is not canonical
knowledge and does not alter the retained dialogue act. Questions, commands,
assumptions, conditionals and unresolved utterances remain available in the
semantic record and dialogue context without being promoted to claims.

The dialogue history resolver does not filter semantic records by epistemic status.
All downstream interpretation continues to consume corrected `source.text`
as the only canonical utterance text; original pre-correction text is not used
for claim text or semantic resolution.


## Knowledge base v2 — Assertion v1 as the canonical source (2026-12-26)

`knowledge-base.json` now uses `schema: knowcraft.knowledge-base` and version 2.
All atomic relations and scalar/numeric properties are stored in the top-level
`assertions` collection as `knowcraft.assertion` v1 records. Each record
carries a stable ID and logical key, typed arguments, epistemic status and
`preloaded_knowledge` provenance. Legacy `facts` and `atomicFacts`
are removed from entries.

Entry-level `entity` metadata retains names, descriptions, grammatical
forms and property realization metadata. Questions, keywords, search summaries,
answer presentation text, concept references and review metadata remain
retrieval/presentation metadata, not assertions. `knowledgeParts` remain
sourced descriptive statements, including `unknown` passages; they are
not decomposed into factual assertions.

The browser registry consumes root assertions directly. Relation edges and
legacy fact views are projections linked to their source assertion. Canonical
v2 input is rejected when assertions fail structural or ontology validation.
The legacy importer remains available for older data during transition.


## End-to-end Assertion v1 consumption path (2026-12-26)

The static browser knowledge path is now:

1. `knowledge-base.json` v2 stores canonical Assertion v1 records at the root.
2. `knowledge-service.loadKnowledge()` loads the source and ontology, then calls `knowledgeSchema.normalize()`. Canonical records are validated against the adapted ontology before the normalized registry is returned.
3. `knowledge-schema.buildRegistry()` retains canonical assertions. Legacy relation and fact collections are request-time projections with `assertionId`; they are not written back to source JSON.
4. `knowledgeSchema.getEntryReadModel(registry, entry)` is the explicit adapter for answer components that still need the former `facts`/`atomicFacts` shape. It reconstructs that shape from canonical assertions and source metadata, attaches canonical assertion IDs, and does not mutate the normalized entry.
5. `knowledge-answer-search` and `fact-knowledge-answer` use this read model for exact-topic, count, property, and structured-relation answer planning. Answer provenance uses original assertion IDs, not synthetic legacy fact IDs.
6. The local graph API serializes `GraphFact` with its `knowcraft.assertion v1` payload. Graph retrieval requests unverified records as candidates; graph answer construction preserves each fact's status and source provenance.
7. Dialogue claims remain a separate dialogue-origin channel. A recalled claim is explicitly framed as something said in a conversation, not promoted to a verified preloaded-knowledge assertion.

The read model is deliberately ephemeral. Canonical JSON entries do not regain `facts` or `atomicFacts`, and legacy import support in the schema remains only for older source documents during migration. Entity labels and grammatical metadata remain entity metadata; they are not silently treated as independently verified propositions. When an answer plan refers to a factual property or relation, its provenance points to the corresponding canonical assertion ID.

The entity classification/description formerly stored as `entity.kind` is now a `property.kind` Assertion v1. The entity entry retains only identity and grammatical/display metadata; the runtime registry/read model derives its kind projection from that assertion.
