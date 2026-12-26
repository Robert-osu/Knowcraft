"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const rootPath = path.resolve(__dirname, "../..");

const cases = [
  { id: "lexical-01", area: "lexical", prompt: "Что такое маяк?" },
  { id: "lexical-02", area: "lexical", prompt: "Робот собирает кристаллы." },
  { id: "lexical-03", area: "lexical", prompt: "Вчера исследователь нашёл необычный предмет." },
  { id: "syntax-01", area: "syntax", prompt: "Робот добывает кристалл." },
  { id: "syntax-02", area: "syntax", prompt: "Исследователь увидел маяк у берега." },
  { id: "syntax-03", area: "syntax", prompt: "Почему робот остановился возле скалы?" },
  { id: "questions-01", area: "questions", prompt: "Знаешь о маяке?" },
  { id: "questions-02", area: "questions", prompt: "Где находится маяк?" },
  { id: "questions-03", area: "questions", prompt: "Почему корабли используют маяки?" },
  { id: "questions-04", area: "questions", prompt: "О чём рассказывает исследователь?" },
  { id: "negation-01", area: "negation", prompt: "Робот не добывает кристалл." },
  { id: "negation-02", area: "negation", prompt: "Почему маяк не работает?" },
  { id: "negation-03", area: "negation", prompt: "Разве исследователь не видел маяк?" },
  { id: "roles-01", area: "semantic-roles", prompt: "Робот передал исследователю кристалл." },
  { id: "roles-02", area: "semantic-roles", prompt: "Исследователь нашёл маяк на острове." },
  { id: "roles-03", area: "semantic-roles", prompt: "Рабочий открыл дверь инструментом." },
  { id: "knowledge-01", area: "knowledge", prompt: "Для чего нужен маяк?" },
  { id: "knowledge-02", area: "knowledge", prompt: "Как маяк помогает кораблям?" },
  { id: "knowledge-03", area: "knowledge", prompt: "Где обычно устанавливают маяки?" },
  { id: "dialogue-01", area: "dialogue-memory", prompt: "Расскажи, что ты знаешь о маяке." },
  { id: "dialogue-02", area: "dialogue-memory", prompt: "Для чего он нужен?" },
  { id: "dialogue-03", area: "dialogue-memory", prompt: "А где его обычно строят?" },
  { id: "dialogue-04", area: "dialogue-memory", prompt: "Почему это важно для кораблей?" },
  { id: "relations-01", area: "temporal-causal", prompt: "Что произошло после того, как робот добыл кристалл?" },
  { id: "relations-02", area: "temporal-causal", prompt: "Почему исследователь вернулся на остров?" },
  { id: "relations-03", area: "temporal-causal", prompt: "Если робот потеряет энергию, что произойдёт?" },
  { id: "generation-01", area: "response-generation", prompt: "Объясни, чем маяк отличается от обычной башни." },
  { id: "generation-02", area: "response-generation", prompt: "Расскажи, как работает навигационный сигнал." },
  { id: "generation-03", area: "response-generation", prompt: "Сравни назначение маяка и радиомаяка." }
];


const semanticExpectations = {
  "lexical-01": { speechAct: "Question", roles: [["topic", "маяк"]] },
  "lexical-02": { speechAct: "Statement", roles: [["subject", "робот"], ["predicate", "собирать"], ["object", "кристалл"]] },
  "lexical-03": { speechAct: "Statement", roles: [["subject", "исследователь"], ["predicate", "найти"], ["object", "предмет"]] },
  "syntax-01": { speechAct: "Statement", roles: [["subject", "робот"], ["predicate", "добывать"], ["object", "кристалл"]] },
  "syntax-02": { speechAct: "Statement", roles: [["subject", "исследователь"], ["predicate", "увидеть"], ["object", "маяк"], ["location", "берег"]] },
  "syntax-03": { speechAct: "Question", roles: [["subject", "робот"], ["predicate", "остановиться"], ["cause", "почему"], ["location", "скала"]] },
  "questions-01": { speechAct: "Question", roles: [["subject", "ты"], ["predicate", "знать"], ["topic", "маяк"]] },
  "questions-02": { speechAct: "Question", roles: [["subject", "маяк"], ["predicate", "находиться"], ["location", "где"]] },
  "questions-03": { speechAct: "Question", roles: [["subject", "корабль"], ["predicate", "использовать"], ["object", "маяк"]] },
  "questions-04": { speechAct: "Question", roles: [["subject", "исследователь"], ["predicate", "рассказывать"], ["topic", "что"]] },
  "negation-01": { speechAct: "Statement", polarity: "negative", roles: [["subject", "робот"], ["predicate", "добывать"], ["object", "кристалл"]] },
  "negation-02": { speechAct: "Question", polarity: "negative", roles: [["subject", "маяк"], ["predicate", "работать"]] },
  "negation-03": { speechAct: "Question", polarity: "negative", roles: [["subject", "исследователь"], ["predicate", "видеть"], ["object", "маяк"]] },
  "roles-01": { speechAct: "Statement", roles: [["subject", "робот"], ["predicate", "передать"], ["recipient", "исследователь"], ["object", "кристалл"]] },
  "roles-02": { speechAct: "Statement", roles: [["subject", "исследователь"], ["predicate", "найти"], ["object", "маяк"], ["location", "остров"]] },
  "roles-03": { speechAct: "Statement", roles: [["subject", "рабочий"], ["predicate", "открыть"], ["object", "дверь"], ["instrument", "инструмент"]] },
  "knowledge-01": { speechAct: "Question", roles: [["subject", "маяк"], ["predicate", "нужный"]] },
  "knowledge-02": { speechAct: "Question", roles: [["subject", "маяк"], ["predicate", "помогать"], ["recipient", "корабль"]] },
  "knowledge-03": { speechAct: "Question", roles: [["predicate", "устанавливать"], ["object", "маяк"], ["location", "где"]] },
  "dialogue-01": { speechAct: "Directive", roles: [["predicate", "рассказывать"], ["topic", "маяк"]] },
  "dialogue-02": { speechAct: "Question", reference: "маяк", roles: [["subject", "он"], ["predicate", "нужный"]] },
  "dialogue-03": { speechAct: "Question", reference: "маяк", roles: [["object", "он"], ["predicate", "строить"], ["location", "где"]] },
  "dialogue-04": { speechAct: "Question", roles: [["topic", "это"], ["recipient", "корабль"]] },
  "relations-01": { speechAct: "Question", roles: [["subject", "робот"], ["predicate", "добыть"], ["predicate", "произойти"], ["object", "кристалл"]] },
  "relations-02": { speechAct: "Question", roles: [["subject", "исследователь"], ["predicate", "вернуться"], ["location", "остров"]] },
  "relations-03": { speechAct: "Question", roles: [["subject", "робот"], ["predicate", "потерять"], ["predicate", "произойти"], ["object", "энергия"]] },
  "generation-01": { speechAct: "Directive", roles: [["predicate", "объяснить"], ["predicate", "отличаться"], ["topic", "маяк"], ["object", "башня"]] },
  "generation-02": { speechAct: "Directive", roles: [["predicate", "рассказать"], ["predicate", "работать"], ["topic", "сигнал"]] },
  "generation-03": { speechAct: "Directive", roles: [["predicate", "сравнить"], ["topic", "маяк"], ["object", "радиомаяк"]] }
};

function assertCompleteSemanticInterpretation(item, analysis) {
  const expected = semanticExpectations[item.id];
  assert.ok(expected, "для каждого corpus case должен существовать содержательный oracle");
  assert.equal(analysis.lexical.status, "parsed", "лексический анализ должен быть полным");
  assert.equal(analysis.lexical.unknownTokenCount, 0,
    "неизвестные токены: " + JSON.stringify(analysis.lexical.tokens.filter(token => token.unknown).map(token => token.surface)));
  assert.ok(["built", "parsed"].includes(analysis.syntax.status), "синтаксический анализ не должен быть partial/unparsed/unsupported");
  const syntax = analysis.message.syntax;
  assert.ok(["built", "parsed"].includes(syntax.status), "SemanticMessage должен содержать полный синтаксический результат");
  assert.ok(syntax.parses.length > 0, "должна существовать хотя бы одна реальная альтернатива разбора");
  const best = syntax.parses[0];
  assert.ok(Number.isFinite(best.score) && best.score >= 0.75,
    "лучший синтаксический разбор должен иметь score не ниже 0.75");
  assert.deepEqual(Array.from(best.unconsumedTokenIndexes || []), [],
    "лучший разбор не должен оставлять токены неприсоединёнными");
  assert.equal(analysis.discourse.speechAct, expected.speechAct,
    "речевой акт должен соответствовать форме высказывания");
  if (expected.polarity) {
    assert.equal(analysis.discourse.polarity, expected.polarity,
      "полярность должна учитывать отрицательную частицу");
  }
  const actualRoles = analysis.semanticRoles.map(role => ({
    role: role.role,
    lemma: String(role.lemma || "").toLocaleLowerCase("ru")
  }));
  for (const [role, lemma] of expected.roles) {
    assert.ok(actualRoles.some(item => item.role === role && item.lemma === lemma),
      "не найдена ожидаемая семантическая роль " + role + "=" + lemma
      + "; получено: " + JSON.stringify(actualRoles));
  }
  assert.equal(analysis.message.meaning.unresolved?.length || 0, 0,
    "в содержательном oracle не допускаются неразрешённые значения и ссылки");
  if (expected.reference) {
    assert.equal(String(analysis.contextResolution?.reference?.entity || "").toLocaleLowerCase("ru"),
      expected.reference,
      "контекстная ссылка должна разрешаться в конкретный ранее упомянутый объект");
  }
}

class EventHub {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, listener, options = {}) {
    const entries = this.listeners.get(type) || [];
    entries.push({ listener, once: Boolean(options.once) });
    this.listeners.set(type, entries);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) || [])
      .filter(entry => entry.listener !== listener));
  }
  dispatchEvent(event) {
    event.target = this;
    for (const entry of [...(this.listeners.get(event.type) || [])]) {
      entry.listener.call(this, event);
      if (entry.once) this.removeEventListener(event.type, entry.listener);
    }
    return true;
  }
}

class TestEvent {
  constructor(type) { this.type = type; this.detail = {}; }
}
class TestCustomEvent extends TestEvent {
  constructor(type, options = {}) {
    super(type);
    this.detail = options.detail || {};
  }
}

async function createAssistantRuntime() {
  const window = new EventHub();
  // Background maintenance timers must not keep the Node test process alive.
  // Timers awaited by the semantic pipeline still execute normally.
  const testSetTimeout = (callback, delay, ...args) => {
    const timer = setTimeout(callback, delay, ...args);
    timer.unref?.();
    return timer;
  };
  window.setTimeout = testSetTimeout;
  window.clearTimeout = clearTimeout;
  window.crypto = webcrypto;

  const storage = new Map();
  const localStorage = {
    getItem: key => storage.has(key) ? storage.get(key) : null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key)
  };

  async function repositoryFetch(input) {
    const url = new URL(String(input), "http://knowcraft.test");
    // The semantic harness uses an isolated, empty dialogue session.
    // Model the real restore endpoint with an empty persisted history rather
    // than returning 404 and turning an absent test database into a runtime error.
    if (url.pathname === "/api/assistant/dialogue-memory" && url.searchParams.has("session_id")) {
      return {
        ok: true, status: 200,
        json: async () => ({ semantic_records: [], turns: [] }),
        text: async () => JSON.stringify({ semantic_records: [], turns: [] })
      };
    }
    if (url.pathname === "/api/assistant/dialogue-memory/turn") {
      return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
    }
    if (url.pathname.startsWith("/api/")) {
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    }
    const appRoot = path.join(rootPath, "app");
    const relativePath = path.join(appRoot, url.pathname.replace(/^\//, ""));
    if (!relativePath.startsWith(appRoot + path.sep) || !fs.existsSync(relativePath)) {
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    }
    const body = await fs.promises.readFile(relativePath, "utf8");
    return {
      ok: true,
      status: 200,
      json: async () => JSON.parse(body),
      text: async () => body
    };
  }

  const document = {
    readyState: "loading",
    visibilityState: "visible",
    addEventListener() {},
    removeEventListener() {},
    createElement: () => ({})
  };
  const capturedErrors = [];
  const quietConsole = {
    info() {}, warn() {}, debug() {},
    error(...args) {
      capturedErrors.push(args.map(value =>
        value instanceof Error ? (value.stack || value.message) : String(value)
      ).join(" "));
    }
  };
  const context = {
    window, document, localStorage,
    Event: TestEvent, CustomEvent: TestCustomEvent,
    fetch: repositoryFetch, console: quietConsole,
    crypto: webcrypto, performance, setTimeout: testSetTimeout, clearTimeout,
    queueMicrotask, URL, AbortController, TextEncoder, TextDecoder,
    setInterval: (callback, delay, ...args) => {
      const timer = setInterval(callback, delay, ...args);
      timer.unref?.();
      return timer;
    },
    clearInterval
  };

  const registryPath = path.join(rootPath, "app/static/assistant/assistant-module-registry.js");
  const registrySource = fs.readFileSync(registryPath, "utf8");
  const engineScripts = [...registrySource.matchAll(
    /\["[^"]+",\s*"engine\/([^"]+?)(?:\?v=[^"]+)?",\s*"[^"]+"\]/g
  )].map(([, filename]) => filename).filter(filename => filename !== "work-scheduler.js");

  assert.ok(engineScripts.includes("morphology-lexicon.js"),
    "manifest must include the real morphology lexicon");
  for (const filename of engineScripts) {
    const fullPath = path.join(rootPath, "app/static/assistant/engine", filename);
    assert.ok(fs.existsSync(fullPath), "manifest module is missing: " + filename);
    try {
      vm.runInNewContext(fs.readFileSync(fullPath, "utf8"), context, {
        filename: "assistant/engine/" + filename
      });
    } catch (error) {
      error.message = "Failed to load assistant engine module " + filename + ": " + error.message;
      throw error;
    }
  }

  // assistant.js is the page bootstrap: it creates the full session
  // coordinator and expects page-level integration modules. This suite tests
  // the semantic engine boundary, so initialize only the adapter dependency
  // required by semantic-core instead of executing the unrelated page bootstrap.
  const assistant = window.KnowcraftAssistant;
  assert.ok(assistant.gfRglAdapter?.loadCoverage,
    "real GF/RGL adapter did not initialize");
  assistant.gfRglAdapterReady = assistant.gfRglAdapter.loadCoverage().then(coverage => {
    assistant.gfRglCoverage = coverage;
    return assistant.gfRglAdapter;
  });
  await assistant.gfRglAdapterReady;
  await assistant.conversationMemory.ready;

  assert.ok(assistant.morphologyEngine?.analyzeSentence,
    "real morphology engine did not initialize");
  assert.ok(assistant.syntaxParser?.parse,
    "real syntax parser did not initialize");
  assert.ok(assistant.semanticCore?.analyze,
    "real semantic core did not initialize");

  let parserCalls = 0;
  const realParse = assistant.syntaxParser.parse.bind(assistant.syntaxParser);
  assistant.syntaxParser = Object.freeze({
    ...assistant.syntaxParser,
    async parse(...args) {
      parserCalls += 1;
      return realParse(...args);
    }
  });

  return { assistant, parserCalls: () => parserCalls, capturedErrors };
}

test("29 запросов получают полный лексический, синтаксический и семантический разбор", async t => {
  assert.equal(cases.length, 29, "количество кейсов должно соответствовать самому корпусу");
  assert.equal(new Set(cases.map(item => item.id)).size, cases.length,
    "идентификаторы кейсов должны быть уникальны");
  assert.equal(new Set(cases.map(item => item.prompt)).size, cases.length,
    "каждый кейс должен содержать отдельный исходный запрос");

  const { assistant, parserCalls, capturedErrors } = await createAssistantRuntime();
  const areaResults = new Map();

  for (const item of cases) {
    await t.test(item.id + " [" + item.area + "]", async () => {
      const parserCallsBefore = parserCalls();
      const previous = areaResults.get(item.area) || 0;
      areaResults.set(item.area, previous + 1);
      if (item.id === "dialogue-01") assistant.conversationMemory.clear();
      assistant.conversationMemory.addTurn("user", item.prompt, { topic: "маяк" });
      const turnId = "semantic-corpus-" + item.id;
      const analysis = await assistant.semanticCore.analyze(item.prompt, {
        turnId,
        includeLattice: false
      });
      const diagnosticSyntax = analysis.message?.syntax || {};
      t.diagnostic(JSON.stringify({
        id: item.id,
        area: item.area,
        lexicalStatus: analysis.lexical?.status || null,
        unknownTokens: (analysis.lexical?.tokens || []).filter(token => token.unknown)
          .map(token => token.surface || token.text || token.normalized),
        tokenReadings: (analysis.lexical?.tokens || []).map((token, index) => ({
          index,
          surface: token.surface || token.text || null,
          normalized: token.normalized || null,
          readings: (token.candidates || token.readings || []).map(reading => ({
            lemma: reading.lemma || null,
            partOfSpeech: reading.partOfSpeech || reading.pos || null,
            features: reading.features || {}
          }))
        })),
        syntaxStatus: analysis.syntax?.status || null,
        messageSyntaxStatus: diagnosticSyntax.status || null,
        syntaxDiagnostics: diagnosticSyntax.diagnostics || [],
        parses: (diagnosticSyntax.parses || []).map(parse => ({
          score: parse.score ?? null,
          roles: parse.roles || [],
          consumedTokenIndexes: Array.from(parse.consumedTokenIndexes || []),
          unconsumedTokenIndexes: Array.from(parse.unconsumedTokenIndexes || []),
          treeCategory: parse.tree?.category || null
        })),
        semanticRoles: (analysis.semanticRoles || []).map(role => ({
          role: role.role, lemma: role.lemma, value: role.value
        })),
        speechAct: analysis.discourse?.speechAct || null,
        polarity: analysis.discourse?.polarity || null,
        intent: analysis.intent?.action || null
      }));
      assistant.conversationMemory.rememberSemanticRecord({
        turnId,
        semanticRecord: {
          source: analysis.source,
          message: analysis.message,
          analysis
        }
      });
      if (item.id === "dialogue-01") {
        assistant.conversationMemory.addTurn("assistant",
          "Маяк помогает кораблям ориентироваться у берега.",
          { topic: "маяк", act: "answer" });
      } else if (item.id === "dialogue-02") {
        assistant.conversationMemory.addTurn("assistant",
          "Маяк нужен для безопасной навигации судов.",
          { topic: "маяк", act: "answer" });
      } else if (item.id === "dialogue-03") {
        assistant.conversationMemory.addTurn("assistant",
          "Маяки обычно строят на берегах и опасных участках побережья.",
          { topic: "маяк", act: "answer" });
      }

      assert.equal(analysis.schema, "knowcraft.semantic-analysis",
        "semantic-core должен вернуть контракт SemanticAnalysis");
      assert.equal(analysis.source?.text, item.prompt,
        "текст запроса нельзя перефразовывать или подменять");
      assert.equal(analysis.source?.origin, "corrected-message");
      assert.equal(analysis.message?.schema, "knowcraft.semantic-message",
        "SemanticMessage должен быть построен");
      assert.equal(analysis.message?.source?.text, item.prompt,
        "SemanticMessage должен сохранить тот же исправленный текст");

      assert.ok(Array.isArray(analysis.lexical?.tokens) && analysis.lexical.tokens.length > 0,
        "реальный морфологический анализ должен вернуть токены");
      assert.equal(analysis.lexical.tokenCount, analysis.lexical.tokens.length,
        "tokenCount должен совпадать с числом лексических токенов");

      assert.ok(parserCalls() > parserCallsBefore,
        "для запроса не был вызван зарегистрированный production syntaxParser");
      assert.ok(analysis.syntax && typeof analysis.syntax === "object",
        "semantic-core должен вернуть результат синтаксического этапа");
      assert.ok(["built", "parsed"].includes(analysis.syntax.status),
        "синтаксический разбор должен быть полным: partial/unparsed/unsupported не засчитываются");
      // SemanticAnalysis.syntax is the compact syntax-stage result. The
      // normalized parser contract (alternatives, roles and diagnostics) lives
      // in SemanticMessage.syntax, as defined by SemanticMessageBuilder.
      const syntaxMessage = analysis.message.syntax;
      assert.ok(syntaxMessage && typeof syntaxMessage === "object",
        "SemanticMessage должен содержать нормализованный результат синтаксиса");
      assert.ok(["built", "parsed"].includes(syntaxMessage.status),
        "SemanticMessage.syntax.status должен подтверждать полный разбор");
      assert.ok(Array.isArray(syntaxMessage.parses),
        "SemanticMessage.syntax.parses должен быть массивом альтернатив разбора");
      assert.ok(Array.isArray(syntaxMessage.diagnostics),
        "SemanticMessage.syntax.diagnostics должен быть массивом диагностики");

      assert.ok(Array.isArray(analysis.semanticRoles),
        "семантический этап должен вернуть массив ролей");
      assertCompleteSemanticInterpretation(item, analysis);
      assert.ok(analysis.discourse && typeof analysis.discourse === "object",
        "дискурсивный этап должен вернуть структуру результата");
      assert.ok(analysis.discourse.speechAct === null || typeof analysis.discourse.speechAct === "string",
        "речевой акт должен быть определён либо явно оставлен неопределённым");
      assert.ok(analysis.intent && typeof analysis.intent === "object",
        "семантический этап должен вернуть структуру намерения");


    });
  }

  const expectedAreas = [
    "lexical", "syntax", "questions", "negation", "semantic-roles",
    "knowledge", "dialogue-memory", "temporal-causal", "response-generation"
  ];
  for (const area of expectedAreas) {
    assert.ok(areaResults.has(area), "корпус не проверил область: " + area);
  }

  assert.deepEqual(capturedErrors, [],
    "во время выполнения реальных модулей возникли ошибки: " + capturedErrors.join("\n"));

  // Semantic correctness is mandatory above. Response generation is checked
  // separately below through the production communicative planner and GF/RGL
  // utterance realizer; a successful analysis alone is never counted as a reply.
});

module.exports = { cases };


test("запросы на объяснение, рассказ и сравнение дают реализованный ответ", async () => {
  const { assistant, capturedErrors } = await createAssistantRuntime();
  for (const id of ["generation-01", "generation-02", "generation-03"]) {
    const item = cases.find(entry => entry.id === id);
    assistant.conversationMemory.addTurn("user", item.prompt, { topic: "маяк" });
    const analysis = await assistant.semanticCore.analyze(item.prompt, {
      turnId: "response-corpus-" + id,
      includeLattice: false
    });
    assertCompleteSemanticInterpretation(item, analysis);
    assert.equal(analysis.intent?.action, "generate_communicative_response",
      "коммуникативная директива должна маршрутизироваться в генерацию ответа");
    const context = assistant.conversationMemory.getContext(item.prompt) || {};
    const plan = await assistant.communicativeContentPlanner.plan(analysis, context, null);
    assert.ok(plan, "для " + id + " должен быть построен communicative content plan");
    const realized = await assistant.utterancePlanner.realizeCommunicativePlan(plan);
    assert.ok(realized && typeof realized.text === "string" && realized.text.trim().length > 0,
      "для " + id + " должен быть сформирован непустой ответ");
    assert.ok(realized.generated === true, "ответ должен быть результатом реальной реализации, а не входным текстом");
    assert.ok(typeof realized.generationMethod === "string" && realized.generationMethod.length > 0,
      "ответ должен сообщать фактический способ генерации");
    assert.notEqual(realized.text.trim(), item.prompt,
      "система не должна возвращать исходный запрос вместо ответа");
    const requiredAnswerTerms = {
      "generation-01": [/маяк/iu, /башн/iu],
      "generation-02": [/навигац/iu, /сигнал/iu],
      "generation-03": [/маяк/iu, /радиомаяк/iu]
    }[id];
    for (const term of requiredAnswerTerms) {
      assert.match(realized.text, term,
        "ответ должен содержательно охватывать предмет запроса: " + term);
    }
    assert.ok(realized.text.trim().length >= 24,
      "ответ не должен сводиться к пустому подтверждению или короткой заглушке");
  }
  assert.deepEqual(capturedErrors, [],
    "при генерации ответов возникли ошибки: " + capturedErrors.join("\\n"));
});


test("canonical assertion and ontology v1 validate typed claims without gating unverified dialogue", () => {
  const source = fs.readFileSync(path.join(rootPath, "app/static/assistant/engine/knowledge-schema.js"), "utf8");
  const sandbox = { window: { KnowcraftAssistant: {} } };
  vm.runInNewContext(source, sandbox, { filename: "knowledge-schema.js" });
  const schema = sandbox.window.KnowcraftAssistant.knowledgeSchema;
  const ontology = {
    schema: "knowcraft.ontology",
    version: 1,
    language: "ru",
    nodes: [
      { id: "robot-01", label: "Робот", metaclass: "entity", isA: [], instanceOf: ["robot"] },
      { id: "robot", label: "Робот", metaclass: "concept", isA: [], instanceOf: [] },
      { id: "unit:cell-per-second", label: "клеток в секунду", metaclass: "unit", isA: [], instanceOf: [] }
    ],
    predicates: [{
      id: "has_movement_speed",
      roles: [
        { id: "subject", valueType: "entity_ref", required: true, targetMetaclasses: ["entity"] },
        { id: "value", valueType: "measurement", required: true }
      ]
    }],
    units: ["unit:cell-per-second"]
  };
  const assertion = {
    schema: "knowcraft.assertion",
    version: 1,
    id: "dialogue:turn-17:claim-1",
    logicalKey: "robot-01:has_movement-speed",
    kind: "measurement",
    predicate: { id: "has_movement_speed" },
    arguments: [
      { role: "subject", value: { type: "entity_ref", id: "robot-01" } },
      { role: "value", value: { type: "measurement", value: 150, unit: "unit:cell-per-second" } }
    ],
    epistemic: { status: "unverified", confidence: null, scope: "user-submitted dialogue claim" },
    provenance: {
      channel: "dialogue", sourceId: "turn-17", author: "user",
      recordedAt: "2026-12-26T10:00:00.000Z", method: "corrected-utterance",
      messageId: "semantic-message:17", textSpan: { start: 0, end: 24 }
    },
    context: [],
    evidenceIds: [],
    derivationId: null
  };

  assert.equal(schema.validateOntology(ontology).valid, true);
  assert.equal(schema.validateAssertion(assertion, ontology).valid, true,
    "unverified claims must still satisfy the structural contract and remain representable");
  const missingRole = structuredClone(assertion);
  missingRole.arguments.pop();
  assert.equal(schema.validateAssertion(missingRole, ontology).valid, false,
    "all required predicate roles must be present");
  const wrongReference = structuredClone(assertion);
  wrongReference.arguments[0].value.id = "missing-entity";
  assert.equal(schema.validateAssertion(wrongReference, ontology).valid, false,
    "entity references must resolve to canonical ontology nodes");
  const invalidChannel = structuredClone(assertion);
  invalidChannel.provenance.channel = "external_web";
  assert.equal(schema.validateAssertion(invalidChannel, ontology).valid, false,
    "only the three declared provenance channels are allowed");
  const invalidTimestamp = structuredClone(assertion);
  invalidTimestamp.provenance.recordedAt = "not-a-date";
  assert.equal(schema.validateAssertion(invalidTimestamp, ontology).valid, false,
    "provenance timestamps must be parseable");
  const wrongMetaclass = structuredClone(assertion);
  wrongMetaclass.arguments[0].value.id = "robot";
  assert.equal(schema.validateAssertion(wrongMetaclass, ontology).valid, false,
    "typed references must agree with ontology metaclasses");
  const duplicateNode = structuredClone(ontology);
  duplicateNode.nodes.push({ id: "robot", label: "дубликат", metaclass: "concept", isA: [], instanceOf: [] });
  assert.equal(schema.validateOntology(duplicateNode).valid, false,
    "ontology node identity must be unique");
});

test("canonical knowledge-base v2 uses root Assertion v1 records and preserves descriptive metadata", () => {
  const source = fs.readFileSync(path.join(rootPath, "app/static/assistant/engine/knowledge-schema.js"), "utf8");
  const sandbox = { window: { KnowcraftAssistant: {} } };
  vm.runInNewContext(source, sandbox, { filename: "knowledge-schema.js" });
  const schema = sandbox.window.KnowcraftAssistant.knowledgeSchema;
  const knowledge = JSON.parse(fs.readFileSync(path.join(rootPath, "app/static/assistant/knowledge/knowledge-base.json"), "utf8"));
  const ontologySource = JSON.parse(fs.readFileSync(path.join(rootPath, "app/static/assistant/knowledge/game-concepts.json"), "utf8"));
  assert.equal(knowledge.schema, "knowcraft.knowledge-base");
  assert.equal(knowledge.version, 2);
  assert.ok(Array.isArray(knowledge.assertions) && knowledge.assertions.length > 0);
  assert.ok(knowledge.entries.every(entry => !("facts" in entry) && !("atomicFacts" in entry)));
  assert.ok(knowledge.assertions.every(assertion => assertion.schema === "knowcraft.assertion" && assertion.version === 1));
  assert.ok(knowledge.assertions.some(assertion => assertion.predicate.id === "property.kind"));
  assert.ok(knowledge.entries.filter(entry => entry.entity).every(entry =>
    !Object.prototype.hasOwnProperty.call(entry.entity, "kind")),
    "entity kind claims must live in canonical assertions, not duplicated entry metadata");
  assert.ok(knowledge.assertions.every(assertion => assertion.provenance.channel === "preloaded_knowledge"));
  assert.ok(knowledge.entries.some(entry => entry.entity?.grammar?.forms?.length));
  assert.ok(knowledge.entries.some(entry => entry.knowledgeParts?.some(part => part.status === "unknown")));
  const normalized = schema.normalize(knowledge, ontologySource);
  assert.equal(normalized.registry.assertions.length, knowledge.assertions.length);
  assert.ok(normalized.registry.assertionValidation.every(item => item.valid),
    JSON.stringify(normalized.registry.assertionValidation.filter(item => !item.valid)));
  assert.ok(normalized.registry.statements.some(statement => statement.status === "unknown"),
    "unknown descriptive parts must remain statements");
  assert.ok(normalized.registry.entities.some(entity => entity.id === "knowcraft" && entity.grammar?.forms?.[0] === "Knowcraft"));
  assert.ok(normalized.registry.entities.some(entity => entity.id === "player" && entity.name === "игрок"));
  assert.ok(normalized.registry.relations.some(relation => relation.assertionId),
    "relation edges must be projections linked to canonical assertions");
  assert.ok(normalized.registry.facts.length > 0
    && normalized.registry.facts.every(fact => fact.assertionId && fact.origin === "assertion-projection"),
    "legacy fact read models must link to canonical assertions");
  assert.ok(normalized.registry.assertions.every(assertion =>
    assertion.provenance.channel === "preloaded_knowledge" && assertion.epistemic.status !== "planned"));
});

test("canonical Assertion v1 read model restores legacy answer shape without mutating source entries", () => {
  const source = fs.readFileSync(path.join(rootPath, "app/static/assistant/engine/knowledge-schema.js"), "utf8");
  const sandbox = { window: { KnowcraftAssistant: {} } };
  vm.runInNewContext(source, sandbox, { filename: "knowledge-schema.js" });
  const schema = sandbox.window.KnowcraftAssistant.knowledgeSchema;
  const knowledge = JSON.parse(fs.readFileSync(path.join(rootPath, "app/static/assistant/knowledge/knowledge-base.json"), "utf8"));
  const ontology = JSON.parse(fs.readFileSync(path.join(rootPath, "app/static/assistant/knowledge/game-concepts.json"), "utf8"));
  const normalized = schema.normalize(knowledge, ontology);
  const entry = normalized.entries.find(item => item.id === "project-about");
  assert.ok(entry && !("facts" in entry) && !("atomicFacts" in entry));
  const view = schema.getEntryReadModel(normalized.registry, entry);
  assert.equal(view.facts.name, entry.entity.name);
  assert.equal(view.facts.properties.purpose, "обучение и развитие через практику");
  assert.ok(view.atomicFacts.length > 0);
  const kindEntry = normalized.entries.find(item => item.id === "concept-rock");
  const kindView = schema.getEntryReadModel(normalized.registry, kindEntry);
  const kindAssertion = kindView.canonicalAssertions.find(assertion => assertion.predicate.id === "property.kind");
  assert.equal(kindView.facts.kind, kindAssertion.arguments.find(argument => argument.role === "value").value.value);
  assert.ok(kindView.assertionIds["entity.kind"]?.length === 1);
  assert.ok(!Object.prototype.hasOwnProperty.call(kindEntry.entity, "kind"),
    "entity kind must not be duplicated outside its canonical assertion");
  assert.ok(view.canonicalAssertions.length > 0);
  assert.ok(view.atomicFacts.every(fact => fact.id && fact.subject && fact.predicate && fact.object));
  assert.ok(view.canonicalAssertions.every(assertion => assertion.provenance.details.entryId === entry.id));
  assert.ok(view.assertionIds["properties.purpose"]?.length === 1);
  assert.ok(view.canonicalAssertions.some(assertion => assertion.id === view.assertionIds["properties.purpose"][0]));
  assert.ok(view.atomicFacts.every(fact => view.canonicalAssertions.some(assertion => assertion.id === fact.assertionId)),
    "atomic fact compatibility records must retain their canonical assertion IDs");
  assert.ok(!("facts" in entry) && !("atomicFacts" in entry),
    "the compatibility view must not mutate canonical source entries");
});
