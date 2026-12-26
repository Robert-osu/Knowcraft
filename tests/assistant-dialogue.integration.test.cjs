"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

test("Комплекс проводит последовательный диалог обычного игрока через полный языковой и ответный конвейер", async () => {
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

  const projectRoot = path.resolve(__dirname, "..");
  const window = new EventHub();
  // The browser runtime schedules background learning through window timers.
  // Mirror the browser surface explicitly; VM globals do not populate window.
  window.setTimeout = setTimeout;
  window.clearTimeout = clearTimeout;
  // Browser code reads the secure random source from window.crypto. Exposing
  // crypto only on the VM global leaves window.crypto undefined and makes
  // ordinary knowledge turns fail while creating their argumentation thread.
  window.crypto = webcrypto;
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
    removeEventListener() {},
    createElement: () => ({})
  };
  const capturedErrors = [];
  const quietConsole = {
    info() {}, warn() {}, debug() {},
    error(...args) { capturedErrors.push(args.map(value =>
      value instanceof Error ? (value.stack || value.message) : String(value)
    ).join(" ")); }
  };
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

  // The module registry is the single source of script order. Keep this
  // integration harness aligned with the actual runtime dependency graph.
  const registryPath = path.join(projectRoot, "app", "static", "assistant", "assistant-module-registry.js");
  const registrySource = fs.readFileSync(registryPath, "utf8");
  const engineScripts = [...registrySource.matchAll(
    /\["[^"]+",\s*"engine\/([^"]+?)(?:\?v=[^"]+)?",\s*"[^"]+"\]/g
  )].map(([, filename]) => filename).filter(filename => filename !== "work-scheduler.js");
  assert.ok(engineScripts.includes("morphology-lexicon.js"));
  for (const filename of engineScripts) {
    const fullPath = path.join(projectRoot, "app", "static", "assistant", "engine", filename);
    try {
      vm.runInNewContext(fs.readFileSync(fullPath, "utf8"), context, {
        filename: "assistant/engine/" + filename
      });
    } catch (error) {
      error.message = "Failed to load assistant engine module " + filename + ": " + error.message;
      throw error;
    }
  }

  vm.runInNewContext(
    fs.readFileSync(path.join(projectRoot, "app", "static", "assistant", "assistant.js"), "utf8"),
    context,
    { filename: "assistant.js" }
  );

  const root = window.KnowcraftAssistant;
  const planResponse = (result, options = {}) => root.responsePlanner.plan(result, options);
  await root.gfRglAdapterReady;
  await root.conversationMemory.ready;

  const lighthouseAnalysis = await root.semanticCore.analyze("знаешь о маяке", {
    isolatedKnowledgeAnalysis: true,
    includeLattice: false
  });
  assert.equal(lighthouseAnalysis.syntax.status, "built");
  assert.ok(lighthouseAnalysis.semanticRoles.some(role =>
    role.role === "topic" && role.lemma === "маяк"
  ), "governed PP arguments must survive as semantic topic roles");
  // Preloaded unverified facts remain usable as structured content; they do
  // not require the dialogue-claim consent flow or reuse entry.answer.

  const lighthouseKnowledge = await root.knowledgeService.loadKnowledge();
  const lighthouseResult = await root.knowledgeService.findAnswer("знаешь о маяке", lighthouseKnowledge, {
    semanticAnalysis: lighthouseAnalysis,
    deferRealization: true
  });
  assert.equal(lighthouseResult?.entry?.id, "concept-lighthouse",
    "an exact semantic topic must retrieve its matching preloaded entry");
  assert.equal(lighthouseResult.knowledgeAnswer.text, "",
    "retrieval must return structured content, never a prepared answer sentence");
  assert.equal(lighthouseResult.knowledgeAnswer.epistemicStatus, "unverified");
  assert.equal(lighthouseResult.knowledgeAnswer.answerPlan.type, "unverified-entry");
  const lighthouseRegistry = root.knowledgeSchema.buildRegistry({
    entries: [lighthouseResult.entry]
  });
  assert.equal(lighthouseRegistry.statements.some(item => item.type === "answer_statement"), false,
    "entry.answer must never be promoted into the semantic knowledge registry");
  assert.ok(lighthouseRegistry.facts.some(item => item.id === "concept-lighthouse:facts:kind"),
    "structured kind must remain available as a sourced fact");
  const lighthouseContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    lighthouseAnalysis, {}, lighthouseResult
  );
  assert.equal(lighthouseContentPlan.content.kind, "unverified-entry-typed-facts");
  assert.equal(lighthouseContentPlan.grounding.status, "unverified");
  const lighthouseDecision = planResponse(lighthouseResult, {
    communicativePlan: lighthouseContentPlan
  });
  assert.equal(lighthouseDecision.decision, "realize",
    "unverified status must not block realization of structured, sourced facts");
  const lighthouseRealization = await root.knowledgeService.realizePlannedAnswer(
    lighthouseResult, "знаешь о маяке", lighthouseKnowledge, lighthouseContentPlan
  );
  assert.equal(lighthouseRealization?.generationMethod,
    "post-plan-gf-rgl-unverified-entry-fact-realization");
  assert.equal(lighthouseRealization.epistemicStatus, "unverified");
  assert.equal(lighthouseRealization.validation.status, "unverified");
  assert.equal(root.knowledgeService.isAuthorizedRealizedUtterance(lighthouseRealization), true);
  const forgedRealization = {
    ...lighthouseRealization,
    text: "Подготовленный текст вместо генерации.",
    generated: true,
    factProvenance: ["forged-fact"],
    answerPlan: { ...lighthouseRealization.answerPlan, deferredRealization: false },
    validation: { status: "typed-syntax-realized" }
  };
  assert.equal(root.knowledgeService.isAuthorizedRealizedUtterance(forgedRealization), false);
  assert.equal(planResponse({
    ...lighthouseResult, knowledgeAnswer: forgedRealization
  }, { communicativePlan: lighthouseContentPlan }).decision, "knowledge_gap",
  "a forged generated flag and validation object must not authorize delivery");
  const lighthouseFinalDecision = planResponse({
    ...lighthouseResult, knowledgeAnswer: lighthouseRealization
  }, { communicativePlan: lighthouseContentPlan });
  assert.equal(lighthouseFinalDecision.decision, "answer");
  assert.equal(lighthouseFinalDecision.epistemicStatus, "unverified");
  assert.match(lighthouseFinalDecision.answerText, /Маяк/u);

  // Morphology consumes preposition government through the public grammar API.
  // Keep both the canonical preposition and its phonological variant covered.
  assert.deepEqual(
    Array.from(root.russianGrammar.getPrepositionCases("с")),
    ["genitive", "instrumental"]
  );
  assert.deepEqual(
    Array.from(root.russianGrammar.getPrepositionCases("со")),
    ["genitive", "instrumental"]
  );
  // The lexical dictionary registers preposition forms; case government
  // remains exclusively owned by the GF/RGL grammar rules.
  const grammarBackedPrepositions = [
    "благодаря", "согласно", "вопреки", "навстречу", "вокруг", "вдоль",
    "среди", "после", "ради", "посредством", "ввиду", "вследствие",
    "вместо", "взамен", "поперёк", "сверх", "вне", "внутри", "через",
    "про", "из-за", "из-под"
  ];
  for (const surface of ["с", "со", ...grammarBackedPrepositions]) {
    const analyses = await root.morphologyEngine.analyzeWord(surface);
    assert.ok(
      analyses.some(item => item.partOfSpeech === "preposition"),
      `Expected a grammar-backed preposition analysis for "${surface}".`
    );
    assert.ok(
      root.russianGrammar.getPrepositionCases(surface)?.length,
      `Expected GF/RGL-owned case government for "${surface}".`
    );
  }
  const polarQuestion = await root.semanticCore.analyze("знаешь о маяке?");
  assert.equal(polarQuestion.lexical.unknownTokenCount, 0);
  assert.equal(polarQuestion.syntax.status, "built");
  assert.ok(polarQuestion.semanticRoles.some(role => role.role === "subject" && role.implicit && role.lemma === "ты"));
  const lighthouseQuestion = await root.morphologyEngine.analyzeWord("маяк");
  assert.ok(lighthouseQuestion.some(item => item.partOfSpeech === "noun"));

  const knowledgeBase = JSON.parse(fs.readFileSync(
    path.join(projectRoot, "app", "static", "assistant", "knowledge", "knowledge-base.json"),
    "utf8"
  ));
  const assistantEntry = knowledgeBase.entries.find(entry => entry.id === "assistant-role");
  const deferredEntryAnswer = {
    text: "",
    generated: false,
    factProvenance: [assistantEntry.id],
    answerPlan: {
      type: "verified-entry",
      deferredRealization: true,
      sourceEntryId: assistantEntry.id
    },
    validation: { status: "verified" }
  };
  const assistantQuestion = {
    source: { text: "Кто ты?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const assistantContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    assistantQuestion, {}, { entry: assistantEntry, knowledgeAnswer: deferredEntryAnswer }
  );
  assert.equal(assistantContentPlan.content.kind, "verified-entry-typed-facts");
  assert.deepEqual(
    JSON.parse(JSON.stringify(assistantContentPlan.content.selectedFactIds)),
    ["assistant-role:atomicFacts:assistant-role-type"]
  );
  assert.equal(assistantContentPlan.content.thought.status, "fact-grounded");
  assert.equal(assistantContentPlan.content.thought.parts.length, 1);
  assert.ok(assistantContentPlan.content.thought.premises.every(
    premise => premise.sourceChannel === "preloaded-knowledge"
  ), JSON.stringify(assistantContentPlan.content.thought.premises));
  assert.deepEqual(
    JSON.parse(JSON.stringify(assistantContentPlan.content.thought.parts[0].factIds)),
    JSON.parse(JSON.stringify(assistantContentPlan.content.selectedFactIds))
  );
  const atomicPartRealizations = await Promise.all(
    assistantContentPlan.content.thought.parts.map(part =>
      root.utterancePlanner.realizeProposition(part.proposition, assistantContentPlan)
    )
  );
  assert.ok(atomicPartRealizations.every(item => item?.text),
    "каждый атомарный факт должен реализоваться через GF/RGL: "
      + JSON.stringify(atomicPartRealizations));
  const assistantRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: assistantEntry,
    knowledgeAnswer: deferredEntryAnswer
  }, "Кто ты?", knowledgeBase, assistantContentPlan);
  assert.equal(assistantRealization?.generationMethod,
    "post-plan-gf-rgl-verified-entry-fact-realization");
  assert.match(assistantRealization.text, /виртуальный помощник/u);

  const assistantHelpQuestion = {
    source: { text: "Как ты помогаешь освоиться в Knowcraft?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const assistantHelpPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    assistantHelpQuestion, {}, {
      entry: assistantEntry, knowledgeAnswer: deferredEntryAnswer
    }
  );
  assert.equal(assistantHelpPlan.content.answerPlanType, "verified-entry-help");
  const directHelpRealization = await root.utterancePlanner.realizeProposition(
    assistantHelpPlan.content.thought.parts[0].proposition, assistantHelpPlan
  );
  assert.ok(directHelpRealization?.text,
    "typed help action failed: " + JSON.stringify({ errors: capturedErrors.slice(-8) }));
  const assistantHelpRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: assistantEntry,
    knowledgeAnswer: deferredEntryAnswer
  }, "Как ты помогаешь освоиться в Knowcraft?", knowledgeBase, assistantHelpPlan);
  assert.equal(assistantHelpRealization?.generationMethod,
    "post-plan-gf-rgl-verified-entry-fact-realization");
  assert.match(assistantHelpRealization.text, /помогаю/u);
  assert.match(assistantHelpRealization.text, /игрокам/u);
  assert.match(assistantHelpRealization.text, /освоиться/u);

  const broadHelpQuestion = {
    source: { text: "Чем ты можешь помочь новым игрокам?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const broadHelpPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    broadHelpQuestion, {}, {
      entry: assistantEntry, knowledgeAnswer: deferredEntryAnswer
    }
  );
  assert.equal(broadHelpPlan.content.selectedFactIds.length, 3);
  const broadHelpRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: assistantEntry,
    knowledgeAnswer: deferredEntryAnswer
  }, "Чем ты можешь помочь новым игрокам?", knowledgeBase, broadHelpPlan);
  assert.equal(broadHelpRealization?.generationMethod,
    "post-plan-gf-rgl-verified-entry-fact-realization");
  assert.match(broadHelpRealization.text, /освоиться/u);
  assert.match(broadHelpRealization.text, /разобраться/u);
  assert.match(broadHelpRealization.text, /первые шаги/u);


  assert.equal(assistantRealization.validation.status, "verified");
  assert.deepEqual(
    JSON.parse(JSON.stringify(assistantRealization.factProvenance)),
    JSON.parse(JSON.stringify(assistantContentPlan.content.selectedFactIds))
  );

  const nameQuestion = {
    source: { text: "Как тебя зовут?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const nameContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    nameQuestion, {}, { entry: assistantEntry, knowledgeAnswer: deferredEntryAnswer }
  );
  assert.equal(nameContentPlan.content.selectedFactIds[0], "assistant-role:facts:name");
  const nameRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: assistantEntry,
    knowledgeAnswer: deferredEntryAnswer
  }, "Как тебя зовут?", knowledgeBase, nameContentPlan);
  assert.equal(nameRealization?.generationMethod,
    "post-plan-gf-rgl-verified-entry-fact-realization");
  assert.match(nameRealization.text, /Комплекс/u);

  const projectEntry = knowledgeBase.entries.find(entry => entry.id === "project-about");
  const creatorQuestion = {
    source: { text: "Кто создал Knowcraft?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const projectAnswer = {
    text: "",
    generated: false,
    factProvenance: [projectEntry.id],
    answerPlan: {
      type: "verified-entry",
      deferredRealization: true,
      sourceEntryId: projectEntry.id
    },
    validation: { status: "verified" }
  };
  const creatorContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    creatorQuestion, {}, { entry: projectEntry, knowledgeAnswer: projectAnswer }
  );
  assert.equal(creatorContentPlan.content.answerPlanType, "verified-entry-creator");
  const creatorRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: projectEntry,
    knowledgeAnswer: projectAnswer
  }, "Кто создал Knowcraft?", knowledgeBase, creatorContentPlan);
  assert.equal(creatorRealization?.generationMethod,
    "post-plan-gf-rgl-verified-entry-fact-realization");
  assert.match(creatorRealization.text, /Создатель/u);
  assert.match(creatorRealization.text, /Knowcraft/u);
  assert.match(creatorRealization.text, /Majin/u);

  const projectTypeQuestion = {
    source: { text: "Что такое Knowcraft?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const projectTypeContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    projectTypeQuestion, {}, { entry: projectEntry, knowledgeAnswer: projectAnswer }
  );
  assert.equal(projectTypeContentPlan.content.answerPlanType, "verified-entry-atomic-facts");
  const projectTypeRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: projectEntry,
    knowledgeAnswer: projectAnswer
  }, "Что такое Knowcraft?", knowledgeBase, projectTypeContentPlan);
  assert.equal(projectTypeRealization?.generationMethod,
    "post-plan-gf-rgl-verified-entry-fact-realization");
  assert.match(projectTypeRealization.text, /персональный инструмент/u);
  assert.match(projectTypeRealization.text, /обучения/u);
  assert.match(projectTypeRealization.text, /практику/u);

  const sourceKnowledgeA = {
    id: "source-knowledge-a",
    verification: { status: "verified" },
    knowledgeParts: [{ status: "known", text: "Игровой цикл состоит из исследования мира." }]
  };
  const sourceKnowledgeB = {
    id: "source-knowledge-b",
    verification: { status: "verified" },
    knowledgeParts: [{ status: "known", text: "Ресурсы используются для развития робота." }]
  };
  const sourceKnowledgeIndex = {
    id: "source-knowledge-index",
    verification: { status: "unverified" },
    knowledgeSources: [sourceKnowledgeA.id, sourceKnowledgeB.id],
    knowledgeSourceQuestions: ["Расскажи об игровом цикле."]
  };
  const sourceKnowledge = {
    entries: [sourceKnowledgeIndex, sourceKnowledgeA, sourceKnowledgeB]
  };
  const sourceKnowledgeQuestionText = "Расскажи об игровом цикле.";
  assert.equal(root.factRealizer.buildKnowledgePartsAnswer, undefined,
    "prepared knowledge-parts prose must not be exposed as an answer builder");
  const preparedSourceKnowledgeAnswer = {
    text: sourceKnowledgeA.knowledgeParts[0].text + " " + sourceKnowledgeB.knowledgeParts[0].text,
    generated: true,
    generationMethod: "legacy-prepared-source-prose",
    questionType: "knowledge-parts",
    sourceEntryId: sourceKnowledgeIndex.id,
    answerPlan: {
      type: "verified-source-knowledge-parts",
      deferredRealization: true,
      status: "verified",
      sourceParts: [
        { sourceEntryId: sourceKnowledgeA.id, partIndex: 0, text: sourceKnowledgeA.knowledgeParts[0].text },
        { sourceEntryId: sourceKnowledgeB.id, partIndex: 0, text: sourceKnowledgeB.knowledgeParts[0].text }
      ]
    },
    factProvenance: [
      sourceKnowledgeA.id + ":knowledgeParts:0",
      sourceKnowledgeB.id + ":knowledgeParts:0"
    ],
    validation: { status: "verified", valid: true },
    epistemicStatus: "verified"
  };
  const sourceKnowledgeAnalysis = {
    source: { text: sourceKnowledgeQuestionText },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const sourceKnowledgePlan = root.communicativeContentPlanner.planKnowledgeResponse(
    sourceKnowledgeAnalysis, {}, {
      entry: sourceKnowledgeIndex,
      knowledgeAnswer: preparedSourceKnowledgeAnswer
    }
  );
  assert.equal(sourceKnowledgePlan.content.kind, "source-fact-reference-set");
  assert.equal(sourceKnowledgePlan.content.thought.parts.length, 0,
    "knowledgeParts.text must not be promoted into ordinary thought propositions");
  assert.ok(sourceKnowledgePlan.content.thought.premises.every(
    premise => premise.sourceChannel === "preloaded-knowledge"
  ));
  const directSourceKnowledgeRealization = await root.utterancePlanner.realizeCommunicativePlan(
    sourceKnowledgePlan
  );
  assert.equal(directSourceKnowledgeRealization, null,
    "ordinary proposition realization must reject source text");
  const sourceKnowledgeRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: sourceKnowledgeIndex,
    knowledgeAnswer: preparedSourceKnowledgeAnswer
  }, sourceKnowledgeQuestionText, sourceKnowledge, sourceKnowledgePlan);
  assert.equal(sourceKnowledgeRealization, null,
    "the knowledge route must not preserve prepared source prose as an answer");




  const propertyEntry = {
    id: "unverified-property-entry",
    verification: { status: "unverified" },
    facts: {
      name: "Knowcraft",
      subject: "Knowcraft",
      properties: { purpose: "обучение и развитие через практику" },
      propertyMetadata: {
        purpose: { label: "Назначение", aliases: ["для чего нужен проект", "назначение проекта"] }
      }
    }
  };
  const propertyQuestion = {
    source: { text: "Для чего нужен проект?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const propertyAnswer = {
    text: "",
    generated: false,
    factProvenance: [propertyEntry.id],
    answerPlan: {
      type: "unverified-entry",
      deferredRealization: true,
      sourceEntryId: propertyEntry.id
    },
    validation: { status: "unverified" },
    epistemicStatus: "unverified"
  };
  const propertyContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    propertyQuestion, {}, { entry: propertyEntry, knowledgeAnswer: propertyAnswer }
  );
  assert.equal(propertyContentPlan.content.answerPlanType, "structured-entry-property");
  assert.deepEqual(
    JSON.parse(JSON.stringify(propertyContentPlan.content.selectedFactIds)),
    ["unverified-property-entry:properties:purpose"]
  );
  const propertyRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: propertyEntry, knowledgeAnswer: propertyAnswer
  }, "Для чего нужен проект?", { entries: [propertyEntry] }, propertyContentPlan);
  assert.equal(propertyRealization?.epistemicStatus, "unverified");
  assert.equal(propertyRealization?.validation.status, "unverified");
  assert.equal(propertyRealization?.generationMethod,
    "post-plan-gf-rgl-unverified-entry-fact-realization");
  assert.match(propertyRealization?.text || "", /Назначение/u);
  assert.match(propertyRealization?.text || "", /обучение и развитие через практику/u);
  assert.equal(root.knowledgeService.isAuthorizedRealizedUtterance(propertyRealization), true);

  const numericPropertyEntry = {
    id: "unverified-numeric-property-entry",
    verification: { status: "unverified" },
    facts: {
      name: "игровой мир",
      properties: { local_map_radius_cells: 16 },
      propertyMetadata: {
        local_map_radius_cells: {
          label: "Радиус локальной карты",
          unit: "клеток",
          aliases: ["радиус локальной карты", "на каком расстоянии видна карта"]
        }
      }
    }
  };
  const numericPropertyQuestion = {
    source: { text: "Какой радиус локальной карты?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const numericPropertyAnswer = {
    text: "",
    generated: false,
    factProvenance: [numericPropertyEntry.id],
    answerPlan: {
      type: "unverified-entry",
      deferredRealization: true,
      sourceEntryId: numericPropertyEntry.id
    },
    validation: { status: "unverified" },
    epistemicStatus: "unverified"
  };
  const numericPropertyPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    numericPropertyQuestion, {}, {
      entry: numericPropertyEntry, knowledgeAnswer: numericPropertyAnswer
    }
  );
  assert.equal(numericPropertyPlan.content.answerPlanType, "structured-entry-numeric-property");
  const numericPropertyRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: numericPropertyEntry, knowledgeAnswer: numericPropertyAnswer
  }, "Какой радиус локальной карты?", { entries: [numericPropertyEntry] }, numericPropertyPlan);
  assert.equal(numericPropertyRealization?.epistemicStatus, "unverified");
  assert.match(numericPropertyRealization?.text || "", /Радиус локальной карты/u);
  assert.match(numericPropertyRealization?.text || "", /16/u);
  assert.match(numericPropertyRealization?.text || "", /клеток/u);
  assert.equal(root.knowledgeService.isAuthorizedRealizedUtterance(numericPropertyRealization), true);

  const countEntry = {
    id: "crystal-count-entry",
    verification: { status: "verified" },
    facts: {
      name: "кристалл",
      grammar: { lemma: "кристалл" },
      numericProperties: {
        count: { key: "count", value: 3, measure: "count" }
      }
    }
  };
  const countQuestion = {
    source: { text: "Сколько кристаллов?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const countAnswer = {
    text: "",
    generated: false,
    factProvenance: [countEntry.id],
    answerPlan: {
      type: "verified-entry",
      deferredRealization: true,
      sourceEntryId: countEntry.id
    },
    validation: { status: "verified" }
  };
  const countContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    countQuestion, {}, { entry: countEntry, knowledgeAnswer: countAnswer }
  );
  assert.equal(countContentPlan.content.answerPlanType, "verified-entry-count");
  assert.deepEqual(
    JSON.parse(JSON.stringify(countContentPlan.content.selectedFactIds)),
    ["crystal-count-entry:numericProperties:count"]
  );
  const countRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: countEntry,
    knowledgeAnswer: countAnswer
  }, "Сколько кристаллов?", { entries: [countEntry] }, countContentPlan);
  assert.equal(countRealization?.generationMethod,
    "post-plan-gf-rgl-verified-entry-fact-realization");
  assert.match(countRealization.text, /Три кристалла/u);
  assert.match(countRealization.text, /кристалл/u);
  assert.equal(countRealization.validation.status, "verified");

  const measurementEntry = {
    id: "robot-measurement-entry",
    verification: { status: "verified" },
    facts: {
      name: "робот",
      numericProperties: {
        power: { key: "power", value: 1.25, label: "Мощность", unit: "кВт" }
      }
    }
  };
  const measurementQuestion = {
    source: { text: "Какая мощность?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const measurementAnswer = {
    text: "",
    generated: false,
    factProvenance: [measurementEntry.id],
    answerPlan: {
      type: "verified-entry",
      deferredRealization: true,
      sourceEntryId: measurementEntry.id
    },
    validation: { status: "verified" }
  };
  const measurementContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    measurementQuestion, {}, {
      entry: measurementEntry, knowledgeAnswer: measurementAnswer
    }
  );
  assert.equal(measurementContentPlan.content.answerPlanType, "verified-entry-measurement");
  const measurementRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: measurementEntry,
    knowledgeAnswer: measurementAnswer
  }, "Какая мощность?", { entries: [measurementEntry] }, measurementContentPlan);
  assert.equal(measurementRealization?.generationMethod,
    "post-plan-gf-rgl-verified-entry-fact-realization");
  assert.match(measurementRealization.text, /Мощность/u);
  assert.match(measurementRealization.text, /1,25/u);
  assert.match(measurementRealization.text, /кВт/u);

  const derivedMeasurementEntry = {
    id: "robot-derived-measurement-entry",
    verification: { status: "verified" },
    facts: {
      name: "робот",
      numericProperties: {
        base: { key: "base", value: 2, label: "Базовое значение" },
        extra: { key: "extra", value: 3, label: "Добавочное значение" }
      },
      derivedProperties: {
        total: {
          key: "total",
          label: "Общий объём",
          formula: "sum",
          inputs: ["base", "extra"],
          unit: "ед."
        }
      }
    }
  };
  const derivedMeasurementQuestion = {
    source: { text: "Каков общий объём?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const derivedMeasurementAnswer = {
    text: "",
    generated: false,
    factProvenance: [derivedMeasurementEntry.id],
    answerPlan: {
      type: "verified-entry",
      deferredRealization: true,
      sourceEntryId: derivedMeasurementEntry.id
    },
    validation: { status: "verified" }
  };
  const derivedMeasurementPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    derivedMeasurementQuestion, {}, {
      entry: derivedMeasurementEntry, knowledgeAnswer: derivedMeasurementAnswer
    }
  );
  assert.equal(derivedMeasurementPlan.content.answerPlanType,
    "verified-entry-derived-measurement");
  assert.equal(derivedMeasurementPlan.content.selectedFactIds.length, 4,
    JSON.stringify(derivedMeasurementPlan.content.selectedFactIds));
  assert.deepEqual(
    JSON.parse(JSON.stringify(derivedMeasurementPlan.content.selectedFactIds)),
    [
      "robot-derived-measurement-entry:derived:total",
      "robot-derived-measurement-entry:derivedProperties:total",
      "robot-derived-measurement-entry:numericProperties:base",
      "robot-derived-measurement-entry:numericProperties:extra"
    ]
  );
  assert.equal(derivedMeasurementPlan.grounding.status, "derived");
  assert.equal(derivedMeasurementPlan.contextPolicy.mayPresentAsFact, false);
  assert.ok(derivedMeasurementPlan.content.thought.parts.every(
    part => part.epistemicStatus === "inferred"
  ));
  const derivedMeasurementDirect = await root.utterancePlanner.realizeProposition(
    derivedMeasurementPlan.content.thought.parts[0].proposition, derivedMeasurementPlan
  );
  assert.ok(derivedMeasurementDirect?.text,
    "derived measurement proposition failed: " + JSON.stringify(
      derivedMeasurementPlan.content.thought.parts[0].proposition
    ));
  assert.equal(derivedMeasurementPlan.content.thought.inferences[0].status, "derived");
  assert.deepEqual(
    JSON.parse(JSON.stringify(derivedMeasurementPlan.content.thought.inferences[0].basisFactIds)),
    [
      "robot-derived-measurement-entry:numericProperties:base",
      "robot-derived-measurement-entry:numericProperties:extra"
    ]
  );
  const derivedMeasurementRealization = await root.knowledgeService.realizePlannedAnswer({
    entry: derivedMeasurementEntry,
    knowledgeAnswer: derivedMeasurementAnswer
  }, "Каков общий объём?", { entries: [derivedMeasurementEntry] }, derivedMeasurementPlan);
  assert.equal(derivedMeasurementRealization?.epistemicStatus, "derived", capturedErrors.slice(-5).join("\n"));
  assert.equal(derivedMeasurementRealization.validation.status, "derived");
  assert.match(derivedMeasurementRealization.text, /По расчёту/u);
  assert.match(derivedMeasurementRealization.text, /5/u);
  assert.match(derivedMeasurementRealization.text, /общий объём/u);
  const derivedMeasurementDecision = planResponse({
    knowledgeEvidence: { decision: "unknown", reason: "derived-numeric-fact" },
    knowledgeAnswer: derivedMeasurementRealization
  }, { communicativePlan: derivedMeasurementPlan });
  assert.equal(derivedMeasurementDecision.epistemicStatus, "derived");
  assert.equal(derivedMeasurementDecision.epistemicAssessment.requiresUncertaintyFraming, false);
  assert.equal(derivedMeasurementDecision.answerText, derivedMeasurementRealization.text);


  const liveWorldSnapshot = {
    ready: true,
    mapRevision: 77,
    counts: { rocks: 2, crystals: 3 }
  };
  const liveWorldQuestion = {
    source: { text: "Сколько скал и кристаллов сейчас?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const liveWorldAnswer = {
    text: "",
    generated: false,
    factProvenance: ["KnowcraftGameAgent.getVisibleResources"],
    answerPlan: {
      type: "live-world-snapshot",
      deferredRealization: true,
      snapshot: liveWorldSnapshot
    }
  };
  const liveWorldContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    liveWorldQuestion, {}, {
      knowledgeAnswer: liveWorldAnswer,
      knowledgeEvidence: { decision: "answer" }
    }
  );
  assert.equal(liveWorldContentPlan.content.kind, "verified-runtime-snapshot");
  assert.equal(liveWorldContentPlan.content.thought.parts.length, 2);
  assert.equal(liveWorldContentPlan.grounding.status, "runtime-observed");
  assert.ok(liveWorldContentPlan.content.thought.parts.every(
    part => part.epistemicStatus === "observed"
  ));
  assert.ok(liveWorldContentPlan.content.thought.premises.every(
    premise => premise.sourceChannel === "game-data"
  ));
  const liveWorldRealization = await root.knowledgeService.realizePlannedAnswer({
    knowledgeAnswer: liveWorldAnswer
  }, "Сколько скал и кристаллов сейчас?", {}, liveWorldContentPlan);
  assert.equal(liveWorldRealization?.generationMethod,
    "post-plan-gf-rgl-live-world-quantity-realization");
  assert.match(liveWorldRealization.text, /скал/u);
  assert.match(liveWorldRealization.text, /кристалл/u);
  assert.equal(liveWorldRealization.validation.status, "runtime-grounded");
  assert.equal(liveWorldRealization.validation.snapshotRevision, 77);
  const liveWorldResponseDecision = planResponse({
    knowledgeEvidence: { decision: "answer", confidence: 1, reason: "live-runtime-fact" },
    knowledgeAnswer: liveWorldRealization
  }, { communicativePlan: liveWorldContentPlan });
  assert.equal(liveWorldResponseDecision.epistemicStatus, "observed");
  assert.equal(liveWorldResponseDecision.epistemicAssessment.requiresUncertaintyFraming, false);
  assert.equal(liveWorldResponseDecision.answerText, liveWorldRealization.text);

  // An inference without provenance must not be promoted into a hypothesis
  // in either the epistemic assessment or the constructed thought.
  const unsupportedInference = planResponse({
    knowledgeEvidence: { decision: "answer", reason: "locally-supported", confidence: 1 },
    knowledgeAnswer: {
      text: "Результат получен.",
      factProvenance: ["fact-known"],
      knownParts: 1,
      unknownParts: 0,
      answerPlan: {
        conflicts: [{ factIds: ["fact-not-in-provenance"], reason: "unsupported-conflict" }],
        hypotheses: [{
          text: "Это могло произойти из-за сбоя.",
          inferenceType: "abductive",
          basisFactIds: ["fact-not-in-provenance"]
        }]
      }
    }
  });
  assert.equal(unsupportedInference.epistemicAssessment.validHypothesisCount, 0);
  assert.notEqual(unsupportedInference.epistemicStatus, "conflicting",
    "конфликт без подтверждённых ссылок на факты не должен менять эпистемический статус");
  assert.equal(unsupportedInference.decision, "knowledge_gap",
    "unrealized text without a private realization receipt must not be delivered");
  assert.equal(unsupportedInference.answerText, "",
    "raw answer.text must never substitute for semantic realization");
  const unsupportedThought = root.communicativeContentPlanner.planKnowledgeResponse({
    source: { text: "Почему это произошло?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  }, {}, {
    knowledgeAnswer: {
      factProvenance: ["fact-known", "rule-not-in-provenance"],
      answerPlan: {
        conflicts: [{ factIds: ["fact-not-in-provenance"], reason: "unsupported-conflict" }],
        hypotheses: [{
          text: "Это могло произойти из-за сбоя.",
          inferenceType: "abductive",
          basisFactIds: ["fact-known"],
          ruleFactId: "rule-not-in-provenance"
        }]
      }
    }
  });
  assert.ok(unsupportedThought);
  assert.equal(unsupportedThought.content.hypotheses.length, 0);
  assert.equal(unsupportedThought.content.thought.inferences.length, 0,
    "необоснованные гипотезы не должны попадать в мыслительный план");
  assert.equal(unsupportedThought.content.thought.conflicts.length, 0,
    "конфликты без подтверждённых фактов не должны попадать в мыслительный план");
  const groundedThought = root.communicativeContentPlanner.planKnowledgeResponse({
    source: { text: "Почему это произошло?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  }, {}, {
    knowledgeAnswer: {
      factProvenance: ["premise-1", "premise-2", "rule-1"],
      answerPlan: {
        conflicts: [{
          factIds: ["premise-1", "premise-2"],
          values: ["A", "B"],
          reason: "incompatible-values"
        }],
        hypotheses: [{
          text: "Это могло произойти из-за сбоя.",
          inferenceType: "verified-rule-with-unverified-conclusion",
          subjectNodeId: "subject-1",
          predicate: "causes",
          objectNodeId: "object-1",
          proposition: {
            kind: "relation-proposition",
            predicate: "causes",
            subject: { id: "subject-1", name: "причина" },
            object: { id: "object-1", name: "следствие" },
            polarity: "positive",
            factId: "derived-1"
          },
          basisFactIds: ["premise-1", "rule-1"],
          ruleFactId: "rule-1",
          ruleFactVerified: true,
          ruleFactSource: { channel: "preloaded-knowledge", kind: "verified-rule", id: "rule-1" },
          derivedFactId: "derived-1",
          derivationId: "derivation-1",
          verificationPromptId: "prompt-1",
          mechanism: "Правило связывает причину и следствие.",
          scope: "Только для указанного типа процесса.",
          conditions: ["условие A"],
          exceptions: ["исключение B"],
          limitations: ["заключение отдельно не проверено"],
          verificationQuestion: "Есть ли подтверждение?",
          verificationRequirements: ["независимое наблюдение"],
          alternativeGroup: "cause-group"
        }]
      }
    }
  });
  const inference = groundedThought.content.thought.inferences[0];
  assert.equal(inference.status, "hypothesis");
  assert.equal(inference.subjectNodeId, "subject-1");
  assert.equal(inference.predicate, "causes");
  assert.equal(inference.objectNodeId, "object-1");
  assert.equal(inference.proposition.kind, "relation-proposition");
  assert.equal(inference.proposition.factId, "derived-1");
  assert.equal(inference.proposition.predicate, "causes");
  assert.equal(inference.ruleFactId, "rule-1");
  assert.equal(inference.derivedFactId, "derived-1");
  assert.equal(inference.derivationId, "derivation-1");
  assert.equal(inference.verificationPromptId, "prompt-1");
  assert.equal(inference.mechanism, "Правило связывает причину и следствие.");
  assert.deepEqual(JSON.parse(JSON.stringify(inference.conditions)), ["условие A"]);
  assert.deepEqual(JSON.parse(JSON.stringify(inference.exceptions)), ["исключение B"]);
  assert.deepEqual(JSON.parse(JSON.stringify(inference.limitations)), ["заключение отдельно не проверено"]);
  assert.equal(inference.verificationQuestion, "Есть ли подтверждение?");
  assert.deepEqual(JSON.parse(JSON.stringify(inference.verificationRequirements)), ["независимое наблюдение"]);
  assert.equal(inference.alternativeGroup, "cause-group");

  const hypothesisOnlyThought = root.communicativeContentPlanner.planKnowledgeResponse({
    source: { text: "Почему это произошло?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  }, {}, {
    knowledgeAnswer: {
      epistemicStatus: "hypothesis",
      factProvenance: ["premise-1", "rule-1"],
      validation: { status: "verified" },
      answerPlan: {
        type: "grounded-hypotheses",
        hypotheses: [{
          text: "Это могло произойти из-за сбоя.",
          inferenceType: "verified-rule-with-unverified-conclusion",
          subjectNodeId: "subject-1",
          predicate: "causes",
          objectNodeId: "object-1",
          proposition: {
            kind: "relation-proposition",
            predicate: "causes",
            subject: { id: "subject-1", name: "причина" },
            object: { id: "object-1", name: "следствие" },
            polarity: "positive",
            factId: "derived-hypothesis-only"
          },
          derivedFactId: "derived-hypothesis-only",
          basisFactIds: ["premise-1", "rule-1"],
          ruleFactId: "rule-1",
          ruleFactVerified: true,
          ruleFactSource: { channel: "preloaded-knowledge", kind: "verified-rule", id: "rule-1" }
        }]
      }
    }
  });
  assert.equal(hypothesisOnlyThought.grounding.status, "hypothesis-grounded");
  assert.equal(hypothesisOnlyThought.content.thought.status, "epistemic-grounded",
    "мысль с подтверждёнными посылками и гипотезой не должна считаться пустой");
  assert.equal(hypothesisOnlyThought.contextPolicy.mayPresentAsFact, false,
    "подтверждённые посылки не превращают непроверенный вывод в установленный факт");
  assert.ok(hypothesisOnlyThought.content.thought.premises.every(item =>
    item.epistemicStatus === "verified"),
  "посылки гипотезы должны сохранять собственный подтверждённый статус");
  const rulePremise = hypothesisOnlyThought.content.thought.premises
    .find(item => item.factId === "rule-1");
  assert.equal(rulePremise.sourceChannel, "preloaded-knowledge");
  assert.equal(rulePremise.sourceType, "verified-rule");
  assert.equal(rulePremise.sourceId, "rule-1");

  const nestedProofThought = root.communicativeContentPlanner.planKnowledgeResponse({
    source: { text: "Объясни связь." },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  }, {}, {
    knowledgeAnswer: {
      factProvenance: ["fact-cause", "fact-effect", "fact-extra", "causal-link"],
      validation: { status: "verified" },
      answerPlan: {
        type: "logical-proof",
        proofTree: {
          type: "and",
          truth: "true",
          children: [{
            type: "causal",
            truth: "true",
            fact_id: "causal-link",
            fact_evidence: { predicate: "causes", status: "verified" },
            cause: {
              type: "atom", truth: "true", fact_id: "fact-cause",
              evidence: {
                predicate: "influences",
                subject: { id: "weather", name: "погода" },
                object: { id: "rain", name: "дождь" },
                status: "verified"
              }
            },
            effect: {
              type: "atom", truth: "true", fact_id: "fact-effect",
              evidence: {
                predicate: "increases",
                subject: { id: "rain", name: "дождь" },
                object: { id: "soil", name: "влажность почвы" },
                status: "verified"
              }
            }
          }, {
            type: "atom", truth: "true", fact_id: "fact-extra",
            evidence: {
              predicate: "contains",
              subject: { id: "soil", name: "почва" },
              object: { id: "water", name: "вода" },
              status: "verified"
            }
          }]
        }
      }
    }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(
    nestedProofThought.content.thought.relations.map(item => item.kind)
  )), ["conjunction", "cause-effect"],
  "мысль должна сохранять и корневую координацию, и вложенную причинную связь");
  assert.equal(nestedProofThought.content.discoursePlan.relation, "conjunction");
  assert.deepEqual(JSON.parse(JSON.stringify(
    groundedThought.content.discoursePlan.epistemicSegments.map(item => ({
      kind: item.kind, status: item.status, factIds: item.factIds
    }))
  )), [
    { kind: "hypothesis", status: "hypothesis", factIds: ["premise-1", "rule-1"] },
    { kind: "conflicting-evidence", status: "conflicting", factIds: ["premise-1", "premise-2"] }
  ]);

  const independentFactParts = ["fact-one", "fact-two"].map((factId, index) => ({
    id: "part-" + index,
    kind: "grounded-proposition",
    role: index === 0 ? "primary" : "supporting",
    proposition: {
      kind: "relation-proposition",
      predicate: "is_a",
      subject: { text: index === 0 ? "Я" : "Комплекс" },
      object: { text: "виртуальный помощник", grammaticalCase: "nominative" },
      polarity: "positive",
      factId
    },
    factIds: [factId],
    epistemicStatus: "verified"
  }));
  const independentRealization = await root.knowledgeService.realizePlannedAnswer({
    knowledgeAnswer: {
      questionType: "logical-proof",
      answerPlan: { type: "logical-proof", deferredRealization: true, proofTree: null },
      factProvenance: ["fact-one", "fact-two"]
    }
  }, "Что известно?", {}, {
    schema: "knowcraft.communicative-content-plan",
    version: 1,
    content: {
      propositionTree: null,
      thought: { status: "fact-grounded", parts: independentFactParts },
      discoursePlan: {
        segments: independentFactParts.map((part, index) => ({
          partId: part.id, order: index, factIds: part.factIds
        }))
      }
    },
    grounding: { status: "verified", factIds: ["fact-one", "fact-two"] },
    contextPolicy: { mayPresentAsFact: true }
  });
  assert.equal(independentRealization?.generationMethod,
    "post-plan-gf-rgl-independent-thought-realization");
  assert.deepEqual(JSON.parse(JSON.stringify(independentRealization.factProvenance)),
    ["fact-one", "fact-two"]);
  assert.equal(independentRealization.validation.reason,
    "independent-verified-facts-realized-without-asserting-unproven-logical-relations");

  const hypothesisProposition = {
    kind: "relation-proposition",
    predicate: "is_a",
    subject: { id: "assistant", name: "Я" },
    object: { id: "assistant-role", name: "виртуальный помощник" },
    polarity: "positive",
    factId: "derived-hypothesis"
  };
  const deferredHypothesisAnswer = {
    questionType: "grounded-hypotheses",
    epistemicStatus: "hypothesis",
    factProvenance: ["verified-premise", "verified-rule"],
    answerPlan: {
      type: "grounded-hypotheses",
      deferredRealization: true,
      hypotheses: [{
        text: "Я — виртуальный помощник.",
        inferenceType: "verified-rule-with-unverified-conclusion",
        subjectNodeId: "assistant",
        predicate: "is_a",
        objectNodeId: "assistant-role",
        basisFactIds: ["verified-premise", "verified-rule"],
        ruleFactId: "verified-rule",
        ruleFactVerified: true,
        ruleFactSource: { channel: "preloaded-knowledge", kind: "verified-rule", id: "verified-rule" },
        derivedFactId: "derived-hypothesis",
        proposition: hypothesisProposition
      }],
      verification: {
        followUpQuestions: ["Есть ли наблюдение, подтверждающее это?"]
      }
    },
    validation: { status: "verified", checkedAssertions: 2 }
  };
  const deferredHypothesisPlan = {
    schema: "knowcraft.communicative-content-plan",
    version: 1,
    content: {
      epistemicStatus: "hypothesis",
      verification: {
        followUpQuestions: ["Есть ли наблюдение, подтверждающее это?"]
      },
      thought: {
        status: "epistemic-grounded",
        parts: [],
        inferences: [{
          id: "inference-0",
          status: "hypothesis",
          subjectNodeId: "assistant",
          predicate: "is_a",
          objectNodeId: "assistant-role",
          basisFactIds: ["verified-premise", "verified-rule"],
          ruleFactId: "verified-rule",
          ruleFactVerified: true,
          ruleFactSource: { channel: "preloaded-knowledge", kind: "verified-rule", id: "verified-rule" },
          derivedFactId: "derived-hypothesis",
          proposition: hypothesisProposition
        }]
      },
      discoursePlan: {
        epistemicSegments: [{
          id: "inference-0",
          inferenceId: "inference-0",
          kind: "hypothesis",
          factIds: ["verified-premise", "verified-rule"]
        }],
        followUpSegments: [{
          id: "verification-0",
          kind: "verification-question",
          text: "Есть ли наблюдение, подтверждающее это?"
        }]
      }
    },
    grounding: {
      status: "hypothesis-grounded",
      factIds: ["verified-premise", "verified-rule"]
    },
    contextPolicy: {
      mayPresentAsFact: false,
      requiresUncertaintyFraming: true
    }
  };
  const deferredHypothesisDecision = planResponse({
    knowledgeEvidence: { decision: "unknown", reason: "verified-rule-supports-unverified-hypothesis" },
    knowledgeAnswer: deferredHypothesisAnswer
  }, { communicativePlan: deferredHypothesisPlan });
  assert.equal(deferredHypothesisDecision.decision, "realize",
    "обоснованная гипотеза должна переходить к GF/RGL без выдачи вывода за факт");
  const realizedHypothesis = await root.knowledgeService.realizePlannedAnswer({
    knowledgeAnswer: deferredHypothesisAnswer
  }, "Что ты такое?", {}, deferredHypothesisPlan);
  assert.equal(realizedHypothesis?.generationMethod,
    "post-plan-gf-rgl-grounded-hypothesis-realization");
  assert.match(realizedHypothesis.text, /^Возможно,/u);
  assert.match(realizedHypothesis.text, /Есть ли наблюдение, подтверждающее это\?/u);
  assert.equal(realizedHypothesis.validation.verificationQuestion,
    "Есть ли наблюдение, подтверждающее это?");
  assert.equal(realizedHypothesis.epistemicStatus, "hypothesis");
  assert.equal(realizedHypothesis.validation.status, "hypothesis");
  const finalHypothesisResponse = planResponse({
    knowledgeEvidence: { decision: "unknown", reason: "verified-rule-supports-unverified-hypothesis" },
    knowledgeAnswer: realizedHypothesis
  }, { communicativePlan: deferredHypothesisPlan });
  assert.equal(finalHypothesisResponse.decision, "answer");
  assert.equal(finalHypothesisResponse.answerText, realizedHypothesis.text,
    "эпистемическая рамка не должна дублироваться после GF/RGL-реализации");

  const secondAlternativeProposition = {
    ...hypothesisProposition,
    object: { id: "assistant-role-alt", name: "игровой помощник" },
    factId: "derived-hypothesis-alt"
  };
  const alternativeHypothesisPlan = {
    ...deferredHypothesisPlan,
    content: {
      thought: {
        status: "epistemic-grounded",
        parts: [],
        inferences: [
          {
            id: "inference-0", status: "hypothesis",
            basisFactIds: ["verified-premise", "verified-rule"],
            derivedFactId: "derived-hypothesis",
            proposition: hypothesisProposition,
            alternativeGroup: "assistant-role"
          },
          {
            id: "inference-1", status: "hypothesis",
            basisFactIds: ["verified-premise-alt", "verified-rule-alt"],
            derivedFactId: "derived-hypothesis-alt",
            proposition: secondAlternativeProposition,
            alternativeGroup: "assistant-role"
          }
        ]
      },
      discoursePlan: {
        epistemicSegments: [
          { id: "inference-0", inferenceId: "inference-0", kind: "hypothesis",
            factIds: ["verified-premise", "verified-rule"] },
          { id: "inference-1", inferenceId: "inference-1", kind: "hypothesis",
            factIds: ["verified-premise-alt", "verified-rule-alt"] }
        ]
      }
    },
    grounding: {
      status: "hypothesis-grounded",
      factIds: ["verified-premise", "verified-rule", "verified-premise-alt", "verified-rule-alt"]
    }
  };
  const realizedAlternatives = await root.utterancePlanner.realizeCommunicativePlan(
    alternativeHypothesisPlan
  );
  assert.match(realizedAlternatives.text, /^Есть несколько альтернативных гипотез:/u);
  assert.equal(realizedAlternatives.validation.inferenceIds.length, 2);

  const conflictingClaims = [
    {
      factId: "conflict-fact-one",
      source: { channel: "game-data", kind: "observation", id: "observation-1" },
      proposition: {
        kind: "relation-proposition", predicate: "is_a",
        subject: { id: "assistant", name: "Я" },
        object: { id: "virtual-assistant", name: "виртуальный помощник" },
        polarity: "positive", factId: "conflict-fact-one"
      }
    },
    {
      factId: "conflict-fact-two",
      source: { channel: "preloaded-knowledge", kind: "verified-fact", id: "preloaded-fact-2" },
      proposition: {
        kind: "relation-proposition", predicate: "is_a",
        subject: { id: "assistant", name: "Я" },
        object: { id: "game-assistant", name: "игровой помощник" },
        polarity: "positive", factId: "conflict-fact-two"
      }
    }
  ];
  const conflictAnswer = {
    text: "",
    generated: true,
    questionType: "conflicting-evidence",
    epistemicStatus: "conflicting",
    factProvenance: ["conflict-fact-one", "conflict-fact-two"],
    answerPlan: {
      type: "conflicting-evidence",
      deferredRealization: true,
      conflicts: [{
        id: "conflict-0",
        subjectNodeId: "assistant",
        predicate: "is_a",
        factIds: ["conflict-fact-one", "conflict-fact-two"],
        values: ["виртуальный помощник", "игровой помощник"],
        claims: conflictingClaims
      }]
    },
    validation: { status: "conflicted" }
  };
  const conflictAnalysis = {
    source: { text: "Кто такой Комплекс?" },
    discourse: { speechAct: "Question" },
    intent: { action: "retrieve_knowledge" }
  };
  const conflictPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    conflictAnalysis, {}, { knowledgeAnswer: conflictAnswer }
  );
  assert.equal(conflictPlan.grounding.status, "conflicted");
  assert.equal(conflictPlan.contextPolicy.mayPresentAsFact, false);
  assert.equal(conflictPlan.content.thought.premises
    .find(item => item.factId === "conflict-fact-one").source.channel, "game-data");
  assert.equal(conflictPlan.content.thought.premises
    .find(item => item.factId === "conflict-fact-two").source.channel, "preloaded-knowledge");
  assert.equal(conflictPlan.content.thought.premises
    .find(item => item.factId === "conflict-fact-one").sourceChannel, "game-data");
  assert.equal(conflictPlan.content.thought.premises
    .find(item => item.factId === "conflict-fact-two").sourceChannel, "preloaded-knowledge");
  const conflictDecision = planResponse({
    knowledgeEvidence: { decision: "unknown", reason: "conflicting-verified-graph-facts" },
    knowledgeAnswer: conflictAnswer
  }, { communicativePlan: conflictPlan });
  assert.equal(conflictDecision.decision, "realize");
  const realizedConflict = await root.knowledgeService.realizePlannedAnswer({
    knowledgeAnswer: conflictAnswer
  }, "Кто такой Комплекс?", {}, conflictPlan);
  assert.equal(realizedConflict?.generationMethod,
    "post-plan-gf-rgl-grounded-conflict-realization");
  assert.match(realizedConflict.text, /^Есть противоречивые сведения:/u);
  assert.equal(realizedConflict.epistemicStatus, "conflicting");
  assert.equal(realizedConflict.validation.status, "conflicted");
  assert.deepEqual(JSON.parse(JSON.stringify(realizedConflict.factProvenance)),
    ["conflict-fact-one", "conflict-fact-two"]);
  const finalConflictResponse = planResponse({
    knowledgeEvidence: { decision: "unknown", reason: "conflicting-verified-graph-facts" },
    knowledgeAnswer: realizedConflict
  }, { communicativePlan: conflictPlan });
  assert.equal(finalConflictResponse.decision, "answer");
  assert.equal(finalConflictResponse.answerText, realizedConflict.text,
    "сообщение о конфликте не должно получать повторную рамку");



  // Observe real retrieval results without replacing the production service.
  // Its frozen own methods are non-writable, so an object inheriting from it
  // cannot shadow findAnswer. Build a separate delegating facade instead.
  const retrievalResults = [];
  const originalKnowledgeService = root.knowledgeService;
  const observedKnowledgeService = Object.create(null);
  for (const key of Reflect.ownKeys(originalKnowledgeService)) {
    const descriptor = Object.getOwnPropertyDescriptor(originalKnowledgeService, key);
    if (!descriptor || !("value" in descriptor)) continue;
    const method = descriptor.value;
    if (typeof method !== "function") {
      Object.defineProperty(observedKnowledgeService, key, {
        configurable: true,
        enumerable: descriptor.enumerable,
        writable: true,
        value: method
      });
      continue;
    }
    Object.defineProperty(observedKnowledgeService, key, {
      configurable: true,
      enumerable: descriptor.enumerable,
      writable: true,
      value: key === "findAnswer"
        ? async (...args) => {
          const result = await method.apply(originalKnowledgeService, args);
          retrievalResults.push(result);
          return result;
        }
        : method.bind(originalKnowledgeService)
    });
  }
  root.knowledgeService = observedKnowledgeService;

  assert.ok(root.morphologyEngine, "загружен настоящий morphologyEngine");
  assert.ok(root.russianGrammar, "загружена настоящая русская грамматика");
  assert.ok(root.gfRglAdapter, "загружен настоящий GF/RGL adapter");
  assert.ok(root.semanticMessage, "загружен настоящий SemanticMessage");
  assert.ok(root.syntaxParser?.parse, "загружен настоящий syntaxParser");
  assert.ok(root.semanticCore?.analyze, "загружен настоящий semantic-core");
  assert.ok(root.utterancePlanner?.realizeCommunicativePlan, "загружен настоящий генератор реплик");

  // Instrument the real parser without replacing its implementation.
  let parserCalls = 0;
  let lastParserObservation = null;
  const realParse = root.syntaxParser.parse.bind(root.syntaxParser);
  root.syntaxParser = Object.freeze({
    ...root.syntaxParser,
    async parse(...args) {
      parserCalls += 1;
      const result = await realParse(...args);
      lastParserObservation = {
        tokens: args[0]?.tokens?.map(token => ({ surface: token.surface, normalized: token.normalized,
          candidates: token.candidates?.map(candidate => ({ lemma: candidate.lemma,
            partOfSpeech: candidate.partOfSpeech, features: candidate.features })) })),
        result: { status: result?.status, diagnostics: result?.diagnostics,
          parses: result?.parses?.map(item => ({ id: item.id, roles: item.roles,
            consumedTokenIndexes: item.consumedTokenIndexes, unconsumedTokenIndexes: item.unconsumedTokenIndexes })) }
      };
      return result;
    }
  });

  // Prove that the active parser can build a complete sentence structure,
  // rather than merely reporting that its module was loaded.
  const parserProbe = await root.semanticCore.analyze("Робот работает.", {
    turnId: "dialogue-test-parser-probe"
  });
  assert.equal(parserProbe.message.syntax.status, "built");
  assert.equal(parserProbe.syntax.status, "built");
  assert.ok(parserProbe.syntax.parses.length > 0);
  assert.ok(parserCalls > 0);

  const doingMorphologyProbe = await root.morphologyEngine.analyzeWord("делаешь");
  const doingValencyProbe = await root.russianGrammar.getVerb("делать");
  const doingQuestionProbe = await root.semanticCore.analyze("Что ты делаешь?", {
    turnId: "dialogue-test-doing-question"
  });
  assert.ok(doingMorphologyProbe.some(item => item.lemma === "делать"
    && item.partOfSpeech === "verb" && item.features?.tense === "present"
    && item.features?.person === 2 && item.features?.number === "singular"),
  "форма «делаешь» должна иметь морфологический разбор: " + JSON.stringify(doingMorphologyProbe));
  assert.equal(doingValencyProbe?.category, "V2",
    "«делать» должно иметь переходную валентность: " + JSON.stringify(doingValencyProbe));
  assert.equal(doingQuestionProbe.syntax.status, "built",
    "вопрос с вынесенным объектом «что» должен разбираться: " + JSON.stringify({
      lexical: doingQuestionProbe.lexical?.tokens,
      syntax: doingQuestionProbe.syntax,
      parser: lastParserObservation
    }));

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
      15000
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

  // Continue the same real dialogue instead of treating one successful greeting
  // as proof that ordinary conversation works. Each exchange enters through
  // assistant-query and must pass correction, semantic-core, response routing,
  // memory and turn completion again.
  async function exchange(text, expectedRequestId) {
    const finished = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        window.removeEventListener("knowcraft:assistant-turn-complete", onComplete);
        reject(new Error("Комплекс не завершил реплику «" + text + "» за 5 секунд"));
      }, 15000);
      function onComplete(event) {
        if (event.detail.requestId !== expectedRequestId) return;
        clearTimeout(timeout);
        window.removeEventListener("knowcraft:assistant-turn-complete", onComplete);
        resolve();
      }
      window.addEventListener("knowcraft:assistant-turn-complete", onComplete);
    });
    const previousAnalysisCount = semanticAnalyses.length;
    const previousResponseCount = responses.length;
    const previousCorrectedCount = correctedMessages.length;
    const previousParserCalls = parserCalls;
    const previousRetrievalCount = retrievalResults.length;
    const previousAssistantResponse = root.conversationMemory.getContext().lastAssistant?.text || null;
    window.dispatchEvent(new TestCustomEvent("knowcraft:assistant-query", {
      detail: { text }
    }));
    await finished;
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(semanticAnalyses.length, previousAnalysisCount + 1,
      "каждая реплика должна пройти semantic-core ровно один раз");
    assert.equal(correctedMessages.length, previousCorrectedCount + 1,
      "каждая реплика должна пройти корректор ровно один раз");
    assert.equal(semanticAnalyses.at(-1).source.text, correctedMessages.at(-1).text,
      "semantic-core должен получить только исправленный текст");
    assert.ok(parserCalls > previousParserCalls,
      "каждая реплика должна пройти настоящий синтаксический парсер");
    const latestRetrieval = retrievalResults.at(-1);
    let realizationDiagnostics = null;
    if (responses.length !== previousResponseCount + 1) {
      realizationDiagnostics = {
        directFactAnswer: latestRetrieval?.entry
          ? await root.factRealizer.buildFactAnswer(text, latestRetrieval.entry, latestRetrieval)
          : null,
        simpleRelation: await root.utterancePlanner.realizeRelation({
          predicate: "is_a", subject: { text: "Я" },
          object: { text: "виртуальный помощник", grammaticalCase: "nominative" },
          punctuation: "."
        }),
        fullRelation: await root.utterancePlanner.realizeRelation({
          predicate: "is_a", subject: { text: "Я" },
          object: { text: "виртуальный помощник проекта Knowcraft", grammaticalCase: "nominative" },
          punctuation: "."
        })
      };
    }
    assert.equal(responses.length, previousResponseCount + 1,
      "на каждую реплику должен приходиться один ответ Комплекса; диагностика: "
        + root.getDiagnosticReport() + "; retrieval: " + JSON.stringify({
          entryId: latestRetrieval?.entry?.id || null,
          method: latestRetrieval?.method || null,
          knowledgeEvidence: latestRetrieval?.knowledgeEvidence || null,
          knowledgeAnswer: latestRetrieval?.knowledgeAnswer ? {
            text: latestRetrieval.knowledgeAnswer.text,
            questionType: latestRetrieval.knowledgeAnswer.questionType,
            generationMethod: latestRetrieval.knowledgeAnswer.generationMethod,
            answerPlan: latestRetrieval.knowledgeAnswer.answerPlan
          } : null,
          intent: semanticAnalyses.at(-1)?.intent || null,
          realizationDiagnostics
        }));
    assert.equal(completionIds.at(-1), expectedRequestId);
    assert.ok(responses.at(-1).trim().length > 0);
    assert.equal(thinkingStates.at(-1), false,
      "индикатор обработки должен выключаться после каждого хода");
    const memoryAfterTurn = root.conversationMemory.getContext();
    assert.equal(memoryAfterTurn.lastUserMessage, correctedMessages.at(-1).text,
      "последняя реплика игрока должна попасть в память диалога");
    if (previousAssistantResponse) {
      assert.ok(memoryAfterTurn.recent.some(turn =>
        turn.role === "assistant" && turn.text === previousAssistantResponse
      ), "предыдущий ответ Комплекса должен сохраняться к следующему ходу");
    }
    assert.equal(memoryAfterTurn.lastAssistant?.text, responses.at(-1),
      "новый ответ Комплекса должен стать последним ходом памяти");
    return {
      analysis: semanticAnalyses.at(-1),
      response: responses.at(-1),
      corrected: correctedMessages.at(-1),
      retrieval: retrievalResults.at(-1) || null,
      retrievalCallCount: retrievalResults.length - previousRetrievalCount,
      diagnostic: root.getDiagnosticReport()
    };
  }

  // One ordinary player's onboarding conversation. Every next question follows
  // naturally from the previous answer; the previous assistant turn must remain
  // in conversation memory while the next real query is being processed.
  const roleQuestion = await exchange("Что ты делаешь?", 2);
  assert.equal(roleQuestion.corrected.text, "Что ты делаешь?",
    "корректор не должен заменять грамматически допустимое слово другой лексемой без явного фразового основания");
  assert.equal(roleQuestion.corrected.corrections.length, 0,
    "корректор не должен регистрировать исправления для корректного вопроса");
  const retrievedEntryId = result => result.retrieval?.entry?.id
    || result.retrieval?.knowledgeAnswer?.answerPlan?.sourceEntryId
    || null;
  assert.equal(roleQuestion.analysis.discourse.speechAct, "Question");
  assert.equal(roleQuestion.analysis.intent.action, "retrieve_knowledge");
  assert.equal(retrievedEntryId(roleQuestion), "assistant-role", JSON.stringify({
    retrievalCallCount: roleQuestion.retrievalCallCount,
    retrieval: roleQuestion.retrieval ? {
      method: roleQuestion.retrieval.method || null,
      entryId: roleQuestion.retrieval.entry?.id || null,
      knowledgeAnswer: roleQuestion.retrieval.knowledgeAnswer || null,
      knowledgeEvidence: roleQuestion.retrieval.knowledgeEvidence || null
    } : null,
    actionOutcomes: roleQuestion.analysis.message?.outcomes?.actions || [],
    diagnostic: roleQuestion.diagnostic
  }, null, 2));
  assert.equal(roleQuestion.retrieval?.knowledgeEvidence?.decision, "answer");
  assert.ok(roleQuestion.response.trim().length > 0);

  const onboardingQuestion = await exchange("А как ты помогаешь освоиться в Knowcraft?", 3);
  assert.equal(onboardingQuestion.analysis.discourse.speechAct, "Question");
  assert.equal(onboardingQuestion.analysis.intent.action, "retrieve_knowledge");
  assert.equal(retrievedEntryId(onboardingQuestion), "assistant-role");
  assert.equal(onboardingQuestion.retrieval?.knowledgeEvidence?.decision, "answer");

  const firstStepQuestion = await exchange("С чего начать?", 4);
  assert.equal(firstStepQuestion.analysis.discourse.speechAct, "Question");
  assert.equal(firstStepQuestion.analysis.intent.action, "retrieve_knowledge");
  assert.equal(retrievedEntryId(firstStepQuestion), "player-capabilities");
  assert.equal(firstStepQuestion.analysis.lexical.tokens.filter(token => token.unknown).length, 0,
    "предлог «с» и инфинитив «начать» должны распознаваться до поиска знаний");
  assert.ok(firstStepQuestion.analysis.lexical.tokens.some(token => token.normalized === "с"
    && token.candidates.some(candidate => candidate.partOfSpeech === "preposition")));
  assert.ok(firstStepQuestion.analysis.lexical.tokens.some(token => token.normalized === "начать"
    && token.candidates.some(candidate => candidate.partOfSpeech === "verb"
      && candidate.features?.form === "infinitive")));
  assert.match(firstStepQuestion.response, /сканир|территор|нажми E/iu,
    capturedErrors.slice(-5).join("\\n"));

  // The player follows the concrete suggestion from the previous answer.
  const scanQuestion = await exchange("Как сканировать территорию?", 5);
  assert.equal(scanQuestion.analysis.discourse.speechAct, "Question");
  assert.equal(scanQuestion.analysis.intent.action, "retrieve_knowledge");
  assert.equal(retrievedEntryId(scanQuestion), "scan");
  assert.equal(scanQuestion.retrieval?.knowledgeEvidence?.decision, "answer");

  const miningQuestion = await exchange("Как добывать кристаллы?", 6);
  assert.equal(miningQuestion.analysis.discourse.speechAct, "Question");
  assert.equal(miningQuestion.analysis.intent.action, "retrieve_knowledge");
  assert.equal(retrievedEntryId(miningQuestion), "crystal-mining");
  assert.equal(miningQuestion.retrieval?.knowledgeEvidence?.decision, "answer");

  const movementQuestion = await exchange("Как двигать робота?", 7);
  assert.equal(movementQuestion.analysis.discourse.speechAct, "Question");
  assert.equal(movementQuestion.analysis.intent.action, "retrieve_knowledge");
  assert.equal(retrievedEntryId(movementQuestion), "movement");
  assert.equal(movementQuestion.retrieval?.knowledgeEvidence?.decision, "answer");
  assert.match(movementQuestion.response, /W|A|S|D/iu);

  const gratitude = await exchange("Спасибо, теперь понятнее!", 8);
  assert.equal(gratitude.analysis.discourse.speechAct, "Gratitude");
  assert.equal(gratitude.analysis.intent.action, "generate_communicative_response");

  const farewell = await exchange("Пока!", 9);
  assert.equal(farewell.analysis.discourse.speechAct, "Farewell");
  assert.equal(farewell.analysis.intent.action, "generate_communicative_response");

  // A context-dependent pronoun with two grounded candidates must trigger a
  // clarification through the real query route; it must never select one.
  root.conversationMemory.setKnowledgeContext({
    subject: "навыки робота",
    items: ["скорость", "автономность"]
  });
  const ambiguousReference = await exchange("А он?", 10);
  assert.equal(ambiguousReference.analysis.discourse.speechAct, "Question");
  assert.equal(ambiguousReference.analysis.message.context.resolution.status, "ambiguous");
  assert.ok(ambiguousReference.analysis.message.meaning.unresolved.some(item =>
    item.type === "dialogue-reference"
      && item.candidates.includes("навык скорость")
      && item.candidates.includes("навык автономность")
  ));
  assert.match(ambiguousReference.response, /уточни|именно|или/iu);
  assert.equal(root.getDiagnosticReport().includes("Этап: semantic-clarification"), true);
  // Verify the clarification entered dialogue memory before later context
  // probes deliberately append a separate assistant turn.
  assert.equal(root.conversationMemory.getContext().lastAssistant.text, ambiguousReference.response);

  // Check contextual speech acts against the dialogue already accumulated.
  // These probes use the real semantic-core and current conversation memory.
  const correction = await root.semanticCore.analyze("Нет, я имел в виду скорость.", {
    turnId: "dialogue-test-contextual-correction"
  });
  assert.equal(correction.discourse.speechAct, "Correction");
  assert.equal(correction.discourse.function, "correct-prior-content");
  assert.equal(correction.discourse.contextRelation, "answer-to-pending-question");

  root.conversationMemory.setTopic("Knowcraft");
  root.conversationMemory.addTurn("assistant", "Обсудим игровой мир Knowcraft.", {
    topic: "Knowcraft"
  });
  root.conversationMemory.setTopic("игровой мир");
  const topicReturn = await root.semanticCore.analyze("Вернёмся к Knowcraft.", {
    turnId: "dialogue-test-topic-return"
  });
  assert.equal(topicReturn.discourse.speechAct, "TopicChange");
  assert.equal(topicReturn.discourse.contextRelation, "return-to-prior-topic");
  assert.equal(topicReturn.message.context.discourse.dialogueState.topicReturn.topic, "Knowcraft");

  const finalDialogue = root.conversationMemory.getContext();
  assert.equal(finalDialogue.lastUserMessage, "А он?");
  assert.equal(finalDialogue.lastAssistant.text, "Обсудим игровой мир Knowcraft.");
  // getContext().recent is intentionally a rolling window of the last
  // eight turns, not the complete session transcript. At this point it holds
  // the final three user turns and five assistant turns (including the
  // synthetic context probe above).
  assert.equal(finalDialogue.recent.length, 8);
  assert.equal(finalDialogue.recent.filter(turn => turn.role === "user").length, 3);
  assert.equal(finalDialogue.recent.filter(turn => turn.role === "assistant").length, 5);
  assert.deepEqual(completionIds, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  // Capability audit: distinguish a working dialogue pipeline from genuinely
  // autonomous formulation. This report is intentionally descriptive: missing
  // capabilities remain visible without weakening the integration assertions.
  const auditContext = root.conversationMemory.getContext();
  const knowledgeContentPlan = root.communicativeContentPlanner.planKnowledgeResponse(
    movementQuestion.analysis,
    auditContext,
    movementQuestion.retrieval
  );
  const discourseContentPlan = await root.communicativeContentPlanner.plan(
    gratitude.analysis,
    auditContext,
    null
  );
  const legacyConversationalOutput = root.conversationalResponseGenerator.generate(
    "Привет!",
    { entries: [] },
    "small_talk",
    auditContext
  );
  const smallTalkAnalysis = await root.semanticCore.analyze("Как дела?", {
    turnId: "dialogue-test-autonomy-phatic-fallback"
  });
  const cannedKnowledgeGap = await root.conversationalResponseGenerator.generateKnowledgeGap(
    smallTalkAnalysis,
    auditContext,
    null,
    null
  );
  const actionOutcomePlan = root.responsePlanner.planActionOutcome(
    { id: "audit-mine", action: "mine", execution: { args: { types: ["crystal"] } } },
    { accepted: true, task: { taskId: "audit-task" }, command: { args: { types: ["crystal"] } } }
  );
  const actionOutcomeRealization = actionOutcomePlan?.communicativePlan
    ? await root.utterancePlanner.realizeCommunicativePlan(actionOutcomePlan.communicativePlan)
    : null;

  // Probe the actual plan -> realization boundary separately from a nonempty
  // chat response: a fallback string is not evidence of autonomous generation.
  const realizedKnowledge = knowledgeContentPlan
    ? await root.utterancePlanner.realizeCommunicativePlan(knowledgeContentPlan)
    : null;
  const realizedDiscourse = discourseContentPlan
    ? await root.utterancePlanner.realizeCommunicativePlan(discourseContentPlan)
    : null;
  const claims = knowledgeContentPlan?.content?.claims || [];
  const factIds = knowledgeContentPlan?.grounding?.factIds || [];
  const propositions = knowledgeContentPlan?.content?.propositions || [];
  const thought = knowledgeContentPlan?.content?.thought || null;
  const hasTypedThought = Boolean(thought?.schema === "knowcraft.thought"
    && thought.version === 1
    && Array.isArray(thought.premises)
    && Array.isArray(thought.parts)
    && Array.isArray(thought.relations)
    && Array.isArray(thought.inferences)
    && Array.isArray(thought.conflicts)
    && Array.isArray(thought.limitations)
    && ["proof-grounded", "fact-grounded", "epistemic-grounded", "insufficient-grounding"].includes(thought.status));
  const knowledgeRealized = Boolean(realizedKnowledge?.generated && realizedKnowledge?.text?.trim());
  const discourseRealized = Boolean(realizedDiscourse?.generated && realizedDiscourse?.text?.trim());
  const autonomyAudit = {
    dialogueState: auditContext.recent.length > 0
      && Boolean(auditContext.lastUserMessage) && Boolean(auditContext.lastAssistant?.text)
      ? "implemented" : "missing",
    communicativeIntent: gratitude.analysis.intent?.action === "generate_communicative_response"
      ? "implemented" : "missing",
    contentSelection: claims.length && factIds.length ? "implemented" : "partial",
    thoughtConstruction: hasTypedThought && thought.premises.length > 0
      ? "implemented_for_grounded_knowledge" : "partial",
    discoursePlanning: discourseContentPlan?.context?.dialogue?.move
      && discourseContentPlan.responseAct
      && Array.isArray(knowledgeContentPlan?.content?.discoursePlan?.segments)
      && Array.isArray(knowledgeContentPlan?.content?.discoursePlan?.epistemicSegments)
      && Array.isArray(knowledgeContentPlan?.content?.discoursePlan?.followUpSegments)
      ? "implemented_for_grounded_knowledge" : "partial",
    linguisticRealization: knowledgeRealized || independentRealization
      || realizedHypothesis || realizedConflict || assistantRealization
      || nameRealization || creatorRealization || projectTypeRealization
      || assistantHelpRealization || broadHelpRealization || sourceKnowledgeRealization
      || countRealization || measurementRealization || derivedMeasurementRealization || liveWorldRealization
      ? "implemented_for_verified_entry_facts_creators_help_counts_stored_and_derived_measurements_source_composition_live_observations_hypotheses_and_conflicts" : "partial",
    epistemicSelfEvaluation: knowledgeContentPlan?.grounding
      && typeof knowledgeContentPlan?.contextPolicy?.requiresUncertaintyFraming === "boolean"
      && hypothesisOnlyThought?.grounding?.status === "hypothesis-grounded"
      && conflictPlan?.grounding?.status === "conflicted"
      ? "implemented_for_grounded_hypotheses_and_conflicts" : "partial",
    autonomousConversationalGeneration: discourseRealized && legacyConversationalOutput !== null
      ? "partial" : "not_implemented",
    actionOutcomeRealization: Boolean(actionOutcomeRealization?.generated && actionOutcomeRealization?.text)
      ? "implemented_for_mining" : "partial",
    cannedFallbacks: legacyConversationalOutput !== null || typeof cannedKnowledgeGap?.text === "string"
      ? "present" : "not_detected"
  };

  // Invariants for the five stages: provenance, structured thought, discourse
  // move, actual realization and epistemic policy. Missing stages are reported
  // rather than pretending that the legacy response proves they work.
  assert.ok(claims.length > 0 && factIds.length > 0, "выбор содержания имеет фактическое основание");
  assert.ok(hasTypedThought, "построена типизированная мысль с основаниями и ограничениями");
  assert.ok(thought.premises.length > 0, "мысль сохраняет основания из базы знаний");
  assert.ok(Array.isArray(thought.relations), "логические отношения выделены явно");
  assert.ok(Array.isArray(thought.inferences), "правила и гипотезы отделены от фактов");
  assert.ok(thought.inferences.every(item => item.status === "hypothesis"
    && item.basisFactIds.length > 0), "каждая гипотеза содержит основания и не выдаётся за факт");
  assert.ok(Array.isArray(thought.conflicts), "противоречия сохранены отдельно");
  assert.ok(Array.isArray(thought.limitations), "ограничения вывода сохранены");
  assert.ok(knowledgeContentPlan.contextPolicy, "план содержит эпистемическую политику");
  assert.ok(discourseContentPlan?.context?.dialogue?.move, "план содержит ход диалога");
  assert.equal(legacyConversationalOutput, null, "старый генератор не подставляет заготовленную реплику");
  assert.equal(cannedKnowledgeGap?.text, undefined, "анализ пробела знаний не возвращает готовый текст");
  assert.equal(actionOutcomePlan?.text, undefined, "план действий не содержит готовую реплику");
  if (actionOutcomeRealization?.generated) {
    assert.ok(actionOutcomeRealization.text.trim(), "подтверждение действия реализовано языковым планировщиком");
  }
  if (knowledgeRealized) {
    assert.ok(realizedKnowledge.generationMethod, "реализация указывает способ генерации");
    assert.ok(realizedKnowledge.validation, "реализация содержит результат проверки");
  }
  if (discourseRealized) {
    assert.ok(realizedDiscourse.generationMethod, "реализация реплики указывает способ генерации");
  }

  const autonomyAuditSummary = {
    schema: "knowcraft.autonomous-dialogue-audit",
    version: 2,
    measuredAt: "integration-runtime",
    capabilities: autonomyAudit,
    probes: {
      content: { claimCount: claims.length, factIdCount: factIds.length },
      thought: { hasTypedThought, propositionCount: propositions.length },
      discourse: { move: discourseContentPlan?.context?.dialogue?.move || null,
        responseAct: discourseContentPlan?.responseAct || null },
      realization: { knowledgeRealized, discourseRealized,
        knowledgeMethod: realizedKnowledge?.generationMethod || null,
        discourseMethod: realizedDiscourse?.generationMethod || null },
      epistemic: { grounding: knowledgeContentPlan?.grounding?.status || null,
        requiresUncertaintyFraming: knowledgeContentPlan?.contextPolicy?.requiresUncertaintyFraming ?? null },
      legacy: { generatorReturnedNull: legacyConversationalOutput === null,
        knowledgeGapStrategy: cannedKnowledgeGap?.strategy || null }
    },
    completed: Object.values(autonomyAudit).filter(status => status === "implemented").length,
    partial: Object.values(autonomyAudit).filter(status => status === "partial"
      || status === "implemented_for_retrieved_facts"
      || status === "implemented_for_grounded_facts"
      || status === "implemented_for_grounded_facts_hypotheses_conflicts"
      || status === "implemented_for_verified_entry_facts_counts_measurements_hypotheses_and_conflicts"
      || status === "implemented_for_verified_entry_facts_counts_measurements_live_observations_hypotheses_and_conflicts"
      || status === "implemented_for_verified_entry_facts_creators_counts_measurements_live_observations_hypotheses_and_conflicts"
      || status === "implemented_for_verified_entry_facts_creators_help_counts_measurements_live_observations_hypotheses_and_conflicts"
      || status === "implemented_for_verified_entry_facts_creators_help_counts_measurements_source_composition_live_observations_hypotheses_and_conflicts"
      || status === "implemented_for_verified_entry_facts_creators_help_counts_stored_and_derived_measurements_source_composition_live_observations_hypotheses_and_conflicts"
      || status === "implemented_for_grounded_knowledge"
      || status === "implemented_for_grounded_hypotheses_and_conflicts"
      || status === "implemented_for_knowledge_plans").length,
    missing: Object.values(autonomyAudit).filter(status => status === "not_implemented").length,
    limitation: "Диагностический аудит не доказывает автономность свободного диалога; наличие плана и готовой строки недостаточно."
  };
  assert.ok(autonomyAuditSummary.completed > 0);

  // Command safety: malformed autonomous actions must not cancel a valid task.
  // This exercises the production command executor with a minimal game-agent bridge.
  const commandExecutor = root.commandExecutor.create();
  let cancellationCount = 0;
  let submittedTasks = [];
  const gameAgentProbe = {
    async cancel() { cancellationCount += 1; return { cancelled: true }; },
    submitTask(action, args) {
      const task = { taskId: "command-safety-" + (submittedTasks.length + 1), action, args };
      submittedTasks.push(task);
      return task;
    },
    getStatus() { return {}; }
  };
  const commandContext = {
    isCurrentRequest: () => true
  };
  const invalidMiningCommand = await commandExecutor.execute({
    action: "mine", args: { types: ["plasma"] }
  }, gameAgentProbe, 101, commandContext);
  assert.deepEqual(JSON.parse(JSON.stringify(invalidMiningCommand)), {
    accepted: false, reason: "invalid-mining-resource-types"
  });
  assert.equal(cancellationCount, 0,
    "некорректная команда добычи не должна отменять текущую задачу");
  assert.equal(submittedTasks.length, 0,
    "некорректная команда добычи не должна отправляться игровому агенту");

  await commandExecutor.execute({
    action: "mine", args: { types: ["crystal"] }
  }, gameAgentProbe, 102, commandContext);
  assert.equal(cancellationCount, 1,
    "валидная новая команда добычи должна заменить предыдущую задачу");
  assert.equal(submittedTasks.length, 1);
  assert.equal(submittedTasks[0].action, "mine");
  assert.deepEqual(JSON.parse(JSON.stringify(submittedTasks[0].args)), { types: ["crystal"] });
  assert.equal(commandExecutor.hasActiveTask(), true,
    "исполнитель должен отслеживать принятую задачу");
  // A runtime task may exist even when this executor did not create it.
  // Invalid input must still be rejected, not acknowledged as "already active".
  const untrackedExecutor = root.commandExecutor.create();
  let untrackedCancellationCount = 0;
  const untrackedGameAgent = {
    async cancel() { untrackedCancellationCount += 1; },
    submitTask() { throw new Error("invalid request must not be submitted"); },
    getStatus() { return { activeTask: { id: "external-task", action: "mine" } }; }
  };
  const invalidDuringExternalMining = await untrackedExecutor.execute({
    action: "mine", args: { types: ["plasma"] }
  }, untrackedGameAgent, 103, commandContext);
  assert.deepEqual(JSON.parse(JSON.stringify(invalidDuringExternalMining)), {
    accepted: false, reason: "invalid-mining-resource-types"
  });
  assert.equal(untrackedCancellationCount, 0,
    "невалидный запрос не должен менять внешнюю активную задачу");
  untrackedExecutor.destroy();

  // Exercise the real bridge/runtime cancellation path from a physical key
  // press, then verify that manual movement is restored after shutdown clears it.
  vm.runInNewContext(
    fs.readFileSync(path.join(projectRoot, "app", "static", "tile-world", "core", "agent-runtime.js"), "utf8"),
    context,
    { filename: "tile-world/core/agent-runtime.js" }
  );
  window.KnowcraftTileWorld.AgentPlayerContext = Object.freeze({
    create: () => Object.freeze({ getSnapshot: () => ({ ready: true }) })
  });
  vm.runInNewContext(
    fs.readFileSync(path.join(projectRoot, "app", "static", "tile-world", "core", "world-agent-bridge.js"), "utf8"),
    context,
    { filename: "tile-world/core/world-agent-bridge.js" }
  );
  vm.runInNewContext(
    fs.readFileSync(path.join(projectRoot, "app", "static", "tile-world", "core", "world-input.js"), "utf8"),
    context,
    { filename: "tile-world/core/world-input.js" }
  );
  const playerInputEvents = [];
  const restoredManualKeys = [];
  let movementActive = false;
  let taskAborted = false;
  let shutdownCount = 0;
  const playerControllerProbe = {
    movementKey(event) {
      return ({ KeyW: "w", KeyA: "a", KeyS: "s", KeyD: "d" })[event.code] || null;
    },
    handleKeyDown(event) {
      restoredManualKeys.push(event.code);
      movementActive = true;
    },
    handleKeyUp() { movementActive = false; }
  };
  const worldAgentProbe = window.KnowcraftTileWorld.WorldAgentBridge.create({
    executeMoveTo: (_args, { signal }) => new Promise(resolve => {
      const abort = () => { taskAborted = true; resolve({ cancelled: true }); };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    }),
    stopWorldActions: () => {
      shutdownCount += 1;
      movementActive = false;
    }
  });
  const worldInput = window.KnowcraftTileWorld.WorldInput.create({
    playerController: playerControllerProbe,
    isEnabled: () => true,
    isZoomed: () => true,
    onPlayerInput: detail => {
      playerInputEvents.push(detail);
      return worldAgentProbe.interruptForPlayerInput(detail);
    }
  });
  const playerKeyDown = (repeat = false) => window.dispatchEvent({
    type: "keydown", code: "KeyW", key: "w", repeat,
    target: {}, preventDefault() {}
  });
  worldAgentProbe.submitTask("move_to", { x: 3, y: 4 });
  playerKeyDown(false);
  playerKeyDown(true);
  await worldAgentProbe.waitForIdle();
  assert.equal(taskAborted, true,
    "физический ввод должен отменять выполняемую автономную задачу через реальный runtime");
  assert.equal(shutdownCount, 1,
    "остановка игровых действий должна выполняться ровно один раз на физическое нажатие");
  assert.equal(playerInputEvents.length, 1,
    "удержание клавиши не должно многократно прерывать автономную задачу");
  assert.deepEqual(JSON.parse(JSON.stringify(playerInputEvents[0])), {
    type: "movement", code: "KeyW"
  });
  assert.deepEqual(restoredManualKeys, ["KeyW", "KeyW"],
    "ручное движение должно сохраняться после обработки повторного keydown");
  assert.equal(movementActive, true,
    "ручное движение должно быть восстановлено после очистки автономного движения");
  worldInput.destroy();
  worldAgentProbe.destroy();

  commandExecutor.destroy();

  console.log("[AUTONOMY_AUDIT] " + JSON.stringify(autonomyAuditSummary));

});
