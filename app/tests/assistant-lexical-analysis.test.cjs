"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const rootPath = path.resolve(__dirname, "../..");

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

async function createMorphologyRuntime() {
  const window = new EventHub();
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
    if (url.pathname === "/api/assistant/dialogue-memory" && url.searchParams.has("session_id")) {
      const body = { semantic_records: [], turns: [] };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    if (url.pathname === "/api/assistant/dialogue-memory/turn") {
      return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
    }
    if (url.pathname.startsWith("/api/")) {
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    }
    const appRoot = path.join(rootPath, "app");
    const filePath = path.join(appRoot, url.pathname.replace(/^\//, ""));
    if (!filePath.startsWith(appRoot + path.sep) || !fs.existsSync(filePath)) {
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    }
    const body = await fs.promises.readFile(filePath, "utf8");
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
  const context = {
    window, document, localStorage,
    Event: TestEvent, CustomEvent: TestCustomEvent,
    fetch: repositoryFetch,
    console: { info() {}, warn() {}, debug() {}, error() {} },
    crypto: webcrypto, performance,
    setTimeout: testSetTimeout, clearTimeout,
    setInterval: (callback, delay, ...args) => {
      const timer = setInterval(callback, delay, ...args);
      timer.unref?.();
      return timer;
    },
    clearInterval, queueMicrotask, URL, AbortController, TextEncoder, TextDecoder
  };

  const registryPath = path.join(rootPath, "app/static/assistant/assistant-module-registry.js");
  const registrySource = fs.readFileSync(registryPath, "utf8");
  const scripts = [...registrySource.matchAll(
    /\["[^"]+",\s*"engine\/([^"]+?)(?:\?v=[^"]+)?",\s*"[^"]+"\]/g
  )].map(([, filename]) => filename).filter(filename => filename !== "work-scheduler.js");

  assert.ok(scripts.includes("morphology-engine.js"), "manifest must include morphology-engine.js");
  assert.ok(scripts.includes("morphology-text-analysis.js"),
    "manifest must include morphology-text-analysis.js");

  for (const filename of scripts) {
    const filePath = path.join(rootPath, "app/static/assistant/engine", filename);
    assert.ok(fs.existsSync(filePath), "manifest module is missing: " + filename);
    vm.runInNewContext(fs.readFileSync(filePath, "utf8"), context, { filename });
  }

  const assistant = window.KnowcraftAssistant;
  assert.ok(assistant.gfRglAdapter?.loadCoverage, "GF/RGL adapter did not initialize");
  assistant.gfRglAdapterReady = assistant.gfRglAdapter.loadCoverage().then(coverage => {
    assistant.gfRglCoverage = coverage;
    return assistant.gfRglAdapter;
  });
  await assistant.gfRglAdapterReady;
  await assistant.conversationMemory.ready;
  await assistant.morphologyEngine.loadLexicon();

  assert.equal(typeof assistant.morphologyEngine.analyzeWord, "function");
  assert.equal(typeof assistant.morphologyEngine.analyzeSentence, "function");
  return assistant.morphologyEngine;
}

function readingsOf(token) {
  return token?.readings || token?.analyses || [];
}

function assertReading(readings, expected, context) {
  assert.ok(readings.some(reading =>
    reading.lemma === expected.lemma && reading.partOfSpeech === expected.partOfSpeech
  ), context + ": ожидалось " + JSON.stringify(expected)
    + ", получено " + JSON.stringify(readings.map(reading => ({
      lemma: reading.lemma,
      partOfSpeech: reading.partOfSpeech,
      features: reading.features || {}
    }))));
}

test("лексический анализ выполняется отдельно от синтаксического", async () => {
  const morphology = await createMorphologyRuntime();
  const result = await morphology.analyzeSentence("Робот собирает кристаллы.", { parse: false });

  assert.equal(result.status, "lexical-analysis-only");
  assert.equal(result.syntax, null, "лексический тест не должен запускать синтаксический парсер");
  assert.deepEqual(
    Array.from(result.tokens, token => token.surface),
    ["Робот", "собирает", "кристаллы"]
  );
  assert.equal(result.tokens.some(token => token.unknown), false,
    "базовое предложение содержит неизвестные слова: "
      + JSON.stringify(result.tokens.filter(token => token.unknown).map(token => token.surface)));

  assertReading(readingsOf(result.tokens[0]), { lemma: "робот", partOfSpeech: "noun" }, "Робот");
  assertReading(readingsOf(result.tokens[1]), { lemma: "собирать", partOfSpeech: "verb" }, "собирает");
  assertReading(readingsOf(result.tokens[2]), { lemma: "кристалл", partOfSpeech: "noun" }, "кристаллы");
});

test("лексический корпус распознаёт все слова в контрольных фразах", async t => {
  const morphology = await createMorphologyRuntime();
  const cases = [
    { id: "lexical-01", prompt: "Что такое маяк?" },
    { id: "lexical-02", prompt: "Робот собирает кристаллы." },
    { id: "lexical-03", prompt: "Вчера исследователь нашёл необычный предмет." },
    { id: "syntax-03-lexical", prompt: "Почему робот остановился возле скалы?" }
  ];

  for (const item of cases) {
    await t.test(item.id, async () => {
      const result = await morphology.analyzeSentence(item.prompt, { parse: false });
      assert.equal(result.syntax, null, "лексический этап не должен вызывать синтаксический парсер");
      const unknown = Array.from(result.tokens.filter(token => token.unknown), token => token.surface);
      assert.deepEqual(unknown, [],
        "лексикон не распознал слова в фразе «" + item.prompt + "»: " + JSON.stringify(unknown));
    });
  }
});

test("формы из lexical-03 и syntax-03 имеют ожидаемые леммы и части речи", async t => {
  const morphology = await createMorphologyRuntime();
  const examples = [
    { surface: "Вчера", lemma: "вчера", partOfSpeech: "adverb" },
    { surface: "исследователь", lemma: "исследователь", partOfSpeech: "noun" },
    { surface: "нашёл", lemma: "найти", partOfSpeech: "verb" },
    { surface: "необычный", lemma: "необычный", partOfSpeech: "adjective" },
    { surface: "предмет", lemma: "предмет", partOfSpeech: "noun" },
    { surface: "остановился", lemma: "остановиться", partOfSpeech: "verb" },
    { surface: "возле", lemma: "возле", partOfSpeech: "preposition", cases: ["genitive"] },
    { surface: "скалы", lemma: "скала", partOfSpeech: "noun" }
  ];

  for (const item of examples) {
    await t.test(item.surface, async () => {
      const readings = await morphology.analyzeWord(item.surface);
      assertReading(readings, {
        lemma: item.lemma,
        partOfSpeech: item.partOfSpeech
      }, "лексический разбор формы «" + item.surface + "»");
      if (item.cases) {
        const reading = readings.find(candidate => candidate.lemma === item.lemma
          && candidate.partOfSpeech === item.partOfSpeech);
        assert.deepEqual(Array.from(reading.features.cases), item.cases,
          "неверное управление предлога «" + item.surface + "»");
      }
    });
  }
});

test("лексический анализ сохраняет местоименное чтение неоднозначного слова", async () => {
  const morphology = await createMorphologyRuntime();
  const result = await morphology.analyzeSentence("Что такое маяк?", { parse: false });
  const what = result.tokens.find(token => token.surface.toLocaleLowerCase("ru") === "что");

  assert.ok(what, "в лексическом результате отсутствует токен «что»");
  assert.ok(readingsOf(what).some(reading =>
    reading.lemma === "что" && reading.partOfSpeech === "pronoun"
  ), "не сохранено местоименное чтение «что»");
});
