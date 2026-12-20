(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function clean(value) {
    return String(value ?? "").trim().replace(/[.!?]+$/u, "");
  }

  async function realizePart(part) {
    if (typeof part === "string") return clean(part);
    if (!part || typeof part !== "object") return "";
    if (typeof part.text === "string") return clean(part.text);
    if (Array.isArray(part.parts)) {
      const morphology = root.morphologyEngine;
      if (typeof morphology?.realizePhrase !== "function") return "";
      return clean(await morphology.realizePhrase(part.parts));
    }
    if (part.lemma && part.partOfSpeech) {
      const morphology = root.morphologyEngine;
      if (typeof morphology?.realizePhrase !== "function") return clean(part.lemma);
      return clean(await morphology.realizePhrase([part]));
    }
    return "";
  }

  async function realizeSentence(plan = {}) {
    if (!plan || typeof plan !== "object") return null;
    const subject = await realizePart(plan.subject);
    if (!subject) return null;

    let predicateText = "";
    if (plan.verb?.lemma) {
      const morphology = root.morphologyEngine;
      if (typeof morphology?.inflect !== "function") return null;
      const agreement = plan.subject?.agreement || plan.subject?.features || {};
      const features = {
        person: plan.verb.person ?? agreement.person ?? 3,
        number: plan.verb.number ?? agreement.number ?? "singular",
        tense: plan.verb.tense || "present",
        ...(plan.verb.features || {})
      };
      if (features.tense === "past" && !features.gender && agreement.gender) {
        features.gender = agreement.gender;
      }
      const finiteVerb = await morphology.inflect(plan.verb.lemma, features);
      if (!finiteVerb) return null;
      predicateText = finiteVerb;
    } else {
      predicateText = await realizePart(plan.predicate);
      if (!predicateText) return null;
    }

    const predicateParts = [plan.negation ? "не" : "", predicateText];
    if (plan.object) {
      const objectText = await realizePart(plan.object);
      if (!objectText) return null;
      if (plan.object?.preposition) predicateParts.push(clean(plan.object.preposition));
      predicateParts.push(objectText);
    }
    for (const complement of plan.complements || []) {
      const text = await realizePart(complement);
      if (!text) continue;
      if (complement?.preposition) predicateParts.push(clean(complement.preposition), text);
      else predicateParts.push(text);
    }

    const separator = plan.copula === "dash" ? " — " : " ";
    let sentence = subject + separator + predicateParts.filter(Boolean).join(" ");
    sentence = clean(sentence);
    if (!sentence) return null;
    sentence = sentence[0].toLocaleUpperCase("ru") + sentence.slice(1);
    const punctuation = ["?", "!", "."].includes(plan.punctuation) ? plan.punctuation : ".";
    return sentence + punctuation;
  }

  root.syntaxGenerator = Object.freeze({ realizeSentence, realizePart });
})();
