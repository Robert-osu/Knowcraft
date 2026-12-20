(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function clean(value) {
    return String(value ?? "").trim().replace(/[.!?]+$/u, "");
  }

  async function realizeSentence(plan = {}) {
    if (!plan || typeof plan !== "object") return null;
    const subject = clean(plan.subject?.text);
    const predicate = clean(plan.predicate?.text);
    if (!subject || !predicate) return null;

    let predicateText = predicate;
    if (plan.verb?.lemma) {
      const morphology = root.morphologyEngine;
      if (typeof morphology?.inflect !== "function") return null;
      const features = {
        person: plan.verb.person ?? plan.subject.person ?? 3,
        number: plan.verb.number ?? plan.subject.number ?? "singular",
        tense: plan.verb.tense || "present",
        ...(plan.verb.features || {})
      };
      const finiteVerb = await morphology.inflect(plan.verb.lemma, features);
      if (!finiteVerb) return null;
      predicateText = [finiteVerb, predicate].filter(Boolean).join(" ");
    }

    const negation = plan.negation ? "не " : "";
    const separator = plan.copula === "dash" ? " — " : " ";
    let sentence = subject + separator + negation + predicateText;
    if (plan.complements?.length) {
      const complements = plan.complements.map(item => clean(item?.text)).filter(Boolean);
      if (complements.length) sentence += " " + complements.join(" ");
    }
    sentence = sentence.trim();
    if (!sentence) return null;
    sentence = sentence[0].toLocaleUpperCase("ru") + sentence.slice(1);
    const punctuation = [".", "?", "!"].includes(plan.punctuation) ? plan.punctuation : ".";
    return sentence + punctuation;
  }

  root.syntaxGenerator = Object.freeze({ realizeSentence });
})();
