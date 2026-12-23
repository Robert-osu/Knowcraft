(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createRussianGrammarVerbDerivatives = ({ node, normalize, normalizeFeatures, matchesVerbComplementFrame }) => {
    function mkParticiple(verb, options = {}) {
    const sourcePhrase = verb?.category === "VP" ? verb : null;
    const verbFrame = sourcePhrase?.verb || verb;
    const lexicalVerb = verbFrame?.category === "V" ? verbFrame : verbFrame?.verb?.category === "V" ? verbFrame.verb : null;
    const form = options.form || "active-present";
    const allowed = new Set(["active-present", "active-past", "passive-present", "passive-past"]);
    const short = Boolean(options.short);
    const agreement = options.agreement || {};
    // Russian short participles are predicative passive forms: they agree
    // in number/gender, but never inflect for the case of a nominal head.
    if (!lexicalVerb || !allowed.has(form)
      || (short && (!form.startsWith("passive") || agreement.case != null))) return null;
    const frameComplements = verbFrame?.complements || [];
    const phraseComplements = sourcePhrase?.complements || [];
    const inheritedEntries = phraseComplements.map((phrase, index) => ({ phrase, frame: frameComplements[index] }))
      .filter(({ frame }) => !(form.startsWith("passive") && frame?.case === "accusative"));
    const additionalDependents = options.dependents || [];
    const agent = options.agent || null;
    if (agent && (!form.startsWith("passive") || !matchesParticipleAgent(agent))) return null;
    const remainingFrames = frameComplements.filter((frame, index) =>
      !(form.startsWith("passive") && frame?.case === "accusative") && !phraseComplements[index]
    );
    function matchesDependent(frame, phrase) {
      if (typeof matchesVerbComplementFrame !== "function") return false;
      const preposition = phrase?.category === "PP" ? phrase.preposition?.text : null;
      const complement = phrase?.category === "PP" ? phrase.phrase : phrase;
      return matchesVerbComplementFrame(frame, complement, preposition);
    }
    if (inheritedEntries.some(({ frame, phrase }) => !frame || !matchesDependent(frame, phrase))
      || additionalDependents.some((phrase, index) => !remainingFrames[index]
        || !matchesDependent(remainingFrames[index], phrase))) return null;
    const inheritedComplements = inheritedEntries.map(({ phrase }) => phrase);
    const dependents = [...inheritedComplements, ...additionalDependents];
    const adverbials = [...(sourcePhrase?.adverbials || []), ...(options.adverbials || [])];
    if (dependents.some(item => !["NP", "PP", "Adv"].includes(item?.category))
      || adverbials.some(item => !["Adv", "PP"].includes(item?.category))) return null;
    const lemma = normalize(options.lemma || lexicalVerb.participles?.[form] || "");
    const extended = options.extended ?? (dependents.length > 0 || adverbials.length > 0 || Boolean(agent));
    return node("Participle", {
      lemma: lemma || null,
      sourceVerb: lexicalVerb.lemma,
      form,
      voice: form.startsWith("active") ? "active" : "passive",
      tense: form.endsWith("present") ? "present" : "past",
      reflexive: Boolean(options.reflexive ?? lexicalVerb.reflexive),
      dependents: Object.freeze(dependents.slice()),
      agent,
      adverbials: Object.freeze(adverbials.slice()),
      extended: Boolean(extended),
      short,
      features: normalizeFeatures({ ...agreement, voice: form.startsWith("active") ? "active" : "passive" })
    });
  }
  function matchesParticipleAgent(agent) {
    const personalAgentPronoun = agent?.pronoun?.category === "Pron"
      && ["я","ты","он","она","мы","вы","они","кто"].includes(agent.pronoun.lemma);
    return agent?.category === "NP"
      && agent.caseExplicit === true
      && agent.grammaticalCase === "instrumental"
      && (agent.animate === true || personalAgentPronoun);
  }
  function matchesShortParticipleAgreement(participle, agreement = {}) {
    if (participle?.category !== "Participle" || !participle.short) return false;
    const features = participle.features || {};
    if (features.number && agreement.number && features.number !== agreement.number) return false;
    if ((features.number || agreement.number) !== "plural"
      && features.gender && agreement.gender && features.gender !== agreement.gender) return false;
    return true;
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
    return Object.freeze({ mkParticiple, matchesParticipleAgent, matchesShortParticipleAgreement, mkGerund });
  };
})();
