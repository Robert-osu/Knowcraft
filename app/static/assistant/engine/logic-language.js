(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
    .replace(/[.!?？]+$/u, "").trim().replace(/\s+/g, " ");

  function parse(text) {
    const original = String(text || "").trim();
    const source = normalize(original);
    if (!source) return null;
    const isQuery = /[?？]\s*$/.test(original);
    const time = "(вчера|сегодня|позавчера|завтра)";
    const copula = "(?:был(?:а|о|и)?|есть|будет)";
    const patterns = [
      new RegExp("^" + time + "\\s+" + copula + "\\s+(не\\s+)?(.+)$", "u"),
      new RegExp("^(.+?)\\s+" + copula + "\\s+(не\\s+)?" + time + "$", "u")
    ];
    let match = source.match(patterns[0]);
    let subject, temporalScope, polarity = "positive";
    if (match) {
      temporalScope = match[1];
      polarity = match[2] ? "negative" : "positive";
      subject = match[3];
    } else {
      match = source.match(patterns[1]);
      if (!match) return null;
      subject = match[1];
      polarity = match[2] ? "negative" : "positive";
      temporalScope = match[3];
    }
    subject = subject.replace(/^(?:что|то)\s+/u, "").trim();
    if (!subject || subject.length > 120) return null;
    const atom = {
      subject,
      predicate: "occurred_on",
      value: temporalScope,
      temporalScope,
      polarity
    };
    return {
      kind: isQuery ? "QUERY" : "FACT",
      operator: "ATOM",
      atom,
      display: source
    };
  }

  root.logicLanguage = Object.freeze({
    version: "1.0",
    operators: Object.freeze(["FACT", "QUERY", "CONFIRM", "NOT", "AND", "OR"]),
    parse
  });
})();
