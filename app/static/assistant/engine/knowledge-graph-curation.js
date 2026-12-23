(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  async function request(path, options = {}) {
    const response = await fetch("/api/knowledge-graph/curation/" + path, {
      credentials: "same-origin",
      ...options,
      headers: { ...(options.headers || {}), ...(options.body ? { "Content-Type": "application/json" } : {}) }
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.detail || "Не удалось обслужить граф знаний.");
    return payload;
  }
  root.knowledgeGraphCuration = Object.freeze({
    preview: (limit = 1000) => request("preview?limit=" + encodeURIComponent(limit)),
    applySafe: (maxNodes = 500) => request("apply-safe", {
      method: "POST", body: JSON.stringify({ max_nodes: maxNodes })
    })
  });
})();