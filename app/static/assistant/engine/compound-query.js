(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const QUESTION_START = /^(?:(?:а|и)\s+)?(?:че|чё|чо|что|как|где|когда|почему|зачем|сколько|какой|какая|какие|какое|кто|чем|кому|кого|откуда|куда|можно ли|нужно ли|есть ли|расскажи|объясни|подскажи)\b/i;
  const ACTION_START = /^(?:(?:а|и)\s+)?(?:добудь|добуди|добыть|добывай|копай|выкопай|разрушь|сломай|иди|приди|подойди|перейди|доберись|вернись|возвращайся|запомни|сохрани|отметь|останови|остановись|отмени|прекрати)\b/i;
  const PART_START = /^(?:(?:а|и)\s+)?(?:че|чё|чо|что|как|где|когда|почему|зачем|сколько|какой|какая|какие|какое|кто|чем|кому|кого|откуда|куда|можно ли|нужно ли|есть ли|расскажи|объясни|подскажи|добудь|добуди|добыть|добывай|копай|выкопай|разрушь|сломай|иди|приди|подойди|перейди|доберись|вернись|возвращайся|запомни|сохрани|отметь|останови|остановись|отмени|прекрати)\b/i;
  const CONNECTED_QUESTION = /\s*(?:,|;|\bи\b)\s*(?=(?:(?:а|и)\s+)?(?:че|чё|чо|что|как|где|когда|почему|зачем|сколько|какой|какая|какие|какое|кто|чем|кому|кого|откуда|куда|можно ли|нужно ли|есть ли|расскажи|объясни|подскажи)\b)/i;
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
      if (!head || !tail || !QUESTION_START.test(tail)
        || /^(?:расскажи|объясни|подскажи)(?:\s|$)/i.test(head)) {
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

    const expanded = questionChunks.flatMap(chunk => {
      const segments = [];
      let remaining = chunk;
      while (remaining && segments.length < MAX_PARTS) {
        const separator = /\s*(?:,\s*(?:(?:а\s+)?потом|затем|после этого)?|;|\bи потом\b|\bа потом\b|\bи\b|\bпотом\b|\bзатем\b|\bпосле этого\b)\s+(?=(?:(?:а|и)\s+)?(?:добудь|добуди|добыть|добывай|копай|выкопай|разрушь|сломай|иди|приди|подойди|перейди|доберись|вернись|возвращайся|запомни|сохрани|отметь|останови|остановись|отмени|прекрати|че|чё|чо|что|как|где|когда|почему|зачем|сколько|какой|какая|какие|кто|чем|кому|кого|куда|расскажи|объясни|подскажи)\b)/i.exec(remaining);
        if (!separator) {
          segments.push(remaining);
          break;
        }
        const head = clean(remaining.slice(0, separator.index));
        const tail = clean(remaining.slice(separator.index + separator[0].length));
        if (!head || !tail) {
          segments.push(remaining);
          break;
        }
        segments.push(head);
        remaining = tail;
      }
      return segments.flatMap(splitConnected);
    });
    const parts = expanded.map(clean).filter(Boolean);
    if (parts.length < 2 || parts.length > MAX_PARTS) return [source];
    if (!parts.every(part => QUESTION_START.test(part) || ACTION_START.test(part))) return [source];
    if (parts.some(part => part.length < 3 || part.length > MAX_LENGTH)) return [source];
    return parts;
  }

  root.splitCompoundQuestions = splitCompoundQuestions;
})();
