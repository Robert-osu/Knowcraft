(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const knowledgeUrl = "/static/assistant/knowledge/knowledge-base.json";
  let knowledgePromise = null;
  let requestId = 0;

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

  function handleSmallTalk(intent) {
    const replies = {
      greeting: "Привет! Можешь спросить меня о добыче, управлении, сканировании или развитии робота.",
      thanks: "Всегда пожалуйста! Если появятся вопросы, я рядом.",
      identity: "Я виртуальный помощник Knowcraft. Пока я умею отвечать на вопросы по игровой базе знаний."
    };
    if (!replies[intent]) return false;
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

  async function handleQuestion(event) {
    const question = String(event.detail?.text || "").trim();
    if (!question) return;
    const currentRequest = ++requestId;
    const intent = root.classifyIntent(question);
    if (handleSmallTalk(intent)) return;
    if (intent === "continuation") {
      respond("Уточни, пожалуйста, что именно продолжить или показать вместо предыдущего ответа.");
      return;
    }

    respond("Сейчас попробую разобраться… При первом запуске может понадобиться загрузить языковую модель.");
    try {
      const knowledge = await loadKnowledge();
      if (currentRequest !== requestId) return;
      const result = await findAnswer(question, knowledge);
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
        respond("Не удалось загрузить мою базу знаний. Попробуй ещё раз немного позже.");
      }
    }
  }

  window.addEventListener("knowcraft:assistant-query", handleQuestion);
  root.ready = true;
})();
