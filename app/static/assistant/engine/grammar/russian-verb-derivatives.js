(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createRussianGrammarVerbDerivatives = ({ node, normalize, normalizeFeatures }) => {
    function mkParticiple(verb, options = {}) {
    const sourcePhrase = verb?.category === "VP" ? verb : null;
    const verbFrame = sourcePhrase?.verb || verb;
    const lexicalVerb = verbFrame?.category === "V" ? verbFrame : verbFrame?.verb?.category === "V" ? verbFrame.verb : null;
    const form = options.form || "active-present";
    const allowed = new Set(["active-present", "active-past", "passive-present", "passive-past"]);
    if (!lexicalVerb || !allowed.has(form)) return null;
    const frameComplements = verbFrame?.complements || [];
    const phraseComplements = sourcePhrase?.complements || [];
    const inheritedComplements = phraseComplements.filter((item, index) =>
      !(form.startsWith("passive") && frameComplements[index]?.case === "accusative")
    );
    const dependents = [...inheritedComplements, ...(options.dependents || [])];
    const adverbials = [...(sourcePhrase?.adverbials || []), ...(options.adverbials || [])];
    if (dependents.some(item => !["NP", "PP", "Adv"].includes(item?.category))
      || adverbials.some(item => !["Adv", "PP"].includes(item?.category))) return null;
    const lemma = normalize(options.lemma || lexicalVerb.participles?.[form] || "");
    const extended = options.extended ?? (dependents.length > 0 || adverbials.length > 0);
    return node("Participle", {
      lemma: lemma || null,
      sourceVerb: lexicalVerb.lemma,
      form,
      voice: form.startsWith("active") ? "active" : "passive",
      tense: form.endsWith("present") ? "present" : "past",
      reflexive: Boolean(options.reflexive ?? lexicalVerb.reflexive),
      dependents: Object.freeze(dependents.slice()),
      adverbials: Object.freeze(adverbials.slice()),
      extended: Boolean(extended),
      short: Boolean(options.short),
      features: normalizeFeatures({ ...(options.agreement || {}), voice: form.startsWith("active") ? "active" : "passive" })
    });
  }
  function mkGerund(verb, options = {}) {
    const sourcePhrase = verb?.category === "VP" ? verb : null;
    const verbFrame = sourcePhrase?.verb || verb;
    const lexicalVerb = verbFrame?.category === "V" ? verbFrame : verbFrame?.verb?.category === "V" ? verbFrame.verb : null;
    const form = options.form || (lexicalVerb?.aspect === "perfective" ? "perfective" : lexicalVerb?.aspect === "imperfective" ? "imperfective" : null);
    if (!lexicalVerb || !["perfective", "imperfective"].includes(form)) return null;
    const dependents = [...(sourcePhrase?.complements || []), ...(options.dependents || [])];
    const adverbials = [...(sourcePhrase?.adverbials || []), ...(options.adverbials || [])];
    if (dependents.some(item => !["NP", "PP", "Adv"].includes(item?.category))
      || adverbials.some(item => !["Adv", "PP"].includes(item?.category))) return null;
    const lemma = normalize(options.lemma || lexicalVerb.gerunds?.[form] || "");
    return node("Gerund", {
      lemma: lemma || null,
      sourceVerb: lexicalVerb.lemma,
      aspect: form,
      temporalRelation: form === "perfective" ? "anterior" : "simultaneous",
      reflexive: Boolean(options.reflexive ?? lexicalVerb.reflexive),
      dependents: Object.freeze(dependents.slice()),
      adverbials: Object.freeze(adverbials.slice()),
      subjectControl: options.subjectControl || "matrix-subject",
      controllerSubject: options.controllerSubject?.category === "NP" ? options.controllerSubject : null
    });
  }
    return Object.freeze({ mkParticiple, mkGerund });
  };
})();
