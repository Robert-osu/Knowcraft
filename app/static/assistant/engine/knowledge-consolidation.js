(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function consolidate(records, limit = 40) {
    const selected = [];
    const seen = new Set();
    for (const record of records || []) {
      if (!record?.retained) continue;
      const key = [record.method, record.kind, String(record.content || "").toLocaleLowerCase("ru")
        .replace(/\s+/gu, " ").trim()].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      selected.push(record);
      if (selected.length >= limit) break;
    }
    return selected;
  }
  root.KnowledgeConsolidation = Object.freeze({ consolidate });
})();