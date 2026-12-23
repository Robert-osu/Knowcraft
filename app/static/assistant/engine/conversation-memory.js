// TODO(audit 2026-12-21): Контекст темы и прошлых реплик не заменяет общей модели
// речевых актов. Согласовать представление уточнений, возражений, исправлений и продолжений
// с semantic-core и планировщиком ответа; не превращать сообщения пользователя в факты.

(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MAX_TURNS = 100, MAX_FACTS = 32, MAX_TEXT = 420, MAX_ASSISTANT_TEXT = 4000;
  const turns = [];
  const facts = new Map();
  const personalEvents = new Map();
  const onceKeys = new Set();
  let currentTopic = null, currentTopicTurn = null, sequence = 0, lastAssistantAct = null;
  let knowledgeContext = null;
  let pendingPrompt = null;
  let pendingTask = null;
  const topicHistory = [];
  const resolvedPrompts = [];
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
  let activeDialogueActivityId = null;
  let activeDialogueActivityPromise = null;
  let lastDialogueActivityId = null;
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
    return turnId;
  }

  async function beginDialogueActivity(turn) {
    const previousPromise = activeDialogueActivityPromise;
    const previousId = activeDialogueActivityId;
    activeDialogueActivityId = null;
    activeDialogueActivityPromise = null;
    lastDialogueActivityId = null;
    if (previousId || previousPromise) {
      const id = previousId || await previousPromise;
      if (id) root.agentAwareness?.recordActivityEvent?.(id, "superseded-by-new-message", {
        status: "interrupted", context: { reason: "new-player-message", next_turn_id: turn.id }
      }).catch(() => {});
    }
    if (!root.agentAwareness?.startActivity) return null;
    const promise = root.agentAwareness.startActivity({
      action_type: "dialogue-turn", initiator: "player",
      goal: "Понять исправленное сообщение игрока, определить его смысл и подготовить ответ или действие.",
      context: { session_id: dialogueSession, turn_id: turn.id, topic: turn.topic, message_length: turn.text.length },
      provenance: { channel: "dialogue", source_type: "dialogue-turn", session_id: dialogueSession, speaker: "player" }
    }).then(activity => {
      activeDialogueActivityId = activity.id;
      lastDialogueActivityId = activity.id;
      return activity.id;
    }).catch(error => { console.warn("[Knowcraft dialogue memory] Activity start failed:", error); return null; });
    activeDialogueActivityPromise = promise;
    const id = await promise;
    if (id) await root.agentAwareness.recordActivityEvent(id, "player-message-recorded", {
      progress: { turn_id: turn.id, topic: turn.topic, message_length: turn.text.length }
    }).catch(() => {});
    return id;
  }
  async function recordDialogueActivityEvent(eventType, payload = {}) {
    const pending = activeDialogueActivityPromise;
    const id = activeDialogueActivityId || (pending ? await pending : null);
    if (!id || !root.agentAwareness?.recordActivityEvent) return null;
    return root.agentAwareness.recordActivityEvent(id, eventType, payload).catch(error => {
      console.warn("[Knowcraft dialogue memory] Activity event failed:", error); return null;
    });
  }
  async function finishDialogueActivity(turn, result = {}) {
    await recordDialogueActivityEvent("assistant-response", {
      status: "completed", result: { assistant_turn_id: turn.id, response_length: turn.text.length,
        response_act: result.act || "answer", topic: turn.topic }
    });
    lastDialogueActivityId = activeDialogueActivityId || lastDialogueActivityId;
    activeDialogueActivityId = null;
    activeDialogueActivityPromise = null;
  }
  function getCurrentActivityId() { return activeDialogueActivityId || lastDialogueActivityId || null; }

  const ready = fetch("/api/assistant/dialogue-memory?session_id=" + encodeURIComponent(dialogueSession), {
    credentials: "same-origin"
  }).then(response => {
    if (!response.ok) throw new Error("Dialogue memory restore failed: " + response.status);
    return response.json();
  }).then(result => {
    const restored = Array.isArray(result.turns) ? result.turns : [];
    for (const item of restored) {
      const turn = { role: item.role, text: cleanTurnText(item.text, item.role), topic: item.topic || null, timestamp: ++sequence, createdAt: item.created_at || null };
      turns.push(turn);
      if (turn.role === "user") { extractUserFacts(turn.text, turn.timestamp); extractPersonalEvents(turn.text, turn.timestamp, turn.createdAt); }
      if (turn.topic) updateTopic(turn.topic, turn.timestamp);
      if (turn.role === "user" && pendingPrompt && lastAssistantAct?.timestamp === pendingPrompt.turnTimestamp) {
        pendingPrompt.candidateTurn = turn.timestamp;
        pendingPrompt.candidateText = turn.text;
      }
      if (turn.role === "assistant") {
        if (pendingPrompt?.candidateTurn) pendingPrompt = null;
        const act = /можешь спросить|могу (подсказать|рассказать)|давай поговорим/i.test(turn.text)
          ? "offer" : /\?\s*$/.test(turn.text) ? "question" : "answer";
        lastAssistantAct = { act, text: turn.text, topic: turn.topic || currentTopic, timestamp: turn.timestamp };
        if (act === "question") bindTaskPrompt(turn, lastAssistantAct);
      }
    }
    while (turns.length > MAX_TURNS) turns.shift();
    persistenceAvailable = true;
  }).catch(error => {
    persistenceAvailable = false;
    console.error("[Knowcraft assistant] Could not restore dialogue memory:", error);
  });
  function updateTopic(topic, sourceTurn = null) {
    const value = clean(topic);
    if (!value || value === currentTopic) return;
    if (currentTopic) {
      topicHistory.push({ topic: currentTopic, turnTimestamp: currentTopicTurn, returnedAt: null });
      while (topicHistory.length > 12) topicHistory.shift();
    }
    currentTopic = value;
    currentTopicTurn = sourceTurn;
  }
function bindTaskPrompt(turn, act) {
    pendingPrompt = createPrompt(turn, act);
    if (pendingTask && turn.topic === "intent-clarification") {
      pendingPrompt.taskId = pendingTask.id;
      pendingPrompt.expectedArgumentRole = pendingTask.missingArguments?.[0]?.role || null;
      pendingTask.promptTurn = turn.timestamp;
      pendingTask.promptArgumentRole = pendingPrompt.expectedArgumentRole;
    }
  }
  function createPrompt(turn, act) {
    const question = clean(turn.text);
    const clarification = /уточни|уточните|какой именно|какая именно|какое именно|какие именно|что именно|куда именно|кого именно|чего именно/i.test(question)
      || /intent-clarification/i.test(String(turn.topic || ""));
    const expectedResponse = /куда|где|место назначения/i.test(question) ? "location"
      : /кого|что именно|какой(?: именно)? объект|какую скалу|какой(?: именно)? кристалл/i.test(question) ? "object"
      : /почему|зачем/i.test(question) ? "reason"
      : /какой|какая|какое|какие|уточни|уточните/i.test(question) ? "clarification"
      : "free-form";
    return { id: "prompt-" + turn.timestamp, type: clarification ? "clarification" : "question",
      question, expectedResponse, topic: act.topic || null, turnTimestamp: turn.timestamp,
      candidateTurn: null, status: "pending" };
  }
  function clean(value) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  }
  function cleanTurnText(value, role) {
    const limit = role === "assistant" ? MAX_ASSISTANT_TEXT : MAX_TEXT;
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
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
  function parseRelativeDate(value, recordedAt) {
    const base = recordedAt && !Number.isNaN(Date.parse(recordedAt)) ? new Date(recordedAt) : new Date();
    const date = new Date(base.getFullYear(), base.getMonth(), base.getDate());
    const normalized = normalize(value);
    if (/(?<![\p{L}\p{N}_])позавчера(?![\p{L}\p{N}_])/u.test(normalized)) date.setDate(date.getDate() - 2);
    else if (/(?<![\p{L}\p{N}_])вчера(?![\p{L}\p{N}_])/u.test(normalized)) date.setDate(date.getDate() - 1);
    return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  }
  function extractPersonalEvents(text, sourceTurn, recordedAt = null) {
    const value = clean(text);
    const match = value.match(/^я\s+(?:(сегодня|вчера|позавчера)\s+)?(обедал(?:а)?|ужинал(?:а)?|завтракал(?:а)?|ел(?:а)?|кушал(?:а)?|питался(?:ась)?)\s+(.+)$/iu);
    if (!match) return 0;
    const when = match[1] || "сегодня";
    const action = /обедал/iu.test(match[2]) ? "обедал" : /ужинал/iu.test(match[2]) ? "ужинал"
      : /завтракал/iu.test(match[2]) ? "завтракал" : "ел";
    const object = clean(match[3]).replace(/[.!?]+$/u, "");
    if (!object) return 0;
    const event = {
      kind: "personal_event", eventType: "meal", action, object,
      occurredOn: parseRelativeDate(when, recordedAt),
      timeExpression: when, sourceText: value, sourceTurn,
      sourceRecordedAt: recordedAt || new Date().toISOString(),
      source: "user-reported", verification: "not_independently_verified"
    };
    const key = [event.eventType, event.action, normalize(event.object), event.occurredOn].join("|");
    personalEvents.set(key, event);
    while (personalEvents.size > MAX_FACTS) personalEvents.delete(personalEvents.keys().next().value);
    return 1;
  }
  function recallPersonalEvent(question) {
    const normalized = normalize(question);
    if (!/(?<![\p{L}\p{N}_])(?:ел|ела|обедал|обедала|питался|питалась|кушал|кушала)(?![\p{L}\p{N}_])/u.test(normalized)
      || !/(?<![\p{L}\p{N}_])я(?![\p{L}\p{N}_])/u.test(normalized)) return null;
    const requestedTimeExpression = normalized.match(
      /(?<![\p{L}\p{N}_])(позавчера|вчера|сегодня)(?![\p{L}\p{N}_])/u
    )?.[1] || null;
    const referenceAt = turns.length ? turns[turns.length - 1].createdAt : null;
    const requestedDate = requestedTimeExpression ? parseRelativeDate(requestedTimeExpression, referenceAt) : null;
    const tokens = normalized.split(" ").filter(word => !new Set(["питался","питалась","ел","ела","обедал","обедала","кушал","кушала","ли","я","вчера","сегодня","позавчера","что","чем","на","обед"]).has(word));
    const stem = word => word.replace(/(?:ом|ем|ой|ей|ами|ями|ах|ях|ов|ев|а|я|у|ю|е|ы)$/u, "");
    const candidates = [...personalEvents.values()].filter(event => {
      if (requestedDate && event.occurredOn !== requestedDate) return false;
      const objectWords = normalize(event.object).split(" ").map(stem).filter(word => word.length > 2);
      return objectWords.length > 0 && objectWords.some(word => tokens.some(token => stem(token) === word));
    });
    if (candidates.length !== 1) return null;
    const event = candidates[0];
    const dateLabel = event.timeExpression === "вчера" ? "вчера" : event.timeExpression === "позавчера" ? "позавчера" : "сегодня";
    return {
      text: "Да. Ты сообщал, что " + dateLabel + " " + event.action + " " + event.object
        + ". Я опираюсь на твоё сообщение, а не на независимую проверку.",
      event
    };
  }

  function addTurn(role, text, metadata = {}) {
    const value = cleanTurnText(text, role);
    if (!value) return;
    if (metadata.onceKey && onceKeys.has(metadata.onceKey)) return;
    if (metadata.onceKey) onceKeys.add(metadata.onceKey);
    // Loading/progress messages are not part of the meaningful conversation.
    if (role === "assistant" && /^(сейчас (определю|попробую)|приняла\. ищу|сохраняю текущие координаты|прокладываю путь|ищу точку)/i.test(value)) return;
    const turn = { role, text: value, topic: metadata.topic || currentTopic || null, timestamp: ++sequence, createdAt: new Date().toISOString() };
    turn.id = persistTurn(turn);
    turns.push(turn);
    if (role === "user" && pendingPrompt && lastAssistantAct?.timestamp === pendingPrompt.turnTimestamp) {
      pendingPrompt.candidateTurn = turn.timestamp;
      pendingPrompt.candidateText = value;
    }
    if (role === "assistant") {
      if (pendingPrompt?.candidateTurn) {
        resolvedPrompts.push({ ...pendingPrompt, status: "unresolved-after-following-response" });
        while (resolvedPrompts.length > 8) resolvedPrompts.shift();
        pendingPrompt = null;
      }
      const act = metadata.act || (/можешь спросить|могу (подсказать|рассказать)|давай поговорим/i.test(value)
        ? "offer" : /\?\s*$/.test(value) ? "question" : "answer");
      lastAssistantAct = { act, text: value, topic: metadata.topic || currentTopic, timestamp: turn.timestamp };
      if (act === "question") bindTaskPrompt(turn, lastAssistantAct);
      finishDialogueActivity(turn, { act }).catch(() => {});
    }
    while (turns.length > MAX_TURNS) turns.shift();
    if (role === "user") {
      beginDialogueActivity(turn).catch(() => {});
      extractUserFacts(value, turn.timestamp);
      extractPersonalEvents(value, turn.timestamp, turn.createdAt);
      root.dialogueKnowledge?.submitDialogueClaims?.(turn, [...facts.values()], dialogueSession);
    }
    if (metadata.topic) updateTopic(metadata.topic, turn.timestamp);
  }
  function resolvePendingPrompt({ promptTimestamp, responseTurn, relation = "answer" } = {}) {
    if (!pendingPrompt || pendingPrompt.turnTimestamp !== promptTimestamp
      || pendingPrompt.candidateTurn !== responseTurn) return false;
    resolvedPrompts.push({ ...pendingPrompt, status: "answered", responseTurn, relation });
    while (resolvedPrompts.length > 8) resolvedPrompts.shift();
    pendingPrompt = null;
    return true;
  }
  function resolveTopicReturn(query) {
    const normalized = normalize(query);
    const match = normalized.match(/^(?:а )?(?:вернемся к|возвращаемся к|возвращаясь к|снова о|снова про)\s+(.+)$/u);
    if (!match) return null;
    const requested = match[1];
    const found = [...topicHistory].reverse().find(item => {
      const topic = normalize(item.topic);
      return topic && (requested === topic || requested.includes(topic) || topic.includes(requested));
    });
    if (!found) return null;
    const previousTopic = currentTopic;
    if (previousTopic && previousTopic !== found.topic) topicHistory.push({ topic: previousTopic, turnTimestamp: currentTopicTurn, returnedAt: null });
    currentTopic = found.topic;
    currentTopicTurn = found.turnTimestamp || null;
    found.returnedAt = ++sequence;
    return { topic: currentTopic, sourceTurn: found.turnTimestamp || null, previousTopic };
  }
  function getContext(query = "") {
    const recent = turns.slice(-8);
    const lastUser = [...recent].reverse().find(turn => turn.role === "user");
    const relevantFacts = [...facts.values()].slice(-12);
    return {
      topic: currentTopic, recent, facts: relevantFacts, lastUserMessage: lastUser?.text || "", lastAssistant: lastAssistantAct,
      pendingPrompt: pendingPrompt ? { ...pendingPrompt } : null,
      pendingTask: pendingTask ? JSON.parse(JSON.stringify(pendingTask)) : null,
      previousTopics: topicHistory.slice(-8).map(item => ({ ...item })),
      lastResolvedPrompt: resolvedPrompts[resolvedPrompts.length - 1] || null,
      text: [
        currentTopic ? "Текущая тема: " + currentTopic : "",
        relevantFacts.length ? "Известные сведения: " + relevantFacts.map(item => "[" + item.kind + "] " + item.text).join(" | ") : "",
        recent.length ? "Последние реплики: " + recent.map(turn => (turn.role === "user" ? "Пользователь: " : "Комплекс: ") + turn.text).join(" | ") : "",
        query ? "Новый вопрос: " + clean(query) : ""
      ].filter(Boolean).join("\n")
    };
  }
  function isTechnicalFallback(value) {
    const text = String(value || "").trim();
    return /^по запросу\s+.+\s+генератор не наш[её]л достаточн\w+ подтвержденн\w+ фактов/iu.test(text)
      || /^(?:обработка запроса не завершилась|для этого запроса не удалось сформировать ответ из подтверждённых фактов)/iu.test(text);
  }
  function summarizeDialogue() {
    const userTurns = turns.filter(turn => turn.role === "user").slice(-16);
    const candidates = [];
    const seen = new Set();
    for (const turn of userTurns) {
      for (const clause of splitIntoClauses(turn.text)) {
        const normalized = normalize(clause);
        if (!normalized || seen.has(normalized) || normalized.length < 18) continue;
        if (/^(привет|здравствуй|доброе утро|добрый вечер|спасибо|благодарю|ок|хорошо|понятно)\b/u.test(normalized)) continue;
        if (/^(?:что ты помнишь|о чем мы говорили|про что мы говорили|что я тебе говорил)\b/u.test(normalized)) continue;
        seen.add(normalized);
        candidates.push({ text: clause, timestamp: turn.timestamp });
      }
    }
    const recentFacts = [...facts.values()].slice(-8);
    const factGroups = [
      { kind: "goal", label: "Ты хочешь" },
      { kind: "preference", label: "Ты предпочитаешь" },
      { kind: "fact", label: "Ты рассказывал, что" },
      { kind: "identity", label: "Ты уточнял, что" },
      { kind: "correction", label: "Ты уточнил, что" }
    ];
    const factEssence = factGroups.map(group => {
      const item = [...recentFacts].reverse().find(fact => fact.kind === group.kind);
      if (!item) return "";
      const detail = String(item.value || item.text || "").replace(/[.!?]+$/u, "").trim();
      return detail ? group.label + " " + detail : "";
    }).filter(Boolean).slice(0, 3);
    if (factEssence.length) return factEssence.join("; ") + ".";
    if (!candidates.length) return "";
    // If no structured personal facts were extracted, keep a few
    // representative user statements rather than returning a transcript.
    const ranked = candidates.map(item => {
      const normalized = normalize(item.text);
      const lengthScore = Math.min(normalized.length, 110) / 110;
      const questionPenalty = /[?？]$/.test(item.text) ? 0.12 : 0;
      const commandPenalty = /^(?:сделай|добавь|удали|исправь|покажи|открой|запусти)\b/iu.test(item.text) ? 0.18 : 0;
      return { ...item, score: lengthScore - questionPenalty - commandPenalty };
    }).sort((a, b) => b.score - a.score || b.timestamp - a.timestamp);
    const selected = ranked.slice(0, 3).sort((a, b) => a.timestamp - b.timestamp);
    const compact = selected.map(item => item.text.replace(/[.!?]+$/u, "").trim())
      .map(value => value.length > 105 ? value.slice(0, 102).trimEnd() + "…" : value);
    if (compact.length === 1) return compact[0] + ".";
    if (compact.length === 2) return compact[0] + "; также " + compact[1] + ".";
    return compact[0] + "; кроме того, " + compact[1] + " и " + compact[2] + ".";
  }

  function getSummary() {
    return {
      topic: currentTopic,
      persistenceAvailable,
      essence: summarizeDialogue(),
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
    const refersBack = /^(?:а |и )?(?:он|она|оно|они|его|ее|их|это|этот|эта|эти|там|туда|так)(?=$|\s)/u.test(normalized)
      || /^(?:подробнее|расскажи подробнее|а подробнее|(?:что|а) насчет (?:него|нее|этого|этой|них)|а почему так|почему так|а зачем так|что дальше|а дальше)$/u.test(normalized)
      || /^(?:а |и )?(?:первый|второй|третий|четвертый|последний|предыдущий)$/u.test(normalized);
    if (normalized.length > 80 || !refersBack || (!context.topic && !context.lastUserMessage)) return null;

    // JavaScript's word boundary is ASCII-only; use whitespace boundaries
    // for normalized Russian tokens instead.
    const ordinal = normalized.match(/(?:^|\s)(первый|второй|третий|четвертый|последний|предыдущий)(?=$|\s)/u);
    const items = knowledgeContext?.items || [];
    let entity = knowledgeContext?.subject || "";
    let evidenceTerm = entity;
    if (ordinal) {
      const indexes = { первый: 0, второй: 1, третий: 2, четвертый: 3,
        последний: items.length - 1, предыдущий: items.length - 2 };
      evidenceTerm = items[indexes[ordinal[1]]] || "";
      entity = evidenceTerm ? "навык " + evidenceTerm : "";
    } else if (items.length > 1 && /(?:^|\s)(?:он|она|оно|они|его|ее|их|это|этот|эта|эти)(?=$|\s)/u.test(normalized)) {
      return { ...context, resolvedReference: null, unresolvedReferences: [{
        text: query, candidates: items.map(item => "навык " + item),
        reason: "multiple-recent-knowledge-items"
      }] };
    }

    const previousAssistant = [...context.recent].reverse().find(turn => turn.role === "assistant");
    if (entity && previousAssistant && evidenceTerm
      && normalize(previousAssistant.text).includes(normalize(evidenceTerm))) {
      return {
        ...context,
        resolvedReference: { entity, source: "knowledge-context", sourceTurn: previousAssistant.timestamp || null },
        unresolvedReferences: []
      };
    }
    return { ...context, resolvedReference: null, unresolvedReferences: [{
      text: query, candidates: entity ? [entity] : [],
      reason: entity ? "referent-not-confirmed-in-previous-answer" : "no-grounded-dialogue-referent"
    }] };
  }


  window.addEventListener("knowcraft:assistant-semantic-analysis", event => {
    const analysis = event.detail?.analysis;
    if (!analysis) return;
    recordDialogueActivityEvent("semantic-analysis-completed", { progress: {
      request_id: event.detail?.requestId ?? null,
      speech_act: analysis.discourse?.speechAct || analysis.message?.interpretation?.speechAct || null,
      syntax_status: analysis.message?.syntax?.status || analysis.syntax?.status || null,
      intent_type: analysis.dialogueIntent?.type || analysis.intent?.type || null,
      action: analysis.intent?.action || null
    } }).catch(() => {});
  });
  window.addEventListener("knowcraft:assistant-semantic-analysis-error", event => {
    recordDialogueActivityEvent("semantic-analysis-failed", { error: String(event.detail?.error || event.detail?.message || "semantic-analysis-error") }).catch(() => {});
  });
  window.addEventListener("knowcraft:assistant-turn-complete", event => {
    if (!activeDialogueActivityId && !activeDialogueActivityPromise) return;
    recordDialogueActivityEvent("turn-completed-without-spoken-response", {
      status: "completed", result: { request_id: event.detail?.requestId ?? null, response_suppressed: true }
    }).then(() => { activeDialogueActivityId = null; activeDialogueActivityPromise = null; }).catch(() => {});
  });
  root.conversationMemory = Object.freeze({
    ready, addTurn, getContext, getSummary, getCurrentActivityId, resolveFollowUp, resolveAssistantReply, recallPersonalEvent,
    resolvePendingPrompt, resolveTopicReturn,
    setPendingTask(task) {
      if (!task || typeof task !== "object" || !task.id || !task.intent) { pendingTask = null; return null; }
      pendingTask = JSON.parse(JSON.stringify(task));
      return JSON.parse(JSON.stringify(pendingTask));
    },
    getPendingTask() { return pendingTask ? JSON.parse(JSON.stringify(pendingTask)) : null; },
    clearPendingTask(taskId = null) {
      if (taskId && pendingTask?.id !== taskId) return false;
      pendingTask = null;
      return true;
    },
    setTopic(topic) { if (topic) updateTopic(topic); },
    setKnowledgeContext(context) {
      knowledgeContext = context && typeof context === "object"
        ? { entryId: context.entryId || null, subject: clean(context.subject),
            items: Array.isArray(context.items) ? context.items.map(clean).filter(Boolean) : [] }
        : null;
    },
    getKnowledgeContext() {
      return knowledgeContext ? { ...knowledgeContext, items: [...knowledgeContext.items] } : null;
    },
    clear() { turns.length = 0; facts.clear(); personalEvents.clear(); onceKeys.clear(); topicHistory.length = 0; resolvedPrompts.length = 0; pendingTask = null; currentTopic = null; currentTopicTurn = null; lastAssistantAct = null; pendingPrompt = null; knowledgeContext = null; }
  });
})();