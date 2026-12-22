# Архитектура Комплекса

**Назначение:** единая точка входа для устройства, порядка загрузки и учёта функциональности Комплекса.

## Базовые правила

1. Комплекс остаётся в текущей архитектуре глобальных скриптов. Не переводить его на ES modules без отдельного архитектурного решения.
2. Единственный источник порядка загрузки основных скриптов — `app/static/assistant/assistant-module-registry.js`. Не добавлять скрипты Комплекса отдельными строками в `game-entry.js`.
3. Реестр различает основной порядок, отложенно загружаемые модули, исключённые legacy-модули и данные. Наличие записи не означает, что функция полностью перенесена или поведенчески проверена.
4. `game-entry.js` загружает основной план последовательно, затем ожидает `gfRglAdapterReady` и проверяет обязательный runtime API до объявления игры готовой.
5. Исправленный корректором текст — единственный канонический текст для semantic-core, диспетчеризации, извлечения параметров и выполнения действий. Исходная формулировка не создаёт обходного маршрута.
6. Определение намерения находится в semantic-core. `intent-dispatcher` только маршрутизирует уже сформированный контракт намерения. Legacy `intent-classifier` и `command-router` не возвращаются в активный маршрут.
7. Знания Комплекса происходят только из игровых наблюдений/данных, диалога и заранее внесённых знаний. Внешние источники не добавляются без отдельной реализованной интеграции.
8. Модуль считается перенесённым не по наличию файла, а после фиксации его функциональности, контракта, зависимостей, интеграции и проверки сохранения поведения.

## Слои системы

| Слой | Ответственность | Основные модули |
|---|---|---|
| Ввод и коррекция | Исправление текста и разбиение составных запросов | `typo-correction`, `compound-query` |
| Языковая основа | Лексика, морфология, грамматические структуры и их реализация | `morphology-engine`, `grammar/russian-names`, `grammar/russian-numerals`, `grammar/russian-verbs`, `grammar/russian-clauses`, `grammar/russian-coordination`, `grammar/russian-interrogative-relative`, `russian-grammar`, `syntax-parser`, `syntax-generator` |
| Семантика | Разбор исправленного текста, смысловые роли, SemanticMessage и намерение | `semantic-core`, `semantic-message` |
| Маршрутизация и выполнение | Выбор зарегистрированного обработчика и исполнение игрового действия | `intent-dispatcher`, `command-executor`, `assistant-action-bindings` |
| Знания и рассуждение | Онтология, схема знаний, поиск, вывод и происхождение свидетельств | `ontology-loader`, `knowledge-schema`, `knowledge-service`, `knowledge-logic`, `knowledge-graph-reasoning`, `knowledge-verification`, `knowledge-answer-pipeline`, `knowledge-research`, `fact-inference`, `logic-engine` |
| Диалог и планирование | Память, контекст, планирование содержания и речевого высказывания | `conversation-memory`, `dialogue-knowledge`, `utterance-planner`, `communicative-content-planner` |
| Ответ | Планирование и языковая реализация ответа | `response-planner`, `fact-realizer`, `response-realizer`, `conversational-response-generator` |
| Runtime и координация | Жизненный цикл запроса, обработчики и общая сессия | `assistant-conversation-turn-runtime`, `assistant-session-coordinator` |
| Речь | Озвучивание ответа | `google-tts` и отдельно учитываемые альтернативные TTS-модули |

Слои описывают ответственность, а не обязательно независимые пакеты. Runtime API некоторых модулей используется отложенно, поэтому порядок загрузки нельзя автоматически выводить из каждого обращения к глобальному объекту.

## Контрольные документы

- [Реестр модулей и их загрузки](../../app/static/assistant/assistant-module-registry.js) — исполняемый источник истины для основного порядка, обязательных API, отложенных модулей и файлов данных.
- [Инвентаризация функциональности](./feature-inventory.md) — что система должна сохранять независимо от перемещения файлов.
- [Журнал переноса](./migration-ledger.md) — состояние переноса и критерии завершения пакетов.

## Как менять систему

Перед изменением:
1. найти функциональность в инвентаризации;
2. определить владельца функции и контракт потребителей;
3. проверить все текущие точки входа, глобальные API, события, асинхронные операции и загрузку данных;
4. сгруппировать связанные изменения в один согласованный пакет.

После изменения:
1. обновить реестр модулей, если изменились файлы, загрузка или обязательный API;
2. обновить инвентаризацию и журнал переноса;
3. проверить отсутствие потерянных экспортов, данных, событий и маршрутов;
4. отметить отдельно статическую проверку и фактическую runtime-проверку.

Не удалять старый модуль, пока его функциональность не отражена в инвентаризации, не перенесена в целевой модуль и не проверена на сохранение поведения.


## Выделенная грамматическая подсистема имён и топонимов

Файл `engine/grammar/russian-names.js` отвечает за модели собственных имён, фамилий и названий мест: формы по падежам, создание грамматических узлов и преобразование названия места в именную/предложную конструкцию. Он загружается перед `russian-grammar.js` и предоставляет фабрику с внедряемыми зависимостями (`node`, `CASES`, `normalizeFeatures`, `mkPrep`). Публичные методы остаются доступны через прежний `russianGrammar` API; потребители не должны обращаться к фабрике напрямую.


## Выделенная грамматическая подсистема числительных

Файл `engine/grammar/russian-numerals.js` отвечает за образование количественных и порядковых числительных, падежные формы числительных, грамматическое согласование числительного с существительным и реализацию числительно-именных групп. Модуль загружается перед `russian-grammar.js`; получает фабрику грамматических узлов через внедрение зависимости, а морфологию вызывает через существующий общий runtime. Публичные конструкторы и функции остаются доступны через прежний объект `russianGrammar`.


## Выделенная глагольная грамматическая подсистема

Файл `engine/grammar/russian-verbs.js` содержит модели глаголов и валентностных рамок, типы управления дополнениями, конструкторы V/V2/V3/VV/VS/VQ/VA/V2V/V2S/V2Q/V2A, а также операции с незаполненными позициями (VPSlash). Загрузка лексикона валентности остаётся в основном грамматическом ядре и передаётся подсистеме как зависимость; общий конструктор VP также внедряется, чтобы не создавать второй механизм сборки сказуемого. Публичный API `russianGrammar` сохраняет прежние методы.


## Выделенная подсистема сложных и подчинённых предложений

Файл `engine/grammar/russian-clauses.js` владеет инвентарями подчинительных союзов и межклаузальных отношений, построением `AdvCl`, а также интерпретацией временных, условных, причинных, уступительных, целевых, сравнительных и следственных связей. Он получает общие конструкторы узлов и нормализацию через фабрику; не создаёт параллельный механизм грамматических признаков. Основное ядро повторно экспортирует прежние конструкторы и функции через `russianGrammar`, поэтому существующие потребители сохраняют прежний API.


## Выделенная подсистема координации

Файл `engine/grammar/russian-coordination.js` владеет общим контрактом списков однородных компонентов, нормализацией/валидацией союзов, форматированием координации и конструкторами для NP, VP, S, RS, Adv, AdV, IAdv, CN, Det и AP. Фабрика получает общие `node` и `mergeFeatures`; основная русская грамматика сохраняет прежние имена и публичные точки входа, а генератор и GF/RGL-адаптер продолжают пользоваться прежним API.


## Вопросительные и относительные конструкции

Модуль `engine/grammar/russian-interrogative-relative.js` владеет конструкторами вопросительных и относительных структур: IP/IAdv/IComp/IDet/IQuant, QVP/QCl/QS, RP/RCl/RS, заполнением пропусков в Slash-конструкциях, присоединением относительных частей к NP/CN/S и применением временных/модальных признаков к вопросительным и относительным предложениям. Реализация IP/IAdv и текстовая реализация предложений остаются в основном грамматическом модуле и syntax-generator, чтобы не смешивать построение дерева с его реализацией.


## Общее грамматическое ядро и построение VP

`engine/grammar/russian-grammar-core.js` владеет едиными категориями грамматических узлов, падежами, нормализацией лексических значений и проверкой/объединением грамматических признаков. Все предметные грамматические фабрики получают общие примитивы через внедрение зависимостей; они не создают собственные копии реестров категорий или правил признаков.

`engine/grammar/russian-verb-phrases.js` владеет базовым конструктором VP: проверкой валентностных рамок и категорий комплементов, согласованием признаков и присоединением обстоятельств. Глагольная, предложенческая и вопросительно-относительная подсистемы используют один и тот же `mkVP`, который основной фасад повторно экспортирует через `russianGrammar`.


## Логическое ядро работы со знаниями

`engine/knowledge-logic.js` отвечает за логический разбор составных вопросов, построение и оценку доказательных деревьев, извлечение идентификаторов фактов и применение подтверждённых правил к найденным данным. Он получает операции поиска и реализации через явные зависимости от `knowledge-service`; не владеет базой знаний и не меняет происхождение фактов. Гипотезы остаются гипотезами до отдельной проверки.


## Поиск и рассуждение по графу знаний

engine/knowledge-graph-reasoning.js владеет запросом графа, объединением результатов, обходом отношений, выбором релевантных фактов и построением типизированного плана ответа. Он не является хранилищем знаний и не меняет статус или происхождение фактов. Логический модуль использует его операции выбора фактов и реализации отношений; итоговая языковая реализация остаётся в отдельных слоях ответа.


## Проверка доказательств и подтверждение знаний

engine/knowledge-verification.js владеет диалогом проверки и оценкой качества evidence-записей. Он различает статус факта, принятие отдельной evidence-записи, качество метода, прямоту и прослеживаемость происхождения. Модуль не повышает статус факта и не трактует подтверждение в диалоге как абсолютную истину.


## Оркестрация ответа по знаниям

engine/knowledge-answer-pipeline.js владеет поиском ответа по разрешённым источникам знаний, проверкой найденных кандидатов, построением плана и передачей его на реализацию. Модуль координирует графовый, логический, диалоговый и live-world маршруты, но не владеет хранилищем, грамматикой или происхождением фактов. Проверка provenance и статусов остаётся обязательной до генерации текста.


## Исследование причинных утверждений и происхождения свидетельств

engine/knowledge-research.js владеет регистрацией причинных утверждений, выполнением ограниченного плана поиска альтернатив и построением графа происхождения evidence-записей. Модуль работает только с доступными игровыми, диалоговыми и заранее внесёнными данными и их метаданными. Он не подключается самостоятельно к внешним публикациям и не делает вывод о независимости источников только по отсутствию общей ссылки.


## Построение синтаксических групп

`engine/syntax-phrase-builder.js` владеет построением именных групп (NP), глагольных групп (VP), согласованием и разбором валентностных рамок. Он получает нормализацию и закрытые словари через явные зависимости, работает с токенами LexicalLattice и не определяет намерение. `engine/syntax-parser.js` остаётся оркестратором вопросительных, относительных, сочинительных и подчинительных конструкций и сохраняет публичный API разбора.


## Разбор вопросительных конструкций

`engine/syntax-question-parser.js` владеет специализированным разбором русских wh-вопросов: вопросительных местоимений и наречий, предложных вопросительных групп, вопросов к разным членам предложения и конструкций с нулевой связкой. Он получает операции NP/VP-разбора и согласования через фабрику зависимостей, возвращает альтернативы в прежнем формате SyntaxParse и не определяет намерение.


## Композиция сложных предложений

`engine/syntax-clause-parser.js` владеет рекурсивной композицией дискурсивных префиксов, относительных цепочек, подчинённых клауз и сочинённых предложений. Базовый синтаксический разбор получает через parseSingle, грамматику и surface realization — через явные зависимости. Модуль сохраняет token indexes, роли и альтернативы, не определяя намерение.


## Разрешение действий и intent-контракты

`engine/semantic-intent-resolver.js` владеет сопоставлением лексических игровых действий с заранее внесёнными концепциями, проверкой ограничений аргументов и построением декларативных intent-контрактов. Он не исполняет команды: готовый intent передаётся отдельному executor. Доступ к игровым концепциям ограничен существующим локальным JSON-ресурсом; новых каналов знаний модуль не создаёт.


## Причинно-следственные утверждения

`engine/semantic-causal-claims.js` отвечает за распознавание ограниченного набора явно выраженных причинно-следственных конструкций, канонизацию событийных фраз и сохранение исходных диапазонов. Он возвращает утверждение со статусом `unverified`; проверка и регистрация в базе знаний остаются отдельными этапами.


## Контекстное разрешение синтаксических альтернатив

`engine/semantic-parse-resolution.js` нормализует subject/predicate/object роли, строит сигнатуры альтернатив и сопоставляет конкурирующие разборы с контекстом. Прямым фактическим свидетельством служат только verified структурированные отношения; обычные реплики сохраняются как отдельная диалоговая поддержка, а равные/недостаточно подтверждённые альтернативы остаются неразрешёнными.


## Лексические GF/RGL-конструкторы

`engine/semantic-lexical-construction.js` преобразует отдельные лексические чтения в GF/RGL-совместимые узлы и строит ограниченную транзитивную императивную конструкцию с проверкой валентности. Модуль только создаёт типизированные структуры; intent формируется отдельно, а исполнение остаётся в executor.


## Интеграция синтаксиса и семантических ролей

`engine/semantic-syntax-integration.js` согласует альтернативы syntax parser с lexical readings, нормализует subject/predicate/object роли, уточняет кандидатов по валентности и сохраняет отдельные семантические неоднозначности. Исходный lexical lattice остаётся неизменным, а равные интерпретации не разрешаются произвольно.


## Анализ дискурса и речевых актов

`engine/semantic-discourse-analysis.js` распознаёт речевые акты, вопросы, лицензированные директивы и контекстные маркеры предыдущего диалога, затем строит discourse metadata и intent-контракт. Контекстные маркеры требуют реального предыдущего диалога; модуль не выполняет игровые действия.


## Разрешение диалоговых ссылок и аргументов

`engine/semantic-dialogue-resolution.js` разрешает ссылки только по traceable данным conversation memory и обрабатывает ответы на ожидаемые аргументы текущей задачи. Он не выбирает неоднозначные сущности/значения и не запускает исполнение; обновляет только состояние pending task через существующий API памяти.


## Сборка SemanticMessage

`engine/semantic-message-builder.js` собирает уже рассчитанные синтаксические, семантические, дискурсивные и контекстные результаты в стабильную схему SemanticMessage. Он сохраняет provenance, роли, неоднозначности и epistemic status, формирует outcomes как планы и не запускает executor.


## Морфологический лексикон

`engine/morphology-lexicon.js` владеет кешированием локального словаря, нормализацией лемм, runtime entries, валидацией парадигм и конструированием записей. `morphology-engine.js` использует его фасад и сохраняет прежний API морфологического движка.


## Именное и адъективное словоизменение

`engine/morphology-nominal.js` владеет склонением существительных и прилагательных, включая stress schemas, stem alternations, minor cases и степени сравнения. Морфологический движок передаёт ему общие падежные константы и нормализацию; внешние сигнатуры остаются прежними.


## Глагольная морфология

`engine/morphology-verbs.js` строит русские глагольные формы по principal parts и явным GF special classes, применяет stress metadata и формирует производные participles/gerunds. Он получает nominal adjective inflector как зависимость; общий morphology engine сохраняет прежний API.


## Генерация форм и инфлексия

`engine/morphology-form-generator.js` генерирует словоформы по парадигмам, восстанавливает морфологические признаки по surface form и предоставляет унифицированную инфлексию. Он использует nominal и verb modules через явные зависимости, а внешний morphology API остаётся прежним.


## Морфологический анализ слов

`engine/morphology-word-analysis.js` сопоставляет surface forms с лексическими записями, собирает морфологические признаки и сохраняет альтернативы. Несколько форм одного слова не становятся семантической неоднозначностью; производные наречия маркируются явным типом деривации.


## Текстовый морфологический анализ

`engine/morphology-text-analysis.js` владеет токенизацией, LexicalLattice, sentence analysis, нормализацией текста, phrase realization и числительными с согласованными существительными. Syntax parser передаётся callback-ом; прежние публичные методы morphologyEngine сохраняются.


## Планирование фактических утверждений

`engine/fact-assertion-planner.js` определяет сущность и тип вопроса, строит assertion plans и сверяет каждое утверждение с verified source facts. Numeric facts проходят отдельную проверку значения и provenance; модуль не генерирует факты и не повышает неподтверждённые данные.


## Ответы по проверенным knowledge entries

`engine/fact-knowledge-answer.js` преобразует verified knowledgeParts и atomic facts в структурированные propositions и фактологические ответы. Он сохраняет fact IDs/sourceEntry IDs и требует проверки исходных значений; action realization создаёт декларативную структуру, не исполняя действие.


## Типизированные proof trees

`engine/communicative-proof-tree.js` обходит логические proof trees, извлекает claims и строит типизированные relation/coordination/negation/causal propositions с сохранением fact lineage. Causal proposition создаётся только при наличии отдельного verified causal-link evidence.


## Планирование knowledge responses

`engine/communicative-knowledge-response.js` собирает evidence-bound propositions, proof trees, epistemic accounting, thought и context policy для ответов на вопросы. Источники остаются привязаны к fact IDs; неподтверждённые и конфликтующие данные не становятся подтверждёнными утверждениями.


## Лексическая реализация концептов

`engine/utterance-concept-realizer.js` разрешает lexical readings и строит GF/RGL noun phrases с модификаторами, purpose phrases и согласованием. Fallback не подменяет требуемый падеж неизменённой поверхностью без явного разрешения.


## Реализация отношений и сравнений

`engine/utterance-relation-realizer.js` преобразует relation metadata в GF/RGL sentence plans, согласует падежи аргументов и реализует relations/meaning/comparisons через syntaxGenerator. Relation semantics и game ontology подключаются через существующие providers; произвольные fallback-шаблоны не добавляются.


## Реализация typed propositions

`engine/utterance-proposition-realizer.js` строит GF/RGL structures для relation, negation, coordination, causal, measurement, quantity и verbal propositions. Source text сохраняется без перефразирования; verbal complements проходят проверку явных valency frames.


## Реализация communicative plans

`engine/utterance-communicative-realizer.js` проверяет grounding/proof coverage, epistemic limits и порядок discourse segments, затем реализует propositions и lexical interjections. Он не исполняет действия и не допускает частичную реплику, если при ней потерялись бы hypotheses/conflicts.


## Ядро sentence parsing

`engine/syntax-sentence-parser.js` строит синтаксические альтернативы из готового LexicalLattice: NP candidates, wh constructions, finite verbs, agreement и valency frames. Он не исправляет текст, не определяет intent и не выполняет команды.


## Retrieval knowledge graph

`engine/knowledge-graph-retrieval.js` получает и расширяет результаты существующего локального knowledge graph endpoint, сохраняет происхождение запросов и marginal evidence gain. Исследовательские направления — эвристика поиска, не подтверждение гипотезы; новые внешние источники не подключаются.


## Question intent для knowledge graph

`engine/knowledge-graph-question-intent.js` сопоставляет вопросы с локальными intent prototypes, учитывает score/margin и сохраняет exact phrase fallback только при degraded embedding path. Это не отдельный command intent classifier.


## Graph evidence и причинные связи

`engine/knowledge-graph-evidence.js` обходит verified relations, реализует graph phrases/objects, разрешает конфликты и строит fact paths/proof atoms. Causal answer допустим только при отдельной verified causal relation и подтверждённых endpoints.


## Argumentation и проверка гипотез

`engine/knowledge-graph-argumentation.js` строит argumentation maps, verification plans и gap-directed research. Новые verified records остаются кандидатами и не меняют provenance уже сформированного ответа без отдельной проверки.


## Сборка graph candidate answers

`engine/knowledge-graph-answer-builder.js` формирует ответ из verified graph facts, связывает его с question intent, proof tree, argumentation map и fact provenance. Grounded hypotheses остаются отдельными от verified assertions.


## Проверка generated-answer provenance

`engine/knowledge-answer-validation.js` сверяет generated answers с verified source entries/facts, включая knowledgeParts, concept comparisons и atomic facts. Validation требует точного соответствия источников, значений и provenance.


## Поиск knowledge answers

`engine/knowledge-answer-search.js` оркестрирует verified entry lookup, logical proofs, semantic search, graph candidates и dialogue recall. Reliability cache сбрасывается через явный API knowledge-logic; provenance и статусы источников сохраняются.


## Deferred knowledge answer realization

`engine/knowledge-answer-realization.js` проверяет content plan, proof coverage, exact fact IDs, source provenance и uncertainty constraints перед поверхностной реализацией. Он не подтверждает hypotheses автоматически и не исполняет игровые действия.


## Relative clause parsing

`engine/syntax-relative-clause-parser.js` обрабатывает relative pronouns/adverbials, gap recovery, attachment к NP и цепочки относительных придаточных. Matrix clause и relative clauses сохраняют общий SyntaxParse с roles и token coverage.


## Subordinate и coordinated clause composition

`engine/syntax-clause-composition.js` строит подчинённые и сочинённые предложения из рекурсивных clause parses, сохраняя source offsets, semantic roles и token coverage. Относительные придаточные остаются в отдельном relative parser.


## Typo correction lexicon

`engine/typo-lexicon.js` загружает локальные словари, строит SymSpell/frequency/morphology indexes и сохраняет ambiguous lexical readings. Morphology engine подключается лениво; downstream pipeline по-прежнему получает только исправленный текст.


## Typo candidate ranking

`engine/typo-candidate-ranking.js` оценивает typo candidates по edit/keyboard evidence, morphology, agreement, preposition government и phrase context. Неизменённый вариант остаётся допустимым, а correction не может превращать infinitive после modal verb в imperative.


## GF/RGL verb phrase realization

`engine/syntax-verb-realizer.js` реализует finite, copular, modal, reflexive и infinitive VP structures с учётом грамматических признаков и complements. Syntax generator сохраняет прежний фасад.


## GF/RGL phrase realization

`engine/syntax-phrase-realizer.js` реализует adjective/adverbial phrases, gerunds, participles, relative clauses и adverbial clauses. Полный dispatch по структурам остаётся в syntax-generator.


## GF/RGL whole-structure realization

`engine/syntax-structure-realizer.js` реализует Phr/Utt/Text, clauses, sentences, questions, coordination и existential copulas. Syntax generator сохраняет прежний публичный API как фасад.


## Response epistemic и argumentation analysis

`response-epistemic-analysis.js` определяет статусы оснований, provenance и качество свидетельств. `response-argumentation-analysis.js` проверяет карты аргументации и строит краткое описание доказательств, гипотез и пробелов.


## Structured knowledge-gap analysis

`engine/knowledge-gap-analysis.js` строит диагностику неизвестных слов/семантических неоднозначностей, ищет смежные verified facts и формирует argumentation/research metadata. Он не генерирует пользовательский текст и использует corrected semantic analysis.
