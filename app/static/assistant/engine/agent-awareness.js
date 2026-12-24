(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const CHANNELS = new Set(["pre-entered-knowledge", "dialogue", "game-observation"]);
  const RECORD_TYPES = new Set(["observation", "assertion", "rule", "inference"]);
  const MAX_THOUGHTS = 40;
  const MAX_PROPOSALS = 12;
  const thoughts = [];
  const proposals = new Map();
  let sequence = 0;
  let lastAgentStatus = "";
  let autonomyEnabled = true;
  let reflectionQueued = false;
  let latestSnapshot = null;
  let activeGameActivityId = null;
  let activeGameTaskKey = null;
  let activeGameActivityPromise = null;
  const activityWrites = new Map();
  let gameLifecycle = Promise.resolve();
  function queueGameLifecycle(operation) {
    const next = gameLifecycle.catch(() => null).then(operation);
    gameLifecycle = next;
    return next;
  }

  function clean(value, limit = 300) {
    return String(value == null ? "" : value).replace(/\s+/g, " ").trim().slice(0, limit);
  }

  function safeObject(value, maxBytes = 12000) {
    let serialized;
    try { serialized = JSON.stringify(value == null ? null : value); }
    catch (_) { throw new TypeError("Knowledge value must be JSON serializable."); }
    if (serialized.length > maxBytes) throw new RangeError("Knowledge value exceeds the allowed size.");
    return JSON.parse(serialized);
  }

  function getRuntimeSnapshot() {
    const gameAgent = window.KnowcraftGameAgent;
    let gameState = null;
    let agentStatus = null;
    let availableActions = [];
    try { gameState = gameAgent?.getState?.() || null; } catch (_) {}
    try { agentStatus = gameAgent?.getStatus?.() || null; } catch (_) {}
    try { availableActions = gameAgent?.getActions?.() || []; } catch (_) {}
    const dialogue = root.conversationMemory?.getContext?.() || {};
    return {
      identity: { id: "assistant", name: "Комплекс", project: "Knowcraft" },
      interaction: {
        receivesPlayerMessages: true,
        awaitingPlayerMessage: !dialogue.pendingPrompt && !dialogue.pendingTask && !agentStatus?.activeTask,
        pendingPrompt: dialogue.pendingPrompt?.question || null,
        pendingTask: dialogue.pendingTask?.id || null
      },
      game: {
        connected: Boolean(gameAgent),
        ready: Boolean(gameState?.ready),
        player: gameState?.ready ? gameState.player : null,
        activity: gameState?.activity || null,
        world: gameState?.world ? {
          width: gameState.world.width,
          height: gameState.world.height,
          mapRevision: gameState.world.mapRevision,
          canNavigate: gameState.world.canNavigate
        } : null
      },
      agent: {
        state: agentStatus?.state || "unavailable",
        activeTask: agentStatus?.activeTask || null,
        queuedTasks: Number(agentStatus?.queuedTasks) || 0,
        availableActions: Array.isArray(availableActions) ? availableActions.slice() : []
      },
      observedAt: new Date().toISOString()
    };
  }

  function buildKnowledgeEntry() {
    return {
      id: "assistant-runtime-capabilities",
      topic: "assistant-role",
      verification: {
        status: "verified",
        review: "runtime-contract-and-module-registration",
        source: "Knowcraft assistant runtime and game agent APIs"
      },
      questions: [
        "Какие данные ты получаешь?",
        "Что ты наблюдаешь в игровом мире?",
        "Ты ждёшь моих сообщений?",
        "Как ты узнаёшь состояние игрока?",
        "Как ты взаимодействуешь с игровым миром?"
      ],
      keywords: [
        "данные игрока", "состояние игрока", "игровой мир", "игровые события",
        "ожидание сообщения", "снимок состояния", "наблюдение"
      ],
      searchText: [
        "Комплекс получает сообщения игрока через диалоговый runtime.",
        "Комплекс может получать снимок состояния игрока и игрового мира через AgentPlayerContext.",
        "Комплекс наблюдает игровые события и состояние выполняемых агентом задач.",
        "Когда нет незавершённого диалога или задачи, Комплекс ожидает следующее сообщение игрока."
      ].join(" "),
      facts: {
        name: "Комплекс",
        subject: "Комплекс",
        properties: {
          receives_player_messages: true,
          supports_player_state_snapshot: true,
          observes_game_events: true,
          waits_for_player_messages_when_idle: true,
          supports_agent_actions: true
        },
        grammar: { gender: "f", forms: ["Комплекс", "Комплекса", "Комплексу", "Комплекс", "Комплексом", "Комплексе"] }
      }
    };
  }

  function buildRuntimeObservationEntry(snapshot = getRuntimeSnapshot()) {
    return {
      id: "assistant-current-runtime-state",
      topic: "assistant-runtime",
      verification: {
        status: "unverified",
        reason: "volatile-runtime-observation",
        provenance: { channels: ["game-observation", "dialogue"], observedAt: snapshot.observedAt }
      },
      questions: [
        "Что ты сейчас делаешь?",
        "Каково твоё текущее состояние?",
        "Какие действия тебе сейчас доступны?",
        "Где сейчас находится игрок?",
        "Что происходит в игровом мире?"
      ],
      keywords: [
        "текущее состояние", "текущая задача", "состояние агента",
        "позиция игрока", "доступные действия", "активность игрока"
      ],
      searchText: [
        "Текущее состояние Комплекса: " + snapshot.agent.state,
        "Подключено игровое окружение: " + snapshot.game.connected,
        "Игровой мир готов: " + snapshot.game.ready,
        "Ожидает сообщение игрока: " + snapshot.interaction.awaitingPlayerMessage,
        "Текущая задача: " + (snapshot.agent.activeTask?.action || "нет"),
        "Действия агента: " + snapshot.agent.availableActions.join(", "),
        "Позиция игрока: " + (snapshot.game.player
          ? snapshot.game.player.tileX + ", " + snapshot.game.player.tileY : "недоступна"),
        "Активность игрока: " + (snapshot.game.activity ? JSON.stringify(snapshot.game.activity) : "недоступна")
      ].join(". "),
      facts: {
        name: "Текущее состояние Комплекса",
        subject: "Комплекс",
        properties: {
          game_connected: snapshot.game.connected,
          game_ready: snapshot.game.ready,
          awaiting_player_message: snapshot.interaction.awaitingPlayerMessage,
          current_agent_state: snapshot.agent.state,
          current_task: snapshot.agent.activeTask?.action || null,
          queued_tasks: snapshot.agent.queuedTasks,
          available_agent_actions: snapshot.agent.availableActions,
          player_position: snapshot.game.player
            ? { tileX: snapshot.game.player.tileX, tileY: snapshot.game.player.tileY } : null,
          player_activity: snapshot.game.activity
        }
      }
    };
  }

  function augmentKnowledge(knowledge) {
    if (!knowledge || !Array.isArray(knowledge.entries)) return knowledge;
    const snapshot = getRuntimeSnapshot();
    latestSnapshot = snapshot;
    const entries = [buildKnowledgeEntry(), buildRuntimeObservationEntry(snapshot)];
    const entryIds = new Set(entries.map(entry => entry.id));
    return {
      ...knowledge,
      entries: [
        ...knowledge.entries.filter(item => !entryIds.has(item?.id)),
        ...entries
      ]
    };
  }

  async function addKnowledge(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new TypeError("A knowledge record is required.");
    }
    const origin = clean(record.origin, 60);
    const recordType = clean(record.recordType || record.type, 40);
    const subjectName = clean(record.subject || "Комплекс", 180);
    const predicate = clean(record.predicate, 160);
    if (!CHANNELS.has(origin)) throw new TypeError("Unsupported knowledge provenance channel.");
    if (!RECORD_TYPES.has(recordType)) throw new TypeError("Unsupported knowledge record type.");
    if (!predicate) throw new TypeError("A knowledge predicate is required.");
    const value = safeObject(record.value);
    const identity = clean(record.id || ("awareness-" + Date.now() + "-" + (++sequence)), 120)
      .replace(/[^a-zA-Z0-9:_-]/g, "-");
    const subjectId = clean(record.subjectId || "assistant", 180)
      .replace(/[^a-zA-Z0-9:_-]/g, "-");
    const dependencies = Array.isArray(record.dependencies)
      ? record.dependencies.map(item => clean(item, 180)).filter(Boolean).slice(0, 20)
      : [];

    const nodeResponse = await fetch("/api/knowledge-graph/nodes", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: subjectId,
        node_type: "entity",
        name: subjectName,
        aliases: subjectId === "assistant" ? ["Комплекс", "помощник", "ассистент"] : [],
        metadata: { managed_by: "agent-awareness", provenance_channel: origin }
      })
    });
    if (!nodeResponse.ok && nodeResponse.status !== 409) {
      const detail = await nodeResponse.json().catch(() => ({}));
      throw new Error(detail.detail || "Не удалось создать узел знаний.");
    }

    const payload = {
      logical_key: "agent-awareness:" + identity,
      subject_id: subjectId,
      predicate,
      value,
      status: "unverified",
      confidence: 0,
      source: {
        type: "assistant-record",
        origin,
        author: "Комплекс",
        record_type: recordType,
        source_id: identity,
        dependencies,
        activity_id: clean(record.activityId, 64) || null
      },
      context: {
        description: clean(record.description, 1000),
        dependencies,
        activity_id: clean(record.activityId, 64) || null,
        recorded_by: "agent-awareness"
      },
      actor: "assistant"
    };
    const response = await fetch("/api/knowledge-graph/facts", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.detail || "Не удалось сохранить запись знаний.");
    }
    const result = await response.json();
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-knowledge-updated", {
      detail: { origin, recordType, factId: result.id || result.fact?.id || null }
    }));
    return result;
  }

  function makeActivityEventId(activityId, eventType) {
    return clean(activityId, 64) + ":" + clean(eventType, 24) + ":" + Date.now() + ":" + (++sequence);
  }
  async function startActivity(payload) {
    const response = await fetch("/api/assistant/activities", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
    });
    if (!response.ok) { const detail = await response.json().catch(() => ({})); throw new Error(detail.detail || "Не удалось сохранить начало деятельности."); }
    return (await response.json()).activity;
  }
  function recordActivityEvent(activityId, eventType, payload = {}) {
    if (!activityId) return Promise.resolve(null);
    // Preserve event order even when progress and completion arrive together.
    const previous = activityWrites.get(activityId) || Promise.resolve();
    const write = previous.catch(() => null).then(() => sendActivityEvent(activityId, eventType, payload));
    activityWrites.set(activityId, write);
    const cleanup = () => { if (activityWrites.get(activityId) === write) activityWrites.delete(activityId); };
    write.then(cleanup, cleanup);
    return write;
  }
  async function sendActivityEvent(activityId, eventType, payload) {
    const response = await fetch("/api/assistant/activities/" + encodeURIComponent(activityId) + "/events", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event_id: payload.event_id || makeActivityEventId(activityId, eventType),
        event_type: eventType, status: payload.status || null,
        progress: safeObject(payload.progress || {}, 12000),
        result: safeObject(payload.result || {}, 12000),
        context: safeObject(payload.context || {}, 12000),
        error: clean(payload.error, 3000)
      })
    });
    if (!response.ok) { const detail = await response.json().catch(() => ({})); throw new Error(detail.detail || "Не удалось сохранить событие деятельности."); }
    return (await response.json()).activity;
  }
  async function listActivities(filters = {}) {
    const query = new URLSearchParams(filters).toString();
    const response = await fetch("/api/assistant/activities" + (query ? "?" + query : ""), { credentials: "same-origin" });
    if (!response.ok) throw new Error("Не удалось загрузить историю деятельности.");
    return response.json();
  }
  function persistActivityEvent(id, type, payload = {}) {
    return recordActivityEvent(id, type, payload).catch(error => {
      console.warn("[Knowcraft activity memory] Event persistence failed:", error); return null;
    });
  }
  async function trackGameAgentStatus(status) {
    const task = status?.activeTask;
    const taskId = clean(task?.taskId || task?.id, 120);
    if (task && taskId) {
      if (activeGameTaskKey && activeGameTaskKey !== taskId) {
        const oldId = activeGameActivityId || (activeGameActivityPromise ? await activeGameActivityPromise : null);
        if (oldId) await persistActivityEvent(oldId, "interrupted", {
          status: "interrupted", context: { reason: "superseded-by-next-task", next_task_id: taskId }
        });
        activeGameActivityId = null; activeGameTaskKey = null; activeGameActivityPromise = null;
      }
      if (activeGameTaskKey !== taskId) {
        activeGameTaskKey = taskId; activeGameActivityId = null;
        activeGameActivityPromise = (async () => {
          const actionType = clean(task.action || "game-agent-task", 80);
          const previous = await listActivities({ action_type: actionType, status: "paused", limit: "100" })
            .catch(() => ({ activities: [] }));
          const resumed = (previous.activities || []).find(item => item.context?.task_id === taskId);
          const activity = resumed || await startActivity({
            action_type: actionType, initiator: "assistant",
            goal: "Выполнить игровую задачу Комплекса: " + clean(task.action || "действие", 100),
            context: { task_id: taskId, task, initial_status: status },
            provenance: { channel: "game-observation", source_type: "agent-task", author: "Комплекс" }
          });
          activeGameActivityId = activity.id;
          if (resumed) await persistActivityEvent(activity.id, "reattached-after-restart", {
            status: "running", context: { reattached_at: new Date().toISOString(), current_agent_status: status }
          });
          return activity.id;
        })().catch(error => {
          console.warn("[Knowcraft activity memory] Could not restore game activity:", error); activeGameTaskKey = null; return null;
        });
      }
      const id = activeGameActivityId || await activeGameActivityPromise;
      if (id) await persistActivityEvent(id, "progress", { status: "running", progress: { agent_status: status, active_task: task } });
    }
    const terminal = status?.lastResult || status?.lastError;
    const terminalId = clean(terminal?.taskId, 120);
    if (terminalId && terminalId === activeGameTaskKey) {
      const id = activeGameActivityId || (activeGameActivityPromise ? await activeGameActivityPromise : null);
      if (!id) return;
      const failed = Boolean(status.lastError?.taskId === terminalId);
      await persistActivityEvent(id, failed ? "failed" : "completed", {
        status: failed ? "failed" : "completed",
        result: failed ? {} : { game_result: status.lastResult?.result || status.lastResult },
        error: failed ? clean(status.lastError?.message, 3000) : ""
      });
      activeGameActivityId = null; activeGameTaskKey = null; activeGameActivityPromise = null;
    }
  }

  function rememberThought(kind, detail, conclusion, goal = null) {
    const thought = Object.freeze({
      id: "thought-" + (++sequence),
      kind,
      detail: clean(detail, 500),
      conclusion: clean(conclusion, 500),
      goal: goal ? clean(goal, 240) : null,
      observedAt: new Date().toISOString(),
      provenance: { origin: "game-observation", author: "Комплекс", recordType: "inference" }
    });
    thoughts.push(thought);
    while (thoughts.length > MAX_THOUGHTS) thoughts.shift();
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-thought", { detail: thought }));
    return thought;
  }

  function reflect(reason = "manual") {
    if (!autonomyEnabled) return null;
    const snapshot = getRuntimeSnapshot();
    latestSnapshot = snapshot;
    if (!snapshot.game.connected) {
      return rememberThought("environment-unavailable", "Игровой агент пока не подключён.", "Ожидаю подключения игрового окружения.", "wait-for-game-agent");
    }
    if (!snapshot.game.ready) {
      return rememberThought("environment-loading", "Игровой агент подключён, но снимок мира ещё не готов.", "Сначала необходимо дождаться готовности игрового мира.", "wait-for-world");
    }
    if (snapshot.agent.activeTask) {
      return rememberThought("task-monitoring", "Выполняется действие: " + snapshot.agent.activeTask.action + ".", "Наблюдаю за выполнением текущей задачи и не запускаю конкурирующие действия.", "monitor-current-task");
    }
    if (snapshot.interaction.awaitingPlayerMessage) {
      return rememberThought("awaiting-player", "Незавершённая задача или вопрос игроку отсутствуют.", "Могу продолжать наблюдение и ожидаю следующего сообщения игрока.", "await-player-message");
    }
    return rememberThought("dialogue-context", "Есть незавершённый контекст диалога.", "Сохраняю контекст и ожидаю продолжения от игрока.", "preserve-dialogue-context");
  }

  function scheduleReflection(reason) {
    if (reflectionQueued || !autonomyEnabled) return;
    reflectionQueued = true;
    Promise.resolve().then(() => {
      reflectionQueued = false;
      reflect(reason);
    });
  }

  function proposeAction(action, args = {}, rationale = "") {
    const gameAgent = window.KnowcraftGameAgent;
    const available = new Set(gameAgent?.getActions?.() || []);
    const name = clean(action, 48);
    if (!available.has(name)) throw new Error("Действие недоступно: " + name);
    const proposal = Object.freeze({
      id: "proposal-" + (++sequence),
      action: name,
      args: safeObject(args, 4000),
      rationale: clean(rationale, 500),
      status: "awaiting-approval",
      controlRevision: Number(gameAgent?.getControlRevision?.()) || 0,
      createdAt: new Date().toISOString()
    });
    proposals.set(proposal.id, proposal);
    while (proposals.size > MAX_PROPOSALS) proposals.delete(proposals.keys().next().value);
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-action-proposed", { detail: proposal }));
    return proposal;
  }

  function approveAction(proposalId) {
    const proposal = proposals.get(String(proposalId || ""));
    if (!proposal || proposal.status !== "awaiting-approval") {
      throw new Error("Предложение действия не найдено или уже обработано.");
    }
    const gameAgent = window.KnowcraftGameAgent;
    if (!gameAgent?.submitTask) throw new Error("Игровой агент сейчас недоступен.");
    if ((Number(gameAgent.getControlRevision?.()) || 0) !== proposal.controlRevision) {
      proposals.delete(proposal.id);
      throw new Error("Предложение устарело после изменения управления игроком.");
    }
    if (gameAgent.getStatus?.().state === "running") {
      throw new Error("Сначала дождись завершения текущего действия.");
    }
    proposals.delete(proposal.id);
    const task = gameAgent.submitTask(proposal.action, proposal.args);
    return { proposalId: proposal.id, task };
  }

  function rejectAction(proposalId) {
    return proposals.delete(String(proposalId || ""));
  }

  async function listLibraryBooks() {
    const response = await fetch("/api/assistant/library/books", { credentials: "same-origin" });
    if (!response.ok) throw new Error("Не удалось получить библиотеку Комплекса.");
    return response.json();
  }

  async function readNextBookChunk(bookId) {
    const response = await fetch("/api/assistant/library/books/" + encodeURIComponent(bookId) + "/next", { credentials: "same-origin" });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.detail || "Не удалось прочитать следующий фрагмент книги.");
    }
    return response.json();
  }

  async function saveBookProgress(bookId, cursor, notes = []) {
    const response = await fetch("/api/assistant/library/books/" + encodeURIComponent(bookId) + "/progress", {
      method: "PUT", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cursor, notes })
    });
    if (!response.ok) throw new Error("Не удалось сохранить прогресс чтения.");
    return response.json();
  }

  function getAgentKnowledge() {
    return {
      baseline: [
        { id: "assistant-identity", origin: "pre-entered-knowledge", recordType: "rule", subject: "Комплекс", predicate: "identity", value: { name: "Комплекс", role: "виртуальный помощник Knowcraft" } },
        { id: "assistant-player-input", origin: "pre-entered-knowledge", recordType: "rule", subject: "Комплекс", predicate: "receives_player_messages", value: true },
        { id: "assistant-game-context", origin: "pre-entered-knowledge", recordType: "rule", subject: "Комплекс", predicate: "can_receive_player_state", value: true },
        { id: "assistant-game-events", origin: "pre-entered-knowledge", recordType: "rule", subject: "Комплекс", predicate: "can_observe_game_events", value: true }
      ],
      runtime: latestSnapshot || getRuntimeSnapshot(),
      thoughts: thoughts.slice(),
      goals: autonomyEnabled ? (latestSnapshot?.agent?.activeTask
        ? ["monitor-current-task"]
        : latestSnapshot?.game?.ready ? ["observe-world", "await-player-message"] : ["wait-for-world"]) : [],
      proposals: [...proposals.values()]
    };
  }

  async function handleGameEvent(event) {
    const detail = event?.detail || {};
    const eventName = clean(detail.event, 80);
    if (!eventName) return;
    scheduleReflection("game-event:" + eventName);
    if (!["rock_hit", "crystal_mined", "player_moved", "world_changed"].includes(eventName)) return;
    const observation = safeObject({ event: eventName, amount: Number(detail.amount) || 1, data: safeObject(detail.data || {}) });
    let activityId = activeGameActivityId;
    try {
      if (!activityId) {
        const activity = await startActivity({
          action_type: "game-observation", initiator: "environment",
          goal: "Зафиксировать игровое наблюдение.", context: observation,
          provenance: { channel: "game-observation", source_type: "world-event" }
        });
        activityId = activity.id;
        await recordActivityEvent(activityId, "observation", { status: "completed", result: { observation } });
      } else {
        await persistActivityEvent(activityId, "observation", { progress: { observation } });
      }
    } catch (error) {
      console.warn("[Knowcraft activity memory] Observation activity failed:", error);
    }
    addKnowledge({
      id: "game-" + eventName + "-" + Date.now() + "-" + (++sequence),
      origin: "game-observation", recordType: "observation", subject: "Комплекс",
      predicate: "observed_game_event", value: observation, activityId,
      description: "Комплекс зарегистрировала игровое событие."
    }).catch(error => console.warn("[Knowcraft awareness] Observation persistence failed:", error));
  }

  window.addEventListener("knowcraft:game-agent-ready", () => {
    latestSnapshot = getRuntimeSnapshot();
    const status = window.KnowcraftGameAgent?.getStatus?.();
    if (status) queueGameLifecycle(() => trackGameAgentStatus(status)).catch(error => console.warn("[Knowcraft activity memory] Task recovery failed:", error));
    scheduleReflection("game-agent-ready");
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-knowledge-updated", { detail: { reason: "game-agent-ready" } }));
  });
  window.addEventListener("knowcraft:game-event", handleGameEvent);
  window.addEventListener("knowcraft:agent-status", event => {
    const status = event.detail || {};
    const key = [status.state, status.activeTask?.taskId || status.activeTask?.id, status.activeTask?.action, status.queuedTasks, status.lastResult?.taskId, status.lastError?.taskId].join(":");
    if (key === lastAgentStatus) return;
    lastAgentStatus = key;
    queueGameLifecycle(() => trackGameAgentStatus(status)).catch(error => console.warn("[Knowcraft activity memory] Task tracking failed:", error));
    scheduleReflection("agent-status");
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-knowledge-updated", { detail: { reason: "agent-status" } }));
  });
  window.addEventListener("knowcraft:agent-interrupted", event => {
    proposals.clear();
    queueGameLifecycle(async () => {
    const pending = activeGameActivityPromise;
    const activityId = activeGameActivityId || (pending ? await pending : null);
    if (activityId) await persistActivityEvent(activityId, "interrupted", {
      status: "interrupted", context: { interruption: safeObject(event.detail || {}) }
    });
    activeGameActivityId = null; activeGameTaskKey = null; activeGameActivityPromise = null;
    scheduleReflection("player-interrupted-agent");
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-knowledge-updated", { detail: { reason: "player-interrupted-agent" } }));
    addKnowledge({
      id: "player-interruption-" + Date.now() + "-" + (++sequence),
      origin: "game-observation", recordType: "observation", subject: "Комплекс",
      predicate: "autonomous_task_interrupted_by_player",
      value: { reason: clean(event.detail?.reason, 80), inputType: clean(event.detail?.input?.type, 80) },
      activityId, description: "Текущая задача агента была прервана вводом игрока."
    }).catch(error => console.warn("[Knowcraft awareness] Interruption persistence failed:", error));
    }).catch(error => console.warn("[Knowcraft activity memory] Interruption tracking failed:", error));
  });
  window.addEventListener("knowcraft:assistant-corrected-message", () => {
    scheduleReflection("player-message-received");
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-knowledge-updated", { detail: { reason: "player-message-received" } }));
  });
  window.addEventListener("knowcraft:assistant-turn-complete", () => {
    scheduleReflection("dialogue-turn-complete");
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-knowledge-updated", { detail: { reason: "dialogue-turn-complete" } }));
  });

  root.agentAwareness = Object.freeze({
    getRuntimeSnapshot,
    buildKnowledgeEntry,
    buildRuntimeObservationEntry,
    augmentKnowledge,
    getAgentKnowledge,
    listLibraryBooks,
    readNextBookChunk,
    saveBookProgress,
    startActivity,
    recordActivityEvent,
    listActivities,
    addKnowledge,
    reflect,
    getThoughts: () => thoughts.slice(),
    getGoals: () => getAgentKnowledge().goals,
    proposeAction,
    approveAction,
    rejectAction,
    setAutonomyEnabled(value) {
      autonomyEnabled = value !== false;
      if (autonomyEnabled) scheduleReflection("autonomy-enabled");
      return autonomyEnabled;
    },
    isAutonomyEnabled: () => autonomyEnabled
  });

  scheduleReflection("module-loaded");
})();