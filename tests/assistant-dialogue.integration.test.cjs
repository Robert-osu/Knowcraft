"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("Комплекс завершает диалоговый ход после коррекции и обработки семантического результата", async () => {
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
      for (const entry of [...(this.listeners.get(event.type) || [])]) {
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
  const correctedMessages = [];
  const semanticResults = [];
  const responses = [];
  const completionIds = [];
  const thinkingStates = [];
  const eventOrder = [];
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

  // Isolate semantic-core deliberately: exercise the real assistant event
  // handler and dialogue lifecycle with one deterministic analysis result,
  // without booting the full lexicon, grammar and game-data stack.
  window.addEventListener("knowcraft:assistant-corrected-message", event => {
    correctedMessages.push({
      text: event.detail.text,
      corrections: event.detail.corrections,
      requestId: event.detail.requestId
    });
    eventOrder.push("corrected-message");

    // Delay the semantic result to detect premature release of the turn.
    setTimeout(() => {
      semanticResults.push(event.detail.text);
      eventOrder.push("semantic-result");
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
    }, 20);
  });

  window.addEventListener("knowcraft:assistant-message", event => {
    responses.push(event.detail.text);
    eventOrder.push("assistant-response");
  });
  window.addEventListener("knowcraft:assistant-turn-complete", event => {
    completionIds.push(event.detail.requestId);
    eventOrder.push("turn-complete");
  });
  window.addEventListener("knowcraft:assistant-thinking", event => {
    thinkingStates.push(event.detail.thinking);
    if (event.detail.thinking === false) eventOrder.push("thinking-off");
  });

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
    setTimeout,
    clearTimeout,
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
  const expectedCorrection = "Привет, Комплекс, уточни, о чём ты говоришь?";
  const expectedAnswer = "Уточни, пожалуйста, о чём именно ты говоришь: кристалл или скала?";

  const turnCompleted = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Диалог не завершился за 1 секунду")), 1000);
    window.addEventListener("knowcraft:assistant-turn-complete", event => {
      if (event.detail.requestId !== 1) return;
      clearTimeout(timeout);
      resolve();
    });
  });

  window.dispatchEvent(new TestCustomEvent("knowcraft:assistant-query", {
    detail: { text: originalText }
  }));

  await turnCompleted;
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.deepEqual(correctedMessages.map(item => item.text), [expectedCorrection]);
  assert.deepEqual(correctedMessages.map(item => item.corrections), [corrections]);
  assert.deepEqual(correctedMessages.map(item => item.requestId), [1]);
  assert.deepEqual(semanticResults, [expectedCorrection]);
  assert.deepEqual(userTurns, [expectedCorrection]);
  assert.deepEqual(assistantTurns, [expectedAnswer]);
  assert.deepEqual(responses, [expectedAnswer]);
  assert.deepEqual(completionIds, [1]);
  assert.ok(thinkingStates.includes(true));
  assert.equal(thinkingStates.at(-1), false);

  const responseIndex = eventOrder.indexOf("assistant-response");
  const completionIndex = eventOrder.indexOf("turn-complete");
  const finalThinkingOffIndex = eventOrder.lastIndexOf("thinking-off");
  assert.ok(eventOrder.indexOf("semantic-result") < responseIndex);
  assert.ok(responseIndex < completionIndex);
  assert.ok(completionIndex < finalThinkingOffIndex);

  const diagnostic = root.getDiagnosticReport();
  assert.match(diagnostic, /Исправленный текст: Привет, Комплекс/);
  assert.match(diagnostic, /Этап: answered/);
});
