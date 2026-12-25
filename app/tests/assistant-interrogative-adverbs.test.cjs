"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const rootPath = path.resolve(__dirname, "../..");
const expectedAdverbs = ["где", "куда", "откуда", "когда", "почему", "зачем", "как"];

class EventHub {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, listener, options = {}) {
    const list = this.listeners.get(type) || [];
    list.push({ listener, once: Boolean(options.once) });
    this.listeners.set(type, list);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter(item => item.listener !== listener));
  }
  dispatchEvent(event) {
    event.target = this;
    for (const item of [...(this.listeners.get(event.type) || [])]) {
      item.listener.call(this, event);
      if (item.once) this.removeEventListener(event.type, item.listener);
    }
    return true;
  }
}
class TestEvent {
  constructor(type) { this.type = type; this.detail = {}; }
}
class TestCustomEvent extends TestEvent {
  constructor(type, options = {}) { super(type); this.detail = options.detail || {}; }
}

async function createRuntime() {
  const window = new EventHub();
  const testSetTimeout = (callback, delay, ...args) => {
    const timer = setTimeout(callback, delay, ...args);
    timer.unref?.();
    return timer;
  };
  window.setTimeout = testSetTimeout;
  window.clearTimeout = clearTimeout;
  window.crypto = webcrypto;

  const values = new Map();
  const localStorage = {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
  async function repositoryFetch(input) {
    const url = new URL(String(input), "http://knowcraft.test");
    if (url.pathname === "/api/assistant/dialogue-memory" && url.searchParams.has("session_id")) {
      return { ok: true, status: 200, json: async () => ({ semantic_records: [], turns: [] }), text: async () => '{"semantic_records":[],"turns":[]}' };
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
    return { ok: true, status: 200, json: async () => JSON.parse(body), text: async () => body };
  }

  const document = {
    readyState: "loading", visibilityState: "visible",
    addEventListener() {}, removeEventListener() {}, createElement: () => ({})
  };
  const context = {
    window, document, localStorage,
    Event: TestEvent, CustomEvent: TestCustomEvent,
    fetch: repositoryFetch, console: { info() {}, warn() {}, debug() {}, error() {} },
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
  const scripts = [...registrySource.matchAll(
    /\["[^"]+",\s*"engine\/([^"]+?)(?:\?v=[^"]+)?",\s*"[^"]+"\]/g
  )].map(([, filename]) => filename).filter(filename => filename !== "work-scheduler.js");
  for (const filename of scripts) {
    const fullPath = path.join(rootPath, "app/static/assistant/engine", filename);
    assert.ok(fs.existsSync(fullPath), "manifest module is missing: " + filename);
    vm.runInNewContext(fs.readFileSync(fullPath, "utf8"), context, { filename });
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
  return assistant;
}

test("вопросительные наречия согласованы между морфологией, синтаксисом и GF/RGL", async t => {
  const assistant = await createRuntime();

  assert.deepEqual(
    [...assistant.syntaxParser.interrogativeAdverbs].sort(),
    [...expectedAdverbs].sort(),
    "синтаксический парсер должен использовать ровно тот набор WH-наречий, который поддерживает GF/RGL"
  );

  for (const adverb of expectedAdverbs) {
    await t.test(adverb, async () => {
      const readings = await assistant.morphologyEngine.analyzeWord(adverb);
      assert.ok(
        readings.some(reading => reading.partOfSpeech === "adverb"
          && reading.lemma === adverb
          && reading.features?.form === "invariant"),
        "морфология должна вернуть неизменяемое наречное чтение для «" + adverb + "»: "
          + JSON.stringify(readings)
      );

      const grammarNode = assistant.russianGrammar.mkIAdv(adverb);
      assert.equal(grammarNode?.category, "IAdv",
        "GF/RGL должен построить IAdv для «" + adverb + "»");
      assert.equal(grammarNode.text, adverb);
      assert.equal(assistant.russianGrammar.isRelativeAdverb(adverb), true);
    });
  }

  for (const unsupported of ["насколько", "докуда"]) {
    assert.equal(assistant.syntaxParser.interrogativeAdverbs.includes(unsupported), false,
      "неподдерживаемое GF/RGL слово не должно объявляться WH-наречием: " + unsupported);
    assert.equal(assistant.russianGrammar.mkIAdv(unsupported), null);
  }
});


test("вопросительные наречия доходят до лексического конверта полного вопроса", async () => {
  const assistant = await createRuntime();
  const examples = [
    { prompt: "Где находится маяк?", lemma: "где" },
    { prompt: "Почему исследователь вернулся на остров?", lemma: "почему" },
    { prompt: "Куда движется робот?", lemma: "куда" },
    { prompt: "Откуда пришёл исследователь?", lemma: "откуда" },
    { prompt: "Когда исследователь вернулся на остров?", lemma: "когда" }
  ];

  for (const [index, item] of examples.entries()) {
    const analysis = await assistant.semanticCore.analyze(item.prompt, {
      turnId: "interrogative-adverb-" + index,
      includeLattice: false
    });
    const token = (analysis.lexical?.tokens || []).find(candidate =>
      String(candidate.normalized || candidate.surface || candidate.text || "")
        .toLocaleLowerCase("ru") === item.lemma
    );
    assert.ok(token, "в лексическом конверте отсутствует токен «" + item.lemma + "» для: " + item.prompt);
    assert.notEqual(token.unknown, true,
      "вопросительное наречие осталось неизвестным в полном вопросе: " + item.prompt);
    const readings = token.candidates || token.readings || [];
    assert.ok(readings.some(reading => reading.partOfSpeech === "adverb"
      && reading.lemma === item.lemma),
      "полный семантический конверт потерял наречное чтение «" + item.lemma + "»: "
        + JSON.stringify(readings));
  }
});

test("вопросительные наречия распознаются с заглавной буквы в начале вопроса", async () => {
  const assistant = await createRuntime();
  for (const [surface, lemma] of [["Где", "где"], ["Почему", "почему"]]) {
    const readings = await assistant.morphologyEngine.analyzeWord(surface);
    assert.ok(readings.some(reading => reading.partOfSpeech === "adverb" && reading.lemma === lemma),
      "не распознана начальная заглавная форма: " + surface);
  }
});
