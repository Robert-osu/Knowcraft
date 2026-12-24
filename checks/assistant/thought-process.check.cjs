// Run from repository root: node checks/assistant/thought-process.check.cjs
// This check prints the answer-generation route with labelled stage snapshots.
// Collaborators at the retrieval/planning boundaries use controlled fixtures;
// the response handler and thought-process engine are the real project modules.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const context = { window: {}, console };
for (const file of ["thought-method-registry.js", "thought-evaluation.js",
  "knowledge-consolidation.js", "thought-process.js"]) {
  vm.runInNewContext(fs.readFileSync("app/static/assistant/engine/" + file, "utf8"),
    context, { filename: file });
}
const engine = context.window.KnowcraftAssistant.thoughtProcess;

function log(label, value) {
  console.log("\n[" + label + "]");
  if (value !== undefined) console.log(JSON.stringify(value, null, 2));
}
function snapshot(value) {
  return JSON.parse(JSON.stringify(value));
}

const claims = [
  { sentence_index: 0, subject: "кристалл", predicate: "содержит", object: "энергия" },
  { sentence_index: 1, subject: "энергия", predicate: "заряжает", object: "робот" },
  { sentence_index: 2, subject: "кристалл", predicate: "содержит", object: "минерал" }
];

async function checkThoughtEngine() {
  log("ПРОВЕРКА САМОГО THOUGHT PROCESS", {
    inputClaims: claims,
    note: "Проверяется аналитический конвейер; его выводы не являются готовым ответом."
  });
  for (const [name, result] of [
    ["sync", engine.process({ claims, provenance: { kind: "test" } })],
    ["async", await engine.processAsync({ claims, provenance: { kind: "test" } })]
  ]) {
    assert.equal(result.schema, "knowcraft.thought-process.v1", name);
    assert.ok(result.retained_count > 0, name + ": no retained thoughts");
    assert.equal(result.retained_count, result.records.length);
    const required = ["interpretation", "decomposition", "association", "critical-thinking"];
    const missing = required.filter(method => !result.records.some(r => r.method === method));
    if (name === "sync") assert.deepEqual(missing, [], "sync: missing methods");
    if (missing.length) console.warn(name + ": methods absent from retained top results: " + missing.join(", "));
    for (const record of result.records) {
      assert.ok(record.source_indexes.length > 0, name + ": missing provenance");
      assert.ok(record.source_indexes.every(i => claims.some(c => c.sentence_index === i)));
      assert.equal(record.quality_score_meaning, "traceability_and_structure_not_truth");
      assert.ok(record.retained);
    }
    const association = result.records.find(r => r.method === "association");
    if (association) assert.ok(association.source_indexes.includes(0) && association.source_indexes.includes(1));
    const critical = result.records.find(r => r.method === "critical-thinking");
    if (critical) assert.ok(critical.source_indexes.includes(0) && critical.source_indexes.includes(2));
    log("THOUGHT PROCESS: " + name, {
      methodsApplied: result.methods_applied,
      candidatesCount: result.candidates_count,
      retainedCount: result.retained_count,
      records: result.records
    });
  }
  const empty = engine.process({ claims: [] });
  assert.equal(empty.retained_count, 0, "empty input must not create thoughts");
  log("THOUGHT PROCESS: пустой ввод", { retainedCount: empty.retained_count });
}

async function traceAnswerGeneration() {
  log("ТРАССИРОВКА ГЕНЕРАЦИИ ОТВЕТА", {
    note: "Исполняется настоящий handleSemanticKnowledgeQuestion и настоящий thoughtProcess. " +
      "Поиск знаний, коммуникативный план и responsePlanner ниже заданы тестовыми заглушками, " +
      "чтобы показать контракт и данные на каждой границе. Это не подмена реальной базы знаний."
  });

  const root = context.window.KnowcraftAssistant;
  const trace = [];
  const record = (stage, data) => {
    const item = { stage, data: snapshot(data) };
    trace.push(item);
    log("ЭТАП: " + stage, item.data);
  };

  const analysis = {
    source: { text: "Что содержит кристалл?" },
    discourse: { speechAct: "Question" },
    intent: { id: "knowledge-query", action: "retrieve_knowledge", arguments: [] },
    dialogueIntent: {}
  };
  const knowledge = { entries: [{ id: "fixture-entry-1", topic: "кристалл" }] };
  const factId = "fact-crystal-contains-energy";
  const result = {
    method: "fixture-knowledge-retrieval",
    entry: { id: "fixture-entry-1", topic: "кристалл" },
    knowledgeEvidence: { decision: "supported", reason: "fixture-evidence", confidence: 1 },
    knowledgeAnswer: {
      text: "Кристалл содержит энергию.",
      factProvenance: [factId],
      generationMethod: "fixture-fact-answer",
      questionType: "what",
      answerPlan: { type: "direct-fact" },
      validation: { status: "verified", valid: true }
    }
  };

  root.thoughtProcess = engine;
  root.knowledgeService = {
    async loadKnowledge() {
      record("1. ЗАГРУЗКА БАЗЫ ЗНАНИЙ", { entries: knowledge.entries });
      return knowledge;
    },
    async loadPlayerSkills() {
      record("2. ЗАГРУЗКА НАВЫКОВ ИГРОКА", []);
      return [];
    },
    addSkillKnowledge(base, skills) {
      const combined = { ...base, entries: [...base.entries] };
      record("3. ОБЪЕДИНЕНИЕ ЗНАНИЙ И НАВЫКОВ", {
        baseEntryCount: base.entries.length, skillsCount: skills.length,
        resultingEntryCount: combined.entries.length
      });
      return combined;
    },
    async loadArgumentationHistory(threadId, limit) {
      record("4. ЗАГРУЗКА ИСТОРИИ АРГУМЕНТАЦИИ", { threadId, limit, revisions: [] });
      return [];
    },
    async findAnswer(question, loadedKnowledge, options) {
      record("5. ПОИСК ОТВЕТА — ВХОД", {
        question, knowledgeEntryCount: loadedKnowledge.entries.length,
        options: {
          intent: options.intent, questionText: options.questionText,
          dialogueContext: options.dialogueContext,
          deferRealization: options.deferRealization
        }
      });
      record("5. ПОИСК ОТВЕТА — РЕЗУЛЬТАТ ЗАГЛУШКИ", result);
      return result;
    }
  };
  root.conversationMemory = {
    getContext(question) {
      const contextValue = { topic: "кристалл", recent: [] };
      record("КОНТЕКСТ ДИАЛОГА", { question, context: contextValue });
      return contextValue;
    }
  };
  root.communicativeContentPlanner = {
    planKnowledgeResponse(receivedAnalysis, dialogueContext, retrievalResult) {
      const plan = {
        grounding: { status: "grounded", factIds: [factId], provenance: [factId] },
        contextPolicy: { mayPresentAsFact: true, requiresUncertaintyFraming: false },
        content: {
          kind: "verified-factual-answer",
          epistemicStatus: "verified",
          claims: [{
            factId, source: { channel: "pre-entered-knowledge", id: "fixture-entry-1" },
            epistemicStatus: "verified"
          }],
          propositions: [{
            kind: "relation-proposition", factId,
            subject: { name: "Кристалл" }, predicate: "содержит",
            object: { name: "энергию" }
          }]
        }
      };
      record("6. КОММУНИКАТИВНЫЙ ПЛАН — ВХОД", {
        correctedText: receivedAnalysis.source.text,
        dialogueContext, retrievedAnswer: retrievalResult.knowledgeAnswer
      });
      record("6. КОММУНИКАТИВНЫЙ ПЛАН — ВЫХОД", plan);
      return plan;
    }
  };
  root.responsePlanner = {
    plan(retrievalResult, options) {
      const planned = {
        decision: "answer",
        reason: "fixture-verified-answer",
        answerText: retrievalResult.knowledgeAnswer.text,
        epistemicStatus: "verified",
        provenance: retrievalResult.knowledgeAnswer.factProvenance
      };
      record("8. RESPONSE PLANNER — ВХОД", {
        answer: retrievalResult.knowledgeAnswer,
        communicativePlan: options.communicativePlan,
        unverifiedCandidate: options.unverifiedCandidate
      });
      record("8. RESPONSE PLANNER — РЕШЕНИЕ ЗАГЛУШКИ", planned);
      return planned;
    }
  };

  const handlerSource = fs.readFileSync(
    "app/static/assistant/assistant-knowledge-response-handler.js", "utf8");
  vm.runInNewContext(handlerSource, context, { filename: "assistant-knowledge-response-handler.js" });
  const diagnostics = [];
  const responses = [];
  let tick = 0;
  const handler = root.createKnowledgeResponseHandler({
    root,
    window: {},
    turnController: {
      getRequestId: () => "trace-request-1",
      isCurrent: id => id === "trace-request-1"
    },
    respond(text, metadata) {
      responses.push({ text, metadata: metadata || null });
      record("10. ФИНАЛЬНАЯ РЕПЛИКА, ПЕРЕДАННАЯ В RESPOND()", responses[responses.length - 1]);
    },
    updateDiagnostic(value) {
      diagnostics.push(snapshot(value));
      record("ДИАГНОСТИКА", value);
    },
    monotonicNow: () => ++tick,
    recordStageTiming(name, startedAt) {
      record("ЗАМЕР ЭТАПА", { name, startedAt, finishedAt: tick });
    },
    buildArgumentationThreadId: topic => "trace:" + topic,
    rememberAnswer(answerResult) {
      record("СОХРАНЕНИЕ ОТВЕТА В ПАМЯТИ ДИАЛОГА", {
        entryId: answerResult.entry?.id, factIds: answerResult.knowledgeAnswer?.factProvenance
      });
    },
    verificationDialogue: {
      async offerNextVerificationPrompt() {
        record("ПОСЛЕ ОТВЕТА: ПРЕДЛОЖЕНИЕ СЛЕДУЮЩЕЙ ПРОВЕРКИ", { invoked: true });
      }
    }
  });

  await handler.handleSemanticKnowledgeQuestion(analysis, { requestId: "trace-request-1" });

  assert.equal(responses.length, 1, "expected exactly one final response");
  assert.equal(responses[0].text, "Кристалл содержит энергию.");
  const finalDiagnostic = diagnostics.findLast(item => item.stage === "answer-generated");
  assert.ok(finalDiagnostic, "answer-generated diagnostic missing");
  assert.deepEqual(finalDiagnostic.answerProvenance, [factId]);
  const reasoning = result.knowledgeAnswer.reasoningProcess;
  assert.ok(reasoning, "thought process was not attached to answer");
  assert.equal(reasoning.surface_use, "not-realized-as-answer");
  assert.deepEqual(reasoning.source_fact_ids, [factId]);

  record("11. ИТОГОВАЯ СВОДКА ПРОХОЖДЕНИЯ", {
    traceStages: trace.length,
    diagnosticStages: diagnostics.map(item => item.stage),
    finalResponse: responses[0],
    finalAnswerProvenance: finalDiagnostic.answerProvenance,
    reasoningProcessStatus: reasoning.status,
    reasoningProcessRetainedCount: reasoning.retained_count,
    warning: "Текст ответа сформирован тестовой заглушкой findAnswer/responsePlanner, " +
      "а не реальным поиском базы знаний."
  });
}

async function main() {
  await checkThoughtEngine();
  await traceAnswerGeneration();
  console.log("\nALL CHECKS PASSED");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
