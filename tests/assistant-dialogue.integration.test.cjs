"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

test("Комплекс проводит реальную реплику через корректор, морфологию, парсер, semantic-core и генератор ответа", async () => {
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
      this.type = type;
      this.detail = options.detail || {};
    }
  }

  const projectRoot = path.resolve(__dirname, "..");
  const window = new EventHub();
  const storage = new Map();
  const localStorage = {
    getItem: key => storage.has(key) ? storage.get(key) : null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key)
  };

  // Static resources are read from the checked-out repository. API endpoints
  // deliberately return 404: the test verifies the local dialogue pipeline,
  // not the separately deployed persistence or game backend.
  async function repositoryFetch(input) {
    const url = new URL(String(input), "http://knowcraft.test");
    if (url.pathname.startsWith("/api/")) {
      return {
        ok: false,
        status: 404,
        json: async () => ({}),
        text: async () => ""
      };
    }

    const relativePath = path.join(projectRoot, "app", url.pathname.replace(/^\//, ""));
    if (!relativePath.startsWith(path.join(projectRoot, "app") + path.sep)
      || !fs.existsSync(relativePath)) {
      return {
        ok: false,
        status: 404,
        json: async () => ({}),
        text: async () => ""
      };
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
    createElement: () => ({})
  };
  const quietConsole = { info() {}, warn() {}, error() {}, debug() {} };
  const context = {
    window,
    document,
    localStorage,
    Event: TestEvent,
    CustomEvent: TestCustomEvent,
    fetch: repositoryFetch,
    console: quietConsole,
    crypto: webcrypto,
    performance,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    URL,
    AbortController,
    TextEncoder,
    TextDecoder
  };

  const engineScripts = [
    "compound-query.js",
    "morphology-engine.js",
    "russian-grammar.js",
    "syntax-generator.js",
    "utterance-planner.js",
    "communicative-content-planner.js",
    "typo-correction.js",
    "ontology-loader.js",
    "knowledge-schema.js",
    "semantic-message.js",
    "logic-language.js",
    "confidence.js",
    "keyword-search.js",
    "semantic-search.js",
    "syntax-parser.js",
    "semantic-core.js",
    "intent-dispatcher.js",
    "fact-inference.js",
    "logic-engine.js",
    "fact-realizer.js",
    "conversational-response-generator.js",
    "response-realizer.js",
    "knowledge-service.js",
    "response-planner.js",
    "dialogue-knowledge.js",
    "conversation-memory.js",
    "command-executor.js",
    "gf-rgl-adapter.js"
  ];

  for (const filename of engineScripts) {
    const fullPath = path.join(projectRoot, "app", "static", "assistant", "engine", filename);
    vm.runInNewContext(fs.readFileSync(fullPath, "utf8"), context, {
      filename: "assistant/engine/" + filename
    });
  }

  vm.runInNewContext(
    fs.readFileSync(path.join(projectRoot, "app", "static", "assistant", "assistant.js"), "utf8"),
    context,
    { filename: "assistant.js" }
  );

  const root = window.KnowcraftAssistant;
  await root.gfRglAdapterReady;
  await root.conversationMemory.ready;

  assert.ok(root.morphologyEngine, "загружен настоящий morphologyEngine");
  assert.ok(root.russianGrammar, "загружена настоящая русская грамматика");
  assert.ok(root.gfRglAdapter, "загружен настоящий GF/RGL adapter");
  assert.ok(root.semanticMessage, "загружен настоящий SemanticMessage");
  assert.ok(root.syntaxParser?.parse, "загружен настоящий syntaxParser");
  assert.ok(root.semanticCore?.analyze, "загружен настоящий semantic-core");
  assert.ok(root.utterancePlanner?.realizeCommunicativePlan, "загружен настоящий генератор реплик");

  // Instrument the real parser without replacing its implementation.
  let parserCalls = 0;
  const realParse = root.syntaxParser.parse.bind(root.syntaxParser);
  root.syntaxParser = Object.freeze({
    ...root.syntaxParser,
    parse(...args) {
      parserCalls += 1;
      return realParse(...args);
    }
  });

  // Prove that the active parser can build a complete sentence structure,
  // rather than merely reporting that its module was loaded.
  const parserProbe = await root.semanticCore.analyze("Робот работает.", {
    turnId: "dialogue-test-parser-probe"
  });
  assert.equal(parserProbe.message.syntax.status, "parsed");
  assert.equal(parserProbe.syntax.status, "built");
  assert.ok(parserProbe.syntax.parses.length > 0);
  assert.ok(parserCalls > 0);

  // A vocative name is discourse address, not an unknown argument that should
  // erase an otherwise explicit lexical speech act.
  const addressedGreeting = await root.semanticCore.analyze("Привет, Комплекс!", {
    turnId: "dialogue-test-addressed-greeting"
  });
  assert.equal(addressedGreeting.discourse.speechAct, "Greeting");
  assert.equal(addressedGreeting.discourse.source, "lexical-communicative-act");
  assert.equal(addressedGreeting.discourse.construction, "addressed.interjection");
  assert.equal(addressedGreeting.intent.action, "generate_communicative_response");
  assert.equal(addressedGreeting.intent.certainty.level, "high");

  // Leading wh-words license a question even without a final question mark.
  // The parser and semantic-core must agree on the speech act and its role.
  const unpunctuatedWhQuestion = await root.semanticCore.analyze("Кто работает", {
    turnId: "dialogue-test-unpunctuated-wh-question"
  });
  assert.equal(unpunctuatedWhQuestion.discourse.speechAct, "Question");
  assert.equal(unpunctuatedWhQuestion.discourse.source, "interrogative-lexeme");
  assert.equal(unpunctuatedWhQuestion.discourse.questionWord, "кто");
  assert.equal(unpunctuatedWhQuestion.syntax.status, "built");
  assert.equal(unpunctuatedWhQuestion.syntax.category, "QS");
  assert.ok(unpunctuatedWhQuestion.syntax.roles.some(role => role.role === "wh-subject"));
  assert.equal(unpunctuatedWhQuestion.intent.action, "retrieve_knowledge");
  assert.equal(unpunctuatedWhQuestion.intent.predicate.lemma, "кто");

  // Russian nominal questions omit the copula in the present tense.
  const zeroCopulaIdentityQuestion = await root.semanticCore.analyze("Кто ты?", {
    turnId: "dialogue-test-zero-copula-identity"
  });
  assert.equal(zeroCopulaIdentityQuestion.discourse.speechAct, "Question");
  assert.equal(zeroCopulaIdentityQuestion.syntax.status, "built");
  assert.equal(zeroCopulaIdentityQuestion.syntax.category, "QS");
  assert.ok(zeroCopulaIdentityQuestion.syntax.roles.some(role => role.role === "wh-complement"));
  assert.ok(zeroCopulaIdentityQuestion.syntax.roles.some(role => role.role === "subject"));

  const zeroCopulaLocationQuestion = await root.semanticCore.analyze("Где робот?", {
    turnId: "dialogue-test-zero-copula-location"
  });
  assert.equal(zeroCopulaLocationQuestion.discourse.speechAct, "Question");
  assert.equal(zeroCopulaLocationQuestion.syntax.status, "built");
  assert.equal(zeroCopulaLocationQuestion.syntax.category, "QS");
  assert.ok(zeroCopulaLocationQuestion.syntax.roles.some(role => role.role === "interrogative-adverb"));
  assert.ok(zeroCopulaLocationQuestion.syntax.roles.some(role => role.role === "subject"));

  // Interrogative determiners form part of the questioned subject NP.
  const whDeterminerQuestion = await root.semanticCore.analyze("Какой робот работает?", {
    turnId: "dialogue-test-wh-determiner-subject"
  });
  assert.equal(whDeterminerQuestion.discourse.speechAct, "Question");
  assert.equal(whDeterminerQuestion.syntax.status, "built");
  assert.equal(whDeterminerQuestion.syntax.category, "QS");
  assert.ok(whDeterminerQuestion.syntax.roles.some(role => role.role === "wh-subject"
    && role.headLemma === "робот"));
  assert.ok(whDeterminerQuestion.syntax.roles.some(role => role.role === "predicate"
    && role.lemma === "работать"));
  assert.equal(whDeterminerQuestion.intent.action, "retrieve_knowledge");
  assert.equal(whDeterminerQuestion.intent.predicate.lemma, "какой");

  const correctedMessages = [];
  const semanticAnalyses = [];
  const responses = [];
  const completionIds = [];
  const thinkingStates = [];

  window.addEventListener("knowcraft:assistant-corrected-message", event => {
    correctedMessages.push(event.detail);
  });
  window.addEventListener("knowcraft:assistant-semantic-analysis", event => {
    semanticAnalyses.push(event.detail.analysis);
  });
  window.addEventListener("knowcraft:assistant-message", event => {
    responses.push(event.detail.text);
  });
  window.addEventListener("knowcraft:assistant-turn-complete", event => {
    completionIds.push(event.detail.requestId);
  });
  window.addEventListener("knowcraft:assistant-thinking", event => {
    thinkingStates.push(event.detail.thinking);
  });

  const completed = new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Комплекс не завершил диалоговый ход за 5 секунд")),
      5000
    );
    window.addEventListener("knowcraft:assistant-turn-complete", event => {
      if (event.detail.requestId !== 1) return;
      clearTimeout(timeout);
      resolve();
    });
  });

  window.dispatchEvent(new TestCustomEvent("knowcraft:assistant-query", {
    detail: { text: "приевт" }
  }));

  await completed;
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.equal(correctedMessages.length, 1);
  assert.equal(correctedMessages[0].text, "привет");
  assert.deepEqual(JSON.parse(JSON.stringify(correctedMessages[0].corrections)), [{ from: "приевт", to: "привет" }]);
  assert.equal(correctedMessages[0].requestId, 1);

  assert.equal(semanticAnalyses.length, 1);
  const analysis = semanticAnalyses[0];
  assert.equal(analysis.schema, "knowcraft.semantic-analysis");
  assert.equal(analysis.source.text, "привет");
  assert.equal(analysis.message.schema, "knowcraft.semantic-message");
  assert.equal(analysis.message.source.text, "привет");
  assert.equal(analysis.message.source.provenance.origin, "conversation");
  assert.equal(analysis.message.grammar.runtime, "native-knowcraft");
  assert.equal(analysis.message.syntax.parser.name, "KnowcraftSyntaxParser");
  assert.ok(["parsed", "partial", "unparsed", "unsupported"].includes(analysis.message.syntax.status));
  assert.ok(analysis.lexical.tokens.some(token =>
    token.candidates.some(candidate =>
      candidate.lemma === "привет" && candidate.partOfSpeech === "interjection"
    )
  ));
  assert.equal(analysis.discourse.speechAct, "Greeting");
  assert.equal(analysis.intent.action, "generate_communicative_response");

  assert.equal(responses.length, 1);
  assert.ok(responses[0].trim().length > 0);
  assert.ok(!/не удалось|ошибка|недоступн/iu.test(responses[0]));
  assert.deepEqual(completionIds, [1]);
  assert.ok(thinkingStates.includes(true));
  assert.equal(thinkingStates.at(-1), false);

  const dialogue = root.conversationMemory.getContext();
  assert.equal(dialogue.lastUserMessage, "привет");
  assert.equal(dialogue.lastAssistant?.text, responses[0]);
  assert.equal(root.getDiagnosticReport().includes("Этап: answered"), true);
});
