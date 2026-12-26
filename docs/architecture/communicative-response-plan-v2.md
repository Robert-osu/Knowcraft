# CommunicativeResponsePlan v2 — контракт и миграция

Статус: проектирование, без изменения runtime-контрактов.  
Базовая ревизия: `6605a507bf8dd3c0f2cbe1b23bafb19c4092d3dd`.  
Цель: сделать существующий `knowcraft.communicative-response-plan` единым сквозным конвертом ответа, не создавая второй генератор, второй источник семантики или параллельную грамматику.

## 1. Архитектурные границы

Контракты остаются разделёнными по ответственности:

| Контракт | Владелец | Ответственность | Не должен делать |
|---|---|---|---|
| `SemanticMessage v4` | Semantic Core / semantic-message.js | Каноническое представление исправленной реплики, смысла, речевого акта, ссылок, контекста, provenance и исходов | Не планирует ответ и не генерирует текст |
| `CommunicativeContentPlan v1` | communicative-content-planner.js и communicative-knowledge-response.js | Выбирает коммуникативную цель и типизированное содержание | Не решает самостоятельно, можно ли утверждать содержание как факт; не доставляет реплику |
| Knowledge/proof plans | Knowledge pipeline / CommunicativeProofTree | Содержимое ответа из знаний, доказательства, claims, зависимости и lineage | Не являются общим форматом всех диалоговых реплик |
| `ResponsePlanner` decision | response-planner.js | Эпистемическая допустимость, атрибуция, неопределённость, конфликтность и решение о сообщении | Не реализует грамматику и не доставляет текст |
| `CommunicativeResponsePlan v2` | communicative-response-plan.js | Связывает источник, цель, содержание, контекст, grounding, решение, реализацию, доставку и диагностику | Не придумывает содержание и не заменяет специализированные планы |
| GF/RGL realization | utterance-planner.js + GF/RGL | Единственная грамматическая реализация типизированного содержания | Не выбирает факты, не исправляет эпистемику и не подставляет готовые fallback-строки |
| Delivery | discourse/knowledge/command handlers + session coordinator | Передаёт уже реализованную реплику, фиксирует исход | Не меняет семантический смысл ответа |

Единый контракт — orchestration envelope. Полный SemanticMessage остаётся источником семантических данных; содержимое не копируется в конкурирующую модель, а ссылается на message id и несёт минимально необходимый snapshot для воспроизводимости/диагностики.

## 2. Целевая структура v2

Предлагаемая форма. Поля, помеченные nullable, допустимы для системных/внутренних реплик, где пользовательского SemanticMessage нет.

```ts
interface CommunicativeResponsePlanV2 {
  schema: "knowcraft.communicative-response-plan";
  version: 2;
  id: string;
  route: "dialogue" | "knowledge" | "knowledge-gap" | "action" | string;

  source: {
    semanticMessageId: string | null;
    correctedText: string;
    turnId: string | null;
    speechAct: string | null;
    intent: SemanticIntent | null;
    provenance: Provenance;
  };

  goal: {
    id: string | null;
    responseAct: string | null;
    dialogueMove: string | null;
    target: unknown;
  };

  content: {
    kind: string | null;
    semantic: TypedCommunicativeContent | null;
    sourcePlanSchema: string | null;
  };

  context: {
    topic: string | null;
    relation: string | null;
    linkedTurnId: string | null;
    pendingPrompt: unknown;
    references: unknown[];
    unresolvedReferences: unknown[];
    dialogueState: unknown;
  };

  grounding: {
    status: string;
    factIds: string[];
    provenance: Provenance[];
    sourceChannels: ("game_observation" | "dialogue" | "preloaded_knowledge")[];
  };

  epistemic: {
    status: string;
    mayAssertAsFact: boolean;
    requiresAttribution: boolean;
    requiresUncertaintyFraming: boolean;
    constraints: string[];
  };

  decision: {
    status: "pending" | "allow" | "clarification-required" | "reject" | "not-applicable";
    reason: string | null;
    assessment: unknown;
  };

  realization: {
    status: "not-started" | "pending" | "realized" | "unsupported" | "failed" | "clarification-required";
    language: string;
    engine: "gf-rgl";
    requirements: unknown;
    structure: unknown;
    utterance: string | null;
    diagnostics: Diagnostic[];
  };

  delivery: {
    required: boolean;
    channel: string;
    status: "not-required" | "pending" | "delivered" | "suppressed" | "failed";
    receipt: unknown;
  };

  diagnostics: Diagnostic[];
}
```

### Обязательные инварианты

1. `source.correctedText` — только исправленный текст. Исходная пользовательская строка не становится альтернативным источником намерения или разрешения команды.
2. `source.semanticMessageId` связывает контракт с полным SemanticMessage. Нельзя заменять его только сокращённым `{schema, version, id}`, если дальнейшему этапу нужен контекст сообщения.
3. `content.semantic` — типизированное содержание, не готовая строка ответа. Строка появляется только в `realization.utterance` после GF/RGL.
4. `grounding.provenance` хранит происхождение и зависимости. Допустимые каналы: игровые данные/наблюдения, диалог, заранее внесённые знания.
5. Epistemic status не удаляет запись из памяти и не блокирует разрешение референции. Он ограничивает формулировку: атрибуция, неопределённость, запрет представлять непроверенное как установленный факт.
6. `decision`, `realization` и `delivery` — независимые измерения. Решение разрешить ответ не означает, что он реализован; реализация не означает, что реплика доставлена.
7. `delivery.status = delivered` допустим только после успешной реализации непустой реплики и фактического вызова delivery API.
8. Невозможность реализации сохраняется как структурированная диагностика с этапом, кодом и деталями. Нельзя подменять её произвольным текстом.
9. Планировщик не пишет пользовательский текст; единственный владелец грамматической реализации — GF/RGL через UtterancePlanner.
10. Внутренний системный ход без SemanticMessage может иметь null source reference, но обязан иметь route и provenance источника системного события.

## 3. Таблица преобразования v1 → v2

| v1 сейчас | v2 | Правило преобразования |
|---|---|---|
| `id` | `id` | Сохранить стабильный id исходного сообщения/хода; не генерировать новый при каждом переходе |
| `route` | `route` | Сохранить |
| `status` | удалить как агрегат | Вычислять состояние из decision + realization + delivery; во время миграции отдавать legacy alias |
| `semanticMessage: {schema, schemaVersion, id}` | `source.semanticMessageId` + связанный полный message | Ссылка обязательна; полный объект получать из SemanticMessage store/runtime context, не дублировать как независимый источник |
| `source.correctedText` | `source.correctedText` | Сохранить без подстановки исходного текста |
| `source.turnId` | `source.turnId` | Сохранить |
| `source.speechAct` | `source.speechAct` | Сохранить |
| `source.intent` | `source.intent` | Сохранить типизированное намерение |
| `goal.id` | `goal.id` | Сохранить |
| `goal.speechAct` | `goal.responseAct` | Переименовать: это ответный речевой акт, а не входящий речевой акт |
| `goal.dialogueMove` | `goal.dialogueMove` | Сохранить |
| `goal.target` | `goal.target` | Сохранить |
| `content.kind` | `content.kind` | Сохранить |
| `content.semantic` | `content.semantic` | Сохранить существующий typed content plan без текстовой реализации |
| `content.sourcePlanSchema` | `content.sourcePlanSchema` | Сохранить |
| `context.topic/relation/linkedTurnId/pendingPrompt/unresolvedReferences` | те же поля + `references`, `dialogueState` | Добавлять поля из SemanticMessage.context и context snapshot; не реконструировать потерянные ссылки по тексту |
| `grounding.status/factIds/provenance/sourceChannels` | те же поля | Нормализовать provenance; не трактовать фактId как provenance-объект |
| `epistemic.*` | `epistemic.*` + `constraints` | Сохранить policy; не ослаблять её при миграции |
| отсутствует | `decision` | Заполнять результатом ResponsePlanner; до оценки — pending, не выводить решение из top-level status |
| `realization.language/engine/requirements/utterance/diagnostics` | те же поля + `structure` | Сохранить; структура должна ссылаться на typed GF/RGL result/diagnostic, а не на готовый текст |
| `realization.status` | `realization.status` | Сохранить как независимое состояние реализации |
| `delivery.required/channel/status` | те же поля + `receipt` | Сохранить; запись delivered только после фактической доставки |
| `diagnostics` | `diagnostics` | Сохранить общий список; stage-specific diagnostics остаются внутри соответствующего этапа |

### Legacy-совместимость

На переходном этапе API должен принимать v1 и v2, но нормализовать вход к внутренней v2-модели. Потребителям временно доступны read-only legacy aliases:
- `communicativeResponseContract` — старое имя объекта;
- top-level `status` — вычисляемое представление, не источник истины;
- `goal.speechAct` — alias для `goal.responseAct`.

Запись через legacy alias запрещена. После перевода всех callsites aliases удаляются отдельным изменением.

## 4. Сопоставление текущих маршрутов

| Маршрут | Текущий вход | Текущий создатель контракта | Реализация | Доставка | Необходимое изменение |
|---|---|---|---|---|---|
| Обычный диалог/социальная реакция | SemanticAnalysis + conversation context | `communicativeContentPlanner.planResponse()` | `utterancePlanner.realizeResponseContract()` | assistant-discourse-handler | Передавать полный message/context; отсутствие social plan не должно завершать ход молчанием |
| Вопрос/знания | SemanticAnalysis + knowledge answer plan + proof/lineage | `planKnowledgeResponseContract()` | сейчас также отдельный `knowledgeService.realizePlannedAnswer()` в knowledge pipeline | assistant-knowledge-response-handler | Адаптировать knowledge realization к общему typed realization result; не переносить proof logic в общий контракт |
| Уточнение knowledge gap | SemanticAnalysis + gap analysis | `planKnowledgeGapClarification()` | UtterancePlanner | knowledge handler | Сохранить тот же контракт; не отправлять неподготовленную строку |
| Результат команды | Semantic intent + execution outcome + context | `responsePlanner.planActionOutcome()` | CommandExecutor → UtterancePlanner | command executor | Передавать context третьим аргументом из assistant-action-bindings; включать semanticMessage и provenance |
| Семантическое уточнение | SemanticAnalysis + unresolved references | runtime вручную собирает CommunicativeContentPlan | иногда контракт создаётся и отмечается delivered без GF/RGL | conversation-turn-runtime | Убрать ручную сборку/готовые строки; направлять типизированное clarification content в ContentPlanner и GF/RGL |
| Прямые системные/ошибочные ответы | Ошибка/событие runtime | Контракт часто отсутствует | Готовая строка | runtime/session coordinator | Отдельно определить system-event route; не выдавать системную диагностику за пользовательское семантическое содержание |

## 5. Подтверждённые дефекты текущей реализации

1. `communicative-response-plan.js` объявляет VERSION=1, хотя manifest уже содержит cache key с маркером `communicative-response-plan-7-multi-channel-provenance`. Номер cache key не является schema version; нужно синхронизировать cache key после фактического изменения схемы, не считать его версией контракта.
2. `create()` сохраняет только `schema/schemaVersion/id` SemanticMessage, а не полный semantic context. Источник для восстановления полного сообщения явно не задан контрактом.
3. `recordOutcome()` одновременно меняет `realization.status` и top-level `status`. Эпистемическое решение ошибочно смешано с состоянием реализации.
4. `recordDelivery()` не проверяет, что до delivered уже была успешная реализация с непустым utterance.
5. `validate()` не проверяет id, route, content.semantic, provenance shape, допустимые source channels, decision state и согласованность состояний.
6. `assistant-action-bindings.js` вызывает `responsePlanner.planActionOutcome(intent, outcome)`, хотя функция имеет сигнатуру `planActionOutcome(intent, execution, context = {})`. Контекст теряется.
7. `assistant-conversation-turn-runtime.js` вручную создаёт семантический план уточнения и затем отмечает контракт delivered; эта ветка не гарантирует прохождение GF/RGL.
8. Knowledge handler записывает решение через `recordOutcome`, затем самостоятельно вызывает реализацию/доставку в нескольких ветках. Требуется один согласованный переходный API, но не объединение knowledge retrieval с dialogue planner.
9. `UtterancePlanner.realizeResponseContract()` валидирует контракт, извлекает `content.semantic` и реализует его. Это правильная точка общего входа, которую следует сохранить.
10. `CommunicativeContentPlanner` уже создаёт contracts для discourse, knowledge и clarification; не нужно добавлять параллельный response-plan factory в отдельных обработчиках.

## 6. План миграции без остановки существующих маршрутов

### Этап A — контракт и адаптеры
- Добавить v2 normalization/create/validate в существующий `communicative-response-plan.js`.
- Поддержать чтение v1 и v2; новые планы создавать в v2 только после перевода потребителей.
- Ввести отдельные методы `recordDecision`, `recordRealization`, `recordDelivery`; сделать их immutable и проверять разрешённые переходы.
- Оставить `recordOutcome` как временный адаптер ResponsePlanner → `recordDecision`, не меняющий realization.
- Не менять knowledge search/proof/semantic interpretation.

### Этап B — контекст и provenance
- Передавать полный SemanticMessage и контекст из runtime в content planner.
- Исправить передачу context в `assistant-action-bindings.js`.
- Нормализовать provenance и source channels в одном месте.
- Сохранить claims с epistemic status независимо от verified/unverified.

### Этап C — единый realization boundary
- Оставить `UtterancePlanner.realizeResponseContract()` единственной точкой входа для response contracts.
- Для knowledge answer добавить адаптер typed knowledge plan → typed communicative content → GF/RGL result; proof validation остаётся в knowledge subsystem.
- Уточнения и социальные реплики также должны проходить через этот boundary.
- Не переносить готовые русские фразы из fallback в ContentPlanner.

### Этап D — единая доставка
- Ввести единый helper/owner доставки, который принимает только успешно реализованный непустой utterance.
- Delivery helper фиксирует receipt/status после вызова respond/session delivery.
- Все ветви: delivered, suppressed, failed, not-required должны быть явными.
- Отмена/устаревший request не должен помечаться как delivery failure текущего хода.

### Этап E — снятие legacy
- Перевести все callsites на v2.
- Поискать все обращения к legacy aliases.
- Удалить `recordOutcome` alias, top-level status и v1 support только после статического подтверждения отсутствия потребителей.
- Удалить/отключить `conversational-response-generator.generate() === null` только после переноса необходимых функций в ContentPlanner/KnowledgeGap planner; не создавать второй генератор.

## 7. Критерии готовности миграции

- Каждый response route создаёт один CommunicativeResponsePlan.
- Все планы имеют ссылку на SemanticMessage либо явно обозначенный system-event source.
- Содержание типизировано; готового ответа до GF/RGL нет.
- Epistemic decision не меняет realization state.
- Непустая реализация обязательна перед delivery=delivered.
- Все ответы и уточнения проходят через GF/RGL.
- Любой unsupported/failed путь сохраняет диагностическую причину и не маскируется под успешную доставку.
- Claims со статусом unverified остаются доступны для памяти и контекста, но не выдаются за подтверждённые факты.
- Нет параллельных грамматических правил или второго русского генератора.

## 8. Порядок следующих изменений

1. Реализовать v2 contract API с v1 adapter и инвариантами состояний.
2. Исправить потерю context в action route.
3. Перевести dialogue + knowledge-gap routes на v2 и проверить статически callsites.
4. Перевести knowledge route, сохранив отдельную proof/epistemic policy.
5. Перевести semantic clarification и command outcome routes.
6. Ввести единый delivery owner и убрать обходные прямые доставки.
7. Провести статическую матрицу речевых актов/маршрутов/грамматических конструкций.

## 9. Текущий статус реализации

Первый технический подэтап выполнен после подготовки этой спецификации:

- Добавлен `createV2()` и миграционный адаптер `toV2(v1Plan)`.
- `validate()` теперь маршрутизирует v1/v2, а `validateV2()` проверяет отдельные decision/realization/delivery состояния и их базовую согласованность.
- Добавлен `recordDecision()`; `recordOutcome()` для v2 работает как совместимый адаптер решения и больше не меняет realization.
- `recordRealization()` для v2 требует предварительного разрешающего решения и запрещает перезапись терминального результата.
- `recordDelivery()` для v2 не разрешает `delivered` без непустой успешной реализации и разрешающего решения.
- При миграции v1 delivered без сохранённого utterance понижается до suppressed с диагностикой, чтобы не создавать ложное подтверждение доставки.
- Старый `create()` продолжает выдавать v1. Ни один существующий маршрут автоматически не переключён на v2; это намеренно, чтобы не сломать текущие обработчики до поэтапной миграции.
- Module registry проверяет наличие нового v2 API; cache key обновлён.

Следующий подэтап: перевести сначала discourse/social и knowledge-gap routes на `createV2()`, передавая полный SemanticMessage и контекст, затем отдельно action и knowledge routes. До переключения каждого маршрута проверить его callsites и обработку всех терминальных состояний.

Runtime, тесты и CI в рамках этой спецификации не запускались. Их выполнение не является частью автоматической миграции; runtime-проверку выполняет пользователь.
