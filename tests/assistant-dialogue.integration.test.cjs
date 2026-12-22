"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("Комплекс проводит сообщение через коррекцию, семантический маршрут и ответ диалога", async () => {
  class EventHub {
    constructor() { this.listeners = new Map(); }
    addEventListener(type, listener, options = {}) {
      const entries = this.listeners.get(type) || [];
      entries.push({ listener, once: Boolean(options.once) });
      this.listeners.set(type, entries);
    }
    removeEventListener(type, listener) {
      this.listeners.set(type, (this.listeners.get(type) || []).filter(entry => entry.listener !== listener));
    }
    dispatchEvent(event) {
      event.target = this;
      const entries = [...(this.listeners.get(event.type) || [])];
      for (const entry of entries) {
        entry.listener.call(this, event);
        if (entry.once) this.removeEventListener(event.type, entry.listener);
      }
      return true;
    }
  }

  class TestCustomEvent {
    constructor(type, options = {}) {
      this.type = type;
      this.detail = options.detail || {};
    }
  }

  const window = new EventHub();
  const userTurns = [];
  const assistantTurns = [];
  const semanticInputs = [];
  const responses = [];
  const thinkingStates = [];
  const corrections = [{ from: "Превет", to: "Привет" }];
  const root = window.KnowcraftAssistant = {
    russianGrammar: {},
    gfRglAdapter: { loadCoverage: async () => ({ counts: {} }) },
    gfRglAdapterReady: Promise.resolve(),
    correctAssistantText: async text => ({
      text: String(text).replace("Превет", "Привет"),
      corrections
    }),
    conversationMemory: {
      ready: Promise.resolve(),
      addTurn(role, text) {
        if (role === "user") userTurns.push(text);
        if (role === "assistant") assistantTurns.push(text);
      },
      getContext: () => ({ topic: "Knowcraft" }),
      setTopic() {},
      getPendingTask: () => null
    },
    splitCompoundQuestions: text => [text],
    intentDispatcher: {
      create: () => ({
        register() {},
        dispatch: async () => ({ handled: true, route: "test" })
      })
    },
    commandExecutor: {
      create: () => ({
        execute: async () => ({ status: "completed" }),
        cancel: async () => ({ cancelled: true }),
        hasActiveTask: () => false
      })
    }
  };

  window.addEventListener("knowcraft:assistant-corrected-message", event => {
    semanticInputs.push(event.detail.text);
    // This is the semantic-core boundary: feed the assistant a canonical
    // SemanticAnalysis payload with an unresolved dialogue reference.
    window.dispatchEvent(new TestCustomEvent("knowcraft:assistant-semantic-analysis", {
      detail: {
        requestId: event.detail.requestId,
        analysis: {
          schema: "knowcraft.semantic-analysis",
          source: { text: event.detail.text },
          message: {
            context: { topic: "Knowcraft" },
            meaning: {
              unresolved: [{
                type: "dialogue-reference",
                candidates: ["кристалл", "скала"]
              }]
            }
          },
          discourse: { speechAct: "Question" }
        }
      }
    }));
  });
  window.addEventListener("knowcraft:assistant-message", event => responses.push(event.detail.text));
  window.addEventListener("knowcraft:assistant-thinking", event => thinkingStates.push(event.detail.thinking));

  const document = {
    readyState: "loading",
    visibilityState: "visible",
    addEventListener() {},
    createElement: () => ({})
  };
  const localStorage = { getItem: () => "0", setItem() {} };
  const context = {
    window,
    document,
    localStorage,
    CustomEvent: TestCustomEvent,
    console: { info() {}, warn() {}, error() {} },
    performance: { now: () => 100 },
    setTimeout() {},
    clearTimeout() {},
    Date,
    Promise,
    Map,
    Set,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    JSON,
    Error,
    Math
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "app", "static", "assistant", "assistant.js"), "utf8"),
    context,
    { filename: "assistant.js" }
  );

  const originalText = "Превет, Комплекс, уточни, о чём ты говоришь?";
  window.dispatchEvent(new TestCustomEvent("knowcraft:assistant-query", {
    detail: { text: originalText }
  }));

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Диалог не завершился")), 1000);
    const check = () => {
      if (responses.length && thinkingStates.includes(false)) {
        clearTimeout(timeout);
        resolve();
      } else {
        setTimeout(check, 0);
      }
    };
    check();
  });

  const expectedCorrection = "Привет, Комплекс, уточни, о чём ты говоришь?";
  const expectedAnswer = "Уточни, пожалуйста, о чём именно ты говоришь: кристалл или скала?";

  assert.deepEqual(semanticInputs, [expectedCorrection]);
  assert.deepEqual(userTurns, [expectedCorrection]);
  assert.deepEqual(assistantTurns, [expectedAnswer]);
  assert.deepEqual(responses, [expectedAnswer]);
  assert.ok(thinkingStates.includes(true));
  assert.equal(thinkingStates.at(-1), false);

  const diagnostic = root.getDiagnosticReport();
  assert.match(diagnostic, /Исправленный текст: Привет, Комплекс/);
  assert.match(diagnostic, /Этап: answered/);
});
