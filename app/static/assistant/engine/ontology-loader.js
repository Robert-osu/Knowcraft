(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const ONTOLOGY_URL = "/static/assistant/knowledge/game-concepts.json";
  let ontologyPromise = null;

  root.loadGameOntology = function loadGameOntology() {
    if (!ontologyPromise) {
      ontologyPromise = fetch(ONTOLOGY_URL, { credentials: "same-origin" })
        .then(response => {
          if (!response.ok) throw new Error("Не удалось загрузить словарь игровых понятий.");
          return response.json();
        })
        .then(data => {
          if (!data || !Array.isArray(data.concepts)) {
            throw new Error("Словарь игровых понятий имеет неверную структуру.");
          }
          return data;
        })
        .catch(error => {
          ontologyPromise = null;
          console.warn("[Knowcraft assistant] Game ontology unavailable:", error);
          return null;
        });
    }
    return ontologyPromise;
  };
})();
