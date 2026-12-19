(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const QUESTION_START = /^(?:(?:а|и)\s+)?(?:че|чё|чо|что|как|где|когда|почему|зачем|сколько|какой|какая|какие|какое|кто|чем|кому|кого|откуда|куда|можно ли|нужно ли|есть ли|расскажи|объясни|подскажи)\b/i;
  const CONNECTED_QUESTION = /\s*(?:,|;|\bи\b)\s*(?=(?:(?:а|и)\s+)?(?:че|чё|чо|что|как|где|когда|почему|зачем|сколько|какой|какая|какие|какое|кто|чем|кому|кого|откуда|куда|можно ли|нужно ли|есть ли)\b)/i;
  const MAX_PARTS = 5;
  const MAX_LENGTH = 220;

  function clean(value) {
    return String(value || "").replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, "")
      .replace(/\s+/g, " ").trim();
  }

  function splitConnected(segment) {
    const parts = [];
    let remaining = clean(segment);
    while (remaining && parts.length < MAX_PARTS) {
      const match = CONNECTED_QUESTION.exec(remaining);
      if (!match) {
        parts.push(remaining);
        break;
      }
      const boundary = match.index;
      const head = clean(remaining.slice(0, boundary));
      const tail = clean(remaining.slice(boundary + match[0].length));
      if (!head || !tail || !QUESTION_START.test(tail)) {
        parts.push(remaining);
        break;
      }
      parts.push(head);
      remaining = tail;
    }
    return parts;
  }

  function splitCompoundQuestions(value) {
    const source = String(value || "").trim();
    if (!source || source.length > MAX_LENGTH * MAX_PARTS) return [source];
    const questionChunks = source.split(/[?？！]+/).map(clean).filter(Boolean);
    if (questionChunks.length > MAX_PARTS) return [source];

    const expanded = questionChunks.flatMap(splitConnected);
    const parts = expanded.map(clean).filter(Boolean);
    if (parts.length < 2 || parts.length > MAX_PARTS) return [source];
    if (!parts.every(part => QUESTION_START.test(part))) return [source];
    if (parts.some(part => part.length < 3 || part.length > MAX_LENGTH)) return [source];
    return parts;
  }

  root.splitCompoundQuestions = splitCompoundQuestions;
})();
