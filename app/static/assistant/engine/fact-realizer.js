(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  }

  function isPluralQuestion(question, grammar) {
    const words = normalize(question).match(/[а-яa-z]+/g) || [];
    const pluralForms = (grammar?.pluralForms || []).map(normalize);
    return pluralForms.length > 0 && words.some(word => pluralForms.includes(word));
  }

  function buildFactAnswer(question, entry) {
    const facts = entry?.facts;
    if (entry?.verification?.status !== "verified" || !facts?.subject || !facts.kind) return null;

    const q = normalize(question);
    const words = q.match(/[а-яa-z]+/g) || [];
    const grammar = facts.grammar || {};
    const forms = [facts.name, ...(grammar.forms || []), ...(grammar.pluralForms || [])].map(normalize);
    if (!facts.name || !words.some(word => forms.includes(word))) return null;

    const plural = isPluralQuestion(q, grammar);
    const subject = plural ? grammar.pluralSubject : facts.subject;
    const kind = plural ? grammar.pluralKind : facts.kind;
    if (plural && (!subject || !kind)) return null;

    const properties = facts.properties || {};
    const gender = grammar.gender;
    const pronoun = plural ? "них" : gender === "f" ? "неё" : gender === "m" || gender === "n" ? "него" : null;
    const object = plural ? "их" : gender === "f" ? "её" : gender === "m" || gender === "n" ? "его" : null;
    let text = null;

    if (/^(что такое|кто такой|кто такая|расскажи о|расскажи про)\s/.test(q)) {
      const clauses = [];
      if (properties.occupiesCell === true) clauses.push(plural ? "они занимают клетки" : gender === "f" ? "она занимает клетку" : "он занимает клетку");
      if (properties.passable === false) clauses.push(plural ? "через них нельзя пройти" : (gender === "f" ? "через неё нельзя пройти" : "через него нельзя пройти"));
      if (properties.minable === true) clauses.push(plural ? "их можно добывать" : "его можно добывать");
      const description = subject + " — " + kind + ".";
      text = clauses.length ? description + " " + clauses.join(", ") + "." : description;
    } else if (/^(можно ли|можно|нельзя ли)\s+(пройти|проходить|проехать)\s/.test(q)
      && typeof properties.passable === "boolean") {
      const through = plural ? "через них" : gender === "f" ? "через неё" : "через него";
      text = properties.passable ? "Да, " + through + " можно пройти." : "Нет, " + through + " пройти нельзя.";
    } else if (/^(можно ли|можно|нельзя ли)\s+(добыть|добывать)\s/.test(q)
      && typeof properties.minable === "boolean") {
      const target = plural ? "их" : object || "этот объект";
      text = properties.minable ? "Да, можно добывать " + target + "." : "Нет, нельзя добывать " + target + ".";
    }

    return text ? {
      text,
      knownParts: 1 + Object.values(properties).filter(value => value === true || value === false).length,
      unknownParts: 0,
      partial: false,
      generated: true,
      realization: plural ? "plural" : "singular"
    } : null;
  }

  root.factRealizer = Object.freeze({ buildFactAnswer });
})();
