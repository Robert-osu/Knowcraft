(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const STORAGE_KEY = "knowcraft-assistant-laziness";
  const DEFAULT_LEVEL = 65;

  function clamp(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(100, Math.round(number))) : DEFAULT_LEVEL;
  }

  function getLevel() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      return stored === null ? DEFAULT_LEVEL : clamp(stored);
    } catch (_) {
      return DEFAULT_LEVEL;
    }
  }

  function setLevel(value) {
    const level = clamp(value);
    try { localStorage.setItem(STORAGE_KEY, String(level)); } catch (_) {}
    window.dispatchEvent(new CustomEvent("knowcraft:assistant-laziness-change", {
      detail: { level }
    }));
    return level;
  }

  function apply(value) {
    const text = String(value ?? "");
    const level = getLevel();
    if (level < 20 || !text.trim()) return text;

    // Evidence disclosures and structured facts are never shortened.
    if (/предупреждение\s*:/iu.test(text)
      || /(?:не подтвержден|пока не установлено|что в записи пока не установлено)/iu.test(text)
      || /^\s*[•*-]\s/mu.test(text)
      || /^\s*\d+[.)]\s/mu.test(text)) return text;

    let result = text.trim();
    if (level >= 20) {
      result = result
        .replace(/\s*(?:Если хочешь|Если понадобится|Могу подробнее рассказать|Хочешь, я подробнее расскажу)[^.!?]*[.!?]?\s*$/iu, "")
        .replace(/\s*(?:Что хочешь узнать|О чём тебе хотелось бы поговорить|Чем ещё помочь)\??\s*$/iu, "")
        .trim();
    }

    if (level >= 40) {
      const sentences = result.match(/[^.!?]+[.!?]+|[^.!?]+$/gu) || [result];
      const limit = level >= 95 ? 1 : level >= 80 ? 2 : level >= 60 ? 3 : 4;
      if (sentences.length > limit) result = sentences.slice(0, limit).join(" ").replace(/\\s+/gu, " ").trim();
    }

    return result || text;
  }

  root.responseStyle = Object.freeze({ getLevel, setLevel, apply });
})();
