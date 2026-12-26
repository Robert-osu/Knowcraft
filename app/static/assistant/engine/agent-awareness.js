(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const CHANNELS = new Set(["pre-entered-knowledge", "dialogue", "game-observation"]);
  const RECORD_TYPES = new Set(["observation", "assertion", "rule", "inference"]);
  const MAX_THOUGHTS = 40;
  const MAX_PROPOSALS = 12;
  const GAME_OBSERVATION_DEBOUNCE_MS = 12000;
  const GAME_OBSERVATION_MAX_WAIT_MS = 60000;
  const pendingGameObservations = new Map();
  let gameObservationTimer = 0;
  let gameObservationMaxTimer = 0;
  const thoughts = [];
  const proposals = new Map();
  let sequence = 0;
  let lastAgentStatus = "";
  let autonomyEnabled = true;
  let reflectionQueued = false;
  let latestSnapshot = null;
  let activeGameActivityId = null;
  let activeGameTaskKey = null;
  let lastGameProgressAt = 0;
  const GAME_PROGRESS_PERSIST_INTERVAL_MS = 15000;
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
        awaitingPlayerMessage: !dialogue.pendingPrompt && !dialogue.pendingTask && !agentStatus?.activeTask
          && (!dialogue.goalPlan || ["completed", "failed", "interrupted", "cancelled"].includes(dialogue.goalPlan.status)),
        pendingPrompt: dialogue.pendingPrompt?.question || null,
        pendingTask: dialogue.pendingTask?.id || null,
        goalPlan: dialogue.goalPlan || null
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
        "Кто ты?",
        "Кто такой Комплекс?",
        "Что такое Комплекс?",
        "Какова твоя роль в Knowcraft?",
        "Для чего ты создан?",
        "Какие данные ты получаешь?",
        "Что ты наблюдаешь в игровом мире?",
        "Ты ждёшь моих сообщений?",
        "Как ты узнаёшь состояние игрока?",
        "Как ты взаимодействуешь с игровым миром?"
      ],
      keywords: [
        "кто ты", "кто такой Комплекс", "виртуальный помощник", "роль Комплекса",
        "назначение Комплекса", "помощник Knowcraft",
        "данные игрока", "состояние игрока", "игровой мир", "игровые события",
        "ожидание сообщения", "снимок состояния", "наблюдение"
      ],
      searchText: [
        "Я Комплекс — виртуальный помощник проекта Knowcraft.",
        "Комплекс — диалоговый виртуальный помощник Knowcraft, который взаимодействует с пользователем, помогает работать со знаниями и поддерживает взаимодействие с игровым миром через доступные модули.",
        "Роль Комплекса — помогать пользователю в диалоге, сохранять и учитывать контекст разговора, работать с доступными знаниями и выполнять поддерживаемые действия.",
        "Комплекс получает сообщения игрока через диалоговый runtime.",
        "Комплекс может получать снимок состояния игрока и игрового мира через AgentPlayerContext.",
        "Комплекс наблюдает игровые события и состояние выполняемых агентом задач.",
        "Когда нет незавершённого диалога или задачи, Комплекс ожидает следующее сообщение игрока."
      ].join(" "),
      facts: {
        name: "Комплекс",
        subject: "Комплекс",
        properties: {
          role: "виртуальный помощник проекта Knowcraft",
          description: "Диалоговый помощник для работы со знаниями, контекстом разговора и поддерживаемыми действиями.",
          project: "Knowcraft",
          purpose: "Помогать пользователю в диалоге, работе со знаниями и взаимодействии с игровым миром через доступные модули.",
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
        "Текущая цель: " + (snapshot.interaction.goalPlan?.goal || "нет"),
        "Статус плана: " + (snapshot.interaction.goalPlan?.status || "нет"),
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
          current_goal_plan: snapshot.interaction.goalPlan || null,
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

  // Game telemetry is accumulated in memory and written only after a quiet
  // period (or once per minute during continuous activity). A single hit must
  // never trigger a chain of network writes and graph mutations.
  function flushGameObservations() {
    if (gameObservationTimer) window.clearTimeout(gameObservationTimer);
    if (gameObservationMaxTimer) window.clearTimeout(gameObservationMaxTimer);
    gameObservationTimer = 0;
    gameObservationMaxTimer = 0;
    if (!pendingGameObservations.size) return Promise.resolve(null);
    const observations = [...pendingGameObservations.entries()].map(([event, item]) => ({
      event,
      amount: item.amount,
      lastData: item.lastData,
      firstObservedAt: item.firstObservedAt,
      lastObservedAt: item.lastObservedAt
    }));
    pendingGameObservations.clear();
    return (async () => {
      const activity = await startActivity({
        action_type: "game-observation",
        initiator: "environment",
        goal: "Сохранить агрегированную сводку игровых событий.",
        context: {
          aggregated: true,
          event_types: observations.map(item => item.event),
          total_count: observations.reduce((sum, item) => sum + item.amount, 0)
        },
        provenance: { channel: "game-observation", source_type: "aggregated-world-events", author: "Комплекс" }
      });
      await recordActivityEvent(activity.id, "observation-batch", {
        status: "completed",
        event_id: "game-observation-batch:" + activity.id,
        result: { aggregated: true, observations },
        context: { aggregation_window_ms: GAME_OBSERVATION_MAX_WAIT_MS }
      });
      return activity;
    })().catch(error => {
      console.warn("[Knowcraft activity memory] Aggregated observation persistence failed:", error);
      return null;
    });
  }

  function queueGameObservation(eventName, detail) {
    const now = new Date().toISOString();
    const current = pendingGameObservations.get(eventName) || {
      amount: 0, lastData: {}, firstObservedAt: now, lastObservedAt: now
    };
    current.amount += Math.max(1, Math.floor(Number(detail?.amount) || 1));
    current.lastObservedAt = now;
    try { current.lastData = safeObject(detail?.data || {}, 2000); } catch (_) {}
    pendingGameObservations.set(eventName, current);
    if (gameObservationTimer) window.clearTimeout(gameObservationTimer);
    gameObservationTimer = window.setTimeout(() => { flushGameObservations(); }, GAME_OBSERVATION_DEBOUNCE_MS);
    if (!gameObservationMaxTimer) {
      gameObservationMaxTimer = window.setTimeout(() => { flushGameObservations(); }, GAME_OBSERVATION_MAX_WAIT_MS);
    }
  }
  async function reconcileInterruptedGameActivities(status) {
    const activeTaskId = clean(status?.activeTask?.taskId || status?.activeTask?.id, 120);
    const [running, paused] = await Promise.all([
      listActivities({ status: "running", limit: "100" }).catch(() => ({ activities: [] })),
      listActivities({ status: "paused", limit: "100" }).catch(() => ({ activities: [] }))
    ]);
    for (const activity of [...(running.activities || []), ...(paused.activities || [])]) {
      const taskId = clean(activity.context?.task_id, 120);
      if (activity.action_type === "game-observation" && !taskId) {
        await persistActivityEvent(activity.id, "failed", {
          status: "failed",
          event_id: "game-observation-terminal:" + activity.id,
          context: { reason: "observation-not-finalized-before-runtime-restart" }
        });
        continue;
      }
      if (!taskId || taskId === activeTaskId) continue;
      await persistActivityEvent(activity.id, "interrupted", {
        status: "interrupted",
        event_id: "game-task-terminal:" + activity.id,
        context: {
          reason: "runtime-restored-without-matching-active-task",
          restored_agent_state: clean(status?.state || "unknown", 60),
          previous_task_id: taskId
        }
      });
    }
  }

  async function trackGameAgentStatus(status) {
    const task = status?.activeTask;
    const taskId = clean(task?.taskId || task?.id, 120);
    if (task && taskId) {
      if (activeGameTaskKey && activeGameTaskKey !== taskId) {
        const oldId = activeGameActivityId || (activeGameActivityPromise ? await activeGameActivityPromise : null);
        if (oldId) await recordActivityEvent(oldId, "interrupted", {
          status: "interrupted",
          event_id: "game-task-terminal:" + oldId,
          context: { reason: "superseded-by-next-task", next_task_id: taskId }
        });
        activeGameActivityId = null; activeGameTaskKey = null; activeGameActivityPromise = null; lastGameProgressAt = 0;
      }
      if (activeGameTaskKey !== taskId) {
        activeGameTaskKey = taskId; activeGameActivityId = null; lastGameProgressAt = 0;
        activeGameActivityPromise = (async () => {
          const actionType = clean(task.action || "game-agent-task", 80);
          const [runningActivities, pausedActivities] = await Promise.all([
            listActivities({ action_type: actionType, status: "running", limit: "100" })
              .catch(() => ({ activities: [] })),
            listActivities({ action_type: actionType, status: "paused", limit: "100" })
              .catch(() => ({ activities: [] }))
          ]);
          const resumed = [...(runningActivities.activities || []), ...(pausedActivities.activities || [])]
            .find(item => item.context?.task_id === taskId);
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
      const now = Date.now();
      if (id && now - lastGameProgressAt >= GAME_PROGRESS_PERSIST_INTERVAL_MS) {
        lastGameProgressAt = now;
        await persistActivityEvent(id, "progress", {
          status: "running",
          progress: { agent_status: status, active_task: task }
        });
      }
    }
    const terminal = status?.lastResult || status?.lastError;
    const terminalId = clean(terminal?.taskId, 120);
    if (terminalId && terminalId === activeGameTaskKey) {
      const id = activeGameActivityId || (activeGameActivityPromise ? await activeGameActivityPromise : null);
      if (!id) return;
      const failed = Boolean(status.lastError?.taskId === terminalId);
      await recordActivityEvent(id, failed ? "failed" : "completed", {
        status: failed ? "failed" : "completed",
        event_id: "game-task-terminal:" + id,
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
    if (snapshot.interaction.goalPlan?.status === "awaiting-arguments") {
      return rememberThought(
        "goal-awaiting-arguments",
        "Для цели «" + snapshot.interaction.goalPlan.goal + "» ещё не хватает обязательных аргументов.",
        "Не запускаю действие, пока игрок не уточнит недостающие параметры.",
        "await-goal-arguments"
      );
    }
    if (snapshot.interaction.goalPlan?.status === "ready") {
      return rememberThought(
        "goal-ready",
        "Цель «" + snapshot.interaction.goalPlan.goal + "» сформирована и ожидает выполнения.",
        "Следую зафиксированному плану и проверяю результат после выполнения.",
        "execute-ready-goal"
      );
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
    const runtime = getRuntimeSnapshot();
    latestSnapshot = runtime;
    const goalPlan = root.conversationMemory?.getGoalPlan?.() || null;
    const goals = autonomyEnabled ? (runtime.agent?.activeTask
      ? ["monitor-current-task"]
      : runtime.game?.ready ? ["observe-world", "await-player-message"] : ["wait-for-world"]) : [];
    if (goalPlan && !["completed", "failed", "interrupted", "cancelled"].includes(goalPlan.status)) {
      goals.unshift("active-goal: " + goalPlan.goal);
    }
    return {
      baseline: [
        { id: "assistant-identity", origin: "pre-entered-knowledge", recordType: "rule", subject: "Комплекс", predicate: "identity", value: { name: "Комплекс", role: "виртуальный помощник Knowcraft" } },
        { id: "assistant-player-input", origin: "pre-entered-knowledge", recordType: "rule", subject: "Комплекс", predicate: "receives_player_messages", value: true },
        { id: "assistant-game-context", origin: "pre-entered-knowledge", recordType: "rule", subject: "Комплекс", predicate: "can_receive_player_state", value: true },
        { id: "assistant-game-events", origin: "pre-entered-knowledge", recordType: "rule", subject: "Комплекс", predicate: "can_observe_game_events", value: true }
      ],
      runtime,
      thoughts: thoughts.slice(),
      goals,
      goalPlan,
      proposals: [...proposals.values()]
    };
  }

  function handleGameEvent(event) {
    const detail = event?.detail || {};
    const eventName = clean(detail.event, 80);
    // Movement and generic world-change notifications are transient renderer
    // signals, not durable memories. Mining telemetry is retained as batches.
    if (eventName === "rock_hit" || eventName === "crystal_mined") {
      queueGameObservation(eventName, detail);
    }
  }

  window.addEventListener("knowcraft:game-agent-ready", () => {
    latestSnapshot = getRuntimeSnapshot();
    const status = window.KnowcraftGameAgent?.getStatus?.();
    if (status) queueGameLifecycle(async () => {
      await reconcileInterruptedGameActivities(status);
      await trackGameAgentStatus(status);
      await root.conversationMemory?.reconcileGoalPlan?.(status);
    }).catch(error => console.warn("[Knowcraft activity memory] Task recovery failed:", error));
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
      const detail = safeObject(event.detail || {});
      const reason = clean(detail.reason || "unknown", 80);
      const eventTaskId = clean(detail.task_id, 120);
      const matchesActiveTask = !eventTaskId || eventTaskId === String(activeGameTaskKey || "");
      const pending = activeGameActivityPromise;
      const activityId = matchesActiveTask
        ? activeGameActivityId || (pending ? await pending : null) : null;
      if (activityId) {
        const terminalStatus = reason === "assistant-stop-command" ? "cancelled" : "interrupted";
        await recordActivityEvent(activityId, terminalStatus, {
          status: terminalStatus,
          event_id: "game-task-terminal:" + activityId,
          context: {
            interruption: detail,
            interruption_reason: reason,
            interrupted_at: new Date().toISOString()
          }
        });
      }
      if (!detail.task_id || String(detail.task_id) === String(activeGameTaskKey)) {
        activeGameActivityId = null;
        activeGameTaskKey = null;
        activeGameActivityPromise = null;
      }
      const playerInput = reason === "player_input";
      const reflectionReason = playerInput ? "player-interrupted-agent" : "agent-task-cancelled:" + reason;
      const predicate = playerInput ? "autonomous_task_interrupted_by_player"
        : reason === "assistant-stop-command" ? "assistant_task_cancelled_by_stop_command"
          : reason === "assistant-command-replacement" ? "assistant_task_replaced_by_new_command"
            : "assistant_task_interrupted";
      scheduleReflection(reflectionReason);
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-knowledge-updated", {
        detail: { reason: reflectionReason }
      }));
      addKnowledge({
        id: "agent-interruption-" + Date.now() + "-" + (++sequence),
        origin: "game-observation", recordType: "observation", subject: "Комплекс",
        predicate,
        value: {
          reason,
          taskId: clean(detail.task_id, 120) || null,
          inputType: clean(detail.input?.type, 80) || null,
          source: clean(detail.source, 80) || null,
          queuedTasks: Number(detail.queued_tasks) || 0
        },
        activityId,
        description: playerInput
          ? "Активные или ожидающие задачи агента были прерваны вводом игрока."
          : "Текущая задача агента была остановлена или заменена командой Комплекса."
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

  window.dispatchEvent(new CustomEvent("knowcraft:agent-awareness-ready"));
  scheduleReflection("module-loaded");
})();