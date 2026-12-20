(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MAX_TURNS = 100, MAX_FACTS = 32, MAX_TEXT = 420;
  const turns = [];
  const facts = new Map();
  const onceKeys = new Set();
  let currentTopic = null, sequence = 0, lastAssistantAct = null;
  let knowledgeContext = null;
  const SESSION_STORAGE_KEY = "knowcraft-dialogue-session-v1";
  function getDialogueSession() {
    try {
      let value = localStorage.getItem(SESSION_STORAGE_KEY);
      if (!value) {
        value = globalThis.crypto?.randomUUID?.() || (Date.now() + "-" + Math.random().toString(36).slice(2));
        localStorage.setItem(SESSION_STORAGE_KEY, value);
      }
      return value;
    } catch (_) {
      return globalThis.crypto?.randomUUID?.() || (Date.now() + "-" + Math.random().toString(36).slice(2));
    }
  }
  const dialogueSession = getDialogueSession();
  let persistenceAvailable = null;
  function persistTurn(turn) {
    const turnId = globalThis.crypto?.randomUUID?.() || (Date.now().toString(16) + "-" + Math.random().toString(16).slice(2));
    fetch("/api/assistant/dialogue-memory/turn", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: dialogueSession, turn_id: turnId,
        role: turn.role, text: turn.text, topic: turn.topic })
    }).then(response => {
      if (!response.ok) throw new Error("Dialogue memory write failed: " + response.status);
      persistenceAvailable = true;
    }).catch(error => {
      persistenceAvailable = false;
      console.error("[Knowcraft assistant] Could not persist dialogue turn:", error);
    });
  }
  const ready = fetch("/api/assistant/dialogue-memory?session_id=" + encodeURIComponent(dialogueSession), {
    credentials: "same-origin"
  }).then(response => {
    if (!response.ok) throw new Error("Dialogue memory restore failed: " + response.status);
    return response.json();
  }).then(result => {
    const restored = Array.isArray(result.turns) ? result.turns : [];
    for (const item of restored) {
      const turn = { role: item.role, text: clean(item.text), topic: item.topic || null, timestamp: ++sequence };
      turns.push(turn);
      if (turn.topic) currentTopic = turn.topic;
      if (turn.role === "assistant") {
        const act = /можешь спросить|могу (подсказать|рассказать)|давай поговорим/i.test(turn.text)
          ? "offer" : /\?\s*$/.test(turn.text) ? "question" : "answer";
        lastAssistantAct = { act, text: turn.text, topic: turn.topic || currentTopic, timestamp: turn.timestamp };
      }
    }
    while (turns.length > MAX_TURNS) turns.shift();
    persistenceAvailable = true;
  }).catch(error => {
    persistenceAvailable = false;
    console.error("[Knowcraft assistant] Could not restore dialogue memory:", error);
  });
  function submitDialogueClaims(turn) {
    const claims = [...facts.values()].filter(fact => fact.sourceTurn === turn.timestamp);
    if (!claims.length) return;
    const submission_id = dialogueSession + ":" + turn.timestamp;
    fetch("/api/assistant/dialogue-claims", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submission_id, claims })
    }).then(response => {
      if (!response.ok) throw new Error("Dialogue claim submission failed: " + response.status);
    }).catch(error => console.error("[Knowcraft assistant]", error));
  }

  async function submitSemanticClaims(message) {
    const provenance = message?.source?.provenance || {};
    const meaning = message?.meaning || {};
    const claims = Array.isArray(meaning.claims) ? meaning.claims : [];
    const mentionById = new Map();
    for (const mention of [...(meaning.entities || []), ...(meaning.concepts || [])]) {
      if (mention?.conceptId && mention.surface) mentionById.set(mention.conceptId, mention.surface);
    }
    // Questions, conditionals and directives are not propositions asserted by
    // the speaker. Hypotheses are retained, but explicitly marked as such.
    const submissions = claims.filter(claim =>
      claim && ["assertion", "hypothesis"].includes(claim.speechAct)
      && claim.assertion === false
      && mentionById.has(claim.subjectConceptId)
      && mentionById.has(claim.objectConceptId)
    ).slice(0, 32).map(claim => ({
      text: String(claim.evidence?.text || message.source.correctedText || "").slice(0, MAX_TEXT),
      kind: claim.kind || "claim",
      subject: mentionById.get(claim.subjectConceptId).slice(0, 180),
      predicate: String(claim.predicate || "related_to").slice(0, 160),
      value: mentionById.get(claim.objectConceptId).slice(0, MAX_TEXT),
      polarity: claim.polarity === "negative" ? "negative" : "positive",
      temporalScope: "unspecified",
      sourceTurn: null,
      references: [],
      semanticClaimId: String(claim.id || "").slice(0, 120) || null,
      speechAct: claim.speechAct,
      subjectConceptId: String(claim.subjectConceptId).slice(0, 180),
      objectConceptId: String(claim.objectConceptId).slice(0, 180),
      sourceMessageId: String(provenance.turnId || message.id || "").slice(0, 120) || null,
      sourceSpeaker: String(provenance.speaker || "user").slice(0, 40),
      sourceOrigin: String(provenance.origin || "conversation").slice(0, 80),
      sourceRecordedAt: String(provenance.recordedAt || "").slice(0, 40) || null,
      originalText: String(message.source.originalText || "").slice(0, MAX_TEXT),
      correctedText: String(message.source.correctedText || "").slice(0, MAX_TEXT)
    }));
    if (!submissions.length) return { submitted: 0 };
    const submissionId = dialogueSession + ":semantic:" + String(provenance.turnId || message.id || Date.now());
    const response = await fetch("/api/assistant/dialogue-claims", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ submission_id: submissionId, claims: submissions })
    });
    if (!response.ok) throw new Error("Semantic dialogue claim submission failed: " + response.status);

    // A semantic relation is not evidence by itself. Only explicit evidential
    // wording opens the evidence path; ordinary assertions stay claims.
    const sourceText = String(message.source.correctedText || message.source.originalText || "");
    const supportCue = /(?:я\s+(?:лично\s+)?(?:проверил|проверила|наблюдал|наблюдала|видел|видела|измерил|измерила)|могу подтвердить|подтверждается|по документации|в документации указано|в исходном коде видно|в логах видно|на практике проверено|вот (?:ссылка|лог|результат|доказательство))/iu;
    const refuteCue = /(?:я\s+(?:лично\s+)?(?:проверил|проверила|обнаружил|обнаружила)\s+.{0,80}(?:ошибк|неверн|опроверг)|(?:это|утверждение|факт)\s+(?:неверно|ошибочно|не подтверждается|опровергнуто)|не соответствует действительности|проверка показала обратное)/iu;
    function clauseForClaim(claim) {
      const start = Number(claim?.evidence?.start), end = Number(claim?.evidence?.end);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return "";
      const left = Math.max(sourceText.lastIndexOf(".", start - 1), sourceText.lastIndexOf("!", start - 1),
        sourceText.lastIndexOf("?", start - 1), sourceText.lastIndexOf(";", start - 1),
        sourceText.lastIndexOf("\n", start - 1)) + 1;
      const stops = [".", "!", "?", ";", "\n"].map(mark => sourceText.indexOf(mark, end)).filter(pos => pos >= 0);
      const right = stops.length ? Math.min(...stops) : sourceText.length;
      return sourceText.slice(left, right).trim();
    }
    let evidenceResult = { submitted: 0, reason: "no_claim_scoped_evidence" };
    const evidenceClaims = claims.filter(claim =>
      claim && claim.assertion === false
      && ["assertion", "hypothesis"].includes(claim.speechAct)
      && mentionById.has(claim.subjectConceptId)
      && mentionById.has(claim.objectConceptId)
    ).slice(0, 8);
    const evidenceResponses = await Promise.all(evidenceClaims.map(async claim => {
      const evidenceText = clauseForClaim(claim);
      // Evidence cues outside the clause containing this exact semantic
      // relation must never affect its stance.
      if (!evidenceText || (!supportCue.test(evidenceText) && !refuteCue.test(evidenceText))) {
        return { stored: false, reason: "no_evidence_cue_in_claim_clause" };
      }
      // Negation belongs to the extracted proposition. A refutation phrase
      // whose scope cannot be resolved by the relation parser remains unclear.
      const stance = claim.polarity === "negative" ? "refutes"
        : refuteCue.test(evidenceText) ? "unclear" : "supports";
      const evidenceResponse = await fetch("/api/assistant/dialogue-evidence/match", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject_concept_id: String(claim.subjectConceptId),
          object_concept_id: String(claim.objectConceptId),
          predicate: String(claim.predicate || ""),
          stance,
          evidence_text: evidenceText.slice(0, 3000),
          source_key: dialogueSession,
          source_message_id: String(provenance.turnId || message.id || ""),
          source_speaker: String(provenance.speaker || "user"),
          source_origin: String(provenance.origin || "conversation")
        })
      });
      if (!evidenceResponse.ok) throw new Error("Dialogue evidence match failed: " + evidenceResponse.status);
      return evidenceResponse.json();
    }));
    evidenceResult = {
      submitted: evidenceResponses.filter(item => item.stored).length,
      matches: evidenceResponses
    };
    return { submitted: submissions.length, submissionId, evidence: evidenceResult };
  }

  function clean(value) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  }
  function normalize(value) {
    return clean(value).toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^\p{L}\p{N}-]+/gu, " ").trim().replace(/\s+/g, " ");
  }
  function rememberFact(text, kind, confidence, details = {}) {
    const value = clean(text), key = normalize(value);
    if (!key || key.length < 5) return;
    facts.delete(key);
    facts.set(key, {
      text: value, kind, confidence, updatedAt: ++sequence,
      subject: details.subject || "user",
      predicate: details.predicate || kind,
      value: details.value || value,
      polarity: details.polarity || "positive",
      temporalScope: details.temporalScope || "unspecified",
      sourceTurn: details.sourceTurn || null,
      references: Array.isArray(details.references) ? details.references : []
    });
    while (facts.size > MAX_FACTS) facts.delete(facts.keys().next().value);
  }

  function splitIntoClauses(text) {
    return clean(text).replace(/([.!?;])\s+/gu, "$1|")
      .replace(/\s+\b(но|однако|а также)\b\s+/giu, "|$1 ")
      .split("|").map(part => part.replace(/^[.!?;,:\s]+|[.!?;,:\s]+$/gu, "").trim())
      .filter(Boolean);
  }

  function findRecentReferent(pronoun, sourceTurn) {
    const normalized = String(pronoun || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
    const feminine = /^(она|ее|ей|нее|ней)$/u.test(normalized);
    const masculine = /^(он|его|ему|него|нему)$/u.test(normalized);
    const plural = /^(они|их|ним)$/u.test(normalized);
    const candidates = [
      { name: "Комплекс", aliases: ["комплекс", "помощница", "ассистентка"], gender: "f" },
      { name: "Knowcraft", aliases: ["knowcraft", "проект"], gender: "m" },
      { name: "робот", aliases: ["робот", "персонаж"], gender: "m" },
      { name: "игрок", aliases: ["игрок", "пользователь"], gender: "m" },
      { name: "кристалл", aliases: ["кристалл"], gender: "m" },
      { name: "скала", aliases: ["скала"], gender: "f" },
      { name: "игра", aliases: ["игра"], gender: "f" },
      { name: "карточки", aliases: ["карточки", "карточка"], gender: "p" }
    ];
    for (const turn of [...turns].filter(item => item.timestamp !== sourceTurn).reverse()) {
      const text = normalize(turn.text);
      const matches = candidates.filter(item =>
        item.aliases.some(alias => text.includes(normalize(alias))) &&
        (plural ? item.gender === "p" : feminine ? item.gender === "f" : masculine ? item.gender === "m" : true)
      );
      if (matches.length === 1) {
        return { entity: matches[0].name, turnTimestamp: turn.timestamp, pronoun: normalized };
      }
      if (matches.length > 1) return null;
    }
    return null;
  }

  function classifyClause(clause, sourceTurn) {
    const value = clean(clause);
    const lower = value.toLocaleLowerCase("ru").replace(/ё/g, "е");
    const negative = /(?:^|\s)(?:не|нет|никогда|ни)(?=\s|$)/iu.test(lower);
    const details = { sourceTurn, polarity: negative ? "negative" : "positive" };
    const referenceMatch = value.match(/^(она|он|они|ее|его|их|это|этот|эта|эти)\s+(.+)$/iu);
    if (referenceMatch) {
      const reference = findRecentReferent(referenceMatch[1], sourceTurn);
      if (reference) {
        rememberFact(value, "contextual_statement", 0.68, {
          ...details,
          subject: reference.entity,
          predicate: "contextual_statement",
          value: clean(referenceMatch[2]),
          references: [reference]
        });
        return true;
      }
    }
    const rules = [
      { kind: "goal", predicate: "wants", re: /^(?:я хочу|мне нужно|мне надо|планирую|моя цель|хочу научиться)\s+(.+)/iu },
      { kind: "preference", predicate: "prefers", re: /^(?:мне нравится|мне не нравится|предпочитаю|не хочу|не используй|давай без)\s*(.*)$/iu },
      { kind: "correction", predicate: "corrects", re: /^(?:нет[, ]|не так|я имел в виду|я имела в виду|исправь|на самом деле)\s*(.*)$/iu },
      { kind: "fact", predicate: "has_experience", re: /^(?:я уже|я умею|я не умею|у меня есть|я использую|я работаю с)\s+(.+)/iu },
      { kind: "identity", predicate: "is", re: /^я\s+(?:создатель|автор|разработчик|пользователь)\b(.+)$/iu },
      { kind: "identity", predicate: "named", re: /^(?:меня зовут|мое имя)\s+(.+)$/iu },
      { kind: "relationship", predicate: "named_entity", re: /^я назвал(?:а)?\s+(.+)$/iu }
    ];
    for (const rule of rules) {
      const match = value.match(rule.re);
      if (!match) continue;
      details.predicate = rule.predicate;
      details.value = clean(match[1] || value);
      details.temporalScope = rule.kind === "goal" ? "current_intent"
        : rule.kind === "preference" ? "preference"
        : rule.kind === "fact" ? "user_statement" : "unspecified";
      rememberFact(value, rule.kind, rule.kind === "correction" ? 1 : 0.86, details);
      return true;
    }
    return false;
  }

  function extractUserFacts(text, sourceTurn) {
    const clauses = splitIntoClauses(text);
    let extracted = 0;
    for (const clause of clauses) {
      if (classifyClause(clause, sourceTurn)) extracted += 1;
    }
    return extracted;
  }
  function addTurn(role, text, metadata = {}) {
    const value = clean(text);
    if (!value) return;
    if (metadata.onceKey && onceKeys.has(metadata.onceKey)) return;
    if (metadata.onceKey) onceKeys.add(metadata.onceKey);
    // Loading/progress messages are not part of the meaningful conversation.
    if (role === "assistant" && /^(сейчас (определю|попробую)|приняла\. ищу|сохраняю текущие координаты|прокладываю путь|ищу точку)/i.test(value)) return;
    const turn = { role, text: value, topic: metadata.topic || currentTopic || null, timestamp: ++sequence };
    turns.push(turn);
    persistTurn(turn);
    if (role === "assistant") {
      const act = metadata.act || (/можешь спросить|могу (подсказать|рассказать)|давай поговорим/i.test(value)
        ? "offer" : /\?\s*$/.test(value) ? "question" : "answer");
      lastAssistantAct = { act, text: value, topic: metadata.topic || currentTopic, timestamp: turn.timestamp };
    }
    while (turns.length > MAX_TURNS) turns.shift();
    if (role === "user") {
      extractUserFacts(value, turn.timestamp);
      submitDialogueClaims(turn);
    }
    if (metadata.topic) currentTopic = clean(metadata.topic);
  }
  function getContext(query = "") {
    const recent = turns.slice(-8);
    const lastUser = [...recent].reverse().find(turn => turn.role === "user");
    const relevantFacts = [...facts.values()].slice(-12);
    return {
      topic: currentTopic, recent, facts: relevantFacts, lastUserMessage: lastUser?.text || "", lastAssistant: lastAssistantAct,
      text: [
        currentTopic ? "Текущая тема: " + currentTopic : "",
        relevantFacts.length ? "Известные сведения: " + relevantFacts.map(item => "[" + item.kind + "] " + item.text).join(" | ") : "",
        recent.length ? "Последние реплики: " + recent.map(turn => (turn.role === "user" ? "Пользователь: " : "Комплекс: ") + turn.text).join(" | ") : "",
        query ? "Новый вопрос: " + clean(query) : ""
      ].filter(Boolean).join("\n")
    };
  }
  function getSummary() {
    const userTurns = turns.filter(turn => turn.role === "user").slice(-8);
    const assistantTurns = turns.filter(turn => turn.role === "assistant").slice(-6);
    const meaningfulAssistant = assistantTurns.filter(turn =>
      !/^(привет!|всегда пожалуйста|я здесь и готова помочь|не совсем поняла|пока не нашла|не удалось обработать)/i.test(turn.text)
    );
    const uniqueUserTurns = [];
    const seen = new Set();
    for (const turn of userTurns) {
      const key = normalize(turn.text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      uniqueUserTurns.push(turn.text);
    }
    return {
      topic: currentTopic,
      persistenceAvailable,
      recentDialogue: turns.slice(-20).map(turn => ({ role: turn.role, text: turn.text })),
      userMessages: uniqueUserTurns.slice(-12),
      latestAnswer: meaningfulAssistant.at(-1)?.text || "",
      facts: [...facts.values()].slice(-8)
    };
  }

  function resolveAssistantReply(query) {
    const normalized = normalize(query);
    if (!lastAssistantAct || normalized.length > 100) return null;
    const asksForTopics = /^(а )?(о чем|про что)( еще)?$/.test(normalized)
      || /^(какие темы|о чем можно поговорить|что ты можешь рассказать)$/.test(normalized);
    if (lastAssistantAct.act === "offer" && asksForTopics) {
      return { type: "offer_reply", previous: lastAssistantAct, topic: lastAssistantAct.topic };
    }
    const shortFollowUp = /^(а )?(почему|зачем|как|каким образом|быстрее|медленнее|эффективнее|дольше|сколько|и что|что еще|а еще|а если|подробнее|расскажи подробнее|а дальше|что дальше)$/.test(normalized);
    if (shortFollowUp && (currentTopic || lastAssistantAct.topic)) {
      return { type: "follow_up", previous: lastAssistantAct, topic: currentTopic || lastAssistantAct.topic };
    }
    return null;
  }

  function resolveFollowUp(query) {
    const context = getContext(), normalized = normalize(query);
    const refersBack = /^(а |и )?(он|она|оно|они|его|ее|их|это|этот|эта|эти|там|туда|так)\b/.test(normalized)
      || /^(подробнее|расскажи подробнее|а подробнее|что насчет (него|нее|этого|этой|них)|а насчет (него|нее|этого|этой|них)|а почему так|почему так|а зачем так|что дальше|а дальше)$/.test(normalized)
      || /^(а |и )?(первый|второй|третий|четвертый|последний|предыдущий)$/.test(normalized);
    if (normalized.length > 80 || !refersBack || (!context.topic && !context.lastUserMessage)) return null;
    return context;
  }
  async function recallClaims(subject, predicate = null) {
    const response = await fetch("/api/assistant/dialogue-recall", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, predicate, limit: 20 })
    });
    if (!response.ok) throw new Error("Dialogue recall failed: " + response.status);
    const result = await response.json();
    // Claims remain assertions with provenance; recall does not verify them.
    return { claims: Array.isArray(result.claims) ? result.claims : [], hasMore: !!result.has_more };
  }
  root.conversationMemory = Object.freeze({
    recallClaims, submitSemanticClaims,
    ready, addTurn, getContext, getSummary, resolveFollowUp, resolveAssistantReply,
    setTopic(topic) { if (topic) currentTopic = clean(topic); },
    setKnowledgeContext(context) {
      knowledgeContext = context && typeof context === "object"
        ? { entryId: context.entryId || null, subject: clean(context.subject),
            items: Array.isArray(context.items) ? context.items.map(clean).filter(Boolean) : [] }
        : null;
    },
    getKnowledgeContext() {
      return knowledgeContext ? { ...knowledgeContext, items: [...knowledgeContext.items] } : null;
    },
    clear() { turns.length = 0; facts.clear(); onceKeys.clear(); currentTopic = null; lastAssistantAct = null; knowledgeContext = null; }
  });
})();