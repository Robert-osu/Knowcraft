# Assistant response generation contract

## Core rule

Do not implement conversational behavior by adding ready-made answer strings, phrase tables, or branches that map a detected intent/question pattern directly to a fixed natural-language sentence.

This prohibition applies to greetings, small talk, identity replies, explanations, factual answers, and follow-up dialogue. A new conversational case must be implemented in the semantic response-generation pipeline, not by adding another canned reply to `assistant.js` or `conversational-response-generator.js`.

Fixed strings remain acceptable only for strictly operational UI feedback: errors, progress/status notifications, confirmations of an executed action, and concise requests for a genuinely missing required argument. They must not become a substitute for conversational generation or factual reasoning.

## Required direction

Use the following responsibility boundaries:

1. **Corrected input only** — all downstream interpretation and dialogue-memory writes start from the typo-corrected text. Do not create a parallel interpretation path from the original message.
2. **Semantic analysis** — `engine/semantic-core.js` determines lexical, grammatical, discourse, and intent representations. It must pass structured meaning onward rather than choose a response sentence.
3. **Knowledge retrieval** — use the existing knowledge service / knowledge graph to retrieve relevant entities, facts, and relations when the response requires information. Preserve fact provenance and epistemic status; do not invent facts to fill gaps.
4. **Response planning** — select the communicative goal and the supported content from semantic intent, dialogue context, and retrieved knowledge. Keep fact selection separate from wording.
5. **Utterance planning** — represent the intended sentence as structured grammatical content using `engine/utterance-planner.js` and the existing grammar interfaces.
6. **Surface realization** — generate Russian word forms and sentence structure through `engine/syntax-generator.js`, `engine/russian-grammar.js`, and `engine/gf-rgl-adapter.js` / GF-RGL coverage. If the required construction is unsupported, report the coverage gap and extend the grammar; do not silently replace generation with a memorized sentence.
7. **Delivery** — `assistant.js` should coordinate stages and deliver the realized text. It should not own a library of conversational answers.

For fact-grounded responses, reuse the existing graph-backed path and its components (knowledge service, response planner, fact realizer, and response realizer) rather than copying facts into conversational templates. The graph supplies meaning/content; GF/RGL supplies grammatical construction and realization.

## Current transitional locations

The following code still contains fixed conversational text and is not the target design:

- `app/static/assistant/assistant.js`
  - `respond_with_greeting` currently emits a hardcoded greeting. Keep it only as a temporary compatibility placeholder; migrate greeting handling into semantic response generation.
  - The `conversationalResponseGenerator.generate(...)` call is a transitional fallback. Do not add new fixed-answer branches around it.
- `app/static/assistant/engine/conversational-response-generator.js`
  - Existing greeting, small-talk, and other fixed-text branches are legacy transitional behavior. Replace them with structured response planning and grammatical realization; do not expand the phrase list.

## Implementation destination

The next implementation work belongs in the response-generation layer, integrating:

- `engine/semantic-core.js` — semantic act and structured intent;
- the existing knowledge service / graph — relevant facts and relations with provenance;
- `engine/communicative-content-planner.js` — select supported communicative content from intent, dialogue context, and verified knowledge;
- `engine/utterance-planner.js` — convert the selected content into a structured grammatical utterance plan;
- `engine/syntax-generator.js` and `engine/gf-rgl-adapter.js` — grammatical realization;
- `assistant.js` — orchestration and delivery only.

This document records the architectural constraint; it does not claim that the complete pipeline is already implemented.

## Communicative response route

Resolved standalone greetings now receive the semantic action `generate_communicative_response`, not `retrieve_knowledge`. The semantic-analysis event handler sends that action to `communicativeContentPlanner.plan()` and `utterancePlanner.realizeCommunicativePlan()`, then through the existing syntax generator. The greeting route separates lexical input from response content. The semantic analysis identifies the incoming greeting; the communicative planner selects a response-eligible interjection from the morphology lexicon using communicative-role and register metadata; GF/RGL then realizes that selected lexical item as a typed utterance. The planner prefers a lexeme distinct from the input and only falls back to the same lexeme when the lexicon contains no alternative for that register. It also reads verified communicative properties from the existing knowledge registry (greeting support, conversation capability, and greeting tone) and carries their fact IDs and sources into the communicative plan. Knowledge unavailability does not fabricate facts or block a basic lexical greeting.

This remains a narrow vertical slice, not an open-ended dialogue generator. It now has separate content-selection and grammatical-realization modules, keeping semantic selection out of the utterance planner and wording out of the orchestration layer. Broader response-content selection still requires graph-backed communicative knowledge and richer dialogue-state reasoning. Unsupported communicative acts remain explicit coverage gaps rather than falling back to fixed phrases.

## Structured knowledge-response content plan

The semantic question route now creates a typed communicative content plan after knowledge retrieval and before the disclosure decision is delivered. The plan preserves the semantic question intent, dialogue context, proposition/assertion references, proof-tree evidence, fact provenance, epistemic status, and validation metadata. It distinguishes graph-grounded proposition sets from source-fact references and attributed unverified dialogue claims. It does not copy or invent answer wording, and it does not replace the knowledge service's retrieval or verification logic.

The response planner carries this content plan alongside its disclosure decision. For graph-backed proof answers, verified logical formulas, multi-atom question proofs, live-world snapshots, and verified knowledge-entry/count answers, retrieval now returns a deferred structured plan rather than candidate wording. The disclosure planner accepts deferred realization only when the communicative plan confirms verified grounding. The orchestration layer then invokes `knowledgeService.realizePlannedAnswer()`, which delegates to the existing proof/fact realizer and validates the result before delivery. Some specialized paths (notably ontology comparison and unverified dialogue-claim framing) still construct candidate text during retrieval and remain migration work.

## Connected knowledge-answer route

The question path is now wired in this order:

1. `assistant.js` runs typo correction and emits only the corrected text.
2. `semantic-core.js` analyzes that text and marks interrogative messages as `Question` / `knowledge-query` when an interrogative word or question mark is present.
3. The semantic-analysis event handler loads the existing knowledge base and dynamic skill knowledge, then calls `knowledgeService.findAnswer` with the unchanged corrected text.
4. `knowledge-service.js` retrieves graph/knowledge candidates, resolves facts and conflicts, and returns a structured deferred plan for supported graph proofs, multi-atom logic proofs, live-world snapshots, and verified knowledge entries/counts.
5. `communicative-content-planner.js` builds a content plan with fact IDs, propositions, source-entry references, dialogue context, and epistemic status.
6. `response-planner.js` gates disclosure. Only verified content plans may proceed to deferred realization; unverified claims still require consent.
7. `knowledgeService.realizePlannedAnswer()` invokes the existing proof/fact realization machinery after planning and validates the generated result.
8. `assistant.js` coordinates the stages, delivers the selected text, and records provenance/diagnostics.

The game startup check now requires the modules used by this route, and the script URLs are versioned to invalidate stale browser caches.

## Epistemic response planning

The response planner evaluates epistemic status per assertion rather than treating an incomplete answer as wholly unusable. Supported statuses are `verified`, `supported`, `attributed`, `hypothesis`, `conflicting`, and `unknown`. The status is never promoted merely because an answer is fluent or because a user supplied a claim.

A partial answer may be delivered only when it contains at least one known part, explicit fact provenance, and a non-empty realized text. Attributed claims retain their source attribution and remain unverified; the existing consent gate for disclosure of recalled dialogue claims remains in force. Conflicting claims require explicit conflict records and provenance. Hypotheses require a non-empty inference type and one or more basis fact IDs, all of which must be present in the answer provenance. An unsupported hypothesis is discarded by the response decision and cannot authorize an answer.

When graph retrieval cannot satisfy the full question intent, the Knowledge Service may still return a partial answer from up to three directly matched, verified graph facts. Each clause is realized through the configured relation syntax and carries the exact source fact ID. Such a result explicitly records at least one unresolved part and is not marked as a complete answer. An incomplete logical proof with truth value `unknown` no longer short-circuits graph retrieval; the service continues to look for independently usable known facts.

When a complete graph answer and a rule-grounded hypothesis are both available, the service keeps them in one response but separates their wording: verified clauses are stated directly, followed by a clearly labeled possible explanation. The hypothesis record carries its inference type, limitations, and the IDs of all premises plus the verified rule. The current synthesis path requires at least two distinct verified premise facts; a single fact cannot authorize this multi-premise hypothesis path. The unverified derived conclusion is never included in the verified proof tree or represented as a verified assertion.

Verified logical rules may also produce an unverified conclusion. If the derivation endpoint returns that conclusion with status `unverified`, the service may present it as a hypothesis only when it can realize the relation and preserve every verified premise ID plus the verified rule ID. The conclusion itself is not added to verified graph facts. Its wording is framed as a possibility, and its limitations explicitly state that the conclusion has not been independently confirmed. Other non-verified statuses are not promoted to hypotheses.

The epistemic assessment is attached to the response plan with known/unknown part counts, provenance, hypothesis count, and an uncertainty-framing requirement. This layer does not invent explanations or infer causal relations. It authorizes cautious delivery only when an upstream knowledge/inference component has already supplied a grounded partial assertion or a fully specified hypothesis. If no grounded content exists, the response remains a knowledge gap rather than fabricated speculation.

## Current coverage limits

This is a connected question-to-knowledge-to-response route, not a claim that all Russian questions are fully parsed or all answers are generated through one universal GF/RGL construction. The semantic core currently recognizes interrogative speech acts using interrogative lexical cues or question punctuation; richer sentence-level parsing and argument extraction remain incremental work. The response path defers surface realization until after structured content planning for supported graph proofs, verified entries/counts, live-world facts, rule-grounded hypotheses, and conflicting graph claims. Hypotheses and conflicts now retain typed propositions and provenance, and are realized through GF/RGL without promoting hypotheses to facts or selecting a winner between conflicts. The existing fact realizer still performs specialized wording for unsupported atomic structures, numeric/count answers, knowledge-part composition, and live-world snapshots; migrating those implementations into typed utterance plans remains future work. Unverified dialogue-claim framing remains a specialized deferred path; ontology comparisons now defer wording and use typed GF/RGL realization after paired-fact validation. The greeting route is separated from factual knowledge answering and uses structured GF/RGL realization; its lexical-reciprocity coverage remains intentionally narrow.

## Attributed dialogue claims

Unverified claims recalled from dialogue history now follow a deferred disclosure path when the semantic question handler requests content-first processing. Retrieval preserves the original source text, source record ID/type, and recorded timestamp as an attributed content plan; it does not prebuild a user-facing answer. The response planner requests explicit consent before realization. After consent, the knowledge service checks that the source record, text, type, and provenance still match, then applies uncertainty framing. Consent permits disclosure only and never changes the claim's epistemic status to verified. If source validation or realization fails, the assistant returns a knowledge gap instead of disclosing altered content.

## Ontology-backed concept comparisons

Concept comparison retrieval now produces a deferred typed content plan rather than prebuilt answer prose. The plan identifies the two matched entities, paired shared/different property values, unknown property coverage, and the exact two verified graph-fact IDs supporting each comparison assertion. The response planner only authorizes realization when paired fact provenance is present and the communicative plan marks the comparison as verified. Immediately before realization, the knowledge service revalidates each fact ID against the current registry, including entity ownership, property key, verification status, and exact value. A mismatch fails closed.

Surface realization is isolated behind `factRealizer.realizeConceptComparison()`. At this stage it reuses the existing narrow Russian property wording for the three supported world properties; it is not yet a general GF/RGL realization of arbitrary ontology comparisons. Expanding the property inventory and replacing these narrow lexical realizations with grammar-backed constructions remain follow-up work.

### Impersonal possibility and prohibition (incremental)

The grammar layer now exposes `mkModalVP` for the impersonal modal predicates
`можно` and `нельзя` with a positive infinitival VP complement. This is separate
from personal ability (`мочь`) and obligation (`должен`). The syntax generator
supports present indicative only; unsupported tense, mood, or polarity is rejected
rather than silently changing the meaning. The modal itself carries prohibition;
negating the embedded action is not equivalent and is not supported here.

Comparison realization still uses the existing grounded comparison path. The new
constructor is not yet connected to that path; migration of shared and differing
properties and the corresponding provenance-preserving integration remain pending.
No new test files were added.


## Lexical correction and dictionary-entry policy

The correction layer must make the smallest evidence-based orthographic change and must preserve the user's intended lexical meaning. It must never perform rough, broad, frequency-driven, or merely sound-alike substitutions when the original token is a valid or plausible word in context. In particular, `скушай рыбку` must not be rewritten as `слушай рыбку`: a rare or less frequent but contextually valid verb must be protected from autocorrection.

A correction candidate is acceptable only when the edit is supported by concrete spelling evidence and the surrounding context does not admit a competing valid reading with a different meaning. Context may resolve a genuine typo; it must not be used to overwrite a valid rare word just because another word is more common. If evidence is insufficient or competing interpretations remain, preserve the user's text unchanged and leave the uncertainty for semantic analysis or clarification. Never invent an unknown word's meaning.

Dictionary additions must not be approximate placeholders. Before adding a lexeme, verify its part of speech, lemma, inflectional paradigm, aspect, valency and complement case/preposition where applicable, irregular stems, and generated surface forms against reliable linguistic evidence. Do not infer a full paradigm from one or two observed forms or from spelling alone. A partial entry must be explicitly marked/treated as partial and must not cause unsupported forms to be accepted as known. Validate the entry through the existing morphology validation/API and check its actual analyses; do not claim lexical coverage merely because the lemma was inserted.

The corrected text remains the single input to semantic analysis and action planning. The original text must not become a parallel intent source or bypass the corrector; preservation is enforced by conservative correction decisions, not by running a second interpretation path.


### Audit note: `кушать` / `скушать` / `рыбка`

The existing entries for `кушать` and `скушать` currently provide only aspect and imperative forms; they do not contain a complete, explicitly verified verb paradigm (including principal parts and past forms). The `рыбка` entry relies on a productive noun class rather than a full explicit paradigm. These entries must therefore be treated as incomplete pending linguistic validation, not as a precedent for adding approximate entries. In particular, a surface form such as `скушал` must not be accepted merely because a generic stem heuristic can produce it. Verify the form and the complete paradigm before marking the lexeme as supported.


## Verified ontology comparison through GF/RGL

Ontology comparison retrieval remains in `knowledge-service.js`: it resolves the two entities, selects only supported properties, and binds every shared assertion to a pair of verified fact IDs (one fact for each entity). `validateGeneratedAnswer()` rechecks the entity ownership, property keys, exact values, verification state, and complete provenance set immediately before realization.

Surface realization now belongs to `utterance-planner.realizeConceptComparison()`. It converts the validated comparison assertions into typed noun phrases, verb phrases, impersonal modal clauses, prepositional phrases, and coordinated sentences using `russian-grammar.js`, then realizes those structures through `syntax-generator.js`. Supported properties are occupancy, minability, and passability. The passability construction uses the licensed lexeme `идти`; if a required lexical item or grammatical construction is unavailable, realization returns no answer rather than reverting to template wording.

The previous `factRealizer.realizeConceptComparison()` template implementation has been removed. `knowledge-service.js` no longer calls it. The structured comparison plan and paired-fact provenance remain unchanged; the new realization result carries the same validated fact IDs and validation metadata. This migration does not claim that every possible comparison relation or property is supported.

## Совместное выполнение команды и диалог

Исправленный текст проходит один семантический маршрут: коррекция → Semantic Core → SemanticMessage v1 → Intent Dispatcher. Для лексически лицензированной игровой директивы SemanticMessage хранит два связанных результата: запланированное действие и коммуникативный акт подтверждения. Это не два независимых распознавателя.

Игровое действие запускается через публичный WorldAgentBridge API `submitTask`. Подтверждение планируется только после того, как мост принял задачу и вернул её идентификатор. Завершение или ошибка задачи возвращаются отдельным сообщением и сохраняются в Conversation Memory как ход игрового диалога. Ввод игрока по-прежнему прерывает автономную задачу через существующий механизм отмены.

Для формы «Копай» лексикон явно связывает императив `копать` с действием добычи ближайшего доступного ресурса (кристалл или скала). Это узкое лексическое разрешение, а не эвристика по совпадению слова или общая догадка о любом повелительном наклонении.


## Семантическое обобщение игровых действий

Игровая директива может разрешаться не только прямой привязкой леммы к `gameAction`, но и сопоставлением лексического семантического фрейма с фреймом действия из `game-concepts.json`. Лексический фрейм задаёт тип события и тип затрагиваемого объекта; фрейм действия задаёт допустимые сочетания этих признаков и результат действия. Такое сопоставление не зависит от списка поверхностных форм `command_forms`.

На текущем этапе для действия `mining` определены события `excavation` и `resource-extraction`, а также типы объектов `solid-material` и `natural-resource`. Эти фреймы связаны с лексемами `копать`, `добывать`, `добыть`, `покопать` и `выкопать`. Морфологический анализ по-прежнему отвечает за распознавание формы и леммы; семантическое ядро сопоставляет значение лексемы с доступными игровыми действиями.

Разрешение выполняется только при единственном совпавшем действии. Если фрейм лексемы соответствует нескольким действиям, если нет положительного совпадения или если концепции недоступны, автоматическое выполнение не запускается. Наличие `semanticFrames` у лексемы блокирует обход неудачного семантического разрешения через старую прямую привязку. Старый `gameAction` оставлен как совместимый маршрут только для лексем, ещё не переведённых на фреймы.

Список `command_forms` в концепции пока сохраняется для совместимости и справки, но не является источником автоматического семантического вывода. Неизвестные лексемы не получают значение только из-за отсутствия конкурирующего действия: для нового слова требуется положительно обоснованный лексический фрейм. Новые действия должны получать собственные фреймы, чтобы система могла обнаруживать реальные конфликты значений.

Проверка в этой итерации ограничена статической согласованностью структур и ссылок на ресурсы; браузерное выполнение и полный runtime-морфологический прогон не подтверждены. Новые тестовые файлы не добавлялись.

## Дополнение лексического покрытия русской морфологии

Лексикон версии 80 дополняет морфологические парадигмы для лексем `собирать`, `прекратить`, `ломать` и `разработать`, а также инвариантное междометие `стоп`. В частности, `собирая` хранится как явно заданный деепричастный дериват несовершенного вида; формы прошедшего времени и повелительного наклонения задаются в парадигмах соответствующих глаголов. Формы из явных таблиц и производных парадигм теперь индексируются корректором для любой глагольной записи, а не только для записей с заполненным полем `verbClass`. Это важно для лексем, у которых формы заданы напрямую. Эти записи обеспечивают морфологический разбор, но сами по себе не назначают игровое действие и не дают слову неподтверждённого семантического значения.

## Семантическая команда остановки

Команда `стоп` лицензируется лексической записью как коммуникативный акт `stop-current-action`. Semantic Core распознаёт этот акт на исправленном тексте и формирует обычный контракт намерения `stop_current_action` вместе с outcome действия в SemanticMessage. Intent Dispatcher направляет его в `commandExecutor.cancel()`, который вызывает `KnowcraftGameAgent.cancel()` и ожидает завершения остановки активной и очередной задачи. Это не отдельная проверка исходной строки и не обход семантического конвейера.

Подтверждение зависит от фактического состояния исполнителя: Комплекс сообщает об остановленном действии только если до отмены обнаружена активная или ожидающая задача; иначе сообщает, что останавливать нечего. Старый обработчик точных строк остановки внутри отключённого legacy-маршрута остаётся неисполняемым.


## Повторная команда активной добычи

Перед запуском новой задачи добычи исполнитель проверяет собственное состояние и состояние Agent Runtime. Если уже выполняется задача `mine` с тем же набором типов ресурсов, повторная семантически эквивалентная команда не отменяет и не дублирует её: Комплекс сообщает, что добыча уже идёт, а текущая задача продолжает работу. Отличающаяся цель не считается повтором. Это оперативное состояние задачи не записывается в долговременную базу знаний; оно берётся из активной задачи исполнителя.


## Структурированное содержание ответов об игровых действиях

Ответы о принятой команде добычи и уже выполняющейся добыче теперь получают отдельный `knowcraft.communicative-content-plan`. План фиксирует коммуникативную цель, речевой акт, действие, тип ресурса, состояние задачи, идентификатор задачи и источник сведений — текущее состояние Agent Runtime. Для повторной команды состояние `already-active` отличается от первичного принятия `accepted`; это не выводится из текста пользователя и не записывается как долговременный факт базы знаний.

`Response Planner` сохраняет прежнее решение о том, что сообщить, и прикрепляет структурированный план содержания. Существующая поверхность ответа пока сохраняется для совместимости. Следующий этап миграции — передать реализацию этих планов в типизированный `Utterance Planner` и GF/RGL, а затем распространить тот же контракт на завершение, отказ и другие состояния действий. Это промежуточный этап объединения архитектуры, а не заявление о полной универсальной генерации ответов.


## GF/RGL-реализация состояния добычи

`Utterance Planner` реализует коммуникативный план с `content.kind = "action-state"` как типизированную русскую клаузу. Для уже выполняющейся добычи используется настоящее время (`Я добываю кристалл` / `Я добываю скалу`), для принятой, но ещё не подтверждённой как начавшаяся задачи — будущее время (`Я буду добывать кристалл`). При нескольких разрешённых типах ресурсов используется обобщённое существительное «ресурс». Реализация допускается только для планов, привязанных к живому состоянию Agent Runtime и требующих его проверки. `Command Executor` сначала пытается получить грамматически реализованный текст и сохраняет прежнюю формулировку как совместимый резервный путь, если типизированная реализация недоступна.


## Универсальные пропозиции и утверждения

Коммуникативный план поддерживает два типизированных вида пропозиций:

- `verbal-proposition`: субъект, лексическая глагольная лемма, объект, грамматические признаки времени/наклонения/полярности и семантические роли;
- `relation-proposition`: предикат графового отношения, субъект, объект, полярность и ссылка на подтверждённый факт.

`Utterance Planner` реализует глагольные пропозиции через лексическое управление глагола, падежную реализацию аргумента и типизированные структуры GF/RGL. Пропозиции отношений проходят через существующую конфигурацию `relation-semantics.json` и `buildSentencePlan`; неизвестные или неописанные отношения не подменяются шаблонным текстом.

Для логических ответов `Communicative Content Planner` извлекает пропозиции только из атомов доказательства со статусом `verified`, у которых доступны идентификаторы и имена субъекта/объекта. `Knowledge Service` сначала пробует реализовать такой набор через GF/RGL, затем проверяет, что все использованные идентификаторы фактов входят в исходную подтверждённую provenance-выборку. При отсутствии пригодных пропозиций остаётся прежняя реализация логического доказательства; неподтверждённые сведения не повышаются до фактов.


Правило полноты: GF/RGL-реализация логического ответа включается только тогда, когда каждый подтверждённый атом доказательства представлен пропозицией. Если хотя бы для одного факта отсутствуют субъект, объект или предикат, либо отношение не поддерживается грамматической конфигурацией, типизированная реализация всего набора отклоняется и используется прежний путь логического объяснения. Проверка provenance требует точного совпадения набора реализованных идентификаторов фактов с набором фактов, для которых построены пропозиции.


## Сложные высказывания из дерева доказательства

Планировщик сохраняет логическую форму выбранной части доказательства в `content.propositionTree`:

- `coordination-proposition` с оператором `and` или `or` реализуется через типизированное согласование предложений GF/RGL;
- `negation-proposition` реализуется только для отношений с глагольной синтаксической схемой, которая поддерживает отрицательную полярность; отрицание копульных и неподдерживаемых конструкций отклоняется;
- `causal-proposition` допускается только при явной причинной структуре источника и фиксированном маркере `потому что`. Причина реализуется как придаточная часть при предложении-следствии; следствие должно иметь глагольную структуру.

Для дерева доказательства учитываются только `relevant_children`, выбранные логическим решателем. Типизированная реализация всего сообщения разрешается только при полном покрытии выбранных подтверждённых атомов и точном совпадении множества provenance ID. Неизвестные операторы, неподдерживаемые отрицания и неполные причинные структуры возвращают управление прежнему генератору логического объяснения. Причинная связь не выводится из простого соседства фактов.


### Argumentation gaps and evidence asymmetry

For the exact fact IDs cited by an answer, the service combines the existing reliability assessment with the per-record quality profiles. The response planner can explain:

- how many accepted declared independence groups support or refute a fact, and the assessor's existing weighted strengths on both sides; these groups are not independently proven to be unrelated sources;
- whether the available record is one-sided, has pending evidence, contains expired/not-yet-valid evidence, or is due for review;
- whether directness, collection method or source traceability are undocumented;
- which counterevidence or additional metadata is not present in the currently available graph.

These are bounded diagnostics, not universal rules for truth. The system does not assume that a missing counterclaim means none exists, that a larger count automatically wins, or that declared source groups are genuinely independent. Weighted strengths are shown only as outputs of the existing explicit evidence assessment, not recomputed from message volume. The wording must retain the fact's existing epistemic status and explicitly state that the analysis is limited to the accessible evidence base.

### Using evidence quality when wording answers

Before response planning, the assistant loads quality profiles for the exact fact IDs cited by the candidate answer. It summarizes only those records; unrelated evidence elsewhere in the graph does not affect the wording.

- Accepted evidence may be described by its declared directness (observation/measurement, first-hand report, second-hand report, inference or hearsay) and whether its method is documented.
- Pending records, including human verification replies, are reported as awaiting review and are never described as accepted corroboration.
- Rejected records remain in diagnostics/history but are excluded from answer-support descriptions.
- Source expertise, editorial review and conflicts of interest are mentioned only when explicitly declared. Their presence is not treated as proof of source reliability.
- Missing directness or method metadata is described as unknown, not inferred from the source name or text.
- The answer retains its independent epistemic framing (verified, supported, hypothesis, conflicting or partial). Quality wording adds context; it cannot upgrade that status or change fact confidence.

When quality metadata cannot be loaded, the assistant keeps the original answer framing and does not invent source characteristics.

### Multidimensional evidence quality profiles

The knowledge graph exposes a separate quality profile for each `GraphEvidence` record and each human verification reply. The profile describes, without assigning a composite score:

- **Provenance:** whether the source is identified and whether a traceable reference (message ID, source ID, URL, document or archive reference) is present.
- **Directness:** explicitly declared direct observation, measurement, experiment, first-hand report, second-hand report, inference or hearsay. Missing declarations remain unknown.
- **Method:** whether the collection or analysis method is described, and whether reproducibility is described.
- **Source context:** declared expertise basis, editorial review, track record and conflict-of-interest disclosure. A source name or publisher is never trusted automatically.
- **Temporal currency:** observed date, age in days, validity interval and explicit review deadline. No universal age-decay threshold is invented; domain-specific time sensitivity and `review_after` remain authoritative.

The API returns these profiles alongside the existing evidence reliability assessment. They do not change evidence strength, acceptance status, independence grouping, fact confidence or truth status. A complete profile means only that metadata was supplied, not that its claims were independently validated. Missing metadata is reported as unknown or incomplete, never silently filled in.

### Aggregating verification evidence and source independence

Human replies are append-only records linked to the derived fact through their verification prompts. The evidence summary groups reports by declared respondent identity; replies without an identity are conservatively placed in one anonymous group. Repeated reports from the same group are not counted as independent sources.

The summary combines human dialogue replies with the graph's existing `GraphEvidence` records. For graph evidence it preserves the declared `independence_group` and review state; opposing accepted reports are marked as reviewed conflicts, while pending records can create only a potential conflict. Human replies are compared both by overall stance (`supports` / `refutes`) and by per-requirement assessment. Opposing reports are labeled `cross_source_conflict` only when they come from different declared groups; opposing reports within one group are labeled `single_source_inconsistency`. These are descriptive conflicts in reported evidence, not proof that either report is true.

A distinct declared identity or `independence_group` is not proof of a distinct or independent real-world source. Therefore `independent_source_count` remains zero and `independence_status` remains `unverified` until provenance can be checked. The graph evidence summary separately reports declared groups and whether their records are pending or reviewed. The API returns the complete chronological evidence history and never overwrites earlier responses. Neither aggregate agreement nor disagreement changes the derived fact's verification status.

### Human replies to hypothesis verification questions

Rule-derived verification prompts carry a bounded list of explicit requirements in their existing rationale metadata. The assistant matches corrected user replies against those requirements using conservative lexical overlap and nearby negation markers. Each requirement is stored as `reported_consistent`, `reported_conflict`, or `unknown`, together with the matched terms. The assessment is a record of what the respondent said, not a determination that the condition is objectively true or false. It does not change the derived fact's status or promote the conclusion.

This lightweight matcher handles only surface-form overlap and simple local negation. It does not resolve synonyms, complex syntax, numerical ranges, or domain-specific meaning. A missing lexical match remains unknown; it is never treated as evidence of absence. All raw replies and per-requirement assessments remain separate, unverified human evidence in the graph.

### Targeted follow-up for hypothesis verification

A rule-grounded hypothesis may carry an explicit `verification_question` and a list of `verification_requirements`. The answer planner preserves these fields and can append one focused follow-up question to the explanation. If no ready-made question exists, a question is formed only from explicit rule requirements; the assistant does not invent observations or missing conditions.

The response records the verification targets separately from the hypothesis and keeps their source rule. Requirements are phrased as information still needed to assess the hypothesis, not as facts known to be absent. If the rule supplies neither a verification question nor explicit requirements, the assistant does not manufacture a follow-up. User responses remain separate, unverified evidence and do not automatically promote the derived conclusion.

### Rule-scoped mechanisms, conditions, and competing hypotheses

When a verified logical rule explicitly provides `mechanism` (or `explanation`), `scope`, `conditions`, or `exceptions`, an unverified conclusion may carry those fields into the answer. The assistant reports only supplied rule metadata; it does not invent missing conditions, exceptions, or causal mechanisms. Rule limitations remain visible alongside the rule's premise and rule-fact provenance.

If distinct hypotheses share the same subject and predicate but have different conclusion objects, the response planner can present up to three as alternatives and explicitly state that the available evidence does not select a winner. Different derivations of the same conclusion are not treated as competing explanations. None of these hypotheses becomes a verified graph assertion, and this path does not infer a concrete causal edge from correlation, temporal order, or graph proximity.

## Устойчивость автономной добычи при модальных окнах и сворачивании вкладки

Игровой цикл не приостанавливается модальным окном, пока автономная добыча находится в состоянии, отличном от `off`. Это позволяет переходам подготовки/остановки и интервалам ударов завершаться, даже если пользователь открыл диалог поверх мира. При очистке визуальных эффектов на паузе выполняется полный redraw, чтобы ранее нарисованный урон не оставался на canvas.

Тайм-аут ожидания уничтожения ресурса измеряется активным временем кадров симуляции, с тем же верхним ограничением delta, что и мировой цикл. Время, проведённое вкладкой в фоне или при остановленном RAF, не расходует лимит добычи, поскольку сама симуляция в этот период не выполняет удары.


## Explicit causal graph proofs

Causal realization is available only when the knowledge graph contains a verified `causes` fact whose subject and object are event nodes. Each event node must explicitly identify its own verified proposition fact through `metadata.event_proposition_fact_id`.

The referenced event proposition facts must:
- be present in the same graph retrieval and have status `verified`;
- have the corresponding event node as their subject;
- point to a known object node;
- use a predicate with a configured typed syntax in `relation-semantics.json`.

The causal edge itself is retained as a separate proof dependency. The generated `causal-proposition` contains the cause and effect propositions, while its `relationFactId` preserves the explicit causal-link fact. Proposition coverage and realized provenance include all three fact IDs (cause, effect, causal link). The edge predicate `causes` is a semantic relation and is not realized as an ordinary standalone sentence.

No causal relation is inferred from temporal order, co-occurrence, shared entities, or general graph connectivity. If the explicit edge or either event proposition is missing, unverified, or incompatible with typed syntax, this causal path returns no answer and the ordinary answer path remains available.


### Active research of argumentation gaps

For a graph-grounded candidate answer, retrieval performs a bounded second pass against the same knowledge-graph query API. The first pass identifies matched graph concepts; the second uses up to four of their exact names together with explicit search facets for supporting and refuting evidence, source provenance, collection method and date. Results are merged by record ID, and the answer is then built from the merged graph. The second pass requests verified graph content only; it does not promote unverified claims or consult external sources.

The answer's evidence assessment is loaded after this retrieval and uses the exact fact IDs in the resulting answer provenance. Therefore newly discovered facts can affect the argumentation summary only if they are actually selected into the answer and its provenance. Diagnostics record whether the second pass ran, how many records it added, and whether focused retrieval failed. A failed or empty second pass is not described as a successful search.

When metadata gaps remain, the response planner can ask one targeted follow-up question about the highest-priority documented gap (method, directness, traceability, pending review, or possible counterevidence). The question is grounded in the missing metadata category; it does not imply that the requested information exists. The assistant does not ask the user to provide data already available in accepted evidence. Search scope remains limited to the accessible knowledge graph, and the answer explicitly avoids claiming that the search was exhaustive.


### Sequential research questions and candidate hypotheses

The active research pass is now a bounded sequence rather than a single broad expansion. After the initial query and evidence-facet pass, it performs up to two further graph queries with distinct scopes: alternative explanations/counterevidence, then causal conditions/consequences/context. Each step records its stage, query, seed concept IDs, matched concept IDs, newly discovered fact/relation IDs, and explicit research questions.

Each research question carries a candidate hypothesis describing what might be present in the accessible graph. The hypothesis is a search proposition, not a factual assertion. Its status is limited to `evidence_retrieved_for_review` or `no_evidence_found_in_accessible_graph`; an empty result never marks the hypothesis false. The assistant retains the ordered research steps and final graph fact/relation IDs in diagnostics so the search path can be inspected. The process is capped at two iterative rounds to bound latency and avoid unbounded query expansion.

Only verified graph records are retrieved. Newly discovered records are not automatically treated as answer evidence: the answer builder still selects facts, and evidence-quality assessment still uses the exact fact IDs included in answer provenance. Search history is preserved separately from evidence provenance, and no candidate hypothesis or newly found record can promote an unverified conclusion.


### Adaptive research prioritization and stopping

The two iterative directions are ordered using explicit signals in the current verified graph result. Alternative explanations receive higher priority when no explicitly marked refuting evidence is present; causal/context research receives priority when no fact with predicate `causes` is present. These are retrieval priorities only, not evidence-strength or truth scores. When stance metadata is absent, the system does not infer support/refutation from wording.

After each query, marginal yield is measured as the count of newly discovered fact IDs, relation IDs, and matched concept IDs. A zero-yield step stops the remaining sequence and records the stop reason. Failed queries are recorded as failures and are not counted as evidence of absence. The planner exposes the selected search priority and early-stop outcome while retaining the complete ordered step history.

The stop rule is deliberately conservative and local: it means only that the just-completed query added no new records or matched concepts to the accessible graph. It does not establish that the topic is exhausted, that a hypothesis is false, or that further external research would be unproductive. No weighted composite score is produced, and the priority heuristic never changes fact status, confidence, or epistemic framing.


### Argumentation map and proof trace

Graph-backed answers now carry a bounded `knowcraft.argumentation-map` structure. It contains typed nodes for graph concepts, verified claims, logical operators, hypotheses, and (when evidence-quality records are available) individual evidence records. Edges distinguish subject/object structure, shared-entity paths between claims, logical proof premises, hypothesis premises, explicit causal premises, alternatives, contradictions, and evidence stance links. A shared-entity path records graph continuity only; it is not interpreted as causation or as a sufficient proof by itself.

Claim nodes retain their graph fact IDs, verification status, and whether the fact is part of the answer provenance. Hypotheses remain explicitly unverified and link to the verified premise fact IDs that generated them. Evidence nodes preserve assessment status, explicit stance, declared independence group, and their quality profile. A stance edge is classified as support or refutation only when the source record explicitly supplies a recognized stance; missing stance remains contextual rather than inferred.

The map is diagnostic and explanatory: it shows which records and relations the current answer uses and how they connect. It does not convert graph connectivity into proof, establish causality from mere association, upgrade evidence status, or prove that the map covers all available arguments. Node and edge counts are bounded; omitted peripheral structure does not alter answer provenance. The response planner summarizes the map and the assistant exposes it in diagnostics.


### Structural gap analysis inside the argumentation map

After evidence records have been attached, the response planner analyzes the actual map structure and stores a versioned `knowcraft.argumentation-gaps` report. It checks whether answer provenance claims exist and retain verified status, whether selected claims connect to displayed logical premises when a proof tree is present, whether logical operators have incoming premises, whether each rule-grounded hypothesis has at least two distinct verified premise claims, and whether explicit causal structures contain both cause and effect premises plus the causal-link claim. It also detects edges that reference missing nodes.

Each finding includes a structural category, severity, affected node IDs and a short explanation. These are integrity and traceability diagnostics, not truth scores. In particular, a missing separate evidence node does not by itself invalidate a verified graph fact, and a shared-entity path is never counted as a proof or causal link. The analyzer does not infer missing facts, repair edges, promote hypotheses, or change answer epistemic status. A clean report means only that none of the implemented structural checks found a gap in the bounded map; it does not establish argument completeness or correctness.


### Argumentation path recovery and gap explanations

The gap report also reconstructs bounded paths from answer claims through explicitly typed argument edges: proof premises, causal premises, rule premises, support/refutation records, contradictions and declared alternatives. Each path retains node IDs, labels, statuses and edge types so diagnostics can show which concrete records form the visible chain. Shared-entity paths and generic graph connectivity are excluded from this traversal because they do not establish an inferential step.

Every detected gap carries an impact category, an explanation of why the missing structure matters for the corresponding conclusion, and the information needed to resolve it. The planner highlights the highest-severity gap and reports the number of recovered paths. This is an explanation of the current map, not a new inference engine: it does not fill gaps, silently discard claims, alter the answer, or treat a reconstructed path as proof. Traversal is bounded by six edges per path and thirty reported paths.

### Gap-directed argumentation research and map revisions

After the first structural gap analysis, the assistant can run up to two additional, gap-specific knowledge-graph queries. The search direction is selected from the actual gap kinds: missing proof premises and hypothesis grounds, incomplete explicit causal chains, or claims whose verification status is unclear. Query terms are grounded in labels of the affected map nodes and the missing information described by the gap report; the corrected user question is used only as a fallback when the map has no usable label.

The query API is called with `include_unverified=false`, and the assistant independently filters returned facts and relations to `status: verified`. Newly retrieved records are added to the argumentation map as research candidates, not to the original answer provenance. The assistant assesses evidence profiles for the newly found fact IDs and records accepted, pending, rejected, support/refutation, freshness and metadata gaps separately. A failed or empty query is recorded as such and is not interpreted as evidence that the missing premise or causal relation does not exist.

Each targeted research step records the gap IDs that triggered it, affected map nodes, query, discovered record IDs, map additions and outcome. Before the map is changed, a bounded snapshot of its prior conclusion text, fact provenance, answer plan, nodes, edges and gap categories is retained in `revisionHistory`; only the latest four snapshots are kept in the current response context. The map revision number changes only when new structure is added. This response-local revision history is diagnostic, not durable cross-session storage; durable graph record history remains governed by the knowledge graph's own revision records.

After retrieval and evidence assessment, the structural gap analyzer runs again against the enriched map. This can make a previously missing trace visible, but it does not automatically repair proof semantics, promote a hypothesis, establish causality from association, rewrite the answer, or add research candidates to its provenance. The original answer fact IDs are preserved exactly. A retrieved verified fact is still only a graph record with verified status; its evidence profile and relation to the current claim must be reviewed before it can support a new conclusion.

### Persistent argumentation history across sessions

Argumentation revisions are stored append-only in SQLite through the knowledge-graph API. Each browser derives a local topic lookup key from the conversation-memory topic, falling back to the corrected question when no topic is available. It uses that key only to find a random 128-bit opaque thread token stored in localStorage; the readable topic itself is not used as the server identifier. Distinct topics remain separate. This provides continuity within the same browser profile, not a cross-device account identity.

For each planned response, the assistant persists the conclusion text, decision and epistemic status, answer fact IDs, answer plan, argumentation map, remaining gaps and research log. The API assigns a monotonically increasing revision number per topic key and retains every server-side revision. The client loads the latest twelve revisions before retrieval and passes the most recent revision containing unresolved gaps into the next targeted research cycle, even if a later map happens to contain no new structural gaps. Repeated queries count only genuinely new map records as research progress, so rediscovering the same records does not advance the map revision.

The history endpoint returns snapshots in chronological order. Snapshots are append-only and do not overwrite graph facts or promote evidence. The client records persistence success/failure in diagnostics; a storage failure does not invalidate an otherwise grounded answer. The topic key is a continuity identifier, not authentication: deployments exposed to multiple users must scope these records to an authenticated owner before treating the endpoint as multi-user private storage.


### Contextual dialogue behavior when knowledge is insufficient

When the answer planner returns `knowledge_gap`, the assistant no longer defaults immediately to a generic "I do not know" sentence. The conversational response generator receives only the corrected semantic analysis, current dialogue context, and the knowledge retrieval result. It selects a bounded follow-up strategy from the actual gap signals:

- an unknown lexical item prompts the user to clarify that term;
- an ambiguous lexical item prompts clarification of its intended meaning;
- an incomplete semantic structure asks for a rephrasing, optionally naming the recognized elements;
- an existing conversation topic is used to keep the follow-up connected to the dialogue;
- a question with insufficient grounding asks which aspect should be explored first;
- common phatic questions are handled as social conversation rather than being mistaken for unknown vocabulary.

The selected strategy and its focus terms are exposed in diagnostics as `knowledgeGapStrategy` and `knowledgeGapFocus`. This path does not create facts, promote unverified claims, or pretend that adjacent information answers the original question. Existing grounded partial answers, hypotheses, and evidence-qualified answers remain handled by the normal response planner and do not enter this fallback.

The strategy set is intentionally bounded and conservative. It is an initial conversational layer, not an open-ended language generator; unsupported cases retain the generic fallback. The input is always `analysis.source.text`, the corrected semantic text, never the raw user message.


### Continuing the conversation with adjacent verified knowledge

The knowledge-gap response generator also receives the already-loaded knowledge base. When the direct answer is unavailable and the corrected semantic analysis contains recognizable terms, it searches only entries explicitly marked `verified`. It compares normalized semantic token candidates with those entries' question examples, search text, names, and topic labels; a current dialogue topic can provide an additional match. Generic question words are excluded and at most two adjacent entries are selected.

The assistant can then say that it cannot answer the exact question yet, while offering a nearby subject for which it does have verified material. The offer names the available topic and may provide one example question from that entry. It does not present the adjacent material as an answer to the original question, and it does not treat an example question as a fact. The selected entry IDs are exposed as the strategy focus for diagnostics.

This remains a conservative bridge rather than free-form conversation: if no sufficiently relevant verified entry is found, the existing clarification strategy is used. Unverified dialogue claims and unverified graph relations are not eligible for these suggestions.


### Multi-fact continuation from verified knowledge

When a direct answer cannot be produced, adjacent-topic continuation can now move beyond a topic suggestion. The generator ranks only knowledge-base entries explicitly marked `verified`, then attempts to realize up to three atomic facts from the best matching entry through the existing `utterancePlanner.realizeRelation` pipeline and relation semantics. Unsupported predicates or unrealizable facts are skipped; they are never paraphrased from raw structured data. A short continuation is produced only when at least one fact has a successful grammatical realization. Otherwise the assistant falls back to offering the nearby topic without asserting its details.

The generated continuation preserves exact provenance in `knowledgeGapSourceEntryIds` and `knowledgeGapSourceFactIds`. It explicitly frames the facts as nearby known information, not as an answer to the unanswered question. Only verified knowledge-base entries are eligible; unverified dialogue claims and graph candidates are not used. The fact chain is bounded to one entry and three successfully realized facts to avoid broad, weakly connected digressions.


### Cross-entry fact linking

The adjacent-knowledge continuation now builds a bounded graph over atomic facts from entries explicitly marked `verified`. Two facts are connected only when a subject/object concept ID is exactly shared; lexical similarity, co-occurrence, and shared words do not create a graph edge. Starting from a lexically relevant verified entry, the generator attempts to realize a short path through facts from distinct entries using the existing relation-aware utterance planner. A cross-entry continuation is emitted only when at least one such link and the corresponding fact sentences are successfully realized.

Diagnostics preserve the entry IDs, fact IDs, and exact shared-concept links (`knowledgeGapRelationLinks`). The shared concept is described as a connection between separately supported statements, not as proof that one statement causes or entails another. If no cross-entry path can be realized, the previous single-entry continuation or topic-offer fallback remains. Lexical candidate matching now uses complete normalized word tokens rather than arbitrary substring matches, reducing weak matches such as a short word occurring inside an unrelated longer word.


### Typed relation analysis in dialogue continuations

Cross-entry links now consult the loaded `relation-semantics.json` definitions instead of treating every shared concept as the same kind of relationship. Each path edge records its topology (object-to-subject, subject-to-object, shared subject, or shared object) and the declared meaning of both predicates, such as classification, membership, authorship, assistance, measurement, purpose, or causal relation. The user-facing explanation remains deliberately limited: a shared concept is a structural connection, not proof of entailment or causation. A causal interpretation is mentioned only when a verified fact explicitly uses the `causes` predicate whose declared meaning is `causal_relation`.

The bounded analysis also detects different object values for the same subject and predicate. Such records are not automatically called contradictions. They are labeled as explicit polarity conflicts only when both facts carry opposing polarity metadata, as competing functional values only when the predicate is declared functional in relation semantics, and otherwise as unclassified differing values. These distinctions are retained in `knowledgeGapRelationAnalysis`; they do not promote or demote facts. Support/refutation is not inferred from proximity or shared concepts. It is exposed only when a verified fact explicitly names another verified fact through `supportsFactId`/`supportsFactIds` or `refutesFactId`/`refutesFactIds`. Opposite polarity is treated as a contradiction only for the same subject-predicate-object proposition; different values for a functional predicate remain competing values rather than automatically becoming a contradiction.


### Bounded argument structures for dialogue

When the generator finds a short cross-entry continuation, it now also builds a `knowcraft.dialogue-argument-structure` v1 object. It contains only the successfully realized, verified claims selected for that continuation and preserves their entry IDs. Edges are typed separately: explicit support, explicit refutation, explicit same-proposition polarity conflict, competing functional values, unclassified differing values, and shared-concept context. Shared-concept edges carry no inferential force. No thesis is invented when the original question cannot be answered.

The structure records each contributing entry's verification status, declared source count, and whether a review reference exists; these are metadata indicators, not an independent source-quality score. Its limitations explicitly state that a verified knowledge-base entry does not itself prove source independence or answer the user's original question. The response names the available argument links and says when explicit support/refutation is absent, rather than presenting a connected fact chain as a proof.

Explicit `causes` records are listed separately from shared-concept edges. They count as a verified causal chain only when the configured proof contract's event-proposition fact IDs are present among verified facts and their subjects match the corresponding event nodes. Otherwise the structure records that a causal relation exists but its event proof is incomplete. The object and summary are exposed in `knowledgeGapArgumentation`; this is a bounded dialogue context map, not a replacement for the full persistent argumentation map used by knowledge-answer planning.


### Query-grounded thesis candidates and argument assessment

The dialogue argument structure can now identify a bounded thesis candidate among the selected verified claims. A candidate must match at least one meaningful term from the corrected question against the realized fact content and must have at least one explicit argument link: support, refutation, or same-proposition contradiction. Shared-concept context links and mere co-occurrence cannot nominate a thesis. The selected node receives the `candidate-thesis` role; explicit supporting premises, counterarguments, and contradictory claims receive separate roles.

The assessment is categorical rather than a numeric confidence score:
- `explicit-support-found`: explicit support links were found, with no selected explicit refutation or contradiction;
- `contested`: both explicit support and explicit counterevidence were found;
- `explicitly-challenged`: explicit refutation or same-proposition contradiction was found without selected support;
- `no-explicit-support-found`: a candidate has an argument link but no explicit support link;
- `no-grounded-thesis-candidate`: no selected claim meets the relevance and explicit-link requirements.

The assessment lists exact fact IDs and matched query terms. It does not treat the absence of retrieved counterevidence as proof that no counterevidence exists, does not infer source independence from entry status, and does not turn a candidate into the answer to the original question. The user-facing response states these limits. Diagnostics expose the full structure as `knowledgeGapArgumentation` and the candidate assessment separately as `knowledgeGapThesisAssessment`.


### Comparing explicitly recorded alternative explanations

The bounded dialogue argument structure now groups verified causal claims that refer to the same effect event but identify different cause events. A candidate enters this comparison only when the `causes` relation is declared causal and its proof contract can be satisfied with verified event-proposition facts whose subjects match the cause/effect event nodes. The causal claim and both event premises must also be successfully realized before inclusion.

For each recorded alternative, the structure retains its causal fact ID, cause/effect event IDs, event-premise fact IDs, and explicit support/refutation/contradiction references. The alternatives are represented as alternatives in the knowledge base, not as mutually exclusive explanations: multiple causes may coexist. Their comparison reports whether explicit support, explicit challenge, both, or neither were found. It does not rank explanations by a fabricated score or select a winner from missing evidence.

The comparison is bounded to four alternatives per effect event and to the verified records currently available in the retrieved knowledge base. Its outcome distinguishes insufficient comparative evidence, mixed explicit evidence, and some explicit support without an exclusive winner. The user-facing response states the limits; diagnostics expose the full structure under `knowledgeGapArgumentation.alternativeExplanations` and the separate `knowledgeGapAlternativeExplanations` field. No causal alternative is inferred from temporal order, shared entities, or co-occurrence.


### Targeted research plans for alternative explanations

Alternative comparison now produces a bounded research plan alongside the current argument map. For each recorded causal alternative, it identifies missing explicit support, missing counterevidence, and source/method/date metadata that still needs review. It generates concrete research questions and search-query suggestions tied to the cause and effect labels. These are proposed directions only; they are not treated as retrieved evidence.

Causal records that fail the relation's event-proof contract are tracked separately rather than silently discarded. The plan names the missing or mismatched cause/effect event-proposition facts and asks for the exact event description or identity confirmation required by the contract. Such incomplete records are not admitted into the alternative comparison.

The plan is bounded to eight distinct questions and eight search suggestions per group. Diagnostics expose it as `knowledgeGapArgumentation.researchPlan` and `knowledgeGapResearchPlan`. The response may surface the first few questions to keep the conversation focused. No evidence is promoted, and no causal conclusion is inferred from missing data.


### Executing alternative research and reassessing retrieved evidence

The bounded alternative research plan is now connected to the knowledge-graph query endpoint. It executes at most eight targeted queries by default (hard cap eight), requests verified records only, and retains each query's matched nodes and discovered fact/relation IDs. Search results remain research candidates and are not added to the original answer provenance.

A retrieved record counts as explicit support or refutation only when its structured `supportsFactId(s)` or `refutesFactId(s)` reference points to the exact causal-claim fact ID. Shared terms, related entities, query similarity, and co-occurrence are not treated as argument links. Related records without such references are reported separately.

After retrieval, every causal alternative receives a `researchAssessment`; each alternative group receives a `researchComparison` with the counts of explicit support, explicit refutation, and merely related records. The result is exposed as `knowledgeGapResearchExecution` in diagnostics and appended to the conversational response as a short search summary. The search does not promote claims, rewrite the original answer, or change its fact provenance. A missing explicit link means only that none was found in this bounded retrieval, not that no such evidence exists.


### Source conflict, independence and method-quality review

After targeted alternative research, the assistant now loads evidence-quality profiles for explicitly linked supporting and refuting fact records, plus a bounded set of retrieved facts that form exact same-subject/same-predicate/same-object propositions with opposing explicit polarity. Such proposition pairs are recorded as structural contradictions; topical similarity, different wording, or competing causes are not enough.

For each causal alternative, the review preserves accepted, pending and rejected evidence counts; compares support and refutation stances; and distinguishes opposition within one declared source group from opposition across declared groups. The source-independence report compares declared source groups and explicitly recorded origins. Different groups, publishers or origins are not treated as proof of independence: every such assessment remains independenceEstablished=false until provenance relationships are independently reviewed. Missing origin metadata is reported as unknown.

Method quality is assessed dimensionally from the existing evidence profiles: whether a method is described, whether reproducibility is documented, whether the evidence is direct or indirect, and whether provenance is traceable. Missing method or reproducibility metadata is a research gap, not an automatic rejection. A described method is not assumed valid merely because it is documented. Source identity, publisher reputation, and the number of repeated reports do not create an automatic reliability score.

The result is exposed as researchExecution.sourceReviews and researchExecution.retrievedPolarityContradictions, with assistant diagnostics knowledgeGapSourceReviews and knowledgeGapRetrievedPolarityContradictions. The review is bounded to at most 24 linked/retrieved fact IDs per research cycle. It does not alter original answer provenance, accept or reject evidence, promote hypotheses, or establish source independence. A conflict means that the currently reviewed accepted records point in opposing directions; it does not by itself decide which side is correct.


### Evidence source-lineage graph

Alternative research now builds a bounded `sourceLineageGraph` from the source and details metadata already attached to evidence records. It creates nodes for evidence records, declared publications/documents or origins, referenced sources, and datasets/studies. Edges distinguish evidence-to-source provenance, citation/derivation references, and dataset/study use.

The lineage reader accepts explicit identifiers from the top-level `source` / `details` objects and their nested `lineage` objects. Recognized fields include source/document IDs, DOI, URL, cited-source/reference lists, primary-source references, derivation references, and dataset/data-source/study IDs. Document identifiers preserve URL paths so two different publications on one publisher domain are not collapsed into one document. Domain-level origin is retained separately.

Pairwise comparisons distinguish:
- `documented-dependency`: same publication/document, an explicit citation/derivation link, a shared referenced source, or a shared dataset/study;
- `shared-origin-or-group-dependency-possible`: same declared origin or independence group without an explicit citation/data dependency;
- `lineage-unknown`: no relationship was discoverable from the available metadata.

A shared domain or declared independence group is not itself proof that two records depend on one another. Conversely, different domains do not establish independence. Every pair keeps `independenceEstablished=false`; only explicit shared publication, citation, derivation, or dataset metadata is reported as a documented dependency. Missing lineage metadata remains unknown, never independent.

The graph is bounded to 64 evidence records, 240 nodes, 480 edges, and 120 pair comparisons per research cycle. It is returned as `researchExecution.sourceLineageGraph`, attached to each relevant alternative's evidence review through `lineageRelationships`, and exposed in assistant diagnostics as `knowledgeGapSourceLineageGraph`. It is reconstructed from stored evidence metadata during research and does not mutate evidence, source groups, fact status, or answer provenance. Metadata not recorded in the graph cannot be inferred.

\n\n### Пакет семантической контекстной интеграции — 2026-12-21\n\n- Семантическое ядро разрешает часть морфологических альтернатив через роли синтаксического парсера и падежные рамки валентности. Ограничения сохраняются: фильтрация применяется только к размеченным дополнениям и только при наличии совместимых кандидатов; неизвестная валентность не используется для догадки.\n- Контекстные речевые маркеры расширены: Agreement, Acknowledgement, Objection, Correction, Clarification, TopicChange и Continuation. Это пока распознавание ограниченных явных маркеров, а не полная прагматическая модель.\n- Если память диалога вернула ровно одну прослеживаемую ссылку, она добавляется к аргументам информационного запроса как роль about и передаётся в knowledge retrieval как контекст объекта вопроса, без переписывания исправленного текста. Неоднозначные ссылки остаются неразрешёнными; контекст не превращается в игровую команду или подтверждённый факт.\n- Изменены semantic-core.js и версия его загрузки в game-entry.js. Статическая проверка синтаксиса JavaScript пройдена; браузерная проверка не выполнялась, тестовые файлы не добавлялись.\n
### Пакет краткого ответа по смежным знаниям — 2026-12-21

- Ветка `cross-entry-verified-fact-chain` больше не перечисляет в голосовом ответе все тезисы, альтернативы, вопросы исследования и диагностические детали. Она сообщает об отсутствии точного ответа, приводит не более двух связанных фактов и предлагает отдельно разобрать основания.
- Полная аргументационная карта, ссылки на факты, сравнение альтернатив и план дальнейшего исследования остаются в структурированных полях результата; они не удалены и не повышаются до статуса ответа на исходный вопрос.
- Синтаксис JavaScript проверен; версия conversational response generator обновлена. Браузерная проверка не выполнялась.

### Пакет границ дискурса и конкурирующих разборов — 2026-12-22

- Контекстный маркер в начале длинной реплики больше не превращает всю реплику в короткое подтверждение или возражение. Маркерный маршрут применяется к самостоятельным маркерам и перечисленным двухсловным репликам; вопросы не поглощаются этим маршрутом.
- При равных полных синтаксических разборах несовпадающие назначения основных ролей сохраняются в semanticAmbiguities. Это диагностика конкурирующих интерпретаций, а не автоматическое разрешение смысла.
- Фильтрация по валентности предиката применяется только при согласии всех лучших разборов о его лемме и позиции. При разногласии исходные варианты сохраняются.
- Проверен синтаксис JS; проверка в браузере и полноценное контекстное разрешение неоднозначности остаются задачами.

### Пакет маршрутизации обычных утверждений — 2026-12-21

- Если синтаксический парсер построил обычное декларативное предложение и речевой акт определён как Statement, сообщение больше не направляется в поиск знаний как вопрос.
- Для такого сообщения создаётся communicative response intent и планируется короткое подтверждение через междометную лексему `понятно`. Явные причинные утверждения по-прежнему идут по отдельному маршруту записи неподтверждённого causal claim.
- В `SemanticMessage` фиксируется план `acknowledge-statement`. Исправленный текст остаётся единственным текстовым входом; содержание утверждения не повышается до verified.
- Обновлены semantic core, communicative content planner и версии их загрузки. Проверен синтаксис JavaScript; браузерная проверка не выполнялась.

### Пакет границ вопросительного акта — 2026-12-21

- Вопросительный акт по wh-слову теперь определяется по ведущей позиции или по роли wh-элемента в синтаксическом разборе с корневой категорией `QS`. Вложенное «что» в обычном утверждении само по себе больше не делает всю реплику вопросом.
- Явный вопросительный знак по-прежнему достаточен для полярного вопроса. Вложенные вопросительные конструкции и свободный порядок слов требуют дальнейшего покрытия.
- Синтаксис JavaScript проверен; версия semantic core обновлена. Браузерная проверка не выполнялась.

### Пакет безопасного статуса утверждений — 2026-12-21

- Утверждение из `answerPlan.assertions` без собственного `epistemicStatus` или `status` больше не получает статус `verified` по умолчанию. Оно остаётся `unknown`, пока статус не задан явно; статус `verified` из validation наследуется только когда конкретный `factId` этого утверждения присутствует в provenance ответа.
- Это предотвращает повышение статуса факта только из-за его присутствия в плане ответа. Явно подтверждённые записи, проверенные proof claims и допустимые live-runtime snapshots сохраняют собственные правила подтверждения.
- Синтаксис JavaScript проверен; версия загрузки communicative content planner обновлена. Браузерная проверка не выполнялась.

### Пакет лексических ответов на базовые речевые акты — 2026-12-21

- В лексикон добавлены формы «спасибо», «пожалуйста», «хорошо», «понятно», «да» и «нет»; «пока» получила явный communicative responseAct. Метаданные разделяют входные акты и допустимые ответные реплики.
- Семантическое ядро распознаёт отдельные акты благодарности и прощания по лексическим метаданным. Планировщик выбирает ответную междометную лексему для благодарности, прощания, согласия, подтверждения, возражения, исправления, уточнения, смены темы и продолжения; реализация идёт через GF/RGL `UttInterj`.
- Для этих коротких речевых ответов больше не загружается база знаний; приветствие сохраняет прежнюю проверку возможностей и тона.
- Обновлены версии словаря, morphology engine, semantic core, communicative content planner и `assistant.js`. JSON и синтаксис затронутых JS-модулей проверены; все семь добавленных/изменённых междометных записей прошли `validateLexicalEntry`. Изолированно проверен выбор лексического ответа для всех девяти поддержанных речевых актов на подменном лексическом API. Браузерная проверка не выполнялась.

### Пакет предметного уточнения неполных намерений — 2026-12-21

- Если семантический контракт помечен как `incomplete` и содержит обязательные недостающие аргументы, генератор спрашивает именно о пропущенной роли (например, о цели, объекте или месте назначения).
- Удалён общий ответ с просьбой переформулировать корректную фразу только из-за частичного синтаксического покрытия. Если недостающая роль не указана, генератор не выдумывает её и продолжает обычный путь обработки пробела знаний.
- Изменены `conversational-response-generator.js` и версия его загрузки в `game-entry.js`. Проверен синтаксис JavaScript; браузерная проверка не выполнялась.

### Пакет расширения типизированной реализации GF/RGL — 2026-12-21

- Реализатор `verbal-proposition` теперь принимает массив `complements` и строит до двух именных дополнений по порядку валентной рамки глагола. Старое одиночное поле `object` сохранено как совместимый формат.
- Для каждого аргумента проверяется соответствие роли рамке и используется заданный рамкой падеж. Предлог из валентной рамки присоединяется генератором к NP. Клаузальные дополнения, неподдерживаемые категории и рамки более чем с двумя дополнениями пока отклоняются; генератор не подменяет их догадкой.
- Изменены `utterance-planner.js` и версия его загрузки в `game-entry.js`. Проверен синтаксис JavaScript; реальные фразы в браузере не запускались, тестовые файлы не создавались.

## Открытые проблемы речевого ядра — аудит 2026-12-22

Статический аудит исходников; реальное поведение в браузере не проверялось. Это список задач, а не утверждение, что исправления уже внесены.

- [ ] **Синтаксис:** обычные вопросы и утверждения всё ещё имеют неполное покрытие. Для явных пропусков обязательных аргументов теперь задаётся предметный вопрос о недостающей роли вместо просьбы переформулировать реплику. Полный разбор обычных конструкций и отдельный fallback для неподдержанных структур остаются задачами.
- [x] **Неоднозначность — частичный этап:** семантическое ядро сохраняет лексическую решётку и использует согласованные роли лучших синтаксических разборов; для явно размеченных дополнений учитывает падежи валентности глагола. Это сужает часть морфологических альтернатив, но не обеспечивает глобального разрешения неоднозначности и не лицензирует уточнение само по себе.
- [ ] **Речь — частичный этап:** через общий thought/discourse plan реализуются проверенные классификационные, именные, авторские и help-факты; концепты с purpose-фразами, количественные и числовые свойства, гипотезы и конфликты. Live-world counts реализуются как наблюдения с ревизией снимка; knowledge-parts проходят общий план и сохраняются дословно из проверенных источников. Гипотезы и конфликты не получают готовую строку из retrieval. Derived numeric facts, остальные action frames и другие специализированные ветви ещё требуют переноса.
- [x] **Объём ответа — частичный этап:** cross-entry-verified-fact-chain ограничивает произносимые факты двумя и оставляет подробные альтернативы, исследовательские вопросы и структуру аргументации в метаданных. Другие стратегии ещё требуют отдельной проверки длины.
- [ ] **Эпистемический статус — частичный этап:** гипотезы отделены от подтверждённых посылок и правила; конфликты сохраняют обе версии. Для typed entry facts и knowledge-parts сохраняется канал preloaded-knowledge; для live-world snapshots — game-data/observation со статусом observed, а не verified. Derived fact не входит в verified provenance. Ещё требуется нормализовать происхождение всех типов фактов и диалоговых утверждений по трём каналам, учитывать независимость источников, качество метода и ограничения проверки.
- [ ] **Диалог — частичный этап:** распознаются контекстные маркеры возражения, согласия, подтверждения понимания, исправления, уточнения, смены темы и продолжения; для десяти базовых актов есть лексический ответ через GF/RGL. Гипотеза может завершаться вопросом из её плана проверки; конфликтующие факты произносятся без выбора победителя. Однозначно разрешённая ссылка из памяти диалога добавляется к аргументам и контексту поиска без переписывания текста. Пока нет общей модели всех речевых актов и проверки качества выбора на реальных репликах.
- [ ] **Сквозной контракт:** согласовать понимание, выбор содержания и реализацию речи; не смешивать внутреннюю диагностику с репликой. Проверять, что выбранный речевой акт действительно соответствует запросу.
- [ ] **Проверка поведения:** статический аудит не подтверждает качество живого диалога. После исправлений проверить реальные реплики и регрессии маршрутизации; новых тестовых файлов не требуется.

Приоритет: сначала различение отсутствующего разбора и непонимания, затем контекстная дизамбигуация и речевые акты, затем краткое планирование содержания и реализация. Эпистемические ограничения соблюдать на всех этапах. Единственный вход последующих этапов — исправленный текст. Источники знаний ограничены игровыми данными, диалогом и внесёнными знаниями; ни один канал не получает автоматической истинности.


### Unresolved semantic alternatives (v26)

Competing core-role parses and unresolved dialogue references are now preserved in `SemanticMessage.meaning.unresolved` and context resolution, rather than being available only as parser diagnostics. A reference without a grounded dialogue referent is explicitly unresolved. This does not yet implement general contextual disambiguation or automatic clarification for every ambiguous question; those remain subsequent work. Only corrected text is used for interpretation.


### Contextual clarification

Explicit unresolved dialogue references and competing core-role assignments now request clarification before routing to knowledge retrieval or game execution. Missing grammar coverage alone does not trigger clarification. Russian reference and ordinal matching uses whitespace boundaries rather than ASCII-only JavaScript word boundaries; previous-answer evidence is required to resolve a reference. This is conservative clarification, not a general contextual parse ranker. No new test files were added.

### Пакет контекстного разрешения синтаксических альтернатив — 2026-12-22

- Семантическое ядро нормализует основные роли subject/predicate/object, включая wh-subject, wh-object и relative-object, к единому представлению с леммой, диапазоном токенов, падежом и исходным фрагментом.
- Если у текущего сообщения есть несколько равных полных разборов с разными тройками субъект–предикат–объект, ядро проверяет последние шесть реплик диалога тем же морфологическим и синтаксическим анализатором. Текущая реплика исключается из свидетельств. Явные структурированные отношения из памяти учитываются только при статусе `verified`; обычные пользовательские высказывания и краткие сводки не считаются доказательством. Текущая тема сохраняется как контекст, но сама по себе не выбирает направление отношения.
- Выбор разрешён только при точном совпадении полной тройки с предыдущим разбором и единственном лидирующем варианте. При отсутствии совпадения или равенстве поддержки альтернативы остаются неразрешёнными. Контекст не меняет исправленный текст и не создаёт самостоятельного намерения.
- Нормализованные роли и отношение со статусом `semantic-candidate` передаются в SemanticMessage v1; контекстное основание выбора сохраняется в `context.resolution.parse`. Такой кандидат не является подтверждённым фактом.
- Обновлены semantic core и cache-busting версия. Проверен синтаксис JavaScript; новые тестовые файлы не добавлялись. Поведение в браузере не проверялось.

### Контекстная модель речевых актов — 2026-12-22

- Семантическое ядро формирует для распознанного речевого акта дополнительную коммуникативную функцию: запрос информации, запрос действия, команда, утверждение, мнение, предложение помощи, согласие, несогласие/отрицательный ответ, исправление, уточнение, продолжение, смена темы, подтверждение, благодарность или завершение разговора.
- Функция не подменяет речевой акт и не создаёт отдельный маршрут классификации намерений. Она дополняет один результат semantic-core и строится только по исправленному тексту, грамматическим признакам и явно доступной истории диалога.
- Для косвенных вежливых вопросов (например, конструкции с «можешь»/«могли бы») сохраняется речевой акт Question, но функция отмечается как `request-information`; реальная команда остаётся Directive и распознаётся существующей грамматической/игровой конструкцией.
- Короткие «да»/«нет» интерпретируются относительно непосредственно предшествующего вопроса только как коммуникативная функция подтверждения/отрицательного ответа; они не превращаются в игровую команду или факт. Исправления, продолжение и смена темы связываются с непосредственно предшествующей репликой Комплекса, а не с произвольным более старым сообщением. При отсутствии такой смежности контекстная связь не назначается.
- SemanticMessage v1 дополнен полями функции, прямоты, полярности, ожидания ответа, свидетельств и связи с предыдущей репликой. Схема остаётся обратно совместимой: новые поля нормализуются с безопасными значениями по умолчанию. Также сохранено поле `context.resolution.parse`, чтобы не терять основания выбора синтаксического разбора при нормализации контракта.
- Числовая уверенность не назначается: доказательства и контекстные связи перечисляются явно, а неизвестная функция остаётся `undetermined`.
- Проверка включает синтаксис изменённых JS-модулей и изолированную проверку нормализации/валидации SemanticMessage. Новые тестовые файлы не добавлялись; браузерная проверка не выполнялась.


### Диалоговое состояние и управление ходом разговора — 2026-12-22

- Память диалога восстанавливает активный вопрос Комплекса из последовательности сохранённых реплик. Для вопроса фиксируются идентификатор, тип (обычный вопрос или уточнение), ожидаемый тип ответа, тема и номер реплики.
- Ответ связывается с ожидающим вопросом только при непосредственной смежности: последняя реплика Комплекса должна быть именно этим вопросом, а текущая исправленная реплика не должна быть новым вопросом, командой, приветствием, благодарностью или прощанием. Связь попадает в Semantic Core и SemanticMessage; после принятия связи ожидание закрывается. Если пользователь переключился на другой запрос, неотвеченное ожидание не переносится на произвольную будущую реплику.
- Смена темы сохраняет ограниченную историю тем. Явная конструкция возврата («вернёмся к …») переключает активную тему только при совпадении с ранее зафиксированной темой; произвольный текст не используется как основание для угадывания темы.
- SemanticMessage v1 обратно совместимо расширен полем context.discourse.dialogueState. Единственный источник интерпретации остаётся исправленный текст; состояние диалога уточняет связь реплик, но не создаёт игровое действие и не повышает пользовательские сообщения до подтверждённых фактов.
- Состояние восстанавливается из существующей истории диалога; отдельное хранилище и новые тестовые файлы не добавлялись. Проверяется синтаксис и изолированная нормализация SemanticMessage; браузерная проверка не выполнялась.


### Использование диалогового состояния при планировании ответа — 2026-12-22

- Коммуникативный план получает единую интерпретацию диалогового хода: ответ на ожидающий вопрос, возврат к известной теме, исправление прежнего содержания, уточнение, сохранение неотвеченного вопроса или обычное продолжение текущей темы.
- Ответ на ожидающий вопрос связывается с его типом и ожидаемым видом ответа; план выбирает цель «принять ответ» и соответствующий коммуникативный речевой акт, но не повторяет пользовательское значение и не повышает его до подтверждённого факта.
- Возврат к теме использует только тему и происхождение, уже записанные в памяти. Незакрытый вопрос сохраняется как контекст, но не подменяет новый вопрос пользователя и не считается отвеченным без явной связи Semantic Core.
- План ответа на знаниевый вопрос также получает диалоговое решение. Само содержание ответа по-прежнему формируется только из результатов knowledge-service и существующих правил эпистемической проверки.
- Реализатор сохраняет выбранное диалоговое решение в результате генерации; диагностическая запись показывает, какое решение было использовано. Отдельный классификатор, внешние источники знаний и новые тестовые файлы не добавлялись.


## Продолжение задачи через уточнения

Если семантический контракт действия содержит обязательные аргументы, которых пока не хватает, Комплекс сохраняет исходный контракт как временную задачу диалога. Каждый вопрос-уточнение связывается с конкретным отсутствующим аргументом. Ответ принимается в слот только при непосредственной связи с этим вопросом и однозначном лексическом разборе значения; текущая минимальная реализация поддерживает однословный именной ответ с требуемым падежом.

Заполненные аргументы сохраняют происхождение из пользовательского диалога и не становятся проверенными фактами игрового мира. После каждого ответа пересчитывается список обязательных аргументов. Если аргументы ещё остались, Комплекс спрашивает следующий слот; когда все заполнены, исходный контракт передаётся диспетчеру без повторного определения намерения. Несвязанный или неоднозначный ответ не заполняет слот.


## Семантическая совместимость аргументов задачи

При заполнении аргумента Комплекс проверяет грамматическую форму по валентности исходного предиката, а затем — ограничения действия, если они заданы в онтологии игровых понятий. Для добычи допустимыми объектами являются скала и кристаллическое скопление; проверка учитывает иерархию понятий, а не только буквальное совпадение названия.

Совместимость означает соответствие аргумента модели действия, но не подтверждает существование конкретного объекта в текущем игровом мире. Если объект несовместим, неоднозначен или не сопоставляется с известным понятием, слот остаётся незаполненным, исходная задача сохраняется, а Комплекс запрашивает уточнение. Если ограничение для роли не задано, применяется только имеющаяся грамматическая проверка; новые семантические ограничения не выводятся догадкой.

## Typed thought and epistemic discourse planning — 2026-12-22

The knowledge-response planner now builds a versioned `knowcraft.thought` representation before surface realization. It preserves verified premises, typed propositions, proof structure, rule-derived hypotheses, conflicts, and explicit limitations. A hypothesis is retained only when its inference type and text are present and every basis fact ID belongs to the answer provenance. Rule ID, derived-fact ID, derivation ID, verification prompt, semantic subject/predicate/object, mechanism, scope, conditions, exceptions, limitations, and verification requirements remain attached to the inference. The derived conclusion stays `hypothesis`; it is never promoted by the verified status of its premises.

Conflicts are retained only when their fact references are present in provenance. The response planner independently validates those references before assigning a conflicting epistemic status. Verified premises and unverified conclusions therefore keep separate statuses: a rule-grounded hypothesis plan is marked `hypothesis-grounded`, and its content policy does not authorize presenting the conclusion as fact.

The associated `knowcraft.discourse-plan` keeps factual segments separate from epistemic segments for hypotheses and conflicting evidence. Nested conjunction, alternative, negation, and causal relations are also retained as separate typed relations instead of recording only the root operator. Verified logical rules carry an explicit `preloaded-knowledge` source marker into the premise graph; the rule ID must be one of the hypothesis basis facts. The current independent-fact GF/RGL realization path emits only fully grounded factual segments and refuses to silently omit epistemic segments it cannot yet express. When no unsupported logical relation is established between facts, they are realized as separate statements rather than being joined by an invented causal or inferential relation.

The existing assistant dialogue integration test now covers grounded and unsupported hypotheses/conflicts, premise-versus-conclusion status, preservation of rule metadata, and GF/RGL realization of independent fact segments. No new test file was added. This completes the current typed-thought/discourse integration slice; broader generation of arbitrary hypotheses and conflict explanations through fully typed GF/RGL constructions remains future work.

### Deferred GF/RGL realization of rule-grounded hypotheses — 2026-12-22

Rule-grounded hypotheses now follow the same content-first boundary as verified answers. Knowledge retrieval returns an empty surface string and a deferred `grounded-hypotheses` plan. The plan carries the typed relation proposition, semantic node IDs, verified premise IDs, verified rule ID, unverified derived-fact ID, derivation metadata, and verification requirements. The response planner allows realization only when every premise and rule ID is present in provenance, the derived conclusion is absent from verified provenance, and the communicative plan explicitly forbids factual presentation.

The utterance planner realizes each typed hypothesis proposition through the existing relation syntax and GF/RGL path, then adds an explicit uncertainty marker. Multiple hypotheses remain alternatives; the planner does not choose one. A rule-provided verification question is represented as a separate follow-up discourse segment and appended only when it is present in the plan. The knowledge service rechecks that the thought node and retrieval plan agree on the proposition, rule, conclusion, and exact premise set, and validates the realized premise IDs and emitted verification question before returning the text. If any proposition, grammar construction, or provenance check fails, realization fails closed.

This route no longer relies on the retrieval layer's preassembled hypothesis sentence. The rule's mechanism, scope, conditions, exceptions, and verification requirements remain in the structured thought for later explanatory expansion. The existing integration test exercises the deferred decision, GF/RGL realization, and preservation of the `hypothesis` status.

### Deferred GF/RGL realization of conflicting graph claims — 2026-12-22

Functional-relation conflicts no longer return a preassembled sentence from retrieval. The knowledge service returns a deferred conflict plan containing the common subject, predicate, conflicting object nodes, and exact fact IDs. The content planner retains it only when every conflict fact ID belongs to answer provenance. The response planner permits realization only for a conflict-grounded plan whose policy forbids presenting one value as fact.

The utterance planner realizes every conflicting claim independently through the relation syntax and GF/RGL. It emits a conflict frame followed by the competing statements; it never selects a winner or invents a relation between them. Before returning the response, the knowledge service verifies that the thought and retrieval plans contain the same conflict IDs, claims, predicate, subject, and exact fact set. Unsupported grammar or incomplete conflict provenance fails closed instead of reverting to the old fixed sentence.

## Пакет типизированных гипотез и конфликтующих фактов — 2026-12-22

- Правила, загруженные через внутренний verified-only реестр, помечаются источником `preloaded-knowledge`. Идентификатор правила обязан входить в набор оснований гипотезы; производный факт не может одновременно находиться в verified provenance.
- Гипотеза передаётся из retrieval как типизированная `relation-proposition`, без заранее собранного предложения. Semantic subject/object, грамматические признаки, полярность, rule ID, derived fact ID, ограничения и требования проверки проходят через thought/discourse plan. Финальную фразу строит GF/RGL; вывод сохраняет статус `hypothesis`.
- Конфликт функциональных отношений также больше не возвращает готовую строку из retrieval. План хранит точные конфликтующие факты и обе пропозиции; GF/RGL реализует их отдельно с рамкой противоречия. Ни одна версия не выбирается победителем.
- Перед произнесением Knowledge Service сверяет thought с исходным retrieval plan: идентификаторы оснований, правило, производный факт, пропозиции и конфликтующие наборы фактов. Неполное происхождение или неподдержанная грамматика приводят к отказу от реализации, а не к шаблонному ответу.
- Интеграционный тест расширен в существующем `tests/assistant-dialogue.integration.test.cjs`: проверяются deferred realization гипотез и конфликтов, альтернативы, source channel правила, точное покрытие оснований и отсутствие повторной эпистемической рамки. Новые тестовые файлы не добавлялись; полный assistant dialogue workflow прошёл.
- Это закрывает типизированную реализацию подтверждённых фактов, rule-grounded hypotheses и graph conflicts. Свободная автономная генерация на произвольные реплики, полный общий дискурс-планировщик, нормализация происхождения всех типов фактов и браузерная проверка остаются открытыми задачами.

### Verified atomic facts now use the shared GF/RGL route — 2026-12-22

For supported classification, name, and creator questions, a verified knowledge entry is converted into an evidence-bound thought before wording is produced. The selected atomic fact IDs are derived from the exact verified entry; the thought contains typed relation propositions, and the discourse plan orders them. Creator relations use the existing relational-noun GF/RGL construction, with explicitly indeclinable foreign project names represented in grammatical agreement metadata. Purpose-bearing concepts retain their typed head, modifiers, and purpose phrase; the morphology engine realizes the phrase before it is inserted into the GF/RGL relation clause. Verified help actions are represented as verbal propositions with an explicit recipient and infinitive action; action phrases are morphologically realized and attached to the GF/RGL main clause. Both a single selected action and the complete verified help-action set are covered. Verified entity counts are represented as typed quantity propositions and realized through the morphology engine's counted-noun path. Stored numeric measurements are represented as typed measurement propositions and realized as GF/RGL copular clauses with locale-aware number formatting. The utterance planner realizes these propositions through the common linguistic realization route. The knowledge service verifies that every emitted proposition is represented in the thought and that every fact ID belongs to the verified source entry before returning the answer.

The name relation (`has_name`) is now part of relation semantics rather than a fixed sentence. Unsupported atomic structures, including concepts with purpose clauses and action/help frames not yet represented by the current typed proposition builder, remain on the specialized fact-realizer route; they are not silently flattened into partial typed answers. Derived numeric measurements, knowledge-part composition, and other unsupported action frames still require migration to the shared typed route.

### Live-world quantities now use observation-grounded propositions — 2026-12-22

The deferred live-world snapshot path now selects rock/crystal counts as typed quantity propositions. Each proposition carries a fact ID tied to the snapshot revision; its source is explicitly `game-data` / `observation` from `KnowcraftGameAgent.getVisibleResources`. The thought and premises retain that source lineage, and the utterance planner uses the same counted-noun realization path as stored counts.

A live observation is marked `observed`, not `verified`. The response planner preserves that distinction and does not add a speculative uncertainty wrapper to a ready current snapshot. If the snapshot is not ready or does not contain the requested counts, the typed route fails closed instead of emitting the old fixed unavailable sentence.

### Verified knowledge-part composition uses the shared thought/discourse route — 2026-12-22

Cross-entry knowledge-part answers now enter the same provenance-bound thought and discourse planner. Each pre-authored statement is represented as a `source-text-proposition` with its exact source entry and part index. The utterance planner preserves these statements verbatim rather than rewriting them; the knowledge service revalidates every source part and the exact joined text before returning the response. The only source channel is `preloaded-knowledge`; no external publication or database access is introduced.

### Derived numeric measurements retain rule and premise lineage — 2026-12-22

Deterministic numeric derivations from the allowlisted preloaded formulas are now represented as inferred measurement propositions, not stored verified facts. The thought graph retains the derived conclusion ID, the exact verified input fact IDs, and the verified rule ID. GF/RGL realization explicitly marks the value as a calculation (`По расчёту`); the response planner preserves the `derived` epistemic status and does not promote it to a verified fact or add a duplicate uncertainty wrapper. Unsupported formulas, missing inputs, or mismatched provenance fail closed.

## Prepared-answer elimination and realization authority — 2026-12-26

The ordinary knowledge-answer route now treats a stored answer string as legacy presentation data, not as semantic content:

- entry.answer is excluded from semantic-search passages and is no longer promoted to an answer_statement in the knowledge registry.
- Search retrieval returns a deferred structured-entry plan for supported propositions. The selector can use a sourced facts.kind proposition even when the entry verification status is unverified; that status remains attached to the proposition, thought, grounding, and realized utterance.
- knowledgeParts.text remains source material and can retain source lineage, but it is no longer converted into ordinary thought propositions or preserved as an ordinary answer. source-text-proposition is not an ordinary realization route.
- buildFactAnswer() no longer falls back to copying knowledgeParts.text. The deferred knowledge realizer no longer falls back to the legacy prose buildFactAnswer() path when typed proposition selection fails.
- The response planner accepts ordinary knowledge text only when the exact returned utterance object carries a private realization receipt. The receipt is held in a closure-private WeakSet inside the knowledge realization factory; downstream code can verify membership but cannot mint a receipt through the exported API. A caller-created object with generated=true, a validation object, and fabricated provenance is insufficient.
- The knowledge response handler supplies that verifier only after the realization stage. Attributed dialogue recall remains a distinct source-attributed route; operational progress, confirmations, and errors remain separate operational messages.

The receipt is an application-level invariant against accidental or ordinary module-level bypasses, not a security boundary against arbitrary malicious JavaScript executing in the same browser realm.

The first structured unverified-entry slice currently covers entity name/kind facts and their supported is_a realization. Other unverified property shapes, arbitrary knowledgeParts, unsupported relation constructions, and broad source quotations still require explicit typed proposition/quotation contracts. If a required proposition cannot be selected or realized, the knowledge route must return a gap rather than reuse prepared prose.

The existing tests/assistant-dialogue.integration.test.cjs was updated to cover the lighthouse structured-unverified path, rejection of source-text realization, and rejection of forged realization receipts. JavaScript syntax was checked for the modified runtime modules and integration test. The integration test and browser runtime were not executed.

## Typed scalar properties and explicit atomic-fact question mappings — 2026-12-26

The structured-entry selector now supports an additional typed shape: `attribute-proposition`. A scalar string property is eligible for ordinary realization only when its knowledge entry declares explicit question aliases and a display label:

```json
{
  "facts": {
    "properties": {
      "purpose": "обучение и развитие через практику"
    },
    "propertyMetadata": {
      "purpose": {
        "label": "Назначение",
        "aliases": ["для чего нужен проект", "назначение проекта"]
      }
    }
  }
}
```

Boolean properties are accepted only when their metadata explicitly supplies `trueText` and `falseText`; otherwise the selector refuses to guess the natural-language meaning of a boolean key. Numeric values continue through the existing validated numeric-property path. All selected properties receive stable `<entry-id>:properties:<key>` provenance IDs and retain the entry epistemic status.

Atomic facts can also declare `questions` or `aliases` on the fact itself. Such a relation is eligible only when one of those explicit phrases matches the corrected question and the relation object can be converted to a typed concept. The shared relation realization route still validates that the predicate has a supported grammar construction.

The new `attribute-proposition` is realized through the shared Russian grammar API (NP + copular clause); it is not assembled from a stored answer sentence. The final realization boundary allowlists its property provenance IDs. A regression scenario covers an unverified property, verifies that its status remains unverified, and checks that the realized utterance carries a private delivery receipt.

This is deliberately metadata-driven rather than guessing aliases or translating arbitrary property keys. Existing knowledge entries that need ordinary property answers should be migrated by adding reviewed `propertyMetadata` or explicit atomic-fact `questions`/`aliases`. Unmapped properties remain retrievable as evidence but do not become spoken answers until their semantics and wording are specified.

Numeric scalar values stored directly under `facts.properties` are also supported when accompanied by the same explicit label/alias metadata. They are converted into `measurement-proposition` with an optional unit and realized by the existing typed measurement route. This is distinct from `facts.numericProperties`, but both paths converge on the same proposition contract and preserve the entry epistemic status.
