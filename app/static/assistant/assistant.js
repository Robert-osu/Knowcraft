(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const knowledgeUrl = "/static/assistant/knowledge/knowledge-base.json";
  const identity = Object.freeze({ name: "Комплекс", projectName: "Knowcraft" });
  root.identity = identity;
  let knowledgePromise = null;
  let requestId = 0;
  let activeCommandTaskId = null;

  function loadKnowledge() {
    if (!knowledgePromise) {
      knowledgePromise = fetch(knowledgeUrl, { credentials: "same-origin" })
        .then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить базу знаний помощника.");
          return response.json();
        })
        .catch(error => {
          knowledgePromise = null;
          throw error;
        });
    }
    return knowledgePromise;
  }

  function respond(text) {
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-message", { detail: { text } }));
  }

  function handleSmallTalk(intent, question) {
    const replies = {
      greeting: "Привет! Можешь спросить меня о механиках Knowcraft или просто поболтать.",
      identity: "Я " + identity.name + " — помощник проекта " + identity.projectName + ". Помогаю разбираться в игровых механиках и могу поддержать беседу.",
      thanks: "Всегда пожалуйста! Если появятся вопросы, я рядом.",
      small_talk: "Я здесь и готова помочь тебе разобраться с Knowcraft. А ещё могу поддержать беседу!",
      continuation: "Уточни, пожалуйста, что именно продолжить или показать вместо предыдущего ответа.",
      feedback: "Поняла. Давай уточним: что именно я поняла неправильно?"
    };
    if (!replies[intent]) return false;
    if (intent === "small_talk") {
      const phrase = String(question || "").toLocaleLowerCase("ru")
        .replace(/ё/g, "е")
        .replace(/[^а-яa-z0-9]+/gi, " ")
        .trim()
        .replace(/\\s+/g, " ");
      if (/^(что|че) (ты )?делаешь$/.test(phrase) || /^чем (ты )?занимаешься$/.test(phrase)) {
        respond("Сейчас я наблюдаю за твоими действиями в мире Knowcraft и готова подсказать, как добывать ресурсы, сканировать местность и развивать робота.");
        return true;
      }
    }
    respond(replies[intent]);
    return true;
  }

  async function findAnswer(question, knowledge) {
    if (typeof root.searchKnowledgeSemantically === "function") {
      try {
        return await root.searchKnowledgeSemantically(question, knowledge);
      } catch (error) {
        console.warn("[Knowcraft assistant] Semantic search unavailable; using keyword search.", error);
      }
    }
    return root.searchKnowledge(question, knowledge);
  }

  function isStopCommand(value) {
    const text = String(value || "").toLocaleLowerCase("ru")
      .replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/gi, " ")
      .trim()
      .replace(/\s+/g, " ");
    return new Set([
      "стоп",
      "стоп робот",
      "стоп роботик",
      "остановись",
      "останови",
      "останови робота",
      "останови добычу",
      "останови копание",
      "отмени добычу",
      "перестань копать",
      "хватит копать",
      "прекрати добычу",
      "прекрати",
      "прекрати действия",
      "отмена",
      "отмени",
      "хватит"
    ]).has(text);
  }

  async function handleQuestion(event) {
    const question = String(event.detail?.text || "").trim();
    if (!question) return;
    const currentRequest = ++requestId;

    // Emergency stop is handled before typo correction and semantic inference:
    // it must remain available even if the embedding model is still loading.
    if (isStopCommand(question)) {
      const gameAgent = window.KnowcraftGameAgent;
      if (typeof gameAgent?.cancel !== "function") {
        respond("Команда остановки пока недоступна: игровой контроллер ещё не готов.");
        return;
      }
      try {
        activeCommandTaskId = null;
        await gameAgent.cancel();
        if (currentRequest !== requestId) return;
        respond("Остановила все текущие действия робота и дождалась выключения добычи.");
      } catch (error) {
        console.error("[Knowcraft assistant] Could not stop game agent:", error);
        respond("Не удалось остановить действия робота. Попробуй ещё раз.");
      }
      return;
    }

    respond("Сейчас определю, о чём ты спрашиваешь…");
    try {
      const classification = await root.classifyIntent(question);
      if (currentRequest !== requestId) return;

      if (handleSmallTalk(classification.intent, classification.correctedText || question)) return;

      if (classification.intent === "command") {
        const gameAgent = window.KnowcraftGameAgent;
        const command = classification.command;
        if (!command || typeof gameAgent?.submitTask !== "function") {
          respond("Игровой исполнитель пока не готов. Попробуй повторить команду после загрузки мира.");
          return;
        }

        try {
          if (command.action === "save_location") {
            if (typeof gameAgent.saveLocation !== "function") {
              respond("Сохранение координат пока недоступно.");
              return;
            }
            const task = gameAgent.saveLocation(command.args?.name);
            activeCommandTaskId = task.taskId;
            respond("Сохраняю текущие координаты под именем «" + command.args.name + "»…");
            return;
          }
          if (command.action === "move_to" || command.action === "go_to_location") {
            activeCommandTaskId = null;
            await gameAgent.cancel();
            if (currentRequest !== requestId) return;
            const task = gameAgent.submitTask(command.action, command.args || {});
            activeCommandTaskId = task.taskId;
            if (command.action === "move_to") {
              respond("Прокладываю путь к координатам " + command.args.x + ", " + command.args.y + "…");
            } else {
              respond("Ищу точку «" + command.args.name + "» и прокладываю маршрут…");
            }
            return;
          }
          if (command.action === "mine") {
            if (typeof gameAgent.mineNearest !== "function") {
              respond("Команда добычи пока недоступна.");
              return;
            }
            // A new mining request replaces the previous autonomous task.
            // Cancel first so the old task cannot block the new one in the runtime queue.
            activeCommandTaskId = null;
            await gameAgent.cancel();
            if (currentRequest !== requestId) return;
            const task = gameAgent.mineNearest(command.args?.types || ["crystal", "rock"]);
            activeCommandTaskId = task.taskId;
            const target = command.args?.types || [];
            const targetLabel = target.length === 1
              ? (target[0] === "crystal" ? "кристалл" : "скалу")
              : "ближайшие ресурсы";
            respond("Приняла. Ищу " + targetLabel + " и начинаю добычу.");
            return;
          }
          respond("Я распознала команду, но пока не умею выполнять это действие.");
        } catch (error) {
          console.error("[Knowcraft assistant] Game command failed:", error);
          respond("Не получилось запустить действие: " + (error?.message || "неизвестная ошибка"));
        }
        return;
      }

      if (classification.intent !== "gameplay") {
        respond("Не совсем поняла, что ты имеешь в виду. Можешь уточнить вопрос или связать его с механикой игры?");
        return;
      }

      respond("Сейчас попробую разобраться…");
      const knowledge = await loadKnowledge();
      if (currentRequest !== requestId) return;
      const searchQuestion = classification.correctedText || question;
      const result = await findAnswer(searchQuestion, knowledge);
      if (currentRequest !== requestId) return;

      if (!result || root.getConfidenceLevel(result.score) === "low") {
        respond("Пока не нашла точного ответа. Попробуй сформулировать вопрос иначе или уточни, о какой механике игры идёт речь.");
        return;
      }
      if (root.getConfidenceLevel(result.score) === "medium") {
        respond("Возможно, ты имеешь в виду тему «" + result.entry.topic + "». " + result.entry.answer);
        return;
      }
      respond(result.entry.answer);
    } catch (error) {
      console.error("[Knowcraft assistant]", error);
      if (currentRequest === requestId) {
        respond("Не удалось обработать сообщение. Попробуй ещё раз немного позже.");
      }
    }
  }

  window.addEventListener("knowcraft:agent-status", event => {
    const status = event.detail || {};
    if (activeCommandTaskId == null) return;

    const result = status.lastResult;
    if (result?.taskId === activeCommandTaskId) {
      activeCommandTaskId = null;
      const details = result.result || {};
      if (result.action === "mine" && details.mined) {
        respond("Готово! Ресурс добыт.");
      } else if ((result.action === "move_to" || result.action === "go_to_location") && details.reached) {
        // go_to_location wraps the movement result; inspect its nested destination
        // and stopping tile so saved blocked locations are reported accurately too.
        const movement = details.movement || details;
        const location = details.location;
        const destination = movement.destination || (location
          ? { x: location.tileX, y: location.tileY }
          : details.destination);
        const label = result.action === "go_to_location"
          ? "«" + (location?.name || "сохранённой точке") + "»"
          : destination.x + ", " + destination.y;
        const stoppingAt = movement.stoppingAt;
        const stoppedAdjacent = stoppingAt && destination
          && (stoppingAt.x !== destination.x || stoppingAt.y !== destination.y);

        if (stoppedAdjacent) {
          const actualPosition = stoppingAt.x + ", " + stoppingAt.y;
          respond("Точка " + label + " занята или недоступна. Я подошла к ней и остановилась рядом, на координатах " + actualPosition + ".");
        } else {
          respond("Я пришла к точке " + label + ".");
        }
      } else if (result.action === "save_location" && details.saved) {
        const point = details.location;
        respond("Запомнила «" + point.name + "»: координаты " + point.tileX + ", " + point.tileY + ". Точка сохранена для этого мира.");
      }
      return;
    }

    const failure = status.lastError;
    if (failure?.taskId === activeCommandTaskId) {
      activeCommandTaskId = null;
      respond("Не удалось выполнить команду: " + failure.message);
    }
  });

  window.addEventListener("knowcraft:agent-interrupted", () => {
    if (activeCommandTaskId == null) return;
    activeCommandTaskId = null;
    requestId += 1;
    respond("Отменила своё действие — ты перехватил управление роботом.");
  });

  window.addEventListener("knowcraft:assistant-query", handleQuestion);
  root.ready = true;
})();
