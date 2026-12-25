(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  const factAssertionPlanner = root.FactAssertionPlanner?.create({
    morphologyEngine: root.morphologyEngine,
    syntaxGenerator: root.syntaxGenerator,
    factInference: root.factInference,
    reportWarning: (...args) => console.warn(...args)
  });
  if (!factAssertionPlanner) throw new Error("Fact assertion planner module is unavailable.");
  const {
    normalize,getWords,includesAny,resolveEntity,detectQuestionType,inflectEntity,capitalize,
    realizeKind,realizeOccupancy,buildAssertionPlan,validateAssertionPlan,getAssertionText,
    joinAssertions,selectAssertions,detectQuestionPolarity,isCountQuestion,findCountFact,
    findNumericFact,validateNumericFact,formatNumericValue
  } = factAssertionPlanner;
  const factKnowledgeAnswer = root.FactKnowledgeAnswer?.create({
    assertionPlanner: factAssertionPlanner,
    morphologyEngine: root.morphologyEngine,
    utterancePlanner: root.utterancePlanner
  });
  if (!factKnowledgeAnswer) throw new Error("Fact knowledge answer module is unavailable.");
  const {
    buildKnowledgePartsAnswer,realizeAction,selectVerifiedEntryPropositions,buildFactAnswer
  } = factKnowledgeAnswer;
  function selectLiveWorldQuantityPropositions(question, snapshot) {
    if (!snapshot?.ready) return null;
    const q = normalize(question);
    if (!/(?:^|\s)сколько(?:\s|$)/u.test(q)) return null;
    const wantsRock = /(?:^|\s)(?:скал|камн)\p{L}*/u.test(q);
    const wantsCrystal = /(?:^|\s)кристалл\p{L}*/u.test(q);
    const includeBoth = !wantsRock && !wantsCrystal;
    const counts = snapshot.counts || {};
    const selected = [];
    if (wantsRock || includeBoth) {
      if (!Number.isSafeInteger(counts.rocks) || counts.rocks < 0) return null;
      selected.push({ key: "rocks", lemma: "скала", value: counts.rocks });
    }
    if (wantsCrystal || includeBoth) {
      if (!Number.isSafeInteger(counts.crystals) || counts.crystals < 0) return null;
      selected.push({ key: "crystals", lemma: "кристалл", value: counts.crystals });
    }
    if (!selected.length) return null;
    const revision = snapshot.mapRevision == null ? "current" : String(snapshot.mapRevision);
    const propositions = selected.map(item => ({
      kind: "quantity-proposition",
      lemma: item.lemma,
      value: item.value,
      epistemicStatus: "observed",
      factId: "runtime:world:" + revision + ":" + item.key
    }));
    return {
      kind: "live-world-quantity-selection",
      snapshotRevision: snapshot.mapRevision ?? null,
      source: {
        channel: "game-data",
        kind: "observation",
        id: "KnowcraftGameAgent.getVisibleResources"
      },
      factIds: propositions.map(item => item.factId),
      propositions
    };
  }

  async function buildLiveWorldAnswer(question, snapshot) {
    const q = normalize(question);
    if (!snapshot?.ready) {
      return {
        text: "Пока не могу проверить количество объектов: игровой обзор ещё не предоставил готовые данные.",
        generated: true,
        generationMethod: "fact-realizer-live-world",
        questionType: "live-world-count-unavailable",
        knownParts: 0,
        unknownParts: 1,
        partial: true,
        factProvenance: ["KnowcraftGameAgent.getVisibleResources"],
        validation: { status: "runtime-unavailable", reason: "live-world-snapshot-not-ready" }
      };
    }
    if (!/(?:^|\s)сколько(?:\s|$)/u.test(q)) return null;
    const wantsRock = /(?:^|\s)(?:скал|камн)\p{L}*/u.test(q);
    const wantsCrystal = /(?:^|\s)кристалл\p{L}*/u.test(q);
    const includeBoth = !wantsRock && !wantsCrystal;
    const counts = snapshot.counts || {};
    const morphology = root.morphologyEngine;
    if (typeof morphology?.realizeCountedNoun !== "function"
      || ((wantsRock || includeBoth) && !Number.isFinite(counts.rocks))
      || ((wantsCrystal || includeBoth) && !Number.isFinite(counts.crystals))) {
      return {
        text: "Игровой обзор пока не предоставил подтверждённые числовые данные для этого подсчёта.",
        generated: true,
        generationMethod: "fact-realizer-live-world",
        questionType: "live-world-count-unavailable",
        knownParts: 0,
        unknownParts: 1,
        partial: true,
        factProvenance: ["KnowcraftGameAgent.getVisibleResources"],
        validation: { status: "runtime-unavailable", reason: "live-world-count-missing" }
      };
    }
    const parts = [];
    if (wantsRock || includeBoth) {
      const phrase = await morphology.realizeCountedNoun("скала", counts.rocks);
      if (!phrase) return null;
      parts.push(phrase);
    }
    if (wantsCrystal || includeBoth) {
      const phrase = await morphology.realizeCountedNoun("кристалл", counts.crystals);
      if (!phrase) return null;
      parts.push(phrase);
    }
    return {
      text: "Сейчас в пределах текущего окна мира: " + parts.join(" и ") + ".",
      generated: true,
      generationMethod: "fact-realizer-live-world",
      questionType: "live-world-count",
      knownParts: parts.length,
      unknownParts: 0,
      partial: false,
      factProvenance: ["KnowcraftGameAgent.getVisibleResources"],
      validation: { status: "runtime-grounded", reason: "live-world-snapshot", snapshotRevision: snapshot.mapRevision ?? null }
    };
  }

  function frameEpistemicClaim(claim, assessment = {}, source = {}) {
    const statement = String(claim || "").trim().replace(/[.!?;]+$/u, "");
    if (!statement) return "";
    if (source.type === "dialogue-user-claim") {
      // Dialogue recall reports what the user said; graph verification status
      // must not add disclaimers or restrict ordinary conversational memory.
      return "Ты ранее говорил: «" + statement + "».";
    }
    if (assessment.freshness === "review_due") {
      return "Сведения требуют повторной проверки: " + statement + ".";
    }
    if (assessment.freshness === "no_current_evidence") {
      return "Ранее были свидетельства, но сейчас нет действующих подтверждений: " + statement + ".";
    }

    const label = String(assessment.reliability_label || assessment.level || "unknown").toLowerCase();
    const truth = String(assessment.truth_state || "unknown").toLowerCase();
    const supported = {
      minimal: "Есть слабые основания предполагать, что ",
      low: "Есть отдельное свидетельство в пользу того, что ",
      moderate: "Несколько свидетельств указывают, что ",
      high: "Несколько независимых свидетельств подтверждают, что ",
      very_high: "Многочисленные независимые свидетельства убедительно подтверждают, что ",
      exceptional: "Это исключительно хорошо подтверждённое утверждение: "
    };
    const refuted = {
      minimal: "Есть слабые основания сомневаться в том, что ",
      low: "Есть отдельное свидетельство против утверждения, что ",
      moderate: "Несколько свидетельств ставят под сомнение утверждение, что ",
      high: "Есть сильные независимые свидетельства против утверждения, что ",
      very_high: "Многочисленные независимые свидетельства опровергают утверждение, что ",
      exceptional: "Это утверждение опровергается исключительно сильной совокупностью свидетельств: "
    };
    if (truth === "conflict") {
      return "Свидетельства расходятся: часть поддерживает, а часть опровергает утверждение, что "
        + statement + ".";
    }
    if (truth === "refuted") {
      return (refuted[label] || "Есть свидетельства против утверждения, что ") + statement + ".";
    }
    if (truth === "supported") {
      return (supported[label] || "Имеющиеся свидетельства поддерживают утверждение, что ")
        + statement + ".";
    }
    return "Пока недостаточно данных, чтобы подтвердить: " + statement + ".";
  }

  function buildUnverifiedCandidate(entry) {
    const facts = (entry?.atomicFacts || []).filter(fact =>
      fact && typeof fact.predicate === "string" && typeof fact.object === "string" && fact.object.trim()
    );
    if (facts.length) {
      return "В записи найдены отдельные неподтверждённые утверждения:\\n"
        + facts.map(fact => "• " + fact.predicate + ": " + fact.object.trim()).join("\\n");
    }
    const answer = String(entry?.answer || "").trim();
    if (!answer) return "";
    const sourceType = (entry?.sources || []).some(source => source?.type === "preloaded_knowledge")
      ? "заранее внесённой записи" : "записи базы знаний";
    return "В " + sourceType + " есть неподтверждённые сведения: " + answer;
  }

  async function realizePhrase(parts) {
    if (typeof root.morphologyEngine?.realizePhrase !== "function") {
      return (parts || []).map(part => String(part.lemma || "")).filter(Boolean).join(" ");
    }
    return root.morphologyEngine.realizePhrase(parts);
  }

  root.factRealizer = Object.freeze({
    buildFactAnswer,
    realizeAction,
    selectVerifiedEntryPropositions,
    buildKnowledgePartsAnswer,
    buildLiveWorldAnswer,
    selectLiveWorldQuantityPropositions,
    buildUnverifiedCandidate,
    frameEpistemicClaim,
    realizePhrase
  });
})();
